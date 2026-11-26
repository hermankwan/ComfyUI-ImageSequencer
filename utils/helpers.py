"""ComfyUI-ImageSequencer shared pure helper functions.

Responsibility boundaries:
- Pure functions with no side effects
- No dependency on ComfyUI runtime APIs
- No imports from modules/ or nodes/ to avoid reverse coupling
"""

from __future__ import annotations

import os
import re
from typing import Collection

# Split consecutive digits into separate tokens for natural sorting.
_NUM_RE = re.compile(r"(\d+)")


def natural_sort_key(name: str) -> list[int | str]:
    """Return a natural sort key where 'img2.png' sorts before 'img10.png'."""
    if not isinstance(name, str):
        return [""]
    parts = _NUM_RE.split(name)
    return [int(part) if part.isdigit() else part.lower() for part in parts if part != ""]


def normalize_dir(path: str) -> str:
    """Normalize a directory path without resolving symlinks via realpath.

    Steps:
    - Strip leading/trailing whitespace
    - Expand '~'
    - Convert to absolute path
    - Trim trailing separators while preserving root paths
    """
    if not isinstance(path, str):
        return ""
    cleaned = path.strip()
    if not cleaned:
        return ""

    expanded = os.path.expanduser(cleaned)
    absolute = os.path.abspath(expanded)

    if len(absolute) > 1 and absolute.endswith(os.sep):
        trimmed = absolute.rstrip(os.sep)
        return trimmed or os.sep

    return absolute


def is_supported_ext(filename: str, exts: Collection[str]) -> bool:
    """Return True if filename has an extension in exts (case-insensitive)."""
    if not isinstance(filename, str) or not filename:
        return False
    ext = os.path.splitext(filename)[1].lower()
    return ext in exts


def clamp(value: int, lo: int, hi: int) -> int:
    """Clamp an integer value into [lo, hi]."""
    if lo > hi:
        lo, hi = hi, lo
    return max(lo, min(hi, value))