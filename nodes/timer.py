# © 2027 Herman Kwan | Released under the MIT License
# nodes/timer.py
# Batch execution timer node with an optional ANY pass-through slot.
# @layer backend
# @version v1.1.3.20261231.1 | @date 2026-12-31 | Every widget carries its own tooltip

from __future__ import annotations

from typing import Any

from ..utils.helpers import clamp


class ImageSeqTimer:
    """Monitor batch execution time; the frontend owns counting and clocks.

    The ui return echoes the actual total_counts value this prompt ran
    with, so a generic Timer wired to any third-party total output can
    adopt it as its per-prompt denominator on the first frame. The count
    covers image frames and prompt-only frames alike.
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
                "total_counts": ("INT", {"default": 0, "min": 0, "max": 999999, "tooltip": "Total items: wire Queuer MAX_TOTAL or Loader TOTAL here."}),
            },
            "optional": {
                "passthrough": ("*", {"tooltip": "Any value passed through unchanged."}),
            },
        }

    def timer(
        self,
        total_counts: int = 0,
        passthrough: Any = None,
        total_images: int | None = None,
    ) -> dict[str, Any]:
        # total_images is the pre-1.1.1 input name; an old API payload
        # still naming it keeps its value instead of falling back to 0.
        if total_images is not None:
            total_counts = total_images
        try:
            raw_val = int(total_counts)
        except (TypeError, ValueError):
            raw_val = 0

        safe_total = clamp(raw_val, 0, 999999)
        return {
            "ui": {"total_counts": [safe_total]},
            "result": (passthrough,),
        }


NODE_CLASS_MAPPINGS = {"ImageSeqTimer": ImageSeqTimer}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqTimer": "ImageSeq Timer"}
