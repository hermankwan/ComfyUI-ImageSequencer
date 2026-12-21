# © 2026 Herman Kwan | Released under the MIT License
# nodes/queuer.py
# Multi-slot sequence and image queue controller node for ImageSequencer.
# @layer backend
# @version v1.0.3.20261219.1 | @date 2026-12-19 | Cursor index stays separate from completed progress

from __future__ import annotations

import json
import os
from typing import Any

import torch

from ..modules.image_processor import ImageLoader, ImageTransformer, SizePolicy
from ..modules.path_registry import register_sources
from ..utils.helpers import clamp

SLOT_COUNT = 3
DEFAULT_TARGET_MAX_SIDE = 1024

# --- Tensor & Sequence Helpers ---


def _empty_image() -> torch.Tensor:
    return torch.zeros((1, 64, 64, 3), dtype=torch.float32)


def _ensure_image_bhwc(tensor: Any) -> torch.Tensor:
    if not isinstance(tensor, torch.Tensor) or tensor.numel() == 0:
        return _empty_image()
    t = tensor.detach().float()
    if t.ndim == 3:
        t = t.unsqueeze(0)
    elif t.ndim != 4:
        return _empty_image()
    if t.shape[-1] == 1:
        t = t.repeat(1, 1, 1, 3)
    elif t.shape[-1] > 3:
        t = t[..., :3]
    return t


def _parse_sequence_json(raw_seq: Any) -> list[dict[str, Any]]:
    if isinstance(raw_seq, list):
        return [item for item in raw_seq if isinstance(item, dict)]
    if not isinstance(raw_seq, str):
        return []
    text = raw_seq.strip()
    if not text:
        return []
    try:
        parsed = json.loads(text)
    except Exception:
        return []
    if isinstance(parsed, list):
        return [item for item in parsed if isinstance(item, dict)]
    if isinstance(parsed, dict) and isinstance(parsed.get("items"), list):
        return [item for item in parsed["items"] if isinstance(item, dict)]
    return []


def _resolve_item_path(item: dict[str, Any]) -> str:
    raw_path = str(item.get("path") or item.get("full_path") or item.get("fullPath") or "").strip()
    if raw_path and not raw_path.startswith("/view"):
        expanded = os.path.abspath(os.path.expanduser(raw_path))
        if os.path.isfile(expanded):
            return expanded.replace("\\", "/")
    src_dir = str(item.get("source_dir") or "").strip()
    fname = str(item.get("filename") or item.get("name") or "").strip()
    if src_dir and fname:
        joined = os.path.abspath(os.path.expanduser(os.path.join(src_dir, fname)))
        if os.path.isfile(joined):
            return joined.replace("\\", "/")
    return raw_path.replace("\\", "/") if raw_path else ""


def _wrap_zero_based(step_index: int, item_count: int) -> int:
    """Wrap a 1-based step into a shorter slot so uneven slots cycle until the longest ends."""
    if item_count <= 0:
        return 0
    raw = int(step_index or 0)
    return (max(raw, 1) - 1) % item_count


def _effective_total(longest_slot: int, max_total: int) -> tuple[int, str, bool]:
    """Return total, its source, and truncation; a wired max_total only caps the longest slot."""
    cap = max(0, int(max_total or 0))
    if longest_slot > 0 and cap > 0:
        return min(longest_slot, cap), "max_total_cap" if cap < longest_slot else "sequence", cap < longest_slot
    if longest_slot > 0:
        return longest_slot, "sequence", False
    if cap > 0:
        return cap, "max_total", False
    return 0, "none", False


def _resolve_slot_frame(
    slot_num: int,
    img_tensor: Any,
    seq_items: list[dict[str, Any]],
    step_index: int,
) -> tuple[torch.Tensor, str, dict[str, Any]]:
    if seq_items:
        idx = _wrap_zero_based(step_index, len(seq_items))
        item = seq_items[idx]
        resolved_path = _resolve_item_path(item)
        if not resolved_path or not os.path.isfile(resolved_path):
            raise FileNotFoundError(
                f"ImageSeq Queuer slot {slot_num} step {max(int(step_index or 0), 1)} "
                f"sequence file is missing: {resolved_path or item.get('filename') or '(no path)'}"
            )
        register_sources(files=[resolved_path])
        loaded_img, _ = ImageLoader.load(resolved_path)
        frame = _ensure_image_bhwc(loaded_img)
        return (
            frame,
            resolved_path,
            {
                "slot": slot_num,
                "count": len(seq_items),
                "index": idx + 1,
                "kind": "list",
                "has_list": True,
            },
        )

    if isinstance(img_tensor, torch.Tensor) and img_tensor.numel() > 0:
        batch = _ensure_image_bhwc(img_tensor)
        batch_len = int(batch.shape[0])
        zero_idx = _wrap_zero_based(step_index, batch_len)
        frame = batch[zero_idx : zero_idx + 1]
        return (
            frame,
            "",
            {
                "slot": slot_num,
                "count": batch_len,
                "index": zero_idx + 1,
                "kind": "image",
                "has_list": batch_len > 1,
            },
        )

    return (
        _empty_image(),
        "",
        {"slot": slot_num, "count": 0, "index": 0, "kind": "empty", "has_list": False},
    )

# --- Node Definition ---


