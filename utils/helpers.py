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

_NUM_RE = re.compile(r"(\d+)")


def natural_sort_key(name: str) -> list[int | str]:
    """Return a natural sort key where 'img2.png' sorts before 'img10.png'."""
    if not isinstance(name, str):
        return [""]
    parts = _NUM_RE.split(name)
    return [
        int(part) if part.isdigit() else part.lower() for part in parts if part != ""
    ]


def normalize_dir(path: str) -> str:
    """Normalize a directory path without resolving symlinks via realpath."""
    if not isinstance(path, str):
        return ""
    cleaned = path.strip()
    if not cleaned:
        return ""

    expanded = os.path.expanduser(cleaned)
    absolute = os.path.abspath(expanded)

    drive, tail = os.path.splitdrive(absolute)
    if tail in ("", os.sep, "/"):
        return f"{drive}{os.sep}" if drive else os.sep

    trimmed = absolute.rstrip(f"{os.sep}/")
    return trimmed or (f"{drive}{os.sep}" if drive else os.sep)


def is_supported_ext(filename: str, exts: Collection[str]) -> bool:
    """Return True if filename has an extension in exts (case-insensitive)."""
    if not isinstance(filename, str) or not filename:
        return False
    ext = os.path.splitext(filename)[1].lower()
    normalized_exts = {e.lower() for e in exts if isinstance(e, str) and e}
    return ext in normalized_exts


def clamp(value: int, lo: int, hi: int) -> int:
    """Clamp an integer value into [lo, hi]."""
    if lo > hi:
        lo, hi = hi, lo
    return max(lo, min(hi, value))
