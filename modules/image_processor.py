"""
ComfyUI-ImageSequencer — 图片处理模块

职责边界：
- ImageScanner / ImageSorter / ImageValidator / ImageLoader
- 只依赖 models.py 和 utils/helpers.py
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
    SourceInput,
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
                            rel_path=os.path.relpath(full, d),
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
                        rel_path=entry.name,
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
            lst.sort(key=lambda it: [natural_sort_key(it.path)])
        elif order == "name":
            lst.sort(key=lambda it: it.name.lower())
        elif order == "mtime":
            lst.sort(key=lambda it: (it.mtime, it.name.lower()))
        elif order == "size":
            lst.sort(key=lambda it: (it.size, it.name.lower()))
        else:
            lst.sort(key=lambda it: [natural_sort_key(it.path)])
        return lst


# ────────────────────────────────────────────────────────────────
# Validator
# ────────────────────────────────────────────────────────────────

class ImageValidator:
    """校验图片可用性。"""

    @staticmethod
    def exists(path: str) -> bool:
        return bool(path) and os.path.isfile(path)

    @staticmethod
    def is_readable_image(path: str) -> bool:
        if not ImageValidator.exists(path):
            return False
        try:
            with Image.open(path) as im:
                im.verify()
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
            image_tensor = torch.from_numpy(arr)[None, ...]

            if "A" in im.getbands():
                alpha = np.asarray(im.getchannel("A")).astype(np.float32) / 255.0
                mask = 1.0 - torch.from_numpy(alpha)
            else:
                mask = torch.zeros((MASK_FALLBACK_SIZE, MASK_FALLBACK_SIZE), dtype=torch.float32)

        return image_tensor, mask


# ────────────────────────────────────────────────────────────────
# V2 新增：统一 SourceInput 解析
# ────────────────────────────────────────────────────────────────

def process_source(
    source: SourceInput,
    file_types: str = "all",
    include_subdirs: bool = False,
    sort_order: str = "natural",
) -> ScanResult:
    """
    核心入口：根据前端传来的 SourceInput 返回排好序的 ScanResult。
    - 如果 files 列表有值，直接将这些文件转成 ImageItem。
    - 如果 files 为空，则走传统的目录扫描逻辑。
    """
    items: list[ImageItem] = []
    root_dir = normalize_dir(source.base_dir)

    # 场景 A：前端传入了具体的文件列表（多选/拖拽）
    if source.files:
        exts = FILE_TYPE_MAP.get(file_types, IMAGE_EXTS)
        for f_path in source.files:
            f_path = os.path.abspath(os.path.expanduser(f_path))
            if not os.path.isfile(f_path):
                continue
            if not is_supported_ext(f_path, exts):
                continue
            try:
                st = os.stat(f_path)
            except OSError:
                continue
            
            # 计算相对路径用于前端展示
            if root_dir and f_path.startswith(root_dir):
                rel_path = os.path.relpath(f_path, root_dir)
            else:
                rel_path = os.path.basename(f_path)
                
            items.append(
                ImageItem(
                    name=os.path.basename(f_path),
                    path=f_path,
                    rel_path=rel_path,
                    mtime=st.st_mtime,
                    size=st.st_size,
                    ext=os.path.splitext(f_path)[1].lower(),
                )
            )
        
        if root_dir and os.path.isdir(root_dir):
            result_dir = root_dir
        else:
            result_dir = os.path.dirname(source.files[0]) if source.files else ""

        result = ScanResult(dir=result_dir, total=len(items), files=items)
        result.files = ImageSorter.sort(result.files, sort_order)
        return result

    # 场景 B：走传统的目录扫描
    if not root_dir or not os.path.isdir(root_dir):
        raise FileNotFoundError(f"目录不存在: {source.base_dir!r}")

    result = ImageScanner.scan(root_dir, file_types, include_subdirs)
    result.files = ImageSorter.sort(result.files, sort_order)
    return result


def pick_by_index(files: list[ImageItem], index: int) -> Optional[ImageItem]:
    """按 index 取 ImageItem；越界返回 None。"""
    if not files:
        return None
    if index < 0 or index >= len(files):
        return None
    return files[index]