"""
ComfyUI-ImageSequencer — 数据模型与常量

职责边界：
- 只定义数据结构与常量，不包含任何业务逻辑
- 不依赖 ComfyUI 内部 API
- 被 image_processor / routes / nodes 共同引用，保证字段名一致
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional


# ────────────────────────────────────────────────────────────────
# 常量
# ────────────────────────────────────────────────────────────────

# 支持的图片扩展名（小写，带点）
IMAGE_EXTS: tuple[str, ...] = (
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".bmp",
    ".gif",
    ".tif",
    ".tiff",
)

# file_types widget 的可选值 → 实际扩展名映射
FILE_TYPE_MAP: dict[str, tuple[str, ...]] = {
    "all": IMAGE_EXTS,
    "png": (".png",),
    "jpg": (".jpg", ".jpeg"),
    "webp": (".webp",),
    "bmp": (".bmp",),
    "gif": (".gif",),
    "tiff": (".tif", ".tiff"),
}

# sort_order widget 的可选值
SORT_ORDERS: tuple[str, ...] = ("natural", "name", "mtime", "size")

# 缩略图尺寸约束
THUMB_MIN: int = 32
THUMB_MAX: int = 512
THUMB_DEFAULT: int = 128

# MASK 默认尺寸（无 alpha 通道时）
MASK_FALLBACK_SIZE: int = 64


# ────────────────────────────────────────────────────────────────
# 数据模型
# ────────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class ImageItem:
    """单个图片文件的元信息。被扫描器产出，被排序器消费，被路由序列化。"""

    name: str               # 文件名（含扩展名，不含路径）
    path: str               # 绝对路径
    rel_path: str           # 相对于扫描根目录的相对路径（用于前端缩略图拼接）
    mtime: float            # 修改时间（Unix 时间戳）
    size: int               # 字节数
    ext: str                # 小写扩展名（含点），如 ".png"

    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "rel_path": self.rel_path.replace("\\", "/"), # 强制转正斜杠，方便前端拼接
            "mtime": self.mtime,
            "size": self.size,
        }


@dataclass
class ScanResult:
    """扫描结果。total 与 files 长度始终一致，冗余保留 total 方便节点直接返回。"""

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