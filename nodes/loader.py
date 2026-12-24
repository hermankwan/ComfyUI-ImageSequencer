# © 2026 Herman Kwan | Released under the MIT License
# nodes/loader.py
# Directory/sequence scanner, server browser helper, and batch image/sequence provider node for ImageSequencer.
# @layer backend
# @version v1.0.5.20261222.3 | @date 2026-12-22 | output_method parameter first

from __future__ import annotations

import hashlib
import json
import os
import unicodedata
from typing import Any

import torch

from ..modules.image_processor import ImageLoader, ImageScanner, ImageSorter
from ..modules.models import FILE_TYPE_MAP, SORT_ORDERS
from ..modules.path_registry import register_sources
from ..utils.helpers import normalize_dir

OUTPUT_METHODS = ("sequence", "image")
RESOLUTION_MISMATCH_TEXT = (
    "Resolution mismatch detected. Use SEQUENCE instead or resize before loading."
)

# --- Path & Sequence Helpers ---


def _empty_image() -> torch.Tensor:
    return torch.zeros((1, 64, 64, 3), dtype=torch.float32)


def _ensure_batch_tensor(tensor: torch.Tensor) -> torch.Tensor:
    if tensor.ndim == 3:
        return tensor.unsqueeze(0)
    return tensor


def _normalize_str_path(raw: str) -> str:
    s = str(raw or "").strip()
    if len(s) >= 2 and (
        (s.startswith('"') and s.endswith('"')) or (s.startswith("'") and s.endswith("'"))
    ):
        s = s[1:-1].strip()
    return unicodedata.normalize("NFC", s)


def _is_hidden_or_macos_meta(name_or_path: str) -> bool:
    clean = _normalize_str_path(name_or_path).replace("\\", "/")
    if not clean:
        return False
    parts = [p for p in clean.split("/") if p and p not in (".", "..")]
    return any(
        part == ".DS_Store" or part.startswith("._") or part == "__MACOSX"
        for part in parts
    )


def _has_resolution_mismatch(items: list[dict[str, Any]]) -> bool:
    dims: set[tuple[int, int]] = set()
    for entry in items:
        w = entry.get("width")
        h = entry.get("height")
        if isinstance(w, int) and isinstance(h, int) and w > 0 and h > 0:
            dims.add((w, h))
            if len(dims) > 1:
                return True
    return False


def _build_sequence_signature(items: list[dict[str, Any]]) -> str:
    """Hash ordered relative paths plus sizes so a moved directory keeps its signature."""
    lines = []
    for entry in items:
        rel = str(entry.get("rel") or entry.get("filename") or "").replace("\\", "/")
        size = entry.get("size_bytes")
        lines.append(f"{rel}:{size if isinstance(size, int) else ''}")
    return hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest() if lines else ""


def _consumed_output_slots(prompt: Any, unique_id: Any) -> set[int]:
    """Collect this node's output slots consumed by links in the hidden PROMPT graph."""
    consumed: set[int] = set()
    if not isinstance(prompt, dict) or unique_id is None:
        return consumed
    own_id = str(unique_id)
    for node in prompt.values():
        inputs = node.get("inputs") if isinstance(node, dict) else None
        if not isinstance(inputs, dict):
            continue
        for value in inputs.values():
            if (
                isinstance(value, (list, tuple))
                and len(value) == 2
                and str(value[0]) == own_id
                and isinstance(value[1], int)
            ):
                consumed.add(value[1])
    return consumed


# Output slots: SEQUENCE 0, IMAGE 1, TOTAL 2, DIRECTORY 3.
_SEQUENCE_OUTPUT = 0
_IMAGE_OUTPUT = 1


def _validate_output_method(method: str, prompt: Any, unique_id: Any) -> None:
    """Reject wiring that consumes the placeholder output for the selected method."""
    consumed = _consumed_output_slots(prompt, unique_id)
    if method == "sequence" and _IMAGE_OUTPUT in consumed:
        raise ValueError(
            "ImageSeq Loader output_method is 'sequence' but its IMAGE output is connected; "
            "IMAGE is only a placeholder in sequence mode. Connect SEQUENCE to the Queuer, "
            "or switch output_method to 'image'."
        )
    if method == "image" and _SEQUENCE_OUTPUT in consumed:
        raise ValueError(
            "ImageSeq Loader output_method is 'image' but its SEQUENCE output is connected; "
            "SEQUENCE is not produced in image mode. Connect IMAGE, "
            "or switch output_method to 'sequence'."
        )


