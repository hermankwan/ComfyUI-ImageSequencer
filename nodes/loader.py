"""ImageSeqLoader — single-sequence directory/file loader and metadata provider node."""

from __future__ import annotations

import hashlib
import json
import os
from typing import Any

from ..modules.image_processor import ImageScanner, ImageSorter
from ..modules.models import FILE_TYPE_MAP, SORT_ORDERS
from ..utils.helpers import normalize_dir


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

        size_bytes: int | None = None
        try:
            if os.path.isfile(abs_path):
                size_bytes = os.path.getsize(abs_path)
        except OSError:
            size_bytes = None

        items.append(
            {
                "index": idx,
                "path": norm_path,
                "source_dir": source_dir or normalized_dir.replace("\\", "/"),
                "filename": filename,
                "source_type": source_type,
                "size_bytes": size_bytes,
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
        }

    subdirs.sort(key=lambda d: d["name"].lower())

    scan_res = ImageScanner.scan(abs_dir, file_types, include_subfolders)
    sorted_files = ImageSorter.sort(scan_res.files, sort_order)
    items = build_sequence_items(abs_dir, sorted_files, source_type="server_browse")
    file_paths = [entry["path"] for entry in items]

    parent_dir = os.path.dirname(abs_dir)
    return {
        "ok": True,
        "dir": abs_dir.replace("\\", "/"),
        "parent": parent_dir.replace("\\", "/") if parent_dir and parent_dir != abs_dir else "",
        "dirs": subdirs,
        "files": file_paths,
        "items": items,
        "total": len(items),
    }


class ImageSeqLoader:
    """Scan a directory/sequence and emit sequence JSON, image count, and directory path."""

    CATEGORY = "image/sequencer"
    FUNCTION = "scan"
    RETURN_TYPES = ("STRING", "INT", "STRING")
    RETURN_NAMES = ("SEQUENCE", "TOTAL", "DIRECTORY")

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "directory": ("STRING", {"default": ""}),
                "include_subfolders": ("BOOLEAN", {"default": False}),
                "file_types": (list(FILE_TYPE_MAP.keys()), {"default": "all"}),
                "sort_order": (list(SORT_ORDERS), {"default": "natural"}),
            }
        }

    @classmethod
    def IS_CHANGED(
        cls,
        directory: str,
        include_subfolders: bool,
        file_types: str,
        sort_order: str,
    ) -> str:
        norm_dir = normalize_dir(directory)
        sig_parts = [norm_dir, str(bool(include_subfolders)), str(file_types), str(sort_order)]
        if norm_dir and os.path.isdir(norm_dir):
            try:
                st = os.stat(norm_dir)
                sig_parts.extend([str(st.st_mtime_ns), str(len(os.listdir(norm_dir)))])
            except OSError:
                sig_parts.append("stat_err")
        digest = hashlib.sha256("|".join(sig_parts).encode("utf-8")).hexdigest()
        return digest

    def scan(
        self,
        directory: str,
        include_subfolders: bool = False,
        file_types: str = "all",
        sort_order: str = "natural",
    ) -> dict[str, Any]:
        normalized_dir = normalize_dir(directory)
        if not normalized_dir or not os.path.isdir(normalized_dir):
            empty_json = json.dumps([])
            return {
                "ui": {
                    "sequence": [empty_json],
                    "total": [0],
                    "directory": [""],
                },
                "result": (empty_json, 0, ""),
            }

        result = ImageScanner.scan(normalized_dir, file_types, include_subfolders)
        sorted_files = ImageSorter.sort(result.files, sort_order)
        items = build_sequence_items(normalized_dir, sorted_files, source_type="local_path")
        sequence_json = json.dumps(items, ensure_ascii=False)
        norm_dir_str = normalized_dir.replace("\\", "/")

        return {
            "ui": {
                "sequence": [sequence_json],
                "total": [len(items)],
                "directory": [norm_dir_str],
            },
            "result": (sequence_json, len(items), norm_dir_str),
        }


NODE_CLASS_MAPPINGS = {"ImageSeqLoader": ImageSeqLoader}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqLoader": "ImageSeq Loader"}