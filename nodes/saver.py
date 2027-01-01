# © 2027 Herman Kwan | Released under the MIT License
# nodes/saver.py
# Batch image saver node with template naming, overwrite modes, and IMAGE / REPORT outputs.
# @layer backend
# @version v1.1.3.20261231.1 | @date 2026-12-31 | Every widget carries its own tooltip

from __future__ import annotations

import getpass
import json
import os
from pathlib import Path
import re
import threading
import time
import uuid
from typing import Any
from xml.sax.saxutils import escape as _xml_escape

import folder_paths
import numpy as np
from PIL import Image
from PIL.PngImagePlugin import PngInfo

from ..modules.member_source import (
    directory_input_is_prompt_folder,
    resolve_member_prompt,
    resolve_source_path,
)
from ..modules.atomic_file import write_text_atomic
from ..modules.path_registry import register_sources
from ..utils.helpers import clamp

_COUNTER_RE = re.compile(r"%counter(?:<(\d+)>)?")
_INVALID_SEGMENT_RE = re.compile(r'[<>:"|?*\x00-\x1f]')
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
    ("status_text", "Last"),
    ("saved_count", "Saved"),
    ("skipped_count", "Skipped"),
    ("completed_count", "Completed"),
    ("completed_text", "Progress"),
    ("index", "Index"),
    ("counter", "Counter"),
    ("total_text", "Total"),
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
    "saved_count",
    "skipped_count",
    "completed_text",
    "counter",
}

# --- Info Fields Config Helpers ---


def _get_config_path() -> str:
    pkg_root = Path(__file__).resolve().parent.parent
    return str(pkg_root / "config" / "saver_infofields.json")


def _atomic_write_text(path: str, content: str) -> None:
    # Shared helper: unique tmp plus WinError 5/32/33 replace retry.
    write_text_atomic(Path(path), content)


def _strip_line_comments(raw_text: str) -> str:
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


def _normalize_fields_map(
    raw_fields: dict[str, Any] | None,
    fallback: dict[str, Any] | None = None,
) -> dict[str, bool]:
    base = _default_node_block()
    if isinstance(fallback, dict):
        for k, v in fallback.items():
            if k in SUPPORTED_FIELD_KEYS and isinstance(v, bool):
                base[k] = v
    out = dict(base)
    if isinstance(raw_fields, dict):
        for k, v in raw_fields.items():
            if k in SUPPORTED_FIELD_KEYS and isinstance(v, bool):
                out[k] = v
    return out


def _sanitize_meta(meta: dict[str, Any] | None) -> dict[str, Any]:
    m = meta if isinstance(meta, dict) else {}
    wf_raw = str(m.get("workflow_name") or "").strip().replace("\\", "/")
    if "/" in wf_raw:
        wf_raw = wf_raw.split("/")[-1].strip()
    if wf_raw.lower() in {"default_blank_workflow", "untitled_workflow", "undefined", "null"}:
        wf_raw = ""
    return {
        "workflow_name": wf_raw,
        "workflow_uid": str(m.get("workflow_uid") or "").strip(),
        "node_id": str(m.get("node_id") or "").strip(),
        "node_title": str(m.get("node_title") or "").strip(),
        "updated_at": int(time.time() * 1000),
    }


def _load_raw_config_doc(cfg_path: str) -> dict[str, Any]:
    now_ms = int(time.time() * 1000)
    if not os.path.isfile(cfg_path):
        return {
            "version": 1,
            "updatedAt": now_ms,
            "na_text": DEFAULT_NA_TEXT,
            "resolution_unit": DEFAULT_RESOLUTION_UNIT,
            "savers": {},
        }
    with open(cfg_path, "r", encoding="utf-8") as f:
        raw_text = f.read()
    parsed = json.loads(_strip_line_comments(raw_text) or "{}")
    if not isinstance(parsed, dict):
        parsed = {}
    if not isinstance(parsed.get("savers"), dict):
        parsed["savers"] = {}
    return parsed


def _write_config_doc(cfg_path: str, doc: dict[str, Any]) -> None:
    os.makedirs(os.path.dirname(cfg_path), exist_ok=True)
    doc["version"] = int(doc.get("version") or 1)
    doc["updatedAt"] = int(time.time() * 1000)
    _atomic_write_text(cfg_path, json.dumps(doc, ensure_ascii=False, indent=2) + "\n")


def _build_config_response(
    safe_key: str,
    fields_map: dict[str, bool],
    na_text: str,
    res_unit: str,
    meta: dict[str, Any] | None = None,
    config_source: str = "template",
) -> dict[str, Any]:
    image_fields = [
        {"key": k, "label": lbl}
        for k, lbl in ALL_IMAGE_FIELD_DEFS
        if fields_map.get(k, False)
    ] or [{"key": "file_name", "label": "Name"}]
    status_fields = [
        {"key": k, "label": lbl}
        for k, lbl in ALL_STATUS_FIELD_DEFS
        if fields_map.get(k, False)
    ] or [{"key": "status_text", "label": "Saved"}]

    return {
        "node_key": safe_key,
        "na_text": na_text,
        "resolution_unit": res_unit,
        "fields": fields_map,
        "image_fields": image_fields,
        "status_fields": status_fields,
        "_meta": meta if isinstance(meta, dict) else {},
        "config_source": config_source,
    }


