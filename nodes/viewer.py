"""
ImageSeqViewer — 大图与 Filmstrip 预览节点
"""

from typing import Any


class ImageSeqViewer:
    CATEGORY = "image/sequencer"
    FUNCTION = "view"
    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("IMAGE",)

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "image": ("IMAGE",),
            }
        }

    def view(self, image):
        return (image,)


NODE_CLASS_MAPPINGS = {"ImageSeqViewer": ImageSeqViewer}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqViewer": "ImageSeq Viewer"}