class ImageSeqQueuer:
    """Queue and step through up to 3 image/sequence slots with shared 1-based index and policy."""

    CATEGORY = "image/sequencer"
    FUNCTION = "step"
    RETURN_TYPES = (
        "IMAGE",
        "STRING",
        "IMAGE",
        "STRING",
        "IMAGE",
        "STRING",
        "INT",
        "INT",
    )
    RETURN_NAMES = (
        "IMAGE_1",
        "IMAGE_PATH_1",
        "IMAGE_2",
        "IMAGE_PATH_2",
        "IMAGE_3",
        "IMAGE_PATH_3",
        "INDEX",
        "MAX_TOTAL",
    )

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "index": ("INT", {"default": 1, "min": 0, "max": 999999, "step": 1}),
                "delay_sec": (
                    "FLOAT",
                    {"default": 0.0, "min": 0.0, "max": 3600.0, "step": 0.1},
                ),
                "uniform_max_side": ("BOOLEAN", {"default": False}),
                "target_max_side": (
                    "INT",
                    {
                        "default": DEFAULT_TARGET_MAX_SIDE,
                        "min": 64,
                        "max": 8192,
                        "step": 8,
                    },
                ),
                "proportional_only": ("BOOLEAN", {"default": True}),
            },
            "optional": {
                "image_1": ("IMAGE", {"forceInput": True}),
                "sequence_1": ("STRING", {"default": "", "forceInput": True}),
                "image_2": ("IMAGE", {"forceInput": True}),
                "sequence_2": ("STRING", {"default": "", "forceInput": True}),
                "image_3": ("IMAGE", {"forceInput": True}),
                "sequence_3": ("STRING", {"default": "", "forceInput": True}),
                "max_total": (
                    "INT",
                    {
                        "default": 0,
                        "min": 0,
                        "max": 999999,
                        "step": 1,
                        "forceInput": True,
                    },
                ),
            },
        }

    @classmethod
    def IS_CHANGED(
        cls,
        index: int,
        delay_sec: float,
        uniform_max_side: bool,
        target_max_side: int,
        proportional_only: bool,
        image_1: Any = None,
        sequence_1: str = "",
        image_2: Any = None,
        sequence_2: str = "",
        image_3: Any = None,
        sequence_3: str = "",
        max_total: int = 0,
    ) -> float:
        return float("nan")

    def step(
        self,
        index: int = 1,
        delay_sec: float = 0.0,
        uniform_max_side: bool = False,
        target_max_side: int = DEFAULT_TARGET_MAX_SIDE,
        proportional_only: bool = True,
        image_1: Any = None,
        sequence_1: str = "",
        image_2: Any = None,
        sequence_2: str = "",
        image_3: Any = None,
        sequence_3: str = "",
        max_total: int = 0,
    ) -> dict[str, Any]:
        # delay_sec is a frontend Queue All frame-gap cooldown; the backend never sleeps.
        seqs = [
            _parse_sequence_json(sequence_1),
            _parse_sequence_json(sequence_2),
            _parse_sequence_json(sequence_3),
        ]
        imgs = [image_1, image_2, image_3]

        slot_counts: list[int] = []
        for idx_slot in range(SLOT_COUNT):
            seq_items = seqs[idx_slot]
            img_t = imgs[idx_slot]
            if seq_items:
                cnt = len(seq_items)
            elif isinstance(img_t, torch.Tensor) and img_t.numel() > 0:
                cnt = int(_ensure_image_bhwc(img_t).shape[0])
            else:
                cnt = 0
            slot_counts.append(cnt)

        longest_slot = max(slot_counts, default=0)
        effective_total, total_source, truncated = _effective_total(
            longest_slot, int(max_total or 0)
        )
        if total_source == "sequence" and not any(seqs):
            total_source = "image_batch" if longest_slot > 1 else "image_single"

        raw_idx = int(index or 0)
        if effective_total <= 0:
            safe_idx = 0 if raw_idx <= 0 else raw_idx
        else:
            safe_idx = 1 if raw_idx <= 0 else clamp(raw_idx, 1, effective_total)

        policy = SizePolicy(
            uniform_max_side=bool(uniform_max_side),
            target_max_side=max(64, int(target_max_side or DEFAULT_TARGET_MAX_SIDE)),
            proportional_only=bool(proportional_only),
        )

        out_imgs: list[torch.Tensor] = []
        out_paths: list[str] = []
        slot_infos: list[dict[str, Any]] = []

        for idx_slot in range(SLOT_COUNT):
            frame, path_str, s_info = _resolve_slot_frame(
                idx_slot + 1, imgs[idx_slot], seqs[idx_slot], safe_idx
            )
            processed = _ensure_image_bhwc(
                ImageTransformer.apply_size_policy_tensor(frame, policy)
            )
            out_imgs.append(processed)
            out_paths.append(path_str)
            slot_infos.append(s_info)

        primary_path = next((p for p in out_paths if p), "")

        return {
            "ui": {
                "current_index": [safe_idx],
                "total_images": [effective_total],
                "total_source": [total_source],
                "truncated": [truncated],
                "max_total": [max(0, int(max_total or 0))],
                "slot_counts": [slot_counts],
                "slot_indices": [[info["index"] for info in slot_infos]],
                "delay_sec": [float(delay_sec or 0.0)],
                "delay_applied": [False],
                "slots": [slot_infos],
                "image_path": [primary_path],
                "size_policy": [
                    [
                        bool(uniform_max_side),
                        max(64, int(target_max_side or DEFAULT_TARGET_MAX_SIDE)),
                        bool(proportional_only),
                    ]
                ],
            },
            "result": (
                out_imgs[0],
                out_paths[0],
                out_imgs[1],
                out_paths[1],
                out_imgs[2],
                out_paths[2],
                safe_idx,
                effective_total,
            ),
        }


NODE_CLASS_MAPPINGS = {"ImageSeqQueuer": ImageSeqQueuer}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqQueuer": "ImageSeq Queuer"}