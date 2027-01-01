# © 2027 Herman Kwan | Released under the MIT License
# modules/models.py
# Data models, constants, and serialization schemas for ComfyUI-ImageSequencer.
# @layer backend
# @version v1.1.0.20261227.1 | @date 2026-12-27 | Add @layer for v1.1.0 release

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional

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

FILE_TYPE_MAP: dict[str, tuple[str, ...]] = {
    "all": IMAGE_EXTS,
    "png": (".png",),
    "jpg": (".jpg", ".jpeg"),
    "webp": (".webp",),
    "bmp": (".bmp",),
    "gif": (".gif",),
    "tiff": (".tif", ".tiff"),
}

SORT_ORDERS: tuple[str, ...] = (
    "natural",
    "name",
    "type",
    "size",
    "modified_time",
)

THUMB_MIN: int = 32
THUMB_MAX: int = 512
THUMB_DEFAULT: int = 128
MASK_FALLBACK_SIZE: int = 64


@dataclass(frozen=True)
class ImageItem:
    """Metadata for a single image file."""

    name: str
    path: str
    rel_path: str
    mtime: float
    size: int
    ext: str
    width: Optional[int] = None
    height: Optional[int] = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "path": self.path.replace("\\", "/"),
            "rel_path": self.rel_path.replace("\\", "/"),
            "mtime": self.mtime,
            "size": self.size,
            "width": self.width,
            "height": self.height,
        }


@dataclass
class ScanResult:
    """Result of scanning a directory or explicit file list."""

    dir: str
    total: int
    files: list[ImageItem] = field(default_factory=list)
    resolution_mismatch: bool = False

    def to_dict(self) -> dict[str, Any]:
        serialized_files = [item.to_dict() for item in self.files]
        return {
            "ok": True,
            "dir": self.dir,
            "total": self.total,
            "files": serialized_files,
            "items": serialized_files,
            "resolution_mismatch": bool(self.resolution_mismatch),
        }


@dataclass
class BrowseItem:
    """Entry item displayed in the directory browser."""

    name: str
    is_dir: bool
    mtime: float
    size: int

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "is_dir": self.is_dir,
            "mtime": self.mtime,
            "size": self.size,
        }


@dataclass
class SourceInput:
    """Unified input model for directory scans or explicit file lists."""

    base_dir: str = ""
    files: list[str] = field(default_factory=list)

    @classmethod
    def from_dict(cls, data: Optional[dict[str, Any]]) -> "SourceInput":
        if not isinstance(data, dict):
            return cls()

        raw_dir = data.get("base_dir", "")
        base_dir = raw_dir if isinstance(raw_dir, str) else ""

        raw_files = data.get("files", [])
        files = (
            [f for f in raw_files if isinstance(f, str) and f]
            if isinstance(raw_files, list)
            else []
        )

        return cls(base_dir=base_dir, files=files)