def build_sequence_items(
    normalized_dir: str,
    sorted_files: list[Any],
    source_type: str = "local_path",
) -> list[dict[str, Any]]:
    """Build structured per-item metadata records for a single sequence."""
    items: list[dict[str, Any]] = []
    for file_item in sorted_files:
        raw_path = getattr(file_item, "path", str(file_item))
        if _is_hidden_or_macos_meta(raw_path):
            continue
        abs_path = os.path.abspath(os.path.expanduser(_normalize_str_path(str(raw_path))))
        norm_path = unicodedata.normalize("NFC", abs_path.replace("\\", "/"))
        filename = os.path.basename(abs_path)
        source_dir = unicodedata.normalize(
            "NFC", os.path.dirname(abs_path).replace("\\", "/")
        )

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

        try:
            rel_path = os.path.relpath(abs_path, normalized_dir) if normalized_dir else filename
        except ValueError:
            rel_path = filename
        items.append(
            {
                "index": len(items),
                "path": norm_path,
                "rel": unicodedata.normalize("NFC", rel_path.replace("\\", "/")),
                "source_dir": source_dir
                or unicodedata.normalize("NFC", normalized_dir.replace("\\", "/")),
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
    clean_dir = normalize_dir(_normalize_str_path(target_dir))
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
            "sequence_signature": "",
            "resolution_mismatch": False,
        }

    subdirs: list[dict[str, str]] = []
    try:
        with os.scandir(abs_dir) as entries:
            for entry in entries:
                if _is_hidden_or_macos_meta(entry.name):
                    continue
                try:
                    if entry.is_dir(follow_symlinks=True):
                        subdirs.append(
                            {
                                "name": unicodedata.normalize("NFC", entry.name),
                                "path": unicodedata.normalize(
                                    "NFC", os.path.abspath(entry.path).replace("\\", "/")
                                ),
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
            "sequence_signature": "",
            "resolution_mismatch": False,
        }

    subdirs.sort(key=lambda d: d["name"].lower())

    scan_res = ImageScanner.scan(abs_dir, file_types, include_subfolders)
    sorted_files = ImageSorter.sort(scan_res.files, sort_order)
    items = build_sequence_items(abs_dir, sorted_files, source_type="server_browse")
    file_paths = [entry["path"] for entry in items]
    mismatch = bool(scan_res.resolution_mismatch) or _has_resolution_mismatch(items)

    register_sources(files=file_paths, dirs=[abs_dir])
    parent_dir = os.path.dirname(abs_dir)
    return {
        "ok": True,
        "dir": unicodedata.normalize("NFC", abs_dir.replace("\\", "/")),
        "parent": unicodedata.normalize("NFC", parent_dir.replace("\\", "/"))
        if parent_dir and parent_dir != abs_dir
        else "",
        "dirs": subdirs,
        "files": file_paths,
        "items": items,
        "total": len(items),
        "sequence_signature": _build_sequence_signature(items),
        "resolution_mismatch": mismatch,
    }


def _load_raw_image_batch(items: list[dict[str, Any]]) -> torch.Tensor:
    """Load original images sequentially without resizing/cropping; reject if dimensions mismatch."""
    if not items:
        return _empty_image()

    if _has_resolution_mismatch(items):
        raise ValueError(RESOLUTION_MISMATCH_TEXT)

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
                raise ValueError(RESOLUTION_MISMATCH_TEXT)
            frames.append(frame)

    if not frames:
        return _empty_image()
    return torch.cat(frames, dim=0)

# --- Node Definition ---


class ImageSeqLoader:
    """Scan a directory/sequence and emit sequence JSON, batch IMAGE, count, and directory."""

    CATEGORY = "image/sequencer"
    FUNCTION = "scan"
    RETURN_TYPES = ("STRING", "IMAGE", "INT", "STRING")
    RETURN_NAMES = ("SEQUENCE", "IMAGE", "TOTAL", "DIRECTORY")

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "output_method": (list(OUTPUT_METHODS), {"default": "sequence"}),
                "directory": ("STRING", {"default": ""}),
                "include_subfolders": ("BOOLEAN", {"default": False}),
                "file_types": (list(FILE_TYPE_MAP.keys()), {"default": "all"}),
                "sort_order": (list(SORT_ORDERS), {"default": "natural"}),
            },
            "hidden": {"prompt": "PROMPT", "unique_id": "UNIQUE_ID"},
        }

    @classmethod
    def IS_CHANGED(
        cls,
        directory: str,
        include_subfolders: bool,
        file_types: str,
        sort_order: str,
        output_method: str = "sequence",
        prompt: Any = None,
        unique_id: Any = None,
    ) -> str:
        norm_dir = normalize_dir(_normalize_str_path(directory))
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
                    if _is_hidden_or_macos_meta(f_path):
                        continue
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
        prompt: Any = None,
        unique_id: Any = None,
    ) -> dict[str, Any]:
        method = output_method if output_method in OUTPUT_METHODS else "sequence"
        _validate_output_method(method, prompt, unique_id)
        normalized_dir = normalize_dir(_normalize_str_path(directory))
        norm_dir_str = (
            unicodedata.normalize("NFC", normalized_dir.replace("\\", "/"))
            if normalized_dir
            else ""
        )

        if not normalized_dir or not os.path.isdir(normalized_dir):
            empty_json = json.dumps([])
            empty_img = _empty_image()
            return {
                "ui": {
                    "sequence": [empty_json],
                    "total": [0],
                    "directory": [norm_dir_str],
                    "include_subfolders": [bool(include_subfolders)],
                    "output_method": [method],
                    "sequence_signature": [""],
                    "resolution_mismatch": [False],
                },
                "result": (empty_json, empty_img, 0, norm_dir_str),
            }

        result = ImageScanner.scan(normalized_dir, file_types, include_subfolders)
        sorted_files = ImageSorter.sort(result.files, sort_order)
        items = build_sequence_items(
            normalized_dir, sorted_files, source_type="local_path"
        )
        register_sources(
            files=[entry["path"] for entry in items], dirs=[normalized_dir]
        )
        sequence_json = json.dumps(items, ensure_ascii=False)
        seq_sig = _build_sequence_signature(items)
        mismatch = bool(result.resolution_mismatch) or _has_resolution_mismatch(items)

        image_tensor = (
            _load_raw_image_batch(items) if method == "image" else _empty_image()
        )

        return {
            "ui": {
                "sequence": [sequence_json],
                "total": [len(items)],
                "directory": [norm_dir_str],
                "include_subfolders": [bool(include_subfolders)],
                "output_method": [method],
                "sequence_signature": [seq_sig],
                "resolution_mismatch": [mismatch],
            },
            "result": (sequence_json, image_tensor, len(items), norm_dir_str),
        }


NODE_CLASS_MAPPINGS = {"ImageSeqLoader": ImageSeqLoader}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqLoader": "ImageSeq Loader"}