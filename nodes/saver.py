"""ImageSeqSaver — batch image saver node with pass-through output."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import threading
import time
from typing import Any

import folder_paths
import numpy as np
from PIL import Image
from PIL.PngImagePlugin import PngInfo

from ..utils.helpers import clamp

_COUNTER_RE = re.compile(r"%counter(?:<(\d+)>)?")
_INVALID_SEGMENT_RE = re.compile(r'[<>:"|?*\r\n]+')
_CONFIG_LOCK = threading.RLock()

DEFAULT_NA_TEXT = "n/a"
DEFAULT_RESOLUTION_UNIT = "pixels"
DEFAULT_STEM = "imageseq_saver"

ALL_IMAGE_FIELD_DEFS: list[tuple[str, str]] = [
    ("file_name", "Name"),
    ("file_type", "Type"),
    ("location", "Location"),
    ("full_path", "Full Path"),
    ("resolution", "Resolution"),
    ("file_size", "Size"),
    ("created", "Created"),
    ("color_mode", "Color Mode"),
]

ALL_STATUS_FIELD_DEFS: list[tuple[str, str]] = [
    ("status_text", "Saved"),
    ("index", "Index"),
    ("counter", "Counter"),
    ("total_text", "Total"),
    ("skipped_count", "Skipped"),
    ("overwrite_mode", "Mode"),
    ("format", "Format"),
    ("quality", "Quality"),
    ("save_workflow", "Workflow"),
    ("extra_info", "Extra"),
]

SUPPORTED_FIELD_KEYS: set[str] = {
    k for k, _ in (ALL_IMAGE_FIELD_DEFS + ALL_STATUS_FIELD_DEFS)
}

DEFAULT_ENABLED_KEYS: set[str] = {
    "file_name",
    "file_type",
    "location",
    "resolution",
    "file_size",
    "created",
    "status_text",
    "index",
    "total_text",
    "overwrite_mode",
    "quality",
    "save_workflow",
}


def _get_config_path() -> str:
    pkg_root = Path(__file__).resolve().parent.parent
    return str(pkg_root / "config" / "saver_infofields.json")


def _strip_line_comments(raw_text: str) -> str:
    """Strip // comment lines or trailing // comments while preserving // inside strings."""
    out_lines: list[str] = []
    for line in raw_text.splitlines():
        in_str = False
        escape = False
        comment_idx = -1
        for i, ch in enumerate(line):
            if escape:
                escape = False
                continue
            if ch == "\\":
                escape = True
                continue
            if ch == '"':
                in_str = not in_str
                continue
            if not in_str and ch == "/" and i + 1 < len(line) and line[i + 1] == "/":
                prefix = line[:i].strip()
                if prefix == "" or line[i - 1].isspace():
                    comment_idx = i
                    break
        if comment_idx == -1:
            out_lines.append(line)
        else:
            kept = line[:comment_idx].rstrip()
            if kept:
                out_lines.append(kept)
    return "\n".join(out_lines)


def _default_node_block() -> dict[str, bool]:
    return {
        k: (k in DEFAULT_ENABLED_KEYS)
        for k, _ in (ALL_IMAGE_FIELD_DEFS + ALL_STATUS_FIELD_DEFS)
    }


def _build_node_block_lines(indent: str = "      ") -> list[str]:
    lines: list[str] = []
    all_defs = ALL_IMAGE_FIELD_DEFS + ALL_STATUS_FIELD_DEFS
    for idx, (key, _) in enumerate(all_defs):
        comma = "," if idx < len(all_defs) - 1 else ""
        val = "true" if key in DEFAULT_ENABLED_KEYS else "false"
        lines.append(f'{indent}"{key}": {val}{comma}')
    return lines


