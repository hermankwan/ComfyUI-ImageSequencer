"""
ComfyUI-ImageSequencer — 数据模型与常量
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional


# ────────────────────────────────────────────────────────────────
# 常量
# ────────────────────────────────────────────────────────────────

IMAGE_EXTS: tuple[str, ...] = (
    ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff",
)

FILE_TYPE_MAP: dict[str, tuple[str, ...]] = {
    "all": IMAGE_EXTS,
    "png": (".png",),
    "jpg": (".jpg", ".jpeg"),
    "webp": (".webp",),
    "bmp": (".bmp",),
    "gif": (".gif",),
    "tiff": (".tif", ".tiff"),
}

SORT_ORDERS: tuple[str, ...] = ("natural", "name", "mtime", "size")

THUMB_MIN: int = 32
THUMB_MAX: int = 512
THUMB_DEFAULT: int = 128
MASK_FALLBACK_SIZE: int = 64


# ────────────────────────────────────────────────────────────────
# 数据模型
# ────────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class ImageItem:
    """单个图片文件的元信息。"""
    name: str               # 文件名（含扩展名，不含路径）
    path: str               # 绝对路径
    rel_path: str           # 相对于扫描根目录的相对路径
    mtime: float            # 修改时间
    size: int               # 字节数
    ext: str                # 小写扩展名（含点）

    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "rel_path": self.rel_path.replace("\\", "/"),
            "mtime": self.mtime,
            "size": self.size,
        }


@dataclass
class ScanResult:
    """扫描结果。"""
    dir: str
    total: int
    files: list[ImageItem] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "ok": True,
            "dir": self.dir,
            "total": self.total,
            "files": [f.to_dict() for f in self.files],
        }


@dataclass
class BrowseItem:
    """目录选择器中的一项。"""
    name: str
    is_dir: bool
    mtime: float
    size: int

    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "is_dir": self.is_dir,
            "mtime": self.mtime,
            "size": self.size,
        }


# ────────────────────────────────────────────────────────────────
# V2 新增：前端传入的显式文件列表模型
# ────────────────────────────────────────────────────────────────

@dataclass
class SourceInput:
    """
    统一的数据输入模型。
    当用户通过“选目录”触发时，base_dir 有值，files 为空。
    当用户通过“多选/拖拽”触发时，base_dir 为空（或作为根），files 里存满绝对路径。
    """
    base_dir: str = ""
    files: list[str] = field(default_factory=list)

    @classmethod
    def from_dict(cls, data: dict) -> "SourceInput":
        if not data:
            return cls()
        return cls(
            base_dir=data.get("base_dir", ""),
            files=data.get("files", []),
        )