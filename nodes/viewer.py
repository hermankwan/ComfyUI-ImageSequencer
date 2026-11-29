"""ImageSeqViewer — A/B image preview & comparison node passing through image_a."""

from __future__ import annotations

import hashlib
import os
from typing import Any

import numpy as np
import torch
from PIL import Image

try:
    import folder_paths  # type: ignore
except Exception:  # pragma: no cover
    folder_paths = None

PREVIEW_MAX_SIDE = 1024


def _extract_2d_or_3d_frame(tensor: torch.Tensor) -> torch.Tensor:
    if tensor.ndim == 4:
        return tensor[0]
    if tensor.ndim == 3:
        return tensor
    raise ValueError(f"Expected 3D or 4D image tensor, got shape {tuple(tensor.shape)}")


def _frame_to_pil(frame: torch.Tensor) -> Image.Image:
    arr = np.clip(frame.detach().cpu().numpy() * 255.0, 0, 255).astype(np.uint8)
    if arr.ndim == 3 and arr.shape[2] == 1:
        arr = arr[:, :, 0]
    return Image.fromarray(arr)


def _save_preview_image(
    tensor: torch.Tensor,
    prefix: str,
    subfolder: str = "iseq_viewer",
    max_side: int = PREVIEW_MAX_SIDE,
) -> dict[str, Any] | None:
    """Save a lightweight preview frame from [B, H, W, C] into ComfyUI temp dir."""
    if (
        not isinstance(tensor, torch.Tensor)
        or tensor.numel() == 0
        or folder_paths is None
    ):
        return None

    temp_dir = folder_paths.get_temp_directory()
    out_dir = os.path.join(temp_dir, subfolder) if subfolder else temp_dir
    os.makedirs(out_dir, exist_ok=True)

    frame = _extract_2d_or_3d_frame(tensor)
    orig_h, orig_w = int(frame.shape[0]), int(frame.shape[1])
    if orig_h <= 0 or orig_w <= 0:
        return None

    pil_img = _frame_to_pil(frame)
    raw_bytes = np.ascontiguousarray(pil_img).tobytes()
    digest = hashlib.sha256(raw_bytes).hexdigest()[:12]

    if max_side > 0 and max(orig_w, orig_h) > max_side:
        scale = max_side / float(max(orig_w, orig_h))
        new_w = max(1, int(round(orig_w * scale)))
        new_h = max(1, int(round(orig_h * scale)))
        pil_img = pil_img.resize((new_w, new_h), Image.Resampling.BILINEAR)

    filename = f"{prefix}_{orig_w}x{orig_h}_{digest}.png"
    full_path = os.path.join(out_dir, filename)
    if not os.path.exists(full_path):
        pil_img.save(full_path, compress_level=4, optimize=False)

    return {
        "filename": filename,
        "subfolder": subfolder,
        "type": "temp",
        "orig_width": orig_w,
        "orig_height": orig_h,
    }


class ImageSeqViewer:
    """Preview image_a (with optional image_b for A/B comparison) and pass through image_a and image_path."""

    CATEGORY = "image/sequencer"
    FUNCTION = "view"
    RETURN_TYPES = ("IMAGE", "STRING")
    RETURN_NAMES = ("IMAGE", "IMAGE_PATH")
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "image_a": ("IMAGE",),
            },
            "optional": {
                "image_b": ("IMAGE",),
                "image_path": ("STRING", {"default": "", "forceInput": True}),
            },
        }

    def view(
        self,
        image_a: torch.Tensor,
        image_b: torch.Tensor | None = None,
        image_path: str = "",
    ) -> dict[str, Any]:
        if (
            image_a is None
            or not isinstance(image_a, torch.Tensor)
            or image_a.numel() == 0
        ):
            raise ValueError("No valid image_a provided.")

        frame_a = _extract_2d_or_3d_frame(image_a)
        orig_h, orig_w = int(frame_a.shape[0]), int(frame_a.shape[1])

        ui_payload: dict[str, Any] = {
            "image_width": [orig_w],
            "image_height": [orig_h],
        }

        clean_path = str(image_path or "").strip().replace("\\", "/")
        if clean_path:
            ui_payload["source_path"] = [clean_path]
            dir_part = clean_path.rsplit("/", 1)[0] if "/" in clean_path else ""
            if dir_part:
                ui_payload["source_dir"] = [dir_part]

        preview_a = _save_preview_image(image_a, "iseq_a", max_side=PREVIEW_MAX_SIDE)
        if preview_a:
            ui_payload["iseq_preview"] = [preview_a]

        if isinstance(image_b, torch.Tensor) and image_b.numel() > 0:
            preview_b = _save_preview_image(
                image_b, "iseq_b", max_side=PREVIEW_MAX_SIDE
            )
            if preview_b:
                ui_payload["iseq_compare"] = [preview_b]

        return {
            "ui": ui_payload,
            "result": (image_a, clean_path),
        }


NODE_CLASS_MAPPINGS = {"ImageSeqViewer": ImageSeqViewer}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqViewer": "ImageSeq Viewer"}