def _write_initial_config_file(cfg_path: str, node_key: str) -> dict[str, bool]:
    os.makedirs(os.path.dirname(cfg_path), exist_ok=True)
    now_ms = int(time.time() * 1000)
    block_lines = _build_node_block_lines("      ")
    content = (
        "{\n"
        '  "version": 1,\n'
        f'  "updatedAt": {now_ms},\n'
        '  "savers": {\n'
        f'    "{node_key}": {{\n' + "\n".join(block_lines) + "\n    }\n"
        "  }\n"
        "}\n"
    )
    tmp_path = f"{cfg_path}.tmp.{os.getpid()}"
    with open(tmp_path, "w", encoding="utf-8") as f:
        f.write(content)
    os.replace(tmp_path, cfg_path)
    return _default_node_block()


def _append_node_block_to_file(cfg_path: str, node_key: str) -> dict[str, bool]:
    """Append a missing node_key block without overwriting existing keys or // comments."""
    with open(cfg_path, "r", encoding="utf-8") as f:
        raw = f.read()

    savers_pos = raw.find('"savers"')
    if savers_pos == -1:
        return _default_node_block()

    brace_start = raw.find("{", savers_pos)
    if brace_start == -1:
        return _default_node_block()

    depth = 0
    in_str = False
    escape = False
    savers_end = -1
    for i in range(brace_start, len(raw)):
        ch = raw[i]
        if escape:
            escape = False
            continue
        if ch == "\\":
            escape = True
            continue
        if ch == '"':
            in_str = not in_str
            continue
        if not in_str:
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    savers_end = i
                    break

    if savers_end == -1:
        return _default_node_block()

    inner = raw[brace_start + 1 : savers_end]
    has_existing_entries = bool(_strip_line_comments(inner).strip())
    comma_prefix = ",\n" if has_existing_entries else "\n"
    block_lines = _build_node_block_lines("      ")
    new_entry = (
        f'{comma_prefix}    "{node_key}": {{\n' + "\n".join(block_lines) + "\n    }"
    )

    updated = raw[:savers_end] + new_entry + "\n  " + raw[savers_end:]
    tmp_path = f"{cfg_path}.tmp.{os.getpid()}"
    with open(tmp_path, "w", encoding="utf-8") as f:
        f.write(updated)
    os.replace(tmp_path, cfg_path)
    return _default_node_block()


def ensure_and_read_saver_fields(node_key: str = "saver:default") -> dict[str, Any]:
    """Create config/saver_infofields.json or append missing node_key once without overwriting edits."""
    safe_key = str(node_key or "saver:default").strip() or "saver:default"
    cfg_path = _get_config_path()

    enabled_map: dict[str, bool] = _default_node_block()
    na_text = DEFAULT_NA_TEXT
    res_unit = DEFAULT_RESOLUTION_UNIT

    with _CONFIG_LOCK:
        try:
            if not os.path.isfile(cfg_path):
                enabled_map = _write_initial_config_file(cfg_path, safe_key)
            else:
                with open(cfg_path, "r", encoding="utf-8") as f:
                    raw_text = f.read()
                stripped = _strip_line_comments(raw_text)
                parsed = json.loads(stripped) if stripped.strip() else {}
                if isinstance(parsed, dict):
                    if (
                        isinstance(parsed.get("na_text"), str)
                        and parsed["na_text"].strip()
                    ):
                        na_text = parsed["na_text"].strip()
                    if (
                        isinstance(parsed.get("resolution_unit"), str)
                        and parsed["resolution_unit"].strip()
                    ):
                        res_unit = parsed["resolution_unit"].strip()

                    savers = parsed.get("savers")
                    if (
                        isinstance(savers, dict)
                        and safe_key in savers
                        and isinstance(savers[safe_key], dict)
                    ):
                        raw_block = savers[safe_key]
                        merged = {k: False for k in SUPPORTED_FIELD_KEYS}
                        for k, v in raw_block.items():
                            if k in SUPPORTED_FIELD_KEYS and isinstance(v, bool):
                                merged[k] = v
                        enabled_map = merged
                    else:
                        enabled_map = _append_node_block_to_file(cfg_path, safe_key)
        except Exception as exc:
            print(
                f"[ImageSeqSaver] Warning: failed to read display config ({exc}), using defaults."
            )
            enabled_map = _default_node_block()

    image_fields = [
        {"key": k, "label": lbl}
        for k, lbl in ALL_IMAGE_FIELD_DEFS
        if enabled_map.get(k, False)
    ]
    status_fields = [
        {"key": k, "label": lbl}
        for k, lbl in ALL_STATUS_FIELD_DEFS
        if enabled_map.get(k, False)
    ]

    if not image_fields:
        image_fields = [{"key": "file_name", "label": "Name"}]
    if not status_fields:
        status_fields = [{"key": "status_text", "label": "Saved"}]

    return {
        "node_key": safe_key,
        "na_text": na_text,
        "resolution_unit": res_unit,
        "fields": enabled_map,
        "image_fields": image_fields,
        "status_fields": status_fields,
    }


