# © 2027 Herman Kwan | Released under the MIT License
# nodes/viewer.py
# A/B image preview node; sourceless frames cache as scoped display copies.
# @layer backend
# @version v1.1.3.20261231.1 | @date 2026-12-31 | Every widget carries its own tooltip

from __future__ import annotations

import hashlib
import os
from typing import Any

import numpy as np
import torch
from PIL import Image

from ..modules import cache_store
from ..modules.member_source import (
    directory_input_is_prompt_folder,
    resolve_member_prompt,
    resolve_source_path,
)
from ..modules.path_registry import register_sources

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"}


# --- Tensor and source helpers ---


def _frame_pil(tensor: torch.Tensor, sub: int) -> Image.Image:
    frame = tensor[sub] if tensor.ndim == 4 else tensor
    arr = np.clip(frame.detach().cpu().numpy() * 255.0, 0, 255).astype(np.uint8)
    if arr.ndim == 3 and arr.shape[2] == 1:
        arr = arr[:, :, 0]
    return Image.fromarray(arr)


def _digest(pil_img: Image.Image) -> str:
    raw = np.ascontiguousarray(pil_img).tobytes()
    head = f"{pil_img.size[0]}x{pil_img.size[1]}:{pil_img.mode}:".encode()
    return hashlib.sha256(head + raw).hexdigest()[:12]


def _sanitize_label(source_label: str) -> str:
    base = os.path.basename(str(source_label or "").replace("\\", "/").split("?")[0])
    return "".join(ch if ch.isalnum() or ch in ("-", "_", ".") else "_" for ch in base)[:48]


def _source_matches(pil_img: Image.Image, source_path: str) -> bool:
    """True only when the tensor is that source file, so direct reading is exact."""
    clean = str(source_path or "").strip()
    if not clean or os.path.splitext(clean.lower())[1] not in IMAGE_EXTS:
        return False
    if not os.path.isfile(clean):
        return False
    try:
        with Image.open(clean) as source:
            if source.size != pil_img.size:
                return False
            left = np.asarray(pil_img.convert("RGB"), dtype=np.int16)
            right = np.asarray(source.convert("RGB"), dtype=np.int16)
        return left.shape == right.shape and int(np.abs(left - right).max()) <= 2
    except Exception:
        return False


# --- Identity from the submitted workflow ---


def _identity(extra_pnginfo: Any, unique_id: Any) -> tuple[str, str]:
    workflow = extra_pnginfo.get("workflow") if isinstance(extra_pnginfo, dict) else None
    if not isinstance(workflow, dict):
        return "", ""
    extra = workflow.get("extra") if isinstance(workflow.get("extra"), dict) else {}
    workflow_uid = cache_store.valid_token(extra.get("iseq_workflow_uid"))
    viewer_uid = ""
    for node in workflow.get("nodes") or []:
        if isinstance(node, dict) and str(node.get("id")) == str(unique_id):
            props = node.get("properties") if isinstance(node.get("properties"), dict) else {}
            viewer_uid = cache_store.valid_token(
                props.get("iseq_node_uid") or props.get("iseq_instance_uid")
            )
            break
    return workflow_uid, viewer_uid


def _is_member(prompt: Any, unique_id: Any) -> bool:
    """Member means a Queuer is reachable upstream of this Viewer in the prompt."""
    if not isinstance(prompt, dict) or unique_id is None:
        return False
    seen: set[str] = set()
    stack = [str(unique_id)]
    while stack:
        node_id = stack.pop()
        if node_id in seen:
            continue
        seen.add(node_id)
        entry = prompt.get(node_id)
        if not isinstance(entry, dict):
            continue
        if entry.get("class_type") == "ImageSeqQueuer":
            return True
        inputs = entry.get("inputs") if isinstance(entry.get("inputs"), dict) else {}
        for value in inputs.values():
            if isinstance(value, (list, tuple)) and value:
                stack.append(str(value[0]))
    return False


def _member_step(prompt: Any, unique_id: Any) -> int:
    """Member step is the upstream Queuer index carried by this prompt."""
    if not isinstance(prompt, dict) or unique_id is None:
        return 0
    seen: set[str] = set()
    stack = [str(unique_id)]
    while stack:
        node_id = stack.pop()
        if node_id in seen:
            continue
        seen.add(node_id)
        entry = prompt.get(node_id)
        if not isinstance(entry, dict):
            continue
        inputs = entry.get("inputs") if isinstance(entry.get("inputs"), dict) else {}
        if entry.get("class_type") == "ImageSeqQueuer":
            raw = inputs.get("index")
            if isinstance(raw, (int, float)) and not isinstance(raw, bool):
                return max(0, int(raw))
            return 0
        for value in inputs.values():
            if isinstance(value, (list, tuple)) and value:
                stack.append(str(value[0]))
    return 0


