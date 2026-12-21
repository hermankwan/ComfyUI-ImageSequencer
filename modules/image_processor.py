# © 2026 Herman Kwan | Released under the MIT License
# modules/image_processor.py
# Image scanning, sorting, validation, loading, and size/crop policy transformations.
# @layer backend
# @version v1.0.3.20261219.1 | @date 2026-12-19 | Header-only dimensions with EXIF orientation swap

"""
Responsibility boundaries:
- ImageScanner / ImageSorter / ImageValidator / ImageLoader / ImageTransformer
- Depends only on models.py and utils/helpers.py
"""

from __future__ import annotations

import math
import os
from dataclasses import dataclass
from typing import Iterable, Optional, Tuple, Union

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image, ImageOps

from ..utils.helpers import is_supported_ext, natural_sort_key, normalize_dir
from .models import (
    FILE_TYPE_MAP,
    IMAGE_EXTS,
    MASK_FALLBACK_SIZE,
    ImageItem,
    ScanResult,
    SourceInput,
)


def _is_subpath(target_path: str, root_dir: str) -> bool:
    if not target_path or not root_dir:
        return False
    try:
        return os.path.commonpath(
            [os.path.abspath(target_path), os.path.abspath(root_dir)]
        ) == os.path.abspath(root_dir)
    except ValueError:
        return False


def read_image_dimensions(file_path: str) -> Tuple[Optional[int], Optional[int]]:
    """Read size from the image header only; EXIF orientation 5-8 swaps axes."""
    try:
        with Image.open(file_path) as im:
            w, h = im.size
            try:
                orientation = im.getexif().get(274)
            except Exception:
                orientation = None
            if orientation in (5, 6, 7, 8):
                w, h = h, w
            if isinstance(w, int) and isinstance(h, int) and w > 0 and h > 0:
                return int(w), int(h)
    except Exception:
        pass
    return None, None


def _read_dimensions(file_path: str) -> Tuple[Optional[int], Optional[int]]:
    return read_image_dimensions(file_path)


def _compute_resolution_mismatch(items: Iterable[ImageItem]) -> bool:
    dims: set[Tuple[int, int]] = set()
    for item in items:
        if (
            isinstance(item.width, int)
            and isinstance(item.height, int)
            and item.width > 0
            and item.height > 0
        ):
            dims.add((item.width, item.height))
    return len(dims) > 1


class ImageScanner:
    """Scan a directory and produce an unsorted list of ImageItem objects."""

    @staticmethod
    def scan(
        directory: str,
        file_types: str = "all",
        include_subdirs: bool = False,
    ) -> ScanResult:
        normalized_dir = normalize_dir(directory)
        if not normalized_dir or not os.path.isdir(normalized_dir):
            raise FileNotFoundError(
                f"Directory does not exist or is inaccessible: {directory!r}"
            )

        exts = FILE_TYPE_MAP.get(file_types, IMAGE_EXTS)
        items: list[ImageItem] = []

        if include_subdirs:
            for root, _dirs, filenames in os.walk(normalized_dir):
                for filename in filenames:
                    if not is_supported_ext(filename, exts):
                        continue
                    full_path = os.path.join(root, filename)
                    try:
                        stat_info = os.stat(full_path)
                    except OSError:
                        continue
                    w, h = _read_dimensions(full_path)
                    items.append(
                        ImageItem(
                            name=filename,
                            path=full_path,
                            rel_path=os.path.relpath(full_path, normalized_dir),
                            mtime=stat_info.st_mtime,
                            size=stat_info.st_size,
                            ext=os.path.splitext(filename)[1].lower(),
                            width=w,
                            height=h,
                        )
                    )
        else:
            try:
                entries = list(os.scandir(normalized_dir))
            except OSError as exc:
                raise FileNotFoundError(
                    f"Failed to read directory {normalized_dir!r}: {exc}"
                ) from exc

            for entry in entries:
                if not entry.is_file():
                    continue
                if not is_supported_ext(entry.name, exts):
                    continue
                try:
                    stat_info = entry.stat()
                except OSError:
                    continue
                w, h = _read_dimensions(entry.path)
                items.append(
                    ImageItem(
                        name=entry.name,
                        path=entry.path,
                        rel_path=entry.name,
                        mtime=stat_info.st_mtime,
                        size=stat_info.st_size,
                        ext=os.path.splitext(entry.name)[1].lower(),
                        width=w,
                        height=h,
                    )
                )

        return ScanResult(
            dir=normalized_dir,
            total=len(items),
            files=items,
            resolution_mismatch=_compute_resolution_mismatch(items),
        )


