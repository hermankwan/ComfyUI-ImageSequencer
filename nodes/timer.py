"""ImageSeqTimer — batch execution timer node."""

from __future__ import annotations

from typing import Any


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
            safe_total = max(1, min(int(total_images), 999999))
        except (TypeError, ValueError):
            safe_total = 1

        return {
            "ui": {"total_images": [safe_total]},
            "result": (),
        }


NODE_CLASS_MAPPINGS = {"ImageSeqTimer": ImageSeqTimer}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqTimer": "ImageSeq Timer"}