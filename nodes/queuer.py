# © 2027 Herman Kwan | Released under the MIT License
# nodes/queuer.py
# Multi-slot sequence and image queue controller node for ImageSequencer.
# @layer backend
# @version v1.1.3.20261231.1 | @date 2026-12-31 | Every widget carries its own tooltip

from __future__ import annotations

import json
import os
from typing import Any

import torch

from ..modules.image_processor import ImageLoader, ImageTransformer, SizePolicy
from ..modules.path_registry import register_sources
from ..modules.prompt_sequence import PromptFormatError, decode_prompt_sequence
from ..utils.helpers import clamp

SLOT_COUNT = 5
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


# --- Slot Payload Classification ---

_SEQUENCE_ITEM_KEYS = ("path", "full_path", "fullPath", "filename", "name", "source_dir")


def _unsupported_slot(slot_num: int) -> None:
    raise ValueError(
        f"ImageSeq Queuer slot {slot_num}: unsupported input. "
        "Connect a Loader SEQUENCE/IMAGE output or an IMAGE batch."
    )


def _sequence_items(raw_items: list[Any], slot_num: int) -> list[dict[str, Any]]:
    if not raw_items:
        return []
    if all(isinstance(item, str) and item.strip() for item in raw_items):
        return [{"path": item.strip()} for item in raw_items]
    if all(
        isinstance(item, dict)
        and any(str(item.get(key) or "").strip() for key in _SEQUENCE_ITEM_KEYS)
        for item in raw_items
    ):
        return list(raw_items)
    _unsupported_slot(slot_num)
    return []


def _classify_slot_payload(slot_num: int, payload: Any) -> tuple[str, Any]:
    """Classify one mixed slot payload as empty, image, or sequence by shape."""
    if payload is None:
        return "empty", None
    if isinstance(payload, torch.Tensor):
        return ("image", payload) if payload.numel() > 0 else ("empty", None)
    if isinstance(payload, str):
        text = payload.strip()
        if not text:
            return "empty", None
        try:
            payload = json.loads(text)
        except Exception:
            _unsupported_slot(slot_num)
    if isinstance(payload, list):
        items = _sequence_items(payload, slot_num)
        return ("sequence", items) if items else ("empty", None)
    if isinstance(payload, dict) and payload.get("kind") == "prompt_sequence":
        raise ValueError(
            f"ImageSeq Queuer slot {slot_num}: prompts belong in the "
            "prompts input, not an image slot."
        )
    if isinstance(payload, dict) and isinstance(payload.get("items"), list):
        items = _sequence_items(payload["items"], slot_num)
        return ("sequence", items) if items else ("empty", None)
    _unsupported_slot(slot_num)
    return "empty", None


def _resolve_slot_payloads(
    new_payloads: tuple[Any, ...], kwargs: dict[str, Any]
) -> list[tuple[str, Any]]:
    """Resolve new slot names first, then legacy aliases with sequence priority."""
    resolved: list[tuple[str, Any]] = []
    for slot_num, payload in enumerate(new_payloads, 1):
        if payload is not None:
            resolved.append(_classify_slot_payload(slot_num, payload))
            continue
        seq_key, img_key = f"sequence_{slot_num}", f"image_{slot_num}"
        if seq_key in kwargs:
            classified = _classify_slot_payload(slot_num, kwargs[seq_key])
            # An empty legacy sequence is the old unconnected default, so a
            # wired legacy image still wins; a real sequence keeps priority.
            if classified[0] == "empty" and img_key in kwargs:
                classified = _classify_slot_payload(slot_num, kwargs[img_key])
            resolved.append(classified)
        elif img_key in kwargs:
            resolved.append(_classify_slot_payload(slot_num, kwargs[img_key]))
        else:
            resolved.append(("empty", None))
    return resolved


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