class ImageSorter:
    """Sort a collection of ImageItem objects without mutating the input."""

    @staticmethod
    def sort(items: Iterable[ImageItem], order: str = "natural") -> list[ImageItem]:
        sorted_items = list(items)
        if order == "natural":
            sorted_items.sort(key=lambda item: natural_sort_key(item.path))
        elif order == "name":
            sorted_items.sort(key=lambda item: item.name.lower())
        elif order == "type":
            sorted_items.sort(key=lambda item: (item.ext, natural_sort_key(item.name)))
        elif order == "size":
            sorted_items.sort(key=lambda item: (item.size, natural_sort_key(item.name)))
        elif order == "modified_time":
            sorted_items.sort(
                key=lambda item: (item.mtime, natural_sort_key(item.name))
            )
        else:
            sorted_items.sort(key=lambda item: natural_sort_key(item.path))
        return sorted_items


class ImageValidator:
    """Validate image file existence and readability."""

    @staticmethod
    def exists(path: str) -> bool:
        return bool(path) and os.path.isfile(path)

    @staticmethod
    def is_readable_image(path: str) -> bool:
        if not ImageValidator.exists(path):
            return False
        try:
            with Image.open(path) as image:
                image.verify()
            return True
        except Exception:
            return False


class ImageLoader:
    """Load an image file into ComfyUI (IMAGE tensor, MASK tensor) format."""

    @staticmethod
    def load(path: str) -> tuple[torch.Tensor, torch.Tensor]:
        if not ImageValidator.exists(path):
            raise FileNotFoundError(f"Image file not found: {path!r}")

        with Image.open(path) as image:
            oriented = ImageOps.exif_transpose(image)
            rgb_image = oriented.convert("RGB")
            arr = np.asarray(rgb_image, dtype=np.float32) / 255.0
            image_tensor = torch.from_numpy(arr)[None, ...]

            if "A" in oriented.getbands():
                alpha = np.asarray(oriented.getchannel("A"), dtype=np.float32) / 255.0
                mask = 1.0 - torch.from_numpy(alpha)
            else:
                mask = torch.zeros(
                    (MASK_FALLBACK_SIZE, MASK_FALLBACK_SIZE),
                    dtype=torch.float32,
                )

        return image_tensor, mask


@dataclass(frozen=True)
class SizePolicy:
    """Resolution & aspect-ratio policy for Queuer / sequence outputs."""

    uniform_max_side: bool = False
    target_max_side: int = 1024
    proportional_only: bool = True
    allow_upscale: bool = False
    crop_mode: str = "center_crop"
    target_width: Optional[int] = None
    target_height: Optional[int] = None