def ensure_and_read_saver_fields(
    node_key: str = "saver:default",
    meta: dict[str, Any] | None = None,
) -> dict[str, Any]:
    safe_key = str(node_key or "saver:default").strip() or "saver:default"
    cfg_path = _get_config_path()

    enabled_map: dict[str, bool] = _default_node_block()
    na_text = DEFAULT_NA_TEXT
    res_unit = DEFAULT_RESOLUTION_UNIT
    entry_meta: dict[str, Any] = {}

    with _CONFIG_LOCK:
        try:
            doc = _load_raw_config_doc(cfg_path)
            if isinstance(doc.get("na_text"), str) and doc["na_text"].strip():
                na_text = doc["na_text"].strip()
            if isinstance(doc.get("resolution_unit"), str) and doc["resolution_unit"].strip():
                res_unit = doc["resolution_unit"].strip()

            savers = doc["savers"]
            default_raw = savers.get("saver:default") if isinstance(savers.get("saver:default"), dict) else None
            default_map = _normalize_fields_map(default_raw, _default_node_block())

            raw_entry = savers.get(safe_key) if isinstance(savers.get(safe_key), dict) else None
            if raw_entry is not None:
                enabled_map = _normalize_fields_map(raw_entry, default_map)
                if isinstance(raw_entry.get("_meta"), dict):
                    entry_meta = dict(raw_entry["_meta"])
                if meta:
                    clean_m = _sanitize_meta(meta)
                    merged_m = {
                        **entry_meta,
                        **{k: v for k, v in clean_m.items() if v or k == "updated_at"},
                    }
                    if merged_m != entry_meta:
                        savers[safe_key] = {**enabled_map, "_meta": merged_m}
                        entry_meta = merged_m
                        _write_config_doc(cfg_path, doc)
            else:
                enabled_map = dict(default_map)
                clean_m = _sanitize_meta(meta)
                if safe_key == "saver:default" and not clean_m.get("workflow_name"):
                    clean_m["workflow_name"] = "__default__"
                    clean_m["node_title"] = clean_m.get("node_title") or "Global Default"
                entry_meta = {**clean_m, "node_key": safe_key}
                savers[safe_key] = {**enabled_map, "_meta": entry_meta}
                _write_config_doc(cfg_path, doc)
        except Exception as exc:
            print(
                f"[ImageSeqSaver] Warning: failed to read display config ({exc}), using defaults."
            )
            enabled_map = _default_node_block()

    return _build_config_response(safe_key, enabled_map, na_text, res_unit, entry_meta)


def save_saver_fields_config(
    node_key: str,
    fields: dict[str, Any] | None,
    *,
    meta: dict[str, Any] | None = None,
    save_as_default: bool = False,
    apply_to_keys: list[str] | None = None,
) -> dict[str, Any]:
    safe_key = str(node_key or "saver:default").strip() or "saver:default"
    cfg_path = _get_config_path()

    with _CONFIG_LOCK:
        doc = _load_raw_config_doc(cfg_path)
        na_text = (
            doc["na_text"].strip()
            if isinstance(doc.get("na_text"), str) and doc["na_text"].strip()
            else DEFAULT_NA_TEXT
        )
        res_unit = (
            doc["resolution_unit"].strip()
            if isinstance(doc.get("resolution_unit"), str) and doc["resolution_unit"].strip()
            else DEFAULT_RESOLUTION_UNIT
        )
        savers: dict[str, Any] = doc["savers"]
        default_raw = savers.get("saver:default") if isinstance(savers.get("saver:default"), dict) else None
        default_map = _normalize_fields_map(default_raw, _default_node_block())

        existing_raw = savers.get(safe_key) if isinstance(savers.get(safe_key), dict) else None
        merged_fields = _normalize_fields_map(fields, existing_raw or default_map)
        clean_meta = _sanitize_meta(meta)

        target_keys = [safe_key]
        if isinstance(apply_to_keys, list):
            for k in apply_to_keys:
                tk = str(k or "").strip()
                if tk and tk not in target_keys:
                    target_keys.append(tk)

        for tk in target_keys:
            prev_raw = savers.get(tk) if isinstance(savers.get(tk), dict) else {}
            prev_meta = dict(prev_raw["_meta"]) if isinstance(prev_raw.get("_meta"), dict) else {}
            next_meta = {
                **prev_meta,
                **{k: v for k, v in clean_meta.items() if v or k == "updated_at"},
                "node_key": tk,
            }
            savers[tk] = {
                **merged_fields,
                "_meta": next_meta,
            }

        if save_as_default:
            savers["saver:default"] = {
                **merged_fields,
                "_meta": {
                    "workflow_name": "__default__",
                    "workflow_uid": "",
                    "node_id": "",
                    "node_title": "Global Default",
                    "node_key": "saver:default",
                    "updated_at": int(time.time() * 1000),
                },
            }

        _write_config_doc(cfg_path, doc)
        active_meta = (
            savers.get(safe_key, {}).get("_meta")
            if isinstance(savers.get(safe_key), dict)
            else clean_meta
        )
        return _build_config_response(safe_key, merged_fields, na_text, res_unit, active_meta)


def _read_template_config() -> tuple[dict[str, bool], str, str]:
    """Read the saver:default template without creating any per-node config entry."""
    na_text, res_unit = DEFAULT_NA_TEXT, DEFAULT_RESOLUTION_UNIT
    fields_map = _default_node_block()
    try:
        with _CONFIG_LOCK:
            doc = _load_raw_config_doc(_get_config_path())
        if isinstance(doc.get("na_text"), str) and doc["na_text"].strip():
            na_text = doc["na_text"].strip()
        if isinstance(doc.get("resolution_unit"), str) and doc["resolution_unit"].strip():
            res_unit = doc["resolution_unit"].strip()
        raw = doc.get("savers", {}).get("saver:default")
        fields_map = _normalize_fields_map(raw if isinstance(raw, dict) else None)
    except Exception:
        pass
    return fields_map, na_text, res_unit


def render_saver_fields(
    fields: dict[str, Any] | None = None,
    *,
    na_text: str = "",
    resolution_unit: str = "",
    node_key: str = "per-node",
) -> dict[str, Any]:
    """Render display fields from a per-node request config over the saver:default template."""
    template_map, template_na, template_res = _read_template_config()
    has_request_fields = isinstance(fields, dict) and bool(fields)
    fields_map = (
        _normalize_fields_map(fields, template_map) if has_request_fields else template_map
    )
    return _build_config_response(
        str(node_key or "per-node"),
        fields_map,
        str(na_text or "").strip() or template_na,
        str(resolution_unit or "").strip() or template_res,
        {},
        config_source="request" if has_request_fields else "template",
    )


