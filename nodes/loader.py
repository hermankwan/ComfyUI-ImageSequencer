"""ImageSeqLoader — single-sequence directory/file loader and metadata provider node."""

from __future__ import annotations

import hashlib
import json
import os
from typing import Any

import torch

from ..modules.image_processor import ImageLoader, ImageScanner, ImageSorter
from ..modules.models import FILE_TYPE_MAP, SORT_ORDERS
from ..utils.helpers import normalize_dir

OUTPUT_METHODS = ("sequence", "image")


def _empty_image() -> torch.Tensor:
    return torch.zeros((1, 64, 64, 3), dtype=torch.float32)


def _ensure_batch_tensor(tensor: torch.Tensor) -> torch.Tensor:
    if tensor.ndim == 3:
        return tensor.unsqueeze(0)
    return tensor


def _has_resolution_mismatch(items: list[dict[str, Any]]) -> bool:
    dims: set[tuple[int, int]] = set()
    for entry in items:
        w = entry.get("width")
        h = entry.get("height")
        if isinstance(w, int) and isinstance(h, int) and w > 0 and h > 0:
            dims.add((w, h))
    return len(dims) > 1


def build_sequence_items(
    normalized_dir: str,
    sorted_files: list[Any],
    source_type: str = "local_path",
) -> list[dict[str, Any]]:
    """Build structured per-item metadata records for a single sequence."""
    items: list[dict[str, Any]] = []
    for idx, file_item in enumerate(sorted_files):
        raw_path = getattr(file_item, "path", str(file_item))
        abs_path = os.path.abspath(os.path.expanduser(str(raw_path)))
        norm_path = abs_path.replace("\\", "/")
        filename = os.path.basename(abs_path)
        source_dir = os.path.dirname(abs_path).replace("\\", "/")

        size_bytes: int | None
        raw_size = getattr(file_item, "size", None)
        if isinstance(raw_size, int) and raw_size >= 0:
            size_bytes = raw_size
        else:
            try:
                size_bytes = (
                    os.path.getsize(abs_path) if os.path.isfile(abs_path) else None
                )
            except OSError:
                size_bytes = None

        width = getattr(file_item, "width", None)
        height = getattr(file_item, "height", None)

        items.append(
            {
                "index": idx,
                "path": norm_path,
                "source_dir": source_dir or normalized_dir.replace("\\", "/"),
                "filename": filename,
                "source_type": source_type,
                "size_bytes": size_bytes,
                "width": width if isinstance(width, int) and width > 0 else None,
                "height": height if isinstance(height, int) and height > 0 else None,
            }
        )
    return items


def browse_server_directory(
    target_dir: str = "",
    include_subfolders: bool = False,
    file_types: str = "all",
    sort_order: str = "natural",
) -> dict[str, Any]:
    """List subdirectories and matching sequence images on the server side."""
    clean_dir = normalize_dir(target_dir)
    if not clean_dir:
        clean_dir = os.getcwd()

    abs_dir = os.path.abspath(os.path.expanduser(clean_dir))
    if not os.path.exists(abs_dir) or not os.path.isdir(abs_dir):
        return {
            "ok": False,
            "error": f"Directory not found: {abs_dir}",
            "dir": abs_dir.replace("\\", "/"),
            "parent": os.path.dirname(abs_dir).replace("\\", "/"),
            "dirs": [],
            "files": [],
            "items": [],
            "total": 0,
            "resolution_mismatch": False,
        }

    subdirs: list[dict[str, str]] = []
    try:
        with os.scandir(abs_dir) as entries:
            for entry in entries:
                try:
                    if entry.is_dir(follow_symlinks=True):
                        subdirs.append(
                            {
                                "name": entry.name,
                                "path": os.path.abspath(entry.path).replace("\\", "/"),
                            }
                        )
                except OSError:
                    continue
    except OSError as exc:
        return {
            "ok": False,
            "error": f"Cannot read directory: {exc}",
            "dir": abs_dir.replace("\\", "/"),
            "parent": os.path.dirname(abs_dir).replace("\\", "/"),
            "dirs": [],
            "files": [],
            "items": [],
            "total": 0,
            "resolution_mismatch": False,
        }

    subdirs.sort(key=lambda d: d["name"].lower())

    scan_res = ImageScanner.scan(abs_dir, file_types, include_subfolders)
    sorted_files = ImageSorter.sort(scan_res.files, sort_order)
    items = build_sequence_items(abs_dir, sorted_files, source_type="server_browse")
    file_paths = [entry["path"] for entry in items]
    mismatch = bool(scan_res.resolution_mismatch) or _has_resolution_mismatch(items)

    parent_dir = os.path.dirname(abs_dir)
    return {
        "ok": True,
        "dir": abs_dir.replace("\\", "/"),
        "parent": parent_dir.replace("\\", "/")
        if parent_dir and parent_dir != abs_dir
        else "",
        "dirs": subdirs,
        "files": file_paths,
        "items": items,
        "total": len(items),
        "resolution_mismatch": mismatch,
    }