class ImageTransformer:
    """Pure tensor ([B, H, W, C]) and PIL image scaling/cropping operations."""

    @staticmethod
    def _ensure_bhwc(image: torch.Tensor) -> torch.Tensor:
        if not isinstance(image, torch.Tensor):
            raise TypeError(f"Expected torch.Tensor, got {type(image).__name__}")
        if image.ndim == 3:
            return image.unsqueeze(0)
        if image.ndim != 4:
            raise ValueError(
                f"Expected 3D or 4D image tensor, got shape {tuple(image.shape)}"
            )
        return image

    @staticmethod
    def compute_proportional_size(
        width: int,
        height: int,
        target_max_side: int,
        allow_upscale: bool = False,
    ) -> tuple[int, int]:
        w = max(1, int(width))
        h = max(1, int(height))
        max_dim = max(w, h)
        target = max(1, int(target_max_side))

        if not allow_upscale and max_dim <= target:
            return w, h

        scale = target / float(max_dim)
        new_w = max(1, int(round(w * scale)))
        new_h = max(1, int(round(h * scale)))
        return new_w, new_h

    @staticmethod
    def resize_tensor_bhwc(
        image: torch.Tensor,
        width: int,
        height: int,
        mode: str = "bicubic",
    ) -> torch.Tensor:
        tensor = ImageTransformer._ensure_bhwc(image)
        out_w = max(1, int(width))
        out_h = max(1, int(height))

        _, cur_h, cur_w, _ = tensor.shape
        if cur_w == out_w and cur_h == out_h:
            return tensor

        orig_dtype = tensor.dtype
        nchw = tensor.permute(0, 3, 1, 2).to(dtype=torch.float32)

        interp_mode = (
            mode if mode in ("bilinear", "bicubic", "area", "nearest") else "bicubic"
        )
        kwargs = {}
        if interp_mode in ("bilinear", "bicubic"):
            kwargs["align_corners"] = False

        resized = F.interpolate(nchw, size=(out_h, out_w), mode=interp_mode, **kwargs)
        if interp_mode in ("bilinear", "bicubic"):
            resized = resized.clamp(0.0, 1.0)

        out = resized.permute(0, 2, 3, 1)
        if orig_dtype.is_floating_point:
            return out.to(dtype=orig_dtype)
        return out

    @staticmethod
    def center_crop_tensor_bhwc(
        image: torch.Tensor,
        crop_width: int,
        crop_height: int,
    ) -> torch.Tensor:
        tensor = ImageTransformer._ensure_bhwc(image)
        _, cur_h, cur_w, _ = tensor.shape
        tw = max(1, min(int(crop_width), cur_w))
        th = max(1, min(int(crop_height), cur_h))

        top = max(0, (cur_h - th) // 2)
        left = max(0, (cur_w - tw) // 2)
        return tensor[:, top : top + th, left : left + tw, :].contiguous()

    @staticmethod
    def pad_to_size_tensor_bhwc(
        image: torch.Tensor,
        out_width: int,
        out_height: int,
        pad_value: float = 0.0,
    ) -> torch.Tensor:
        tensor = ImageTransformer._ensure_bhwc(image)
        _, cur_h, cur_w, _ = tensor.shape
        tw = max(cur_w, int(out_width))
        th = max(cur_h, int(out_height))

        if tw == cur_w and th == cur_h:
            return tensor

        pad_left = (tw - cur_w) // 2
        pad_right = tw - cur_w - pad_left
        pad_top = (th - cur_h) // 2
        pad_bottom = th - cur_h - pad_top

        nchw = tensor.permute(0, 3, 1, 2)
        padded = F.pad(
            nchw,
            (pad_left, pad_right, pad_top, pad_bottom),
            mode="constant",
            value=pad_value,
        )
        return padded.permute(0, 2, 3, 1).contiguous()

    @staticmethod
    def apply_size_policy_tensor(
        image: torch.Tensor,
        policy: Optional[SizePolicy] = None,
        *,
        uniform_max_side: Optional[bool] = None,
        target_max_side: Optional[int] = None,
        proportional_only: Optional[bool] = None,
    ) -> torch.Tensor:
        """Apply scaling/cropping policy to a [B, H, W, C] tensor."""
        base = policy or SizePolicy()
        active_uniform = (
            base.uniform_max_side
            if uniform_max_side is None
            else bool(uniform_max_side)
        )
        active_max = (
            base.target_max_side if target_max_side is None else int(target_max_side)
        )
        active_prop = (
            base.proportional_only
            if proportional_only is None
            else bool(proportional_only)
        )

        tensor = ImageTransformer._ensure_bhwc(image)
        if not active_uniform:
            return tensor

        _, cur_h, cur_w, _ = tensor.shape

        if active_prop:
            new_w, new_h = ImageTransformer.compute_proportional_size(
                width=cur_w,
                height=cur_h,
                target_max_side=active_max,
                allow_upscale=base.allow_upscale,
            )
            return ImageTransformer.resize_tensor_bhwc(
                tensor, new_w, new_h, mode="bicubic"
            )

        dst_w = max(1, int(base.target_width or active_max))
        dst_h = max(1, int(base.target_height or active_max))

        if base.crop_mode == "fit_pad":
            scale = min(dst_w / float(max(1, cur_w)), dst_h / float(max(1, cur_h)))
            scaled_w = max(1, int(math.floor(cur_w * scale)))
            scaled_h = max(1, int(math.floor(cur_h * scale)))
            scaled = ImageTransformer.resize_tensor_bhwc(
                tensor, scaled_w, scaled_h, mode="bicubic"
            )
            return ImageTransformer.pad_to_size_tensor_bhwc(
                scaled, dst_w, dst_h, pad_value=0.0
            )

        scale = max(dst_w / float(max(1, cur_w)), dst_h / float(max(1, cur_h)))
        scaled_w = max(dst_w, int(math.ceil(cur_w * scale)))
        scaled_h = max(dst_h, int(math.ceil(cur_h * scale)))
        scaled = ImageTransformer.resize_tensor_bhwc(
            tensor, scaled_w, scaled_h, mode="bicubic"
        )
        return ImageTransformer.center_crop_tensor_bhwc(scaled, dst_w, dst_h)

    @staticmethod
    def apply_size_policy_pil(
        pil_image: Image.Image,
        policy: Optional[SizePolicy] = None,
        *,
        uniform_max_side: Optional[bool] = None,
        target_max_side: Optional[int] = None,
        proportional_only: Optional[bool] = None,
    ) -> Image.Image:
        """Apply the same sizing/cropping policy to a PIL Image."""
        base = policy or SizePolicy()
        active_uniform = (
            base.uniform_max_side
            if uniform_max_side is None
            else bool(uniform_max_side)
        )
        active_max = (
            base.target_max_side if target_max_side is None else int(target_max_side)
        )
        active_prop = (
            base.proportional_only
            if proportional_only is None
            else bool(proportional_only)
        )

        oriented = ImageOps.exif_transpose(pil_image)
        if not active_uniform:
            return oriented

        cur_w, cur_h = oriented.size
        resampling = getattr(Image, "Resampling", Image).LANCZOS

        if active_prop:
            new_w, new_h = ImageTransformer.compute_proportional_size(
                width=cur_w,
                height=cur_h,
                target_max_side=active_max,
                allow_upscale=base.allow_upscale,
            )
            if new_w == cur_w and new_h == cur_h:
                return oriented
            return oriented.resize((new_w, new_h), resample=resampling)

        dst_w = max(1, int(base.target_width or active_max))
        dst_h = max(1, int(base.target_height or active_max))

        if base.crop_mode == "fit_pad":
            scale = min(dst_w / float(max(1, cur_w)), dst_h / float(max(1, cur_h)))
            scaled_w = max(1, int(math.floor(cur_w * scale)))
            scaled_h = max(1, int(math.floor(cur_h * scale)))
            resized = oriented.resize((scaled_w, scaled_h), resample=resampling)
            canvas = Image.new(oriented.mode, (dst_w, dst_h), 0)
            canvas.paste(resized, ((dst_w - scaled_w) // 2, (dst_h - scaled_h) // 2))
            return canvas

        scale = max(dst_w / float(max(1, cur_w)), dst_h / float(max(1, cur_h)))
        scaled_w = max(dst_w, int(math.ceil(cur_w * scale)))
        scaled_h = max(dst_h, int(math.ceil(cur_h * scale)))
        resized = oriented.resize((scaled_w, scaled_h), resample=resampling)
        left = max(0, (scaled_w - dst_w) // 2)
        top = max(0, (scaled_h - dst_h) // 2)
        return resized.crop((left, top, left + dst_w, top + dst_h))


def apply_size_policy(
    target: Union[torch.Tensor, Image.Image],
    policy: Optional[SizePolicy] = None,
    *,
    uniform_max_side: Optional[bool] = None,
    target_max_side: Optional[int] = None,
    proportional_only: Optional[bool] = None,
) -> Union[torch.Tensor, Image.Image]:
    """Unified entry point supporting both torch.Tensor ([B, H, W, C]) and PIL.Image."""
    if isinstance(target, torch.Tensor):
        return ImageTransformer.apply_size_policy_tensor(
            target,
            policy=policy,
            uniform_max_side=uniform_max_side,
            target_max_side=target_max_side,
            proportional_only=proportional_only,
        )
    if isinstance(target, Image.Image):
        return ImageTransformer.apply_size_policy_pil(
            target,
            policy=policy,
            uniform_max_side=uniform_max_side,
            target_max_side=target_max_side,
            proportional_only=proportional_only,
        )
    raise TypeError(f"Unsupported image target type: {type(target).__name__}")


def process_source(
    source: SourceInput,
    file_types: str = "all",
    include_subdirs: bool = False,
    sort_order: str = "natural",
) -> ScanResult:
    """Resolve a SourceInput into a sorted ScanResult."""
    items: list[ImageItem] = []
    root_dir = normalize_dir(source.base_dir)

    if source.files:
        exts = FILE_TYPE_MAP.get(file_types, IMAGE_EXTS)
        for raw_file_path in source.files:
            file_path = os.path.abspath(os.path.expanduser(raw_file_path))
            if not os.path.isfile(file_path):
                continue
            if not is_supported_ext(file_path, exts):
                continue
            try:
                stat_info = os.stat(file_path)
            except OSError:
                continue

            if root_dir and _is_subpath(file_path, root_dir):
                rel_path = os.path.relpath(file_path, root_dir)
            else:
                rel_path = os.path.basename(file_path)

            w, h = _read_dimensions(file_path)
            items.append(
                ImageItem(
                    name=os.path.basename(file_path),
                    path=file_path,
                    rel_path=rel_path,
                    mtime=stat_info.st_mtime,
                    size=stat_info.st_size,
                    ext=os.path.splitext(file_path)[1].lower(),
                    width=w,
                    height=h,
                )
            )

        if root_dir and os.path.isdir(root_dir):
            result_dir = root_dir
        else:
            result_dir = os.path.dirname(items[0].path) if items else ""

        sorted_files = ImageSorter.sort(items, sort_order)
        return ScanResult(
            dir=result_dir,
            total=len(sorted_files),
            files=sorted_files,
            resolution_mismatch=_compute_resolution_mismatch(sorted_files),
        )

    if not root_dir or not os.path.isdir(root_dir):
        raise FileNotFoundError(f"Directory does not exist: {source.base_dir!r}")

    result = ImageScanner.scan(root_dir, file_types, include_subdirs)
    result.files = ImageSorter.sort(result.files, sort_order)
    result.total = len(result.files)
    result.resolution_mismatch = _compute_resolution_mismatch(result.files)
    return result


def pick_by_index(files: list[ImageItem], index: int) -> Optional[ImageItem]:
    """Return the item at index, or None if out of bounds."""
    if not files or index < 0 or index >= len(files):
        return None
    return files[index]