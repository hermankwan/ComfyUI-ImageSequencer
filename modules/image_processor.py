"""
ComfyUI-ImageSequencer — 图片处理模块

职责边界：
- ImageScanner / ImageSorter / ImageValidator / ImageLoader 四个类
- 只依赖 models.py 和 utils/helpers.py
- 不依赖 ComfyUI 内部 API（PromptServer 等）
- 不依赖 nodes/ 或 routes/

物理上合并为一个文件，逻辑上四个类职责独立。
"""

from __future__ import annotations

import os
from typing import Iterable, Optional

import numpy as np
import torch
from PIL import Image, ImageOps

from ..modules.models import (
    FILE_TYPE_MAP,
    IMAGE_EXTS,
    MASK_FALLBACK_SIZE,
    ImageItem,
    ScanResult,
)
from ..utils.helpers import is_supported_ext, natural_sort_key, normalize_dir


# ────────────────────────────────────────────────────────────────
# Scanner
# ────────────────────────────────────────────────────────────────

class ImageScanner:
    """扫描目录，产出 ImageItem 列表（未排序）。"""

    @staticmethod
    def scan(
        directory: str,
        file_types: str = "all",
        include_subdirs: bool = False,
    ) -> ScanResult:
        d = normalize_dir(directory)
        if not d or not os.path.isdir(d):
            raise FileNotFoundError(f"目录不存在或不可访问: {directory!r}")

        exts = FILE_TYPE_MAP.get(file_types, IMAGE_EXTS)
        items: list[ImageItem] = []

        if include_subdirs:
            for root, _dirs, files in os.walk(d):
                for fn in files:
                    if not is_supported_ext(fn, exts):
                        continue
                    full = os.path.join(root, fn)
                    try:
                        st = os.stat(full)
                    except OSError:
                        continue
                    items.append(
                        ImageItem(
                            name=fn,
                            path=full,
                            rel_path=os.path.relpath(full, d),  # 计算相对路径
                            mtime=st.st_mtime,
                            size=st.st_size,
                            ext=os.path.splitext(fn)[1].lower(),
                        )
                    )
        else:
            try:
                entries = list(os.scandir(d))
            except OSError as e:
                raise FileNotFoundError(f"无法读取目录 {d!r}: {e}") from e
            for entry in entries:
                if not entry.is_file():
                    continue
                if not is_supported_ext(entry.name, exts):
                    continue
                try:
                    st = entry.stat()
                except OSError:
                    continue
                items.append(
                    ImageItem(
                        name=entry.name,
                        path=entry.path,
                        rel_path=entry.name,  # 单层情况下，相对路径就是文件名
                        mtime=st.st_mtime,
                        size=st.st_size,
                        ext=os.path.splitext(entry.name)[1].lower(),
                    )
                )

        return ScanResult(dir=d, total=len(items), files=items)


# ────────────────────────────────────────────────────────────────
# Sorter
# ────────────────────────────────────────────────────────────────

class ImageSorter:
    """对 ImageItem 列表排序。不修改输入，返回新列表。"""

    @staticmethod
    def sort(items: Iterable[ImageItem], order: str = "natural") -> list[ImageItem]:
        lst = list(items)
        if order == "natural":
            # 自然排序按 (相对路径或文件名) —— 递归时用 path 保证层级稳定
            lst.sort(key=lambda it: [natural_sort_key(it.path)])
        elif order == "name":
            lst.sort(key=lambda it: it.name.lower())
        elif order == "mtime":
            lst.sort(key=lambda it: (it.mtime, it.name.lower()))
        elif order == "size":
            lst.sort(key=lambda it: (it.size, it.name.lower()))
        else:
            # 未知 order 退回自然排序，不抛异常（前端 COMBO 已约束）
            lst.sort(key=lambda it: [natural_sort_key(it.path)])
        return lst


# ────────────────────────────────────────────────────────────────
# Validator
# ────────────────────────────────────────────────────────────────

class ImageValidator:
    """校验图片可用性。只做轻量检查，不做完整解码。"""

    @staticmethod
    def exists(path: str) -> bool:
        return bool(path) and os.path.isfile(path)

    @staticmethod
    def is_readable_image(path: str) -> bool:
        if not ImageValidator.exists(path):
            return False
        try:
            with Image.open(path) as im:
                im.verify()          # 轻量校验，不解码像素
            return True
        except Exception:
            return False


# ────────────────────────────────────────────────────────────────
# Loader
# ────────────────────────────────────────────────────────────────

class ImageLoader:
    """把图片文件读成 ComfyUI 需要的 (IMAGE tensor, MASK tensor)。"""

    @staticmethod
    def load(path: str) -> tuple[torch.Tensor, torch.Tensor]:
        if not ImageValidator.exists(path):
            raise FileNotFoundError(f"图片不存在: {path!r}")

        with Image.open(path) as im:
            im = ImageOps.exif_transpose(im)
            rgb = im.convert("RGB")
            arr = np.asarray(rgb).astype(np.float32) / 255.0
            image_tensor = torch.from_numpy(arr)[None, ...]  # [1, H, W, 3]

            # MASK：遵循 ComfyUI 官方 LoadImage 规范
            if "A" in im.getbands():
                alpha = np.asarray(im.getchannel("A")).astype(np.float32) / 255.0
                mask = 1.0 - torch.from_numpy(alpha)
            else:
                mask = torch.zeros((MASK_FALLBACK_SIZE, MASK_FALLBACK_SIZE), dtype=torch.float32)

        return image_tensor, mask


# ────────────────────────────────────────────────────────────────
# 便捷函数（供节点和路由调用，避免层层 .静态方法）
# ────────────────────────────────────────────────────────────────

def scan_and_sort(
    directory: str,
    file_types: str = "all",
    include_subdirs: bool = False,
    sort_order: str = "natural",
) -> ScanResult:
    """扫描 + 排序一步到位。返回的 ScanResult.files 已排序。"""
    result = ImageScanner.scan(directory, file_types, include_subdirs)
    result.files = ImageSorter.sort(result.files, sort_order)
    return result


def pick_by_index(files: list[ImageItem], index: int) -> Optional[ImageItem]:
    """按 index 取 ImageItem；越界返回 None（调用方决定如何处理）。"""
    if not files:
        return None
    if index < 0 or index >= len(files):
        return None
    return files[index]