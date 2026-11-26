"""ImageSeqViewer — A/B image preview & comparison node passing through image_a."""

from __future__ import annotations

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


def _save_preview_image(
    tensor: torch.Tensor,
    prefix: str,
    subfolder: str = "iseq_viewer",
    max_side: int = PREVIEW_MAX_SIDE,
) -> dict[str, Any] | None:
    """Save a lightweight preview frame from [B, H, W, C] into ComfyUI temp dir."""
    if not isinstance(tensor, torch.Tensor) or tensor.numel() == 0 or folder_paths is None:
        return None

    temp_dir = folder_paths.get_temp_directory()
    out_dir = os.path.join(temp_dir, subfolder) if subfolder else temp_dir
    os.makedirs(out_dir, exist_ok=True)

    frame = tensor[0] if tensor.ndim == 4 else tensor
    orig_h, orig_w = int(frame.shape[0]), int(frame.shape[1])

    arr = np.clip(frame.detach().cpu().numpy() * 255.0, 0, 255).astype(np.uint8)
    pil_img = Image.fromarray(arr)

    if max_side > 0 and max(orig_w, orig_h) > max_side:
        scale = max_side / float(max(orig_w, orig_h))
        new_w = max(1, int(round(orig_w * scale)))
        new_h = max(1, int(round(orig_h * scale)))
        pil_img = pil_img.resize((new_w, new_h), Image.Resampling.BILINEAR)

    filename = f"{prefix}_{os.getpid()}_{orig_w}x{orig_h}_{abs(hash(arr.tobytes())) % 100000000}.png"
    full_path = os.path.join(out_dir, filename)
    pil_img.save(full_path, compress_level=4, optimize=False)

    return {
        "filename": filename,
        "subfolder": subfolder,
        "type": "temp",
        "orig_width": orig_w,
        "orig_height": orig_h,
    }


class ImageSeqViewer:
    """Preview image_a (with optional image_b for A/B comparison) and pass through image_a."""

    CATEGORY = "image/sequencer"
    FUNCTION = "view"
    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("IMAGE",)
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
        if image_a is None:
            raise ValueError("No image_a provided.")

        frame_a = image_a[0] if image_a.ndim == 4 else image_a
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

        if image_b is not None:
            preview_b = _save_preview_image(image_b, "iseq_b", max_side=PREVIEW_MAX_SIDE)
            if preview_b:
                ui_payload["iseq_compare"] = [preview_b]

        return {
            "ui": ui_payload,
            "result": (image_a,),
        }


NODE_CLASS_MAPPINGS = {"ImageSeqViewer": ImageSeqViewer}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqViewer": "ImageSeq Viewer"}