def _is_within_directory(target_path: str, root_dir: str) -> bool:
    if not target_path or not root_dir:
        return False
    try:
        real_target = os.path.realpath(target_path)
        real_root = os.path.realpath(root_dir)
        return os.path.commonpath([real_target, real_root]) == real_root
    except ValueError:
        return False


def _sanitize_segment(raw: str, fallback: str = "") -> str:
    cleaned = _INVALID_SEGMENT_RE.sub("", str(raw or "")).strip().strip("/\\.")
    return cleaned if cleaned else fallback


def _normalize_rel_prefix(raw_prefix: str, date_str: str, time_str: str) -> str:
    expanded = (
        str(raw_prefix or "")
        .replace("%date", date_str)
        .replace("%time", time_str)
        .replace("\\", "/")
    )
    parts: list[str] = []
    for seg in expanded.split("/"):
        s = _INVALID_SEGMENT_RE.sub("", seg).strip()
        if not s or s == ".":
            continue
        if s == "..":
            if parts:
                parts.pop()
            continue
        parts.append(s)
    return "/".join(parts)


def _clean_underscore_joins(text: str) -> str:
    s = re.sub(r"_+", "_", str(text or ""))
    return s.strip("_")


def _format_file_size(num_bytes: int) -> str:
    val = float(max(0, int(num_bytes)))
    for unit in ("B", "KB", "MB", "GB"):
        if val < 1024.0 or unit == "GB":
            if unit == "B":
                return f"{int(val)} B"
            return f"{val:.2f} {unit}"
        val /= 1024.0
    return f"{int(num_bytes)} B"


def _format_file_type(ext: str, na_text: str) -> str:
    clean_ext = (ext or "").strip().lower()
    if not clean_ext:
        return na_text
    if not clean_ext.startswith("."):
        clean_ext = f".{clean_ext}"
    label = clean_ext.lstrip(".").upper()
    if label == "JPG":
        label = "JPEG"
    return f"{label} File ({clean_ext})"


def _format_created_timestamp(ts: float) -> str:
    try:
        lt = time.localtime(ts)
    except (OSError, ValueError):
        lt = time.localtime()
    month = lt.tm_mon
    day = lt.tm_mday
    year = lt.tm_year
    hour24 = lt.tm_hour
    minute = lt.tm_min
    ampm = "AM" if hour24 < 12 else "PM"
    hour12 = hour24 % 12
    if hour12 == 0:
        hour12 = 12
    return f"{month}/{day}/{year}, {hour12}:{minute:02d} {ampm}"