def _is_synthetic_upload_path(raw_path: Any = "") -> bool:
    """True for folder-less scoped uploads (direct scope or legacy upload/)."""
    parts = [p for p in str(raw_path or "").replace("\\", "/").split("/") if p]
    if "iseq" in parts:
        idx = parts.index("iseq")
        if len(parts) - idx >= 3:
            rest = parts[idx + 3:]
            return (not rest or rest[0] == "upload" or
                    (len(rest) == 1 and "." in rest[0]))
    return (len(parts) >= 2 and parts[0] == "iseq" and
            re.fullmatch(r"n\d+", parts[1]) is not None and
            (len(parts) == 2 or parts[2] == "upload" or
             (len(parts) == 3 and "." in parts[2])))


def _parse_state_json(raw: Any) -> dict[str, Any]:
    """Parse the optional per-node state JSON widget value; invalid JSON means no state."""
    if isinstance(raw, dict):
        return raw
    if not isinstance(raw, str) or not raw.strip():
        return {}
    try:
        parsed = json.loads(raw)
    except Exception:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _workflow_node_properties(extra_pnginfo: Any, unique_id: Any) -> dict[str, Any]:
    """Find this node's properties inside the EXTRA_PNGINFO workflow, if present."""
    workflow = extra_pnginfo.get("workflow") if isinstance(extra_pnginfo, dict) else None
    nodes = workflow.get("nodes") if isinstance(workflow, dict) else None
    if not isinstance(nodes, list) or unique_id is None:
        return {}
    for node in nodes:
        if isinstance(node, dict) and str(node.get("id")) == str(unique_id):
            props = node.get("properties")
            return props if isinstance(props, dict) else {}
    return {}


def _resolve_saver_state(
    state_json: Any, extra_pnginfo: Any, unique_id: Any
) -> dict[str, Any]:
    """Merge per-node state from workflow properties under the explicit state_json value."""
    props = _workflow_node_properties(extra_pnginfo, unique_id)
    state: dict[str, Any] = {}
    if isinstance(props.get("iseq_saver_state"), dict):
        state.update(props["iseq_saver_state"])
    if isinstance(props.get("iseq_saver_fields"), dict):
        state.setdefault("fields", props["iseq_saver_fields"])
    label = props.get("iseq_source_label") or props.get("source_label")
    if label:
        state.setdefault("source_label", label)
    state.update(_parse_state_json(state_json))
    return state


def _state_base_counts(state: dict[str, Any]) -> dict[str, int | None]:
    """Extract prior cumulative counts; None means the frontend did not supply that base."""
    base = state.get("base") if isinstance(state.get("base"), dict) else {}
    out: dict[str, int | None] = {}
    for key in ("saved", "skipped", "completed"):
        raw = base.get(key, state.get(f"base_{key}"))
        try:
            value = int(raw) if raw is not None else -1
        except (TypeError, ValueError):
            value = -1
        out[key] = value if value >= 0 else None
    return out


def _os_display_name() -> str:
    """Return the OS user display (full) name, or "" when unavailable."""
    try:
        if os.name == "nt":
            import ctypes

            size = ctypes.c_ulong(0)
            secur32 = ctypes.windll.secur32  # type: ignore[attr-defined]
            # NameDisplay = 3; first call sizes the buffer.
            secur32.GetUserNameExW(3, None, ctypes.byref(size))
            if size.value > 1:
                buf = ctypes.create_unicode_buffer(size.value)
                if secur32.GetUserNameExW(3, buf, ctypes.byref(size)):
                    return buf.value.strip()
            return ""
        import pwd

        gecos = pwd.getpwuid(os.getuid()).pw_gecos or ""
        return gecos.split(",")[0].strip()
    except Exception:
        return ""


def os_user_name() -> str:
    """Display name first, account name as fallback; never raises."""
    name = _os_display_name()
    if name:
        return name
    try:
        return getpass.getuser()
    except Exception:
        return ""


def expand_embed_text(
    template: Any,
    *,
    date_str: str = "",
    time_str: str = "",
    counter_value: int = 0,
    filename: str = "",
    index: int = 0,
    source_folder: str = "",
    prompt_text: str = "",
    prompt_name: str = "",
    user: str | None = None,
    year: int | None = None,
) -> str:
    """Expand embed_text variables for one saved file; empty text stays empty."""
    text = str(template or "")
    if not text.strip():
        return ""
    if user is None:
        user = os_user_name()
    if year is None:
        year = time.localtime().tm_year

    def replace_counter(match: re.Match[str]) -> str:
        if counter_value <= 0:
            return ""
        pad = match.group(1)
        value = str(counter_value)
        return value.zfill(int(pad)) if pad else value

    expanded = (
        text.replace("%copyright", "\u00a9")
        .replace("%year", str(year))
        .replace("%user", str(user or ""))
        .replace("%date", date_str)
        .replace("%time", time_str)
        .replace("%filename", filename)
        .replace("%index", str(index))
        .replace("%source_folder", source_folder)
        .replace("%prompt_name", prompt_name)
        .replace("%prompt", prompt_text)
    )
    return _COUNTER_RE.sub(replace_counter, expanded)


def _xmp_description(description: str) -> bytes:
    """Build XMP whose dc:description carries exactly the user text."""
    xmp = (
        '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF '
        'xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
        '<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/">'
        f"<dc:description><rdf:Alt><rdf:li xml:lang=\"x-default\">{_xml_escape(description)}"
        "</rdf:li></rdf:Alt></dc:description></rdf:Description></rdf:RDF></x:xmpmeta>"
    )
    return xmp.encode("utf-8")


