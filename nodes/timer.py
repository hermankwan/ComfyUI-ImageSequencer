# nodes/timer.py
# Backend timer node reporting the configured total to the frontend.
# @layer backend
# @version v1.0.2.20261218.15 | @date 2026-12-18 | Release header completion

"""ImageSeqTimer — batch execution timer node."""

from __future__ import annotations

from typing import Any

from ..utils.helpers import clamp


class ImageSeqTimer:
    """Monitor batch execution time with frontend events and total count fallback."""

    CATEGORY = "image/sequencer"
    FUNCTION = "timer"
    RETURN_TYPES = ()
    RETURN_NAMES = ()
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "total_images": ("INT", {"default": 1, "min": 1, "max": 999999}),
            }
        }

    def timer(self, total_images: int = 1) -> dict[str, Any]:
        try:
            raw_val = int(total_images)
        except (TypeError, ValueError):
            raw_val = 1

        safe_total = clamp(raw_val, 1, 999999)
        return {
            "ui": {"total_images": [safe_total]},
            "result": (),
        }


NODE_CLASS_MAPPINGS = {"ImageSeqTimer": ImageSeqTimer}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqTimer": "ImageSeq Timer"}
