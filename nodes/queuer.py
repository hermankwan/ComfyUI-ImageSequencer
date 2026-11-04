"""
ImageSeqQueuer — 队列调度与图片读取引擎
"""

import json
from typing import Any

from ..modules.image_processor import ImageLoader


class ImageSeqQueuer:
    CATEGORY = "image/sequencer"
    FUNCTION = "execute"
    RETURN_TYPES = ("IMAGE", "MASK", "STRING", "INT")
    RETURN_NAMES = ("IMAGE", "MASK", "IMAGE_PATH", "INDEX")

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "source": ("STRING", {"default": ""}),
                "total_images": ("INT", {"default": 0, "min": 0, "max": 999999}),
                "file_list_json": ("STRING", {"default": "[]"}),
                "index": ("INT", {"default": 0, "min": 0, "max": 999999}),
                "delay_sec": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 60.0, "step": 0.1}),
            }
        }

    def execute(
        self,
        source: str,
        total_images: int,
        file_list_json: str,
        index: int,
        delay_sec: float,
    ):
        try:
            file_list = json.loads(file_list_json)
        except Exception:
            file_list = []

        if not file_list or len(file_list) == 0:
            raise ValueError("No file list provided. Please connect the Loader node.")

        safe_index = max(0, min(index, len(file_list) - 1))
        target_path = file_list[safe_index]

        image_tensor, mask_tensor = ImageLoader.load(target_path)

        # 将最新的 index 和总数原样返回给前端
        ui_data = {
            "image_path": [target_path],
            "current_index": [safe_index],
            "files": [file_list],
            "total_images": [len(file_list)]
        }

        return {
            "ui": ui_data,
            "result": (image_tensor, mask_tensor, target_path, safe_index)
        }


NODE_CLASS_MAPPINGS = {"ImageSeqQueuer": ImageSeqQueuer}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqQueuer": "ImageSeq Queuer"}