def _metadata_save_kwargs(
    out_ext: str,
    save_workflow: bool,
    prompt: Any,
    extra_pnginfo: Any,
    description: str = "",
) -> tuple[dict[str, Any], str, str]:
    """Build PIL kwargs for workflow metadata plus an optional Description.

    Returns save kwargs, the workflow status marker, and the embed status.
    Description is the only user-text field: PNG iTXt, JPEG EXIF plus XMP,
    and WebP XMP. Workflow embedding keeps its existing carriers.
    """
    description = str(description or "")
    embed_status = "disabled" if not description.strip() else ""
    extra = extra_pnginfo if isinstance(extra_pnginfo, dict) else {}
    workflow = extra.get("workflow")
    payload: dict[str, Any] = {}
    if save_workflow:
        if prompt is None:
            try:
                import nodes as comfy_nodes

                prompt = getattr(comfy_nodes, "PROMPT", None)
            except Exception:
                prompt = None
        if prompt is not None:
            payload["prompt"] = prompt
        if workflow is not None:
            payload["workflow"] = workflow
    workflow_status = "disabled" if not save_workflow else ""
    if save_workflow and not payload:
        workflow_status = "unavailable:no_prompt_or_workflow"

    if out_ext == ".png":
        if not payload and not description.strip():
            return {}, workflow_status, embed_status
        metadata = PngInfo()
        if payload:
            if prompt is not None:
                metadata.add_text("prompt", json.dumps(prompt))
            for key, value in extra.items():
                metadata.add_text(str(key), json.dumps(value))
            if workflow is not None and "workflow" not in extra:
                metadata.add_text("workflow", json.dumps(workflow))
            workflow_status = "embedded:png:prompt+workflow"
        if description.strip():
            metadata.add_itxt("Description", description, lang="", tkey="")
            embed_status = "embedded:png:itxt-description"
        return {"pnginfo": metadata}, workflow_status, embed_status

    if out_ext in (".jpg", ".jpeg", ".webp"):
        if not payload and not description.strip():
            return {}, workflow_status, embed_status
        exif = Image.Exif()
        kwargs: dict[str, Any] = {}
        if payload:
            text = json.dumps(payload, ensure_ascii=False)
            exif[0x9286] = b"ASCII\x00\x00\x00" + text.encode("utf-8", errors="replace")
        if description.strip():
            if payload:
                # UserComment already carries the workflow; ImageDescription
                # is the EXIF Description carrier beside the XMP copy.
                exif[0x010E] = description.encode("utf-8", errors="replace")
            else:
                exif[0x9286] = b"UNICODE\x00" + description.encode("utf-16-le", errors="replace")
            kwargs["xmp"] = _xmp_description(description)
            embed_status = (
                "embedded:jpeg:exif+xmp-description"
                if out_ext in (".jpg", ".jpeg")
                else "embedded:webp:xmp-description"
            )
        elif out_ext == ".webp" and payload:
            # Workflow-only WebP keeps the legacy XMP description carrier.
            kwargs["xmp"] = _xmp_description(json.dumps(payload, ensure_ascii=False))
        exif_bytes = exif.tobytes() if len(exif) else b""
        if exif_bytes:
            kwargs["exif"] = exif_bytes
        # JPEG APP1 segments cap near 64KB; oversized metadata is reported.
        if out_ext in (".jpg", ".jpeg") and (
            len(exif_bytes) > 65000 or len(kwargs.get("xmp", b"")) > 65000
        ):
            return {}, "failed:jpeg_exif_too_large", "failed:jpeg_metadata_too_large"
        if payload:
            workflow_status = (
                "embedded:jpeg:exif-user-comment"
                if out_ext in (".jpg", ".jpeg")
                else "embedded:webp:exif+xmp"
            )
        return kwargs, workflow_status, embed_status

    return {}, workflow_status or f"unavailable:format{out_ext}", embed_status or f"unavailable:format{out_ext}"


def _insert_jpeg_xmp(path: str, xmp: bytes) -> None:
    """Insert one XMP APP1 segment; Pillow silently drops JPEG xmp kwargs."""
    with open(path, "rb") as f:
        data = f.read()
    if len(data) < 4 or data[:2] != b"\xff\xd8":
        return
    identifier = b"http://ns.adobe.com/xap/1.0/\x00"
    segment = b"\xff\xe1" + (len(identifier) + len(xmp) + 2).to_bytes(2, "big") + identifier + xmp
    insert_at = 2
    # Keep a leading JFIF APP0 segment first when present.
    if data[2:4] == b"\xff\xe0" and len(data) >= 6:
        app0_len = int.from_bytes(data[4:6], "big")
        if 2 + 2 + app0_len <= len(data):
            insert_at = 2 + 2 + app0_len
    with open(path, "wb") as f:
        f.write(data[:insert_at] + segment + data[insert_at:])


def _write_image_atomic(
    pil_img: Image.Image,
    final_dir: str,
    base_filename: str,
    mode_choice: str,
    save_kwargs: dict[str, Any],
) -> tuple[str, str]:
    """Write via a temp file; unique and skip claim the target atomically with a hard link."""
    stem, ext = os.path.splitext(base_filename)
    tmp_path = os.path.join(final_dir, f".iseq_tmp_{uuid.uuid4().hex}{ext}")
    kwargs = dict(save_kwargs)
    jpeg_xmp = kwargs.pop("xmp", b"") if ext.lower() in (".jpg", ".jpeg") else b""
    try:
        pil_img.save(tmp_path, **kwargs)
        if jpeg_xmp:
            _insert_jpeg_xmp(tmp_path, jpeg_xmp)
        if mode_choice == "overwrite":
            target = os.path.join(final_dir, base_filename)
            os.replace(tmp_path, target)
            return target, "saved"
        dup_idx = 0
        while True:
            name = base_filename if dup_idx == 0 else f"{stem}_{dup_idx}{ext}"
            target = os.path.join(final_dir, name)
            try:
                os.link(tmp_path, target)
                return target, "saved"
            except FileExistsError:
                if mode_choice == "skip":
                    return target, "skipped"
                dup_idx += 1
            except OSError:
                # Filesystems without hard links fall back to a checked rename.
                if os.path.exists(target):
                    if mode_choice == "skip":
                        return target, "skipped"
                    dup_idx += 1
                    continue
                os.replace(tmp_path, target)
                return target, "saved"
    finally:
        try:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
        except OSError:
            pass


# --- Path, Formatting & Payload Helpers ---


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
    """Replace each illegal filename character with one underscore; never delete or compress."""
    cleaned = _INVALID_SEGMENT_RE.sub("_", str(raw or "")).strip()
    cleaned = cleaned.replace("/", "_").replace("\\", "_")
    if cleaned in (".", ".."):
        cleaned = "_" * len(cleaned)
    elif cleaned.endswith("."):
        cleaned = cleaned[:-1] + "_"
    return cleaned if cleaned else fallback