def _build_display_payload(
    *,
    cfg: dict[str, Any],
    saved_paths: list[str],
    skipped_count: int,
    last_w: int,
    last_h: int,
    last_color_mode: str,
    last_size_bytes: int,
    last_mtime: float,
    out_ext: str,
    safe_quality: int,
    save_workflow: bool,
    safe_index: int,
    safe_counter: int,
    mode_choice: str,
) -> dict[str, Any]:
    na_text = cfg.get("na_text", DEFAULT_NA_TEXT)
    res_unit = cfg.get("resolution_unit", DEFAULT_RESOLUTION_UNIT)

    primary_saved = saved_paths[-1] if saved_paths else ""
    primary_norm = primary_saved.replace("\\", "/") if primary_saved else ""
    primary_name = os.path.basename(primary_saved) if primary_saved else na_text
    _, primary_ext = os.path.splitext(primary_saved)
    loc_dir = os.path.dirname(primary_norm) if primary_saved else na_text
    full_path_text = primary_norm if primary_saved else na_text
    color_mode_text = last_color_mode if primary_saved else na_text
    written_count = max(0, len(saved_paths) - skipped_count)

    status_msg = (
        f"Saved {written_count} (skipped {skipped_count})"
        if skipped_count > 0
        else f"Saved {written_count} file(s)"
    )
    res_text = (
        f"{last_w} x {last_h} {res_unit}" if last_w > 0 and last_h > 0 else na_text
    )
    size_text = (
        f"{_format_file_size(last_size_bytes)} ({last_size_bytes:,} bytes)"
        if primary_saved
        else na_text
    )
    effective_ext = (primary_ext or out_ext or "").lstrip(".").lower()
    format_text = effective_ext.upper() if effective_ext else na_text
    type_text = (
        _format_file_type(primary_ext or out_ext, na_text) if primary_saved else na_text
    )
    created_text = _format_created_timestamp(last_mtime) if primary_saved else na_text
    workflow_text = "Enabled" if save_workflow else "Disabled"
    quality_text = str(safe_quality)
    skipped_text = str(skipped_count)
    counter_text = str(safe_counter)
    extra_text = f"Mode: {mode_choice} · Index: {safe_index}" + (
        f" · Counter: {safe_counter}" if safe_counter > 0 else ""
    )

    all_values: dict[str, str] = {
        "file_name": primary_name,
        "file_type": type_text,
        "location": loc_dir,
        "full_path": full_path_text,
        "resolution": res_text,
        "file_size": size_text,
        "created": created_text,
        "color_mode": color_mode_text,
        "status_text": status_msg,
        "index": str(safe_index),
        "counter": counter_text,
        "total_text": f"{written_count} file(s)",
        "skipped_count": skipped_text,
        "overwrite_mode": mode_choice,
        "format": format_text,
        "quality": quality_text,
        "save_workflow": workflow_text,
        "extra_info": extra_text,
    }

    image_items = [
        {
            "key": f["key"],
            "label": f["label"],
            "value": all_values.get(f["key"], na_text),
        }
        for f in cfg.get("image_fields", [])
    ]
    status_items = [
        {
            "key": f["key"],
            "label": f["label"],
            "value": all_values.get(f["key"], na_text),
        }
        for f in cfg.get("status_fields", [])
    ]

    return {
        "text": [primary_saved],
        "image_path": [primary_saved] if primary_saved else [],
        "file_name": [primary_name],
        "file_type": [type_text],
        "location": [loc_dir],
        "full_path": [full_path_text],
        "resolution": [res_text],
        "file_size": [size_text],
        "size_bytes": [last_size_bytes],
        "created": [created_text],
        "color_mode": [color_mode_text],
        "index": [safe_index],
        "counter": [safe_counter],
        "skipped_count": [skipped_count],
        "overwrite_mode": [mode_choice],
        "format": [format_text],
        "quality": [safe_quality],
        "save_workflow": [workflow_text],
        "extra_info": [extra_text],
        "saved_count": [written_count],
        "status_text": [status_msg],
        "total_text": [all_values["total_text"]],
        "na_text": [na_text],
        "display_schema": [json.dumps({"image": image_items, "status": status_items})],
    }


