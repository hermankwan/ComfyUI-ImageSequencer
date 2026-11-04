"""
ImageSeqLoader — 纯扫描与数据提供节点
"""

import json
import os
from typing import Any

from ..modules.image_processor import ImageScanner, ImageSorter
from ..modules.models import FILE_TYPE_MAP, SORT_ORDERS
from ..utils.helpers import normalize_dir


class ImageSeqLoader:
    CATEGORY = "image/sequencer"
    FUNCTION = "scan"
    RETURN_TYPES = ("STRING", "INT", "STRING")
    RETURN_NAMES = ("DIRECTORY", "TOTAL", "FILE_LIST")

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "source": ("STRING", {"default": ""}),
                "include_subfolders": ("BOOLEAN", {"default": False}),
                "file_types": (list(FILE_TYPE_MAP.keys()), {"default": "all"}),
                "sort_order": (list(SORT_ORDERS), {"default": "natural"}),
            }
        }

    def scan(
        self,
        source: str,
        include_subfolders: bool = False,
        file_types: str = "all",
        sort_order: str = "natural",
    ):
        d = normalize_dir(source)
        if not d or not os.path.isdir(d):
            return ("", 0, "[]")

        result = ImageScanner.scan(d, file_types, include_subfolders)
        result.files = ImageSorter.sort(result.files, sort_order)
        
        total = result.total
        file_list = [f.path for f in result.files]
        
        return (d, total, json.dumps(file_list))


NODE_CLASS_MAPPINGS = {"ImageSeqLoader": ImageSeqLoader}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqLoader": "ImageSeq Loader"}