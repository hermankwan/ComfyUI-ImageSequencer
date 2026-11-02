"""
ComfyUI-ImageSequencer — 公共工具

职责边界：
- 纯函数，无副作用
- 不依赖 ComfyUI 内部 API
- 不 import modules/ 下任何东西（避免反向依赖）
"""

from __future__ import annotations

import os
import re


# 把连续数字切成独立 token，用于自然排序
_NUM_RE = re.compile(r"(\d+)")


def natural_sort_key(name: str) -> list:
    """
    自然排序 key：'img2.png' < 'img10.png'。
    返回混合 list（str 与 int 交替），可安全比较。
    """
    parts = _NUM_RE.split(name)
    return [int(p) if p.isdigit() else p.lower() for p in parts]


def normalize_dir(path: str) -> str:
    """
    规范化目录路径：
    - 去首尾空白
    - 展开 ~
    - 转绝对路径
    - 去尾部分隔符（保留根 '/'）
    - 不做 realpath（避免符号链接导致的意外）
    """
    if not path:
        return ""
    p = os.path.expanduser(path.strip())
    p = os.path.abspath(p)
    if len(p) > 1 and p.endswith(os.sep):
        p = p.rstrip(os.sep) or os.sep
    return p


def is_supported_ext(filename: str, exts: tuple[str, ...]) -> bool:
    """判断文件名是否在给定的扩展名集合内（大小写不敏感）。"""
    return os.path.splitext(filename)[1].lower() in exts


def clamp(value: int, lo: int, hi: int) -> int:
    """整数钳制。"""
    return max(lo, min(hi, value))