class ImageSeqSaver:
    """Save batch images using filename templates and directory structure rules."""

    CATEGORY = "image/sequencer"
    FUNCTION = "save"
    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("IMAGE",)
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "images": ("IMAGE",),
                "image_path": ("STRING", {"default": ""}),
                "index": ("INT", {"default": 0, "min": 0, "max": 999999, "step": 1}),
                "counter": ("INT", {"default": 0, "min": 0, "max": 999999, "step": 1}),
                "prefix": ("STRING", {"default": "images/%date"}),
                "suffix": ("STRING", {"default": "_generated"}),
                "filename_template": ("STRING", {"default": "%filename%suffix"}),
                "date_override": ("STRING", {"default": "%date"}),
                "format": (["original", "png", "jpg", "webp"], {"default": "original"}),
                "quality": ("INT", {"default": 95, "min": 1, "max": 100, "step": 1}),
                "save_workflow": ("BOOLEAN", {"default": False}),
                "overwrite_mode": (
                    ["unique", "overwrite", "skip"],
                    {"default": "unique"},
                ),
            },
        }

    def save(
        self,
        images: Any,
        image_path: str,
        index: int,
        counter: int,
        prefix: str,
        suffix: str,
        filename_template: str,
        date_override: str,
        format: str,
        quality: int,
        save_workflow: bool,
        overwrite_mode: str = "unique",
    ) -> dict[str, Any]:
        if images is None:
            raise ValueError("No images provided.")

        with _CONFIG_LOCK:
            cfg = ensure_and_read_saver_fields("saver:default")

        now = time.localtime()
        sys_date_str = time.strftime("%Y-%m-%d", now)
        time_str = time.strftime("%H%M%S", now)

        raw_override = str(date_override or "").strip()
        if not raw_override or raw_override.lower() == "%date":
            effective_date = sys_date_str
        else:
            effective_date = _sanitize_segment(
                raw_override.replace("%date", sys_date_str).replace("%time", time_str),
                fallback=sys_date_str,
            )

        clean_path = (
            str(image_path or "")
            .strip()
            .strip('"')
            .strip("'")
            .replace("\r", "")
            .replace("\n", "")
        )

        orig_stem = DEFAULT_STEM
        orig_ext = ""
        source_folder = ""

        if clean_path:
            norm_source_path = os.path.abspath(os.path.expanduser(clean_path))
            orig_full_name = os.path.basename(norm_source_path)
            stem_raw, ext_raw = os.path.splitext(orig_full_name)
            orig_stem = _sanitize_segment(stem_raw, fallback=DEFAULT_STEM)
            orig_ext = ext_raw.lower()

            parent_dir = os.path.dirname(norm_source_path)
            if parent_dir and parent_dir != norm_source_path:
                source_folder = _sanitize_segment(
                    os.path.basename(parent_dir), fallback=""
                )

        fmt_choice = str(format or "original").lower()
        if fmt_choice == "original":
            out_ext = (
                orig_ext if orig_ext in (".png", ".jpg", ".jpeg", ".webp") else ".png"
            )
        else:
            out_ext = f".{fmt_choice}"

        clean_suffix = _INVALID_SEGMENT_RE.sub("", str(suffix or "")).strip()
        if clean_suffix and not clean_suffix.startswith(("_", "-")):
            clean_suffix = f"_{clean_suffix}"

        safe_index = max(0, int(index))
        safe_counter = max(0, int(counter))
        template_str = (
            str(filename_template or "%filename%suffix").strip() or "%filename%suffix"
        )
        has_counter_token = bool(_COUNTER_RE.search(template_str))

        def _replace_counter(match: re.Match[str]) -> str:
            if safe_counter <= 0:
                return ""
            pad_str = match.group(1)
            value = str(safe_counter)
            return value.zfill(int(pad_str)) if pad_str else value

        rendered_stem = (
            template_str.replace("%filename", orig_stem)
            .replace("%suffix", clean_suffix)
            .replace("%index", str(safe_index))
            .replace("%date", effective_date)
            .replace("%time", time_str)
        )
        rendered_stem = _COUNTER_RE.sub(_replace_counter, rendered_stem)
        if safe_counter > 0 and not has_counter_token:
            rendered_stem = f"{rendered_stem}_{str(safe_counter).zfill(4)}"

        rendered_stem = os.path.basename(rendered_stem.replace("\\", "/"))
        rendered_stem = (
            _clean_underscore_joins(_INVALID_SEGMENT_RE.sub("", rendered_stem))
            or f"{orig_stem}{clean_suffix}"
            or "output"
        )

        out_root = os.path.normpath(folder_paths.get_output_directory())
        rel_prefix = _normalize_rel_prefix(prefix, effective_date, time_str)

        path_parts = [out_root]
        if rel_prefix:
            path_parts.append(rel_prefix)
        if source_folder:
            path_parts.append(source_folder)

        final_dir = os.path.normpath(os.path.join(*path_parts))
        if not _is_within_directory(final_dir, out_root):
            final_dir = out_root

        os.makedirs(final_dir, exist_ok=True)

        safe_quality = clamp(int(quality), 1, 100)
        mode_choice = str(overwrite_mode or "unique").lower()
        if mode_choice not in ("unique", "overwrite", "skip"):
            mode_choice = "unique"

        if hasattr(images, "shape") and len(getattr(images, "shape")) == 4:
            batch_len = int(images.shape[0])
        elif hasattr(images, "__len__"):
            batch_len = len(images)
        else:
            batch_len = 1

        saved_paths: list[str] = []
        skipped_count = 0
        last_w = 0
        last_h = 0
        last_color_mode = ""
        last_size_bytes = 0
        last_mtime = time.time()

        for batch_idx in range(batch_len):
            img_tensor = (
                images[batch_idx]
                if (hasattr(images, "__getitem__") and batch_len > 1)
                or (hasattr(images, "ndim") and images.ndim == 4)
                else images
            )
            if hasattr(img_tensor, "ndim") and img_tensor.ndim == 4 and batch_len == 1:
                img_tensor = img_tensor[0]

            img_np = (
                (img_tensor.detach().cpu().numpy() * 255.0)
                .clip(0, 255)
                .astype(np.uint8)
            )
            pil_img = Image.fromarray(img_np)
            last_w, last_h = pil_img.size

            batch_suffix = f"_{batch_idx}" if batch_len > 1 else ""
            base_filename = f"{rendered_stem}{batch_suffix}{out_ext}"
            save_path = os.path.join(final_dir, base_filename)

            if os.path.exists(save_path):
                if mode_choice == "skip":
                    skipped_count += 1
                    saved_paths.append(save_path)
                    last_color_mode = pil_img.mode
                    try:
                        st = os.stat(save_path)
                        last_size_bytes = int(st.st_size)
                        last_mtime = float(st.st_mtime)
                    except OSError:
                        last_size_bytes = 0
                    continue
                if mode_choice == "unique":
                    name_part, ext_part = os.path.splitext(base_filename)
                    dup_idx = 1
                    while os.path.exists(save_path):
                        save_path = os.path.join(
                            final_dir, f"{name_part}_{dup_idx}{ext_part}"
                        )
                        dup_idx += 1

            save_kwargs: dict[str, Any] = {}
            if out_ext in (".jpg", ".jpeg"):
                if pil_img.mode not in ("RGB", "L"):
                    pil_img = pil_img.convert("RGB")
                save_kwargs["quality"] = safe_quality
            elif out_ext == ".webp":
                save_kwargs["quality"] = safe_quality
            elif out_ext == ".png" and save_workflow:
                metadata = PngInfo()
                try:
                    import nodes as comfy_nodes

                    prompt = getattr(comfy_nodes, "PROMPT", None)
                    if prompt:
                        metadata.add_text("prompt", json.dumps(prompt))
                except Exception:
                    pass
                save_kwargs["pnginfo"] = metadata

            last_color_mode = pil_img.mode
            pil_img.save(save_path, **save_kwargs)
            saved_paths.append(save_path)
            try:
                st = os.stat(save_path)
                last_size_bytes = int(st.st_size)
                last_mtime = float(st.st_mtime)
            except OSError:
                last_size_bytes = 0
            print(f"[ImageSeqSaver] Saved to: {save_path}")

        ui_payload = _build_display_payload(
            cfg=cfg,
            saved_paths=saved_paths,
            skipped_count=skipped_count,
            last_w=last_w,
            last_h=last_h,
            last_color_mode=last_color_mode,
            last_size_bytes=last_size_bytes,
            last_mtime=last_mtime,
            out_ext=out_ext,
            safe_quality=safe_quality,
            save_workflow=bool(save_workflow),
            safe_index=safe_index,
            safe_counter=safe_counter,
            mode_choice=mode_choice,
        )

        return {
            "ui": ui_payload,
            "result": (images,),
        }


NODE_CLASS_MAPPINGS = {"ImageSeqSaver": ImageSeqSaver}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqSaver": "ImageSeq Saver"}