def _next_scope_step(workflow_uid: str, viewer_uid: str) -> int:
    """Generic runs append after the scope's last cached step."""
    try:
        scope = cache_store.scope_dir(None, workflow_uid, viewer_uid)
    except cache_store.CacheScopeError:
        return 1
    owner = cache_store.read_owner(scope) or {}
    frames = owner.get("frames") if isinstance(owner.get("frames"), dict) else {}
    steps = [int(f.get("step") or 0) for f in frames.values() if isinstance(f, dict)]
    return max(steps, default=0) + 1


# --- Node ---


class ImageSeqViewer:
    CATEGORY = "image/sequencer"
    FUNCTION = "view"
    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("IMAGE",)
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {"image_a": ("IMAGE", {"tooltip": "Main image to review (A side)."})},
            "optional": {
                "image_b": ("IMAGE", {"tooltip": "Compare image for A/B wipe/toggle (B side)."}),
                "directory": ("STRING", {"default": "", "forceInput": True, "tooltip": "Source folder: wire Loader DIRECTORY here."}),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
                "prompt": "PROMPT",
                "extra_pnginfo": "EXTRA_PNGINFO",
            },
        }

    def view(
        self,
        image_a: torch.Tensor,
        image_b: torch.Tensor | None = None,
        directory: str = "",
        image_path: str | None = None,
        unique_id: Any = None,
        prompt: Any = None,
        extra_pnginfo: Any = None,
    ) -> dict[str, Any]:
        if image_a is None or not isinstance(image_a, torch.Tensor) or image_a.numel() == 0:
            raise ValueError("No valid image_a provided.")

        workflow_uid, viewer_uid = _identity(extra_pnginfo, unique_id)
        member = _is_member(prompt, unique_id)
        # A wired DIRECTORY names no file; member inference resolves the
        # current frame so the source side can match and show its size.
        raw_directory = directory or image_path or ""
        prompt_folder_directory = directory_input_is_prompt_folder(
            prompt, unique_id, raw_directory,
        )
        clean_path = resolve_source_path(
            raw_directory, prompt, unique_id, ("image_a", "image_b"),
            _member_step(prompt, unique_id),
            directory_is_label_only=prompt_folder_directory,
        )
        # Step identity is internal: member prompts carry the Queuer index,
        # generic runs append after the scope's last cached frame.
        safe_step = _member_step(prompt, unique_id) or (
            _next_scope_step(workflow_uid, viewer_uid) if workflow_uid and viewer_uid else 1
        )
        frame_a = _frame_pil(image_a, 0)
        ui: dict[str, Any] = {
            "image_a_width": [frame_a.size[0]],
            "image_a_height": [frame_a.size[1]],
            "image_width": [frame_a.size[0]],
            "image_height": [frame_a.size[1]],
            "workflow_uid": [workflow_uid],
            "viewer_uid": [viewer_uid],
            "member": [member],
            "step": [safe_step],
            "batch_count": [int(image_a.shape[0]) if image_a.ndim == 4 else 1],
        }
        ui["batch_count_a"] = ui["batch_count"]
        prompt_entry = resolve_member_prompt(
            prompt, unique_id, ("image_a", "image_b"), safe_step
        )
        if prompt_entry["prompt"]:
            ui["prompt_name"] = [prompt_entry["name"]]
            ui["prompt_text"] = [prompt_entry["prompt"]]
        if prompt_folder_directory and not clean_path:
            # Pure txt2img: the prompt folder is the frame's source folder,
            # shown as source_dir without inventing a source file.
            prompt_dir = str(raw_directory).replace("\\", "/").rstrip("/")
            if prompt_dir and prompt_dir.rsplit("/", 1)[-1].casefold() != "prompts":
                ui["source_dir"] = [prompt_dir]
                ui["source_folder"] = [prompt_dir.rsplit("/", 1)[-1]]
        if clean_path:
            ui["source_path"] = [clean_path]
            if "/" in clean_path:
                ui["source_dir"] = [clean_path.rsplit("/", 1)[0]]
            if _sanitize_label(clean_path):
                ui["image_a_filename"] = [_sanitize_label(clean_path)]

        evicted: list[dict[str, str]] = []
        errors: list[str] = []

        def previews(tensor: torch.Tensor, kind: str, source_path: str) -> list[dict[str, Any]]:
            """One preview per batch frame; source frames read direct, others cache."""
            count = int(tensor.shape[0]) if tensor.ndim == 4 else 1
            out: list[dict[str, Any]] = []
            for sub in range(count):
                pil_img = _frame_pil(tensor, sub)
                base = {
                    "step": safe_step,
                    "sub": sub,
                    "batch_index": sub,
                    "kind": kind,
                    "orig_width": pil_img.size[0],
                    "orig_height": pil_img.size[1],
                    "orig_size_bytes": None,
                    "width": pil_img.size[0],
                    "height": pil_img.size[1],
                    "display_name": _sanitize_label(clean_path if kind == "a" else ""),
                }
                # Only a frame that is its source file may skip the cache.
                if sub == 0 and _source_matches(pil_img, source_path):
                    register_sources(files=[source_path])
                    out.append(
                        {
                            **base,
                            "display_name": _sanitize_label(source_path),
                            "filename": os.path.basename(source_path.replace("\\", "/")),
                            "subfolder": "",
                            "type": "source",
                            "full_path": str(source_path).replace("\\", "/"),
                            "source_path": str(source_path).replace("\\", "/"),
                            "cache_name": None,
                            "cache_rel": None,
                            "size_bytes": os.path.getsize(source_path),
                            "orig_size_bytes": os.path.getsize(source_path),
                        }
                    )
                    continue
                if not workflow_uid or not viewer_uid:
                    message = (
                        "Viewer cache identity is missing (workflow/node UID); "
                        "preview was not cached."
                    )
                    errors.append(message)
                    out.append({**base, "full_path": "", "cache_error": message})
                    continue
                try:
                    saved = cache_store.save_display_copy(
                        None,
                        workflow_uid,
                        viewer_uid,
                        pil_img,
                        step=safe_step,
                        sub=sub,
                        kind=kind,
                        digest=_digest(pil_img),
                        member=member,
                    )
                except Exception as exc:
                    # Save failure shows a placeholder; another frame is never substituted.
                    message = f"Viewer cache save failed: {exc}"
                    errors.append(message)
                    out.append({**base, "full_path": "", "cache_error": message})
                    continue
                evicted.extend(saved["evicted"])
                out.append(
                    {
                        **base,
                        "filename": saved["filename"],
                        "subfolder": saved["rel_path"].rsplit("/", 1)[0],
                        "type": "cache",
                        "full_path": saved["path"].replace("\\", "/"),
                        "source_path": None,
                        "cache_name": saved["filename"],
                        "cache_rel": saved["rel_path"],
                        # Display-copy bytes are never presented as the image size.
                        "display_size_bytes": saved["size_bytes"],
                        "width": saved["width"],
                        "height": saved["height"],
                    }
                )
            return out

        # Both sides compare against the one sequence path; a pixel-identical
        # frame reads its source in place and is never cached.
        previews_a = previews(image_a, "a", clean_path)
        ui["iseq_previews"] = [previews_a]
        ui["frames"] = [
            [
                {
                    "step": p["step"],
                    "sub": p["sub"],
                    "path": p.get("full_path", ""),
                    "cache_name": p.get("cache_name"),
                    "cache_error": p.get("cache_error"),
                    "orig_width": p.get("orig_width"),
                    "orig_height": p.get("orig_height"),
                    "orig_size_bytes": p.get("orig_size_bytes"),
                    "source_path": p.get("source_path"),
                }
                for p in previews_a
            ]
        ]
        if previews_a:
            ui["iseq_preview"] = [previews_a[0]]
            if previews_a[0].get("full_path"):
                ui["image_a_preview_path"] = [previews_a[0]["full_path"]]
            if previews_a[0].get("orig_size_bytes"):
                ui["image_a_size_bytes"] = [previews_a[0]["orig_size_bytes"]]
                ui["size_bytes"] = [previews_a[0]["orig_size_bytes"]]

        if isinstance(image_b, torch.Tensor) and image_b.numel() > 0:
            frame_b = _frame_pil(image_b, 0)
            ui["image_b_width"] = [frame_b.size[0]]
            ui["image_b_height"] = [frame_b.size[1]]
            ui["batch_count_b"] = [int(image_b.shape[0]) if image_b.ndim == 4 else 1]
            previews_b = previews(image_b, "b", clean_path)
            ui["iseq_compares"] = [previews_b]
            if previews_b:
                ui["iseq_compare"] = [previews_b[0]]
                if previews_b[0].get("full_path"):
                    ui["compare_path"] = [previews_b[0]["full_path"]]
                if previews_b[0].get("orig_size_bytes"):
                    ui["image_b_size_bytes"] = [previews_b[0]["orig_size_bytes"]]

        ui["cache_evicted"] = [evicted]
        if errors:
            ui["cache_error"] = [errors[0]]
        return {"ui": ui, "result": (image_a,)}


NODE_CLASS_MAPPINGS = {"ImageSeqViewer": ImageSeqViewer}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqViewer": "ImageSeq Viewer"}
