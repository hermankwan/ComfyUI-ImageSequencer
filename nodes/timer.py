"""
ImageSeqTimer — 批处理计时器节点
"""

from typing import Any


class ImageSeqTimer:
    CATEGORY = "image/sequencer"
    FUNCTION = "timer"
    RETURN_TYPES = ("INT",)
    RETURN_NAMES = ("total_images",)

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "total_images": ("INT", {"default": 1, "min": 1, "max": 999999}),
            }
        }

    def timer(self, total_images: int):
        # V1 骨架：仅做数据透传
        return (total_images,)


NODE_CLASS_MAPPINGS = {"ImageSeqTimer": ImageSeqTimer}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqTimer": "ImageSeq Timer"}