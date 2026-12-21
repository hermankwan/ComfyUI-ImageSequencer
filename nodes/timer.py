# © 2026 Herman Kwan | Released under the MIT License
# nodes/timer.py
# Batch execution timer node with an optional ANY pass-through slot.
# @layer backend
# @version v1.0.3.20261220.6 | @date 2026-12-20 | Echo wired total for third-party denominator

from __future__ import annotations

from typing import Any

from ..utils.helpers import clamp


class ImageSeqTimer:
    """Monitor batch execution time; the frontend owns counting and clocks.

    The ui return echoes the actual total_images value this prompt ran
    with, so a generic Timer wired to any third-party total output can
    adopt it as its per-prompt denominator on the first frame.
    """

    CATEGORY = "image/sequencer"
    FUNCTION = "timer"
    RETURN_TYPES = ("*",)
    RETURN_NAMES = ("PASSTHROUGH",)
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "total_images": ("INT", {"default": 0, "min": 0, "max": 999999}),
            },
            "optional": {
                "passthrough": ("*",),
            },
        }

    def timer(self, total_images: int = 0, passthrough: Any = None) -> dict[str, Any]:
        try:
            raw_val = int(total_images)
        except (TypeError, ValueError):
            raw_val = 0

        safe_total = clamp(raw_val, 0, 999999)
        return {
            "ui": {"total_images": [safe_total]},
            "result": (passthrough,),
        }


NODE_CLASS_MAPPINGS = {"ImageSeqTimer": ImageSeqTimer}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqTimer": "ImageSeq Timer"}
