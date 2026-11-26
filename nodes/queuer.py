"""ImageSeqQueuer — 3-slot equal-priority sequence scheduler and multi-ref image loader."""

from __future__ import annotations

import json
import os
import time
from typing import Any

import torch

from ..modules.image_processor import ImageLoader, ImageTransformer, SizePolicy


def _parse_sequence(raw: Any) -> list[str]:
    """Parse JSON sequence list of path strings or dicts into clean file paths."""
    if not isinstance(raw, str) or not raw.strip():
        return []
    try:
        data = json.loads(raw)
    except Exception:
        return []
    if not isinstance(data, list):
        return []

    paths: list[str] = []
    for item in data:
        if isinstance(item, str) and item.strip():
            paths.append(item.strip().replace("\\", "/"))
        elif isinstance(item, dict):
            p = item.get("path") or item.get("fullPath") or ""
            if isinstance(p, str) and p.strip():
                paths.append(p.strip().replace("\\", "/"))
    return paths


def _empty_image() -> torch.Tensor:
    return torch.zeros((1, 64, 64, 3), dtype=torch.float32)


def _apply_size_policy_to_slot(
    image: torch.Tensor,
    policy: SizePolicy,
) -> torch.Tensor:
    """Apply Queuer sizing/cropping policy to a slot IMAGE [B, H, W, C] tensor."""
    if not policy.uniform_max_side or image is None or image.numel() == 0:
        return image
    return ImageTransformer.apply_size_policy_tensor(image, policy=policy)


class ImageSeqQueuer:
    """3-slot equal-priority sequence scheduler supporting sequence_1..3 or IMAGE inputs."""

    CATEGORY = "image/sequencer"
    FUNCTION = "execute"
    RETURN_TYPES = ("IMAGE", "STRING", "IMAGE", "STRING", "IMAGE", "STRING", "INT", "INT")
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
                "index": ("INT", {"default": 0, "min": 0, "max": 999999}),
                "delay_sec": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 60.0, "step": 0.1}),
                "uniform_max_side": ("BOOLEAN", {"default": False}),
                "target_max_side": ("INT", {"default": 1024, "min": 64, "max": 8192, "step": 8}),
                "proportional_only": ("BOOLEAN", {"default": True}),
            },
            "optional": {
                "images_1": ("IMAGE",),
                "sequence_1": ("STRING", {"default": "[]", "forceInput": True}),
                "image_2": ("IMAGE",),
                "sequence_2": ("STRING", {"default": "[]", "forceInput": True}),
                "image_3": ("IMAGE",),
                "sequence_3": ("STRING", {"default": "[]", "forceInput": True}),
            },
        }

    def _resolve_slot(
        self,
        step_index: int,
        seq_list: list[str],
        fallback_image: torch.Tensor | None,
        policy: SizePolicy,
    ) -> tuple[torch.Tensor, str, int, bool]:
        """Return (image_tensor, path_str, slot_length, is_wrapped)."""
        if seq_list:
            slot_len = len(seq_list)
            picked_idx = step_index % slot_len
            is_wrapped = step_index >= slot_len
            target_path = seq_list[picked_idx]
            if not os.path.isfile(target_path):
                raise FileNotFoundError(
                    f"Sequence image not found. Please Rescan Loader: {target_path}"
                )
            img, _ = ImageLoader.load(target_path)
            img = _apply_size_policy_to_slot(img, policy)
            return img, target_path, slot_len, is_wrapped

        if fallback_image is not None:
            img = _apply_size_policy_to_slot(fallback_image, policy)
            return img, "", 1, step_index > 0

        return _empty_image(), "", 0, False

    def execute(
        self,
        index: int,
        delay_sec: float,
        uniform_max_side: bool,
        target_max_side: int,
        proportional_only: bool,
        images_1: torch.Tensor | None = None,
        sequence_1: str = "[]",
        image_2: torch.Tensor | None = None,
        sequence_2: str = "[]",
        image_3: torch.Tensor | None = None,
        sequence_3: str = "[]",
    ) -> dict[str, Any]:
        lists = [
            _parse_sequence(sequence_1),
            _parse_sequence(sequence_2),
            _parse_sequence(sequence_3),
        ]
        imgs = [images_1, image_2, image_3]

        lengths = [
            len(lists[i]) if lists[i] else (1 if imgs[i] is not None else 0)
            for i in range(3)
        ]
        max_total = max(lengths) if lengths else 0
        if max_total <= 0:
            raise ValueError("No sequence or image connected to any slot (1..3).")

        safe_index = max(0, min(int(index), max_total - 1))

        safe_delay = max(0.0, min(float(delay_sec), 60.0))
        if safe_delay > 0.0:
            time.sleep(safe_delay)

        policy = SizePolicy(
            uniform_max_side=bool(uniform_max_side),
            target_max_side=max(64, int(target_max_side)),
            proportional_only=bool(proportional_only),
        )

        resolved = [
            self._resolve_slot(
                safe_index,
                lists[i],
                imgs[i],
                policy,
            )
            for i in range(3)
        ]

        (img1, path1, len1, wrap1), (img2, path2, len2, wrap2), (img3, path3, len3, wrap3) = resolved

        slot_summary = [
            {
                "slot": 1,
                "count": len1,
                "kind": "list" if lists[0] else ("image" if imgs[0] is not None else "empty"),
                "wrapped": wrap1,
                "path": path1,
            },
            {
                "slot": 2,
                "count": len2,
                "kind": "list" if lists[1] else ("image" if imgs[1] is not None else "empty"),
                "wrapped": wrap2,
                "path": path2,
            },
            {
                "slot": 3,
                "count": len3,
                "kind": "list" if lists[2] else ("image" if imgs[2] is not None else "empty"),
                "wrapped": wrap3,
                "path": path3,
            },
        ]

        primary_path = path1 or path2 or path3
        primary_files = lists[0] or lists[1] or lists[2] or []

        ui_data = {
            "image_path": [primary_path],
            "paths": [[path1, path2, path3]],
            "files": [primary_files],
            "current_index": [safe_index],
            "total_images": [max_total],
            "slots": [slot_summary],
            "size_policy": [bool(uniform_max_side), max(64, int(target_max_side)), bool(proportional_only)],
        }

        return {
            "ui": ui_data,
            "result": (
                img1,
                path1,
                img2,
                path2,
                img3,
                path3,
                safe_index,
                max_total,
            ),
        }


NODE_CLASS_MAPPINGS = {"ImageSeqQueuer": ImageSeqQueuer}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqQueuer": "ImageSeq Queuer"}