def _normalize_rel_prefix(
    raw_prefix: str, date_str: str, time_str: str, source_folder: str = ""
) -> str:
    """Expand prefix variables including %source_folder; nothing is appended implicitly."""
    expanded = (
        str(raw_prefix or "")
        .replace("%source_folder", source_folder)
        .replace("%date", date_str)
        .replace("%time", time_str)
        .replace("\\", "/")
    )
    parts: list[str] = []
    for seg in expanded.split("/"):
        s = _sanitize_segment(seg)
        if not s or s == ".":
            continue
        parts.append(s)
    return "/".join(parts)


def _format_file_size(num_bytes: int) -> str:
    val = float(max(0, int(num_bytes)))
    for unit in ("B", "KB", "MB", "GB"):
        if val < 1024.0 or unit == "GB":
            return f"{int(val)} B" if unit == "B" else f"{val:.2f} {unit}"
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
    ampm = "AM" if lt.tm_hour < 12 else "PM"
    hour12 = lt.tm_hour % 12 or 12
    return f"{lt.tm_mon}/{lt.tm_mday}/{lt.tm_year}, {hour12}:{lt.tm_min:02d} {ampm}"


def _merge_report_history(
    state_history: Any, history_items: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Merge frontend cumulative history with this run, keeping global seq numbers."""
    merged: list[dict[str, Any]] = []
    if isinstance(state_history, list):
        for raw in state_history:
            if not isinstance(raw, dict):
                continue
            path = str(raw.get("path") or raw.get("fullPath") or raw.get("full_path") or "")
            filename = str(raw.get("filename") or raw.get("fileName") or raw.get("file_name") or "")
            if not filename and path:
                filename = os.path.basename(path.replace("\\", "/"))
            if not filename and not path:
                continue
            try:
                seq = int(raw.get("seq") or 0)
            except (TypeError, ValueError):
                seq = 0
            merged.append(
                {
                    "seq": seq,
                    "step": int(raw.get("step") or 0) if str(raw.get("step") or "").isdigit() else 0,
                    "sub": int(raw.get("sub") or 0) if str(raw.get("sub") or "").isdigit() else 0,
                    "filename": filename,
                    "path": path.replace("\\", "/"),
                    "status": "skipped" if str(raw.get("status") or "").lower() == "skipped" else "saved",
                    "timestamp": int(raw.get("timestamp") or raw.get("savedAt") or raw.get("saved_at") or 0),
                }
            )
    # Legacy entries without seq take their chronological position.
    next_seq = 1
    for entry in merged:
        if entry["seq"] <= 0:
            entry["seq"] = next_seq
        next_seq = max(next_seq, entry["seq"] + 1)
    for item in history_items:
        path = str(item.get("path") or "").replace("\\", "/")
        step = int(item.get("step") or 0)
        sub = int(item.get("sub") or 0)
        existing = None
        for entry in merged:
            if path and entry["path"] == path:
                existing = entry
                break
            if step > 0 and entry["step"] == step and entry["sub"] == sub:
                existing = entry
                break
        record = {
            "seq": existing["seq"] if existing else next_seq,
            "step": step,
            "sub": sub,
            "filename": str(item.get("filename") or os.path.basename(path)),
            "path": path,
            "status": str(item.get("status") or "saved"),
            "timestamp": int(item.get("timestamp") or 0),
        }
        if existing:
            existing.update(record)
        else:
            merged.append(record)
            next_seq += 1
    return sorted(merged, key=lambda entry: entry["seq"])


def build_saver_report(
    all_values: dict[str, str], history: list[dict[str, Any]]
) -> str:
    """Plain-text report with every Image and Status field, ignoring display toggles."""
    lines = ["ImageSeq Saver Report", "", "[Image]"]
    for key, label in ALL_IMAGE_FIELD_DEFS:
        lines.append(f"{label}: {all_values.get(key, DEFAULT_NA_TEXT)}")
    lines.extend(["", "[Status]"])
    for key, label in ALL_STATUS_FIELD_DEFS:
        lines.append(f"{label}: {all_values.get(key, DEFAULT_NA_TEXT)}")
    lines.extend(["", "[History]"])
    if not history:
        lines.append("(none)")
    for entry in history:
        stamp = int(entry.get("timestamp") or 0)
        when = (
            time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(stamp / 1000))
            if stamp > 0
            else "-"
        )
        lines.append(
            f"#{entry.get('seq', 0)} {entry.get('filename', '')} {when} "
            f"{entry.get('path', '')} {entry.get('status', 'saved')}"
        )
    return "\n".join(lines) + "\n"


def _build_display_payload(
    *,
    cfg: dict[str, Any],
    history_items: list[dict[str, Any]],
    delta_saved: int,
    delta_skipped: int,
    cumulative_saved: int,
    cumulative_skipped: int,
    cumulative_completed: int,
    counts_cumulative_known: bool,
    total_count: int,
    next_counter: int,
    source_folder: str,
    metadata_status: str,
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
    report_history: list[dict[str, Any]] | None = None,
    embed_status: str = "disabled",
    source_path: str = "",
) -> dict[str, Any]:
    """Build the UI payload; delta_* is this run, cumulative_* adds the supplied base counts."""
    na_text = cfg.get("na_text", DEFAULT_NA_TEXT)
    res_unit = cfg.get("resolution_unit", DEFAULT_RESOLUTION_UNIT)

    last_item = history_items[-1] if history_items else {}
    primary_path = str(last_item.get("path") or "")
    primary_norm = primary_path.replace("\\", "/")
    primary_name = os.path.basename(primary_path) if primary_path else na_text
    _, primary_ext = os.path.splitext(primary_path)
    loc_dir = os.path.dirname(primary_norm) if primary_path else na_text
    saved_paths = [i["path"] for i in history_items if i["status"] == "saved"]
    skipped_paths = [i["path"] for i in history_items if i["status"] == "skipped"]

    status_msg = (
        f"Saved {delta_saved} (skipped {delta_skipped})"
        if delta_skipped > 0
        else f"Saved {delta_saved} file(s)"
    )
    res_text = f"{last_w} x {last_h} {res_unit}" if last_w > 0 and last_h > 0 else na_text
    size_text = (
        f"{_format_file_size(last_size_bytes)} ({last_size_bytes:,} bytes)"
        if primary_path
        else na_text
    )
    effective_ext = (primary_ext or out_ext or "").lstrip(".").lower()
    format_text = effective_ext.upper() if effective_ext else na_text
    type_text = _format_file_type(primary_ext or out_ext, na_text) if primary_path else na_text
    created_text = _format_created_timestamp(last_mtime) if primary_path else na_text
    workflow_text = "Enabled" if save_workflow else "Disabled"
    extra_text = f"Mode: {mode_choice} | Index: {safe_index}" + (
        f" | Counter: {safe_counter}" if safe_counter > 0 else ""
    )
    completed_text = (
        f"{cumulative_completed} / {total_count}" if total_count > 0 else str(cumulative_completed)
    )

    all_values: dict[str, str] = {
        "file_name": primary_name,
        "file_type": type_text,
        "location": loc_dir,
        "full_path": primary_norm if primary_path else na_text,
        "resolution": res_text,
        "file_size": size_text,
        "created": created_text,
        "color_mode": last_color_mode if primary_path else na_text,
        "status_text": status_msg,
        "saved_count": str(cumulative_saved),
        "completed_count": str(cumulative_completed),
        "index": str(safe_index),
        "counter": str(safe_counter),
        "completed_text": completed_text,
        "total_text": str(total_count) if total_count > 0 else na_text,
        "skipped_count": str(cumulative_skipped),
        "overwrite_mode": mode_choice,
        "format": format_text,
        "quality": str(safe_quality),
        "save_workflow": workflow_text,
        "extra_info": extra_text,
    }

    image_items = [
        {"key": f["key"], "label": f["label"], "value": all_values.get(f["key"], na_text)}
        for f in cfg.get("image_fields", [])
    ]
    status_items = [
        {"key": f["key"], "label": f["label"], "value": all_values.get(f["key"], na_text)}
        for f in cfg.get("status_fields", [])
    ]

    return {
        "text": [primary_path],
        "image_path": [primary_path] if primary_path else [],
        "file_name": [primary_name],
        "file_type": [type_text],
        "location": [loc_dir],
        "full_path": [primary_norm if primary_path else na_text],
        "resolution": [res_text],
        "file_size": [size_text],
        "size_bytes": [last_size_bytes],
        "created": [created_text],
        "color_mode": [all_values["color_mode"]],
        "index": [safe_index],
        "counter": [safe_counter],
        "next_counter": [next_counter],
        # Legacy names keep their this-run delta meaning; use delta_*/cumulative_* explicitly.
        "saved_count": [delta_saved],
        "skipped_count": [delta_skipped],
        "delta_saved": [delta_saved],
        "delta_skipped": [delta_skipped],
        "delta_completed": [delta_saved + delta_skipped],
        "cumulative_saved": [cumulative_saved],
        "cumulative_skipped": [cumulative_skipped],
        "cumulative_completed": [cumulative_completed],
        "completed_count": [cumulative_completed],
        "counts_cumulative_known": [counts_cumulative_known],
        "total_count": [total_count],
        "batch_total": [total_count],
        "source_folder": [source_folder],
        "source_name": [os.path.basename(source_path) if source_path else ""],
        "source_path": [source_path],
        "saved_paths": [saved_paths],
        "skipped_paths": [skipped_paths],
        "history_items": [history_items],
        "metadata_embedded": [metadata_status],
        "save_workflow_status": [metadata_status],
        "config_source": [cfg.get("config_source", "template")],
        "overwrite_mode": [mode_choice],
        "format": [format_text],
        "quality": [safe_quality],
        "save_workflow": [workflow_text],
        "extra_info": [extra_text],
        "status_text": [status_msg],
        "completed_text": [completed_text],
        "total_text": [all_values["total_text"]],
        "na_text": [na_text],
        "display_schema": [json.dumps({"image": image_items, "status": status_items})],
        "report_text": [build_saver_report(all_values, report_history or [])],
        "embed_text_status": [embed_status],
        "counter_used": [safe_counter],
    }


# --- Node Definition ---


class ImageSeqSaver:
    """Save batch images using filename templates; pass IMAGE through with a REPORT."""

    CATEGORY = "image/sequencer"
    FUNCTION = "save"
    RETURN_TYPES = ("IMAGE", "STRING")
    RETURN_NAMES = ("IMAGE", "REPORT")
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "images": ("IMAGE", {"tooltip": "Images to save; a batch saves every image."}),
                "directory": ("STRING", {"default": "", "tooltip": "Source folder: wire Loader DIRECTORY here for %source_folder."}),
                "index": ("INT", {"default": 0, "min": 0, "max": 999999, "step": 1, "tooltip": "Current frame index: wire Queuer INDEX here."}),
                "counter": ("INT", {"default": 1, "min": 0, "max": 999999, "step": 1, "tooltip": "Counter seed: edit to reset next | 0 = off."}),
                "prefix": ("STRING", {"default": "images/%date/%source_folder", "tooltip": "Subfolder under output/. %source_folder %date %time %index %counter"}),
                "suffix": ("STRING", {"default": "_generated", "tooltip": "Text for %suffix in filename_template."}),
                "filename_template": ("STRING", {"default": "%filename%suffix", "tooltip": "File name. %filename %suffix %index %counter %counter<N> %date %time"}),
                # Parameter order after filename_template is fixed:
                # embed_text, overwrite_mode, format, quality, and
                # save_workflow always last. Old workflows migrate their
                # saved widget values by name on load (date_override,
                # removed in 1.1.1, is dropped).
                "embed_text": (
                    "STRING",
                    {
                        "default": "",
                        "multiline": True,
                        "tooltip": (
                            "Embedded info. Vars: %copyright %year %user "
                            "%date %time %counter %filename %source_folder %index %prompt_name %prompt "
                            "(%user = OS display name)"
                        ),
                    },
                ),
                "overwrite_mode": (
                    ["unique", "overwrite", "skip"],
                    {"default": "unique", "tooltip": "unique: _1/_2 | overwrite: replace | skip: keep | Hold: overwrite"},
                ),
                "format": (["original", "png", "jpg", "webp"], {"default": "original", "tooltip": "original keeps the source format; or convert to png/jpg/webp."}),
                "quality": ("INT", {"default": 95, "min": 1, "max": 100, "step": 1, "tooltip": "JPG/WebP quality; ignored for PNG/original PNG."}),
                "save_workflow": ("BOOLEAN", {"default": False, "tooltip": "Embed prompt+workflow in the saved image (PNG full; JPG/WebP backend-dependent)."}),
            },
            "optional": {
                # Per-node state JSON: source_label, fields, base counts, and total.
                "state_json": ("STRING", {"default": "", "tooltip": "Internal saver state; managed by the node."}),
            },
            "hidden": {
                "prompt": "PROMPT",
                "extra_pnginfo": "EXTRA_PNGINFO",
                "unique_id": "UNIQUE_ID",
            },
        }

    def save(
        self,
        images: Any,
        directory: str,
        index: int,
        counter: int,
        prefix: str,
        suffix: str,
        filename_template: str,
        embed_text: str = "",
        overwrite_mode: str = "unique",
        format: str = "original",
        quality: int = 95,
        save_workflow: bool = False,
        state_json: str = "",
        image_path: str | None = None,
        prompt: Any = None,
        extra_pnginfo: Any = None,
        unique_id: Any = None,
    ) -> dict[str, Any]:
        if images is None:
            raise ValueError("No images provided.")

        state = _resolve_saver_state(state_json, extra_pnginfo, unique_id)
        cfg = render_saver_fields(
            state.get("fields") if isinstance(state.get("fields"), dict) else None,
            na_text=str(state.get("na_text") or ""),
            resolution_unit=str(state.get("resolution_unit") or ""),
        )

        now = time.localtime()
        # %date is always today: prefix decides whether a date layer
        # exists at all (images/%date/%source_folder keeps one,
        # videos/%source_folder has none). No date_override parameter.
        effective_date = time.strftime("%Y-%m-%d", now)
        time_str = time.strftime("%H%M%S", now)

        # A wired DIRECTORY is a folder, never the source file: member
        # inference (Queuer slot + Loader sequence + index) names the frame.
        raw_directory = str(directory or image_path or "").replace("\r", "").replace("\n", "")
        prompt_folder_directory = directory_input_is_prompt_folder(
            prompt, unique_id, raw_directory,
        )
        clean_path = resolve_source_path(
            raw_directory,
            prompt, unique_id, ("images",), max(0, int(index)),
            directory_is_label_only=prompt_folder_directory,
        )
        orig_stem, orig_ext, path_source_folder = DEFAULT_STEM, "", ""
        if clean_path:
            norm_source_path = os.path.abspath(os.path.expanduser(clean_path))
            stem_raw, ext_raw = os.path.splitext(os.path.basename(norm_source_path))
            orig_stem = _sanitize_segment(stem_raw, fallback=DEFAULT_STEM)
            orig_ext = ext_raw.lower()
            parent_dir = os.path.dirname(norm_source_path)
            if parent_dir and parent_dir != norm_source_path and not _is_synthetic_upload_path(norm_source_path):
                path_source_folder = _sanitize_segment(os.path.basename(parent_dir))
        prompt_entry = resolve_member_prompt(prompt, unique_id, ("images",), max(0, int(index)))
        if not clean_path and prompt_entry["name"]:
            orig_stem = _sanitize_segment(prompt_entry["name"], fallback=DEFAULT_STEM)
        # A checkpoint source label wins over the current path so moved folders keep one output folder.
        # Pure txt2img: DIRECTORY carries the prompt folder and no source
        # file exists, so the folder leaf itself is %source_folder. The
        # shared prompts root is not a project name and stays empty.
        directory_leaf = os.path.basename(raw_directory.strip().replace("\\", "/").rstrip("/"))
        directory_source_folder = (
            _sanitize_segment(directory_leaf)
            if prompt_folder_directory and directory_leaf.casefold() != "prompts"
            else ""
        )
        state_label = _sanitize_segment(str(state.get("source_label") or "").strip())
        if state_label in ("upload", "iseq") and _is_synthetic_upload_path(clean_path):
            state_label = ""
        source_folder = state_label or path_source_folder or directory_source_folder

        fmt_choice = str(format or "original").lower()
        out_ext = (
            (orig_ext if orig_ext in (".png", ".jpg", ".jpeg", ".webp") else ".png")
            if fmt_choice == "original"
            else f".{fmt_choice}"
        )
        clean_suffix = _INVALID_SEGMENT_RE.sub("_", str(suffix or "")).strip()
        clean_suffix = clean_suffix.replace("/", "_").replace("\\", "_")
        if clean_suffix and not clean_suffix.startswith(("_", "-")):
            clean_suffix = f"_{clean_suffix}"

        safe_index = max(0, int(index))
        # The counter widget is a seed; the frontend internal next value
        # travels in state_json and is never written back to the widget.
        safe_counter = max(0, int(counter))
        raw_next = state.get("counter_next")
        if isinstance(raw_next, (int, float)) and not isinstance(raw_next, bool) and raw_next >= 0:
            safe_counter = int(raw_next)
        template_str = str(filename_template or "%filename%suffix").strip() or "%filename%suffix"
        has_counter_token = bool(_COUNTER_RE.search(template_str))

        def render_stem(counter_value: int) -> str:
            def replace_counter(match: re.Match[str]) -> str:
                if counter_value <= 0:
                    return ""
                pad = match.group(1)
                value = str(counter_value)
                return value.zfill(int(pad)) if pad else value

            rendered = (
                template_str.replace("%filename", orig_stem)
                .replace("%source_folder", source_folder)
                .replace("%suffix", clean_suffix)
                .replace("%index", str(safe_index))
                .replace("%date", effective_date)
                .replace("%time", time_str)
                .replace("%prompt_name", prompt_entry["name"])
            )
            rendered = _COUNTER_RE.sub(replace_counter, rendered)
            if counter_value > 0 and not has_counter_token:
                rendered = f"{rendered}_{str(counter_value).zfill(4)}"
            base = os.path.basename(rendered.replace("\\", "/"))
            return _sanitize_segment(base, fallback=f"{orig_stem}{clean_suffix}" or "output")

        out_root = os.path.normpath(folder_paths.get_output_directory())
        rel_prefix = _normalize_rel_prefix(prefix, effective_date, time_str, source_folder)
        final_dir = os.path.normpath(os.path.join(out_root, rel_prefix)) if rel_prefix else out_root
        if not _is_within_directory(final_dir, out_root):
            raise ValueError(f"Saver prefix resolves outside the output directory: {prefix!r}")
        os.makedirs(final_dir, exist_ok=True)

        safe_quality = clamp(int(quality), 1, 100)
        mode_choice = str(overwrite_mode or "unique").lower()
        if mode_choice not in ("unique", "overwrite", "skip"):
            mode_choice = "unique"
        # Hold forces overwrite through state, never by rewriting the widget.
        override = str(state.get("overwrite_mode_override") or "").lower()
        if override in ("unique", "overwrite", "skip"):
            mode_choice = override

        if hasattr(images, "shape") and len(getattr(images, "shape")) == 4:
            batch_len = int(images.shape[0])
        elif hasattr(images, "__len__"):
            batch_len = len(images)
        else:
            batch_len = 1

        metadata_status = "disabled"
        embed_status = "disabled"
        history_items: list[dict[str, Any]] = []
        last_w = last_h = last_size_bytes = 0
        last_color_mode = ""
        last_mtime = time.time()

        for sub in range(batch_len):
            img_tensor = (
                images[sub]
                if (hasattr(images, "__getitem__") and batch_len > 1)
                or (hasattr(images, "ndim") and images.ndim == 4)
                else images
            )
            if hasattr(img_tensor, "ndim") and img_tensor.ndim == 4 and batch_len == 1:
                img_tensor = img_tensor[0]
            img_np = (img_tensor.detach().cpu().numpy() * 255.0).clip(0, 255).astype(np.uint8)
            pil_img = Image.fromarray(img_np)
            last_w, last_h = pil_img.size

            # Counter 0 disables counter naming; otherwise each batch item advances it by one.
            counter_value = safe_counter + sub if safe_counter > 0 else 0
            stem = render_stem(counter_value)
            batch_suffix = f"_{sub}" if batch_len > 1 and counter_value <= 0 else ""
            base_filename = f"{stem}{batch_suffix}{out_ext}"

            description = expand_embed_text(
                embed_text,
                date_str=effective_date,
                time_str=time_str,
                counter_value=counter_value,
                filename=base_filename,
                index=safe_index,
                source_folder=source_folder,
                prompt_text=prompt_entry["prompt"],
                prompt_name=prompt_entry["name"],
            )
            metadata_kwargs, metadata_status, embed_status = _metadata_save_kwargs(
                out_ext, bool(save_workflow), prompt, extra_pnginfo, description
            )
            save_kwargs: dict[str, Any] = dict(metadata_kwargs)
            if out_ext in (".jpg", ".jpeg"):
                if pil_img.mode not in ("RGB", "L"):
                    pil_img = pil_img.convert("RGB")
                save_kwargs["quality"] = safe_quality
            elif out_ext == ".webp":
                save_kwargs["quality"] = safe_quality
            last_color_mode = pil_img.mode

            save_path, status = _write_image_atomic(
                pil_img, final_dir, base_filename, mode_choice, save_kwargs
            )
            try:
                st = os.stat(save_path)
                last_size_bytes, last_mtime = int(st.st_size), float(st.st_mtime)
            except OSError:
                last_size_bytes = 0
            history_items.append(
                {
                    "step": safe_index,
                    "sub": sub,
                    "batch_index": sub,
                    "path": save_path.replace("\\", "/"),
                    "filename": os.path.basename(save_path),
                    "status": status,
                    "counter": counter_value,
                    "source_folder": source_folder,
                    "size_bytes": last_size_bytes,
                    "width": last_w,
                    "height": last_h,
                    "format": out_ext.lstrip("."),
                    "metadata_embedded": metadata_status if status == "saved" else "skipped",
                    "embed_text_status": embed_status if status == "saved" else "skipped",
                    "timestamp": int(last_mtime * 1000),
                }
            )
            if status == "saved":
                print(f"[ImageSeqSaver] Saved to: {save_path}")

        delta_saved = sum(1 for i in history_items if i["status"] == "saved")
        delta_skipped = sum(1 for i in history_items if i["status"] == "skipped")
        base = _state_base_counts(state)
        # Skip counts as completed; cumulative values need the frontend-supplied base counts.
        cumulative = {
            "saved": (base["saved"] or 0) + delta_saved,
            "skipped": (base["skipped"] or 0) + delta_skipped,
            "completed": (base["completed"] or 0) + delta_saved + delta_skipped,
        }
        counts_known = all(v is not None for v in base.values())
        try:
            total_count = max(0, int(state.get("total") or 0))
        except (TypeError, ValueError):
            total_count = 0
        next_counter = safe_counter + batch_len if safe_counter > 0 else 0
        register_sources(files=[i["path"] for i in history_items])

        ui_payload = _build_display_payload(
            cfg=cfg,
            history_items=history_items,
            delta_saved=delta_saved,
            delta_skipped=delta_skipped,
            cumulative_saved=cumulative["saved"],
            cumulative_skipped=cumulative["skipped"],
            cumulative_completed=cumulative["completed"],
            counts_cumulative_known=counts_known,
            total_count=total_count,
            next_counter=next_counter,
            source_folder=source_folder,
            metadata_status=metadata_status,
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
            report_history=_merge_report_history(state.get("history"), history_items),
            embed_status=embed_status,
            source_path=clean_path,
        )
        report = ui_payload["report_text"][0]
        return {"ui": ui_payload, "result": (images, report)}


NODE_CLASS_MAPPINGS = {"ImageSeqSaver": ImageSeqSaver}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqSaver": "ImageSeq Saver"}