def _effective_total(longest_slot: int, total: int) -> tuple[int, str, bool]:
    """Return total, its source, and truncation; a wired total only caps the longest slot."""
    cap = max(0, int(total or 0))
    if longest_slot > 0 and cap > 0:
        return min(longest_slot, cap), "total_cap" if cap < longest_slot else "sequence", cap < longest_slot
    if longest_slot > 0:
        return longest_slot, "sequence", False
    if cap > 0:
        return cap, "total", False
    return 0, "none", False


def _resolve_slot_frame(
    slot_num: int,
    kind: str,
    payload: Any,
    step_index: int,
) -> tuple[torch.Tensor, str, dict[str, Any]]:
    if kind == "sequence":
        seq_items = payload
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

    if kind == "image":
        batch = _ensure_image_bhwc(payload)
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
    """Queue and step through up to 5 mixed sequence/image slots with shared 1-based index."""

    CATEGORY = "image/sequencer"
    FUNCTION = "step"
    RETURN_TYPES = ("IMAGE", "IMAGE", "IMAGE", "IMAGE", "IMAGE", "STRING", "INT", "INT")
    RETURN_NAMES = ("IMAGE_1", "IMAGE_2", "IMAGE_3", "IMAGE_4", "IMAGE_5", "PROMPT", "INDEX", "MAX_TOTAL")

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "index": ("INT", {"default": 0, "min": 0, "max": 999999, "step": 1, "tooltip": "Current frame index; Queue all advances it, Hold locks it."}),
                "delay_sec": (
                    "FLOAT",
                    {"default": 0.0, "min": 0.0, "max": 3600.0, "step": 0.1, "tooltip": "Wait between frames, in seconds."},
                ),
                "uniform_max_side": ("BOOLEAN", {"default": False, "tooltip": "On: size every slot image proportionally to a common long side (target_max_side)."}),
                "target_max_side": (
                    "INT",
                    {
                        "default": DEFAULT_TARGET_MAX_SIDE,
                        "min": 64,
                        "max": 8192,
                        "step": 8,
                        "tooltip": "Long-side cap when uniform_max_side is on.",
                    },
                ),
                "proportional_only": ("BOOLEAN", {"default": True, "tooltip": "On (recommended): keep aspect ratio, align to a multiple of 8. Off: stretch to the exact size."}),
            },
            # display_name labels the socket where the host supports it; the
            # frontend sets the same label for hosts that ignore the option.
            "optional": {
                "sequence_image_1": (
                    "*",
                    {"forceInput": True, "display_name": "sequence / image_1", "tooltip": "Slot 1: Loader SEQUENCE/IMAGE or an IMAGE batch. Shorter slots wrap."},
                ),
                "sequence_image_2": (
                    "*",
                    {"forceInput": True, "display_name": "sequence / image_2", "tooltip": "Slot 2: Loader SEQUENCE/IMAGE or an IMAGE batch. Shorter slots wrap."},
                ),
                "sequence_image_3": (
                    "*",
                    {"forceInput": True, "display_name": "sequence / image_3", "tooltip": "Slot 3: Loader SEQUENCE/IMAGE or an IMAGE batch. Shorter slots wrap."},
                ),
                "sequence_image_4": (
                    "*",
                    {"forceInput": True, "display_name": "sequence / image_4", "tooltip": "Slot 4: Loader SEQUENCE/IMAGE or an IMAGE batch. Shorter slots wrap."},
                ),
                "sequence_image_5": (
                    "*",
                    {"forceInput": True, "display_name": "sequence / image_5", "tooltip": "Slot 5: Loader SEQUENCE/IMAGE or an IMAGE batch. Shorter slots wrap."},
                ),
                "prompts": (
                    "STRING",
                    {"forceInput": True, "display_name": "prompts", "tooltip": "Prompt sequence: wire Loader PROMPTS here."},
                ),
                "total": (
                    "INT",
                    {
                        "default": 0,
                        "min": 0,
                        "max": 999999,
                        "step": 1,
                        "forceInput": True,
                        "tooltip": "Optional total cap; empty or 0 follows the longest slot.",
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
        sequence_image_1: Any = None,
        sequence_image_2: Any = None,
        sequence_image_3: Any = None,
        sequence_image_4: Any = None,
        sequence_image_5: Any = None,
        total: int | None = None,
        prompts: Any = None,
        **kwargs: Any,
    ) -> float:
        # Legacy image_N/sequence_N/max_total arrive via kwargs; always rerun.
        return float("nan")

    def step(
        self,
        index: int = 0,
        delay_sec: float = 0.0,
        uniform_max_side: bool = False,
        target_max_side: int = DEFAULT_TARGET_MAX_SIDE,
        proportional_only: bool = True,
        sequence_image_1: Any = None,
        sequence_image_2: Any = None,
        sequence_image_3: Any = None,
        sequence_image_4: Any = None,
        sequence_image_5: Any = None,
        total: int | None = None,
        prompts: Any = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        # delay_sec is a frontend Queue All frame-gap cooldown; the backend never sleeps.
        slots = _resolve_slot_payloads(
            (sequence_image_1, sequence_image_2, sequence_image_3, sequence_image_4, sequence_image_5), kwargs
        )
        # The renamed total wins; max_total remains a legacy API alias.
        cap = max(0, int((total if total is not None else kwargs.get("max_total")) or 0))

        slot_counts = [
            len(payload)
            if kind == "sequence"
            else int(_ensure_image_bhwc(payload).shape[0])
            if kind == "image"
            else 0
            for kind, payload in slots
        ]

        # prompt_sequence is the pre-rename API alias; prompts wins.
        if prompts is None:
            prompts = kwargs.get("prompt_sequence")
        try:
            prompt_items = decode_prompt_sequence(prompts) or []
        except PromptFormatError as exc:
            raise ValueError(f"ImageSeq Queuer prompt slot: {exc}") from exc
        if prompts is not None and str(prompts).strip() and decode_prompt_sequence(prompts) is None:
            raise ValueError(
                "ImageSeq Queuer prompt slot: unsupported input. "
                "Connect a Loader PROMPTS output."
            )
        prompt_count = len(prompt_items)
        longest_slot = max([*slot_counts, prompt_count], default=0)
        effective_total, total_source, truncated = _effective_total(longest_slot, cap)
        if total_source == "sequence" and not any(kind == "sequence" for kind, _ in slots):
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

        for idx_slot, (kind, payload) in enumerate(slots):
            frame, path_str, s_info = _resolve_slot_frame(
                idx_slot + 1, kind, payload, safe_idx
            )
            processed = _ensure_image_bhwc(
                ImageTransformer.apply_size_policy_tensor(frame, policy)
            )
            out_imgs.append(processed)
            out_paths.append(path_str)
            slot_infos.append(s_info)

        primary_path = next((p for p in out_paths if p), "")
        prompt_entry = (
            prompt_items[_wrap_zero_based(safe_idx, prompt_count)]
            if prompt_count
            else {"name": "", "prompt": ""}
        )

        return {
            "ui": {
                "current_index": [safe_idx],
                "total_counts": [effective_total],
                "total_source": [total_source],
                "truncated": [truncated],
                "total": [cap],
                # Legacy ui key kept one transition for older frontends.
                "max_total": [cap],
                "slot_counts": [slot_counts],
                "prompt_count": [prompt_count],
                "prompt_name": [prompt_entry["name"]],
                "prompt_text": [prompt_entry["prompt"]],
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
                out_imgs[1],
                out_imgs[2],
                out_imgs[3],
                out_imgs[4],
                prompt_entry["prompt"],
                safe_idx,
                effective_total,
            ),
        }


NODE_CLASS_MAPPINGS = {"ImageSeqQueuer": ImageSeqQueuer}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqQueuer": "ImageSeq Queuer"}