"""
ComfyUI-ImageSequencer — 节点定义

职责边界：
- 只定义 INPUT_TYPES / RETURN_TYPES / load()
- load() 内调用 image_processor 完成扫描/排序/加载
- 不注册路由，不持有跨次执行状态
"""

from __future__ import annotations

import os
from typing import Any

from ..modules.image_processor import ImageLoader, pick_by_index, scan_and_sort
from ..modules.models import FILE_TYPE_MAP, SORT_ORDERS


class ImageSequencer:
    """
    Image Sequencer (folder)

    扫描目录、自然排序、按 index 逐张加载。
    进度持久化与 auto-queue 由前端负责，节点本身无状态。
    """

    CATEGORY = "image/sequencer"
    FUNCTION = "load"
    RETURN_TYPES = ("IMAGE", "MASK", "STRING", "INT")
    RETURN_NAMES = ("IMAGE", "MASK", "FILENAME", "TOTAL")

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "directory": ("STRING", {
                    "default": "",
                    "multiline": False,
                }),
                "index": ("INT", {
                    "default": 0,
                    "min": 0,
                    "max": 999999,
                    "step": 1,
                }),
                "sort_order": (list(SORT_ORDERS), {
                    "default": "natural",
                }),
                "file_types": (list(FILE_TYPE_MAP.keys()), {
                    "default": "all",
                }),
                "include_subdirs": ("BOOLEAN", {
                    "default": False,
                }),
            },
        }

    def load(
        self,
        directory: str,
        index: int,
        sort_order: str = "natural",
        file_types: str = "all",
        include_subdirs: bool = False,
    ) -> tuple[Any, Any, str, int]:
        d = (directory or "").strip()
        if not d or not os.path.isdir(os.path.expanduser(d)):
            raise FileNotFoundError(f"目录不存在或不可访问: {directory!r}")

        result = scan_and_sort(
            directory=d,
            file_types=file_types,
            include_subdirs=bool(include_subdirs),
            sort_order=sort_order,
        )
        total = result.total

        if total == 0:
            raise ValueError(f"目录中没有符合条件的图片: {d!r}")

        # 钳制 index 到合法范围（节点执行不抛越界，避免下游整个 workflow 失败）
        safe_index = max(0, min(int(index), total - 1))
        item = pick_by_index(result.files, safe_index)
        if item is None:  # 理论上不可达
            raise ValueError(f"无法定位第 {safe_index} 张图片")

        image_tensor, mask_tensor = ImageLoader.load(item.path)

        return (image_tensor, mask_tensor, item.name, total)


NODE_CLASS_MAPPINGS = {
    "ImageSequencer": ImageSequencer,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ImageSequencer": "Image Sequencer (folder)",
}

__all__ = ["ImageSequencer", "NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS"]