def _load_raw_image_batch(items: list[dict[str, Any]]) -> torch.Tensor:
    """Load original images sequentially without resizing/cropping; reject if dimensions mismatch."""
    if not items:
        return _empty_image()

    if _has_resolution_mismatch(items):
        raise ValueError(
            "Resolution mismatch detected. Use SEQUENCE instead or resize before loading."
        )

    frames: list[torch.Tensor] = []
    expected_shape: tuple[int, int, int] | None = None

    for entry in items:
        target_path = str(entry.get("path") or "")
        if not target_path or not os.path.isfile(target_path):
            raise FileNotFoundError(f"Sequence image not found: {target_path}")

        img, _ = ImageLoader.load(target_path)
        batched = _ensure_batch_tensor(img)
        if batched.ndim != 4 or batched.numel() == 0:
            raise ValueError(f"Invalid image tensor loaded from: {target_path}")

        for b_idx in range(int(batched.shape[0])):
            frame = batched[b_idx : b_idx + 1]
            shape_hwc = (int(frame.shape[1]), int(frame.shape[2]), int(frame.shape[3]))
            if expected_shape is None:
                expected_shape = shape_hwc
            elif shape_hwc != expected_shape:
                raise ValueError(
                    "Resolution mismatch detected. Use SEQUENCE instead or resize before loading."
                )
            frames.append(frame)

    if not frames:
        return _empty_image()
    return torch.cat(frames, dim=0)


class ImageSeqLoader:
    """Scan a directory/sequence and emit batch IMAGE, sequence JSON, count, and directory."""

    CATEGORY = "image/sequencer"
    FUNCTION = "scan"
    RETURN_TYPES = ("IMAGE", "STRING", "INT", "STRING")
    RETURN_NAMES = ("IMAGE", "SEQUENCE", "TOTAL", "DIRECTORY")

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "directory": ("STRING", {"default": ""}),
                "include_subfolders": ("BOOLEAN", {"default": False}),
                "file_types": (list(FILE_TYPE_MAP.keys()), {"default": "all"}),
                "sort_order": (list(SORT_ORDERS), {"default": "natural"}),
                "output_method": (list(OUTPUT_METHODS), {"default": "sequence"}),
            }
        }

    @classmethod
    def IS_CHANGED(
        cls,
        directory: str,
        include_subfolders: bool,
        file_types: str,
        sort_order: str,
        output_method: str = "sequence",
    ) -> str:
        norm_dir = normalize_dir(directory)
        method = output_method if output_method in OUTPUT_METHODS else "sequence"
        sig_parts = [
            norm_dir,
            str(bool(include_subfolders)),
            str(file_types),
            str(sort_order),
            method,
        ]
        if norm_dir and os.path.isdir(norm_dir):
            try:
                st = os.stat(norm_dir)
                sig_parts.extend([str(st.st_mtime_ns), str(len(os.listdir(norm_dir)))])
                scan_res = ImageScanner.scan(
                    norm_dir, file_types, bool(include_subfolders)
                )
                sorted_files = ImageSorter.sort(scan_res.files, sort_order)
                for f_item in sorted_files:
                    f_path = getattr(f_item, "path", str(f_item))
                    try:
                        fst = os.stat(f_path)
                        sig_parts.append(
                            f"{os.path.basename(f_path)}:{fst.st_size}:{fst.st_mtime_ns}"
                        )
                    except OSError:
                        sig_parts.append(str(f_path))
            except OSError:
                sig_parts.append("stat_err")
        return hashlib.sha256("|".join(sig_parts).encode("utf-8")).hexdigest()

    def scan(
        self,
        directory: str,
        include_subfolders: bool = False,
        file_types: str = "all",
        sort_order: str = "natural",
        output_method: str = "sequence",
    ) -> dict[str, Any]:
        method = output_method if output_method in OUTPUT_METHODS else "sequence"
        normalized_dir = normalize_dir(directory)
        if not normalized_dir or not os.path.isdir(normalized_dir):
            empty_json = json.dumps([])
            empty_img = _empty_image()
            return {
                "ui": {
                    "sequence": [empty_json],
                    "total": [0],
                    "directory": [""],
                    "output_method": [method],
                    "resolution_mismatch": [False],
                },
                "result": (empty_img, empty_json, 0, ""),
            }

        result = ImageScanner.scan(normalized_dir, file_types, include_subfolders)
        sorted_files = ImageSorter.sort(result.files, sort_order)
        items = build_sequence_items(
            normalized_dir, sorted_files, source_type="local_path"
        )
        sequence_json = json.dumps(items, ensure_ascii=False)
        norm_dir_str = normalized_dir.replace("\\", "/")
        mismatch = bool(result.resolution_mismatch) or _has_resolution_mismatch(items)

        image_tensor = (
            _load_raw_image_batch(items) if method == "image" else _empty_image()
        )

        return {
            "ui": {
                "sequence": [sequence_json],
                "total": [len(items)],
                "directory": [norm_dir_str],
                "output_method": [method],
                "resolution_mismatch": [mismatch],
            },
            "result": (image_tensor, sequence_json, len(items), norm_dir_str),
        }


NODE_CLASS_MAPPINGS = {"ImageSeqLoader": ImageSeqLoader}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqLoader": "ImageSeq Loader"}
