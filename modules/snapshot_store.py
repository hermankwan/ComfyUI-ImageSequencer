# © 2027 Herman Kwan | Released under the MIT License
# modules/snapshot_store.py
# Pure snapshot schema v2 store logic: name code, normalization, v1 migration, version lock.
# @layer backend
# @version v1.1.2.20261229.1 | @date 2026-12-29 | Prompt pending clear schema and preservation guard

from __future__ import annotations

import copy
import json
import os
import re
import threading
from datetime import datetime
import time
import unicodedata
from pathlib import Path
from typing import Any

try:
    from .atomic_file import write_text_atomic
except ImportError:  # Standalone load: unit tests exec this file directly.
    import importlib.util as _ilu

    _atomic_spec = _ilu.spec_from_file_location(
        "_iseq_atomic_file", Path(__file__).with_name("atomic_file.py"))
    _atomic_mod = _ilu.module_from_spec(_atomic_spec)
    _atomic_spec.loader.exec_module(_atomic_mod)
    write_text_atomic = _atomic_mod.write_text_atomic

SCHEMA = 2
SECTIONS = ("queuer", "loader", "viewer", "saver", "timer")
_ROLES = ("loader", "queuer", "viewer", "timer", "saver")


def normalize_workflow_name(raw: Any = "") -> str:
    text = str(raw or "").strip().strip("*").strip().replace("\\", "/")
    text = text.split("/")[-1].strip()
    text = re.sub(r"\.json$", "", text, flags=re.IGNORECASE).strip()
    if not text or text.lower() in ("undefined", "null", "workflow"):
        return "Unsaved Workflow"
    return unicodedata.normalize("NFC", text)


_UNSAVED_PLACEHOLDER_RE = re.compile(r"^unsaved workflow(?: \(\d+\))?$", re.IGNORECASE)


def is_unsaved_placeholder_path(raw: Any = "") -> bool:
    """Host placeholder for a never-saved workflow, e.g. workflows/Unsaved Workflow.json."""
    text = str(raw or "").strip().replace("\\", "/").rstrip("/")
    base = text.split("/")[-1].strip().strip("*").strip()
    base = re.sub(r"\.json$", "", base, flags=re.IGNORECASE).strip()
    return bool(_UNSAVED_PLACEHOLDER_RE.fullmatch(base))


def real_bound_path(raw: Any = "") -> str:
    """Bound path only when it names a real saved file; placeholder means unsaved."""
    if is_unsaved_placeholder_path(raw):
        return ""
    return normalize_bound_path(raw)


def fnv1a_utf8(text: str = "") -> str:
    h = 0x811C9DC5
    for byte in str(text).encode("utf-8"):
        h ^= byte
        h = (h * 0x01000193) & 0xFFFFFFFF
    return f"{h:08x}"


def compute_name_code(workflow_name: Any = "") -> str:
    return fnv1a_utf8(normalize_workflow_name(workflow_name))


def _num(value: Any, fallback: float = 0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return fallback


def _int(value: Any, fallback: int = 0) -> int:
    return int(_num(value, fallback))


def _str(value: Any) -> str:
    return str(value or "").strip()


def _obj(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _saved_at_ms(v: dict[str, Any]) -> str:
    """saved_at is epoch milliseconds; legacy date strings parse back to ms."""
    for key in ("saved_at", "savedAt", "timestamp"):
        n = _num(v.get(key))
        if n > 0:
            return str(int(n))
    raw = _str(v.get("saved_at") or v.get("savedAt") or v.get("created"))
    for fmt in ("%m/%d/%Y, %I:%M %p", "%m/%d/%Y, %I:%M:%S %p", "%Y-%m-%d %H:%M:%S"):
        try:
            return str(int(datetime.strptime(raw, fmt).timestamp() * 1000))
        except ValueError:
            continue
    return ""


def normalize_path(raw: Any = "") -> str:
    return unicodedata.normalize("NFC", _str(raw).replace("\\", "/").rstrip("/"))


def canonical_node_uid(raw: Any, role: str = "") -> str:
    text = _str(raw)
    roles = ([role.lower()] if role else []) + [r for r in _ROLES if r != role.lower()]
    changed = True
    while changed and text:
        changed = False
        for r in roles:
            m = re.match(rf"^{r}[:_]", text, flags=re.IGNORECASE)
            if m:
                text = text[m.end():]
                changed = True
    return re.sub(r"[^A-Za-z0-9]+", "", text)


def is_synthetic_upload_path(raw_path: Any = "") -> bool:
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


def source_label_for(directory: str = "", files: list | None = None) -> str:
    if is_synthetic_upload_path(directory):
        return ""
    parts = [p for p in normalize_path(directory).split("/") if p]
    if parts:
        return parts[-1]
    first = ""
    if files:
        f0 = files[0]
        first = normalize_path(f0.get("rel") or f0.get("path") if isinstance(f0, dict) else f0)
    if is_synthetic_upload_path(first):
        return ""
    parts = [p for p in first.split("/") if p]
    return parts[-2] if len(parts) >= 2 else ""


def prompt_source_label_for(prompt_directory: str = "") -> str:
    """Pure-txt2img label: prompt folder leaf, except the shared prompts root."""
    parts = [p for p in normalize_path(prompt_directory).split("/") if p]
    leaf = parts[-1] if parts else ""
    return "" if leaf.casefold() == "prompts" else leaf


def normalize_file_entry(raw: Any, directory: str = "") -> dict[str, Any] | None:
    directory = normalize_path(directory)
    path = rel = ""
    size = mtime = None
    if isinstance(raw, str):
        path = normalize_path(raw)
    elif isinstance(raw, dict):
        path = normalize_path(raw.get("path") or raw.get("fullPath") or raw.get("full_path"))
        rel = normalize_path(raw.get("rel") or raw.get("relativePath") or raw.get("relative_path"))
        size = raw.get("size", raw.get("size_bytes", raw.get("sizeBytes")))
        mtime = raw.get("mtime", raw.get("modified"))
        if not path and not rel and raw.get("filename"):
            rel = normalize_path(raw["filename"])
        if not path and rel and directory:
            path = f"{directory}/{rel}"
    if not rel and path:
        rel = path[len(directory) + 1:] if directory and path.startswith(directory + "/") else path.split("/")[-1]
    if not rel:
        return None
    entry: dict[str, Any] = {
        "rel": rel,
        "size": None if size is None else max(0, _int(size)),
        "mtime": None if mtime is None else _num(mtime),
    }
    if path and (not directory or path != f"{directory}/{rel}"):
        entry["path"] = path
    return entry


def normalize_files(raw_files: Any, directory: str = "") -> list[dict[str, Any]]:
    if not isinstance(raw_files, list):
        return []
    return [e for e in (normalize_file_entry(f, directory) for f in raw_files) if e]


def sequence_signature(files: list | None = None) -> str:
    normalized = normalize_files(files or [])
    if not normalized:
        return ""
    return fnv1a_utf8("\n".join(f"{f['rel']}|{'' if f['size'] is None else f['size']}" for f in normalized))


# --- Member parameters (#8): whitelist mirrors web/js/core/member_params.js ---
# An invalid key is dropped so restore falls back to the widget for that key
# only; the whole section is never rejected and old snapshots stay compatible.
_MEMBER_PARAM_SPECS: dict[str, dict[str, tuple]] = {
    "queuer": {
        "delay_sec": ("float", 0, 3600),
        "uniform_max_side": ("bool",),
        "target_max_side": ("int", 64, 8192),
        "proportional_only": ("bool",),
    },
    "loader": {
        "directory": ("string", 4096),
        "include_subfolders": ("bool",),
        "file_types": ("enum", ("all", "png", "jpg", "webp", "bmp", "gif", "tiff")),
        "sort_order": ("enum", ("natural", "name", "type", "size", "modified_time")),
        "output_method": ("enum", ("sequence", "image")),
        "prompt_directory": ("string", 4096),
    },
    "saver": {
        "counter": ("int", 0, 999999),
        "prefix": ("string", 4096),
        "suffix": ("string", 4096),
        "filename_template": ("string", 4096),
        "embed_text": ("string", 100000),
        "overwrite_mode": ("enum", ("unique", "overwrite", "skip")),
        "format": ("enum", ("original", "png", "jpg", "webp")),
        "quality": ("int", 1, 100),
        "save_workflow": ("bool",),
    },
    "timer": {"total_counts": ("int", 0, 999999)},
    "viewer": {"compare_mode": ("enum", ("off", "wipe", "toggle"))},
}


def normalize_member_params(section: str, raw: Any = None) -> dict[str, Any]:
    specs = _MEMBER_PARAM_SPECS.get(_str(section).lower())
    if not specs or not isinstance(raw, dict):
        return {}
    # Pre-1.1.1 snapshots froze the Timer total as total_images; a frozen
    # Saver date_override has no spec left and is dropped by the whitelist.
    if _str(section).lower() == "timer" and "total_counts" not in raw \
            and "total_images" in raw:
        raw = {**raw, "total_counts": raw["total_images"]}
    out: dict[str, Any] = {}
    for key, spec in specs.items():
        if key not in raw:
            continue
        value = raw[key]
        kind = spec[0]
        if kind == "bool":
            if isinstance(value, bool):
                out[key] = value
        elif kind == "string":
            if isinstance(value, str) and len(value) <= spec[1]:
                out[key] = value
        elif kind == "enum":
            if value in spec[1]:
                out[key] = value
        elif kind in ("int", "float"):
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                continue
            if kind == "int" and not float(value).is_integer():
                continue
            if spec[1] <= value <= spec[2]:
                out[key] = int(value) if kind == "int" else float(value)
    return out


def _params_field(section: str, base: dict[str, Any], fallback: dict[str, Any] | None = None) -> dict[str, Any]:
    params = {**normalize_member_params(section, fallback), **normalize_member_params(section, base.get("params"))}
    return {"params": params} if params else {}


def _normalize_prompt_items(raw: Any) -> list[dict[str, str]]:
    return [
        {"name": _str(e.get("name")), "prompt": _str(e.get("prompt"))}
        for e in raw if isinstance(e, dict) and _str(e.get("prompt")).strip()
    ] if isinstance(raw, list) else []


def _pending_prompt(section: dict[str, Any]) -> dict[str, Any] | None:
    # A pending prompt clear keeps folder/file/items beside empty active fields.
    if not section.get("prompt_pending_clear") or section.get("prompt_cleared"):
        return None
    directory = normalize_path(section.get("pending_prompt_directory", ""))
    items = _normalize_prompt_items(section.get("pending_prompt_items"))
    if not directory and not items:
        return None
    return {"directory": directory, "file": _str(section.get("pending_prompt_file", "")), "items": items}


def normalize_loader_section(payload: Any = None) -> dict[str, Any]:
    base = _obj(payload)
    seq = _obj(base.get("sequence"))
    pending_raw = base.get("pending_clear", base.get("pendingClear"))
    pending_seq = _obj(_obj(pending_raw).get("sequence") or pending_raw)
    is_pending = bool(
        base.get("pending")
        or _obj(pending_raw).get("markedForDelete")
        or _obj(pending_raw).get("marked_for_delete")
        or (pending_raw and pending_seq)
    )
    active = pending_seq if is_pending and pending_seq else seq
    directory = normalize_path(active.get("directory", base.get("directory", "")))
    raw_files = (
        active.get("files") or active.get("items") or base.get("files") or base.get("items")
        or active.get("uploadedFiles") or active.get("uploaded_files") or []
    )
    files = normalize_files(raw_files, directory)
    # Prompt items freeze with the section/checkpoint like the image manifest.
    # An explicit prompt clear is recorded so a checkpoint cannot resurrect
    # the folder; a merely empty field is stale data (mirrors snapshot.js).
    prompt_cleared = bool(active.get("prompt_cleared", base.get("prompt_cleared")))
    # Pending prompts ride beside empty active fields; a permanent clear or
    # an explicitly loaded folder drops them, so they never refill active.
    pending_prompt = _pending_prompt({
        "prompt_pending_clear": bool(active.get("prompt_pending_clear", base.get("prompt_pending_clear"))),
        "prompt_cleared": prompt_cleared,
        "pending_prompt_directory": active.get("pending_prompt_directory") or base.get("pending_prompt_directory", ""),
        "pending_prompt_file": active.get("pending_prompt_file") or base.get("pending_prompt_file", ""),
        "pending_prompt_items": active.get("pending_prompt_items") or base.get("pending_prompt_items") or [],
    })
    active_prompt_dir = normalize_path(active.get("prompt_directory") or base.get("prompt_directory", ""))
    active_prompt_items = _normalize_prompt_items(
        active.get("prompt_items") or base.get("prompt_items") or base.get("promptItems") or [])
    live_pending = pending_prompt if pending_prompt and not active_prompt_dir and not active_prompt_items else None
    prompt_items = [] if prompt_cleared or live_pending else active_prompt_items
    # A cleared Loader keeps no counts; stale total/index must not look like a sequence.
    prompt_directory = "" if prompt_cleared or live_pending else (
        active_prompt_dir or normalize_path(_obj(base.get("params")).get("prompt_directory", "")))
    prompt_file = "" if prompt_cleared or live_pending else _str(active.get("prompt_file") or base.get("prompt_file", ""))
    has_sequence = bool(directory or files or prompt_items or prompt_directory or live_pending)
    # A stored section carries source_kind at the top level; keep it on re-normalize.
    kind_raw = _str(
        active.get("source_kind") or active.get("sourceKind") or active.get("sourceType")
        or base.get("source_kind") or base.get("sourceKind") or base.get("sourceType")
    )
    stored_label = _str(active.get("source_label") or active.get("sourceLabel") or base.get("source_label"))
    explicit_label = "" if kind_raw in ("upload", "uploaded") and stored_label in ("upload", "iseq") and is_synthetic_upload_path(directory) else stored_label
    params = _params_field("loader", base, {
        "directory": directory,
        "include_subfolders": bool(active.get("include_subfolders", active.get("includeSubfolders", base.get("include_subfolders", False)))),
        "file_types": _str(active.get("file_types") or active.get("fileTypes") or base.get("file_types") or "all") or "all",
        "sort_order": _str(active.get("sort_order") or active.get("sortOrder") or base.get("sort_order") or "natural") or "natural",
        "output_method": _str(active.get("output_method") or active.get("outputMethod") or base.get("output_method") or "sequence") or "sequence",
        "prompt_directory": prompt_directory,
    } if has_sequence else None)
    # A stale params copy must not undo a prompt clear, pending or permanent.
    if (prompt_cleared or live_pending) and params.get("params"):
        params["params"]["prompt_directory"] = ""
    return {
        "directory": directory,
        "include_subfolders": bool(active.get("include_subfolders", active.get("includeSubfolders", base.get("include_subfolders", False)))),
        "file_types": _str(active.get("file_types") or active.get("fileTypes") or base.get("file_types") or "all") or "all",
        "sort_order": _str(active.get("sort_order") or active.get("sortOrder") or base.get("sort_order") or "natural") or "natural",
        "output_method": (_str(active.get("output_method") or active.get("outputMethod") or base.get("output_method") or "sequence") if _str(active.get("output_method") or active.get("outputMethod") or base.get("output_method")) in ("sequence", "image") else "sequence"),
        "prompt_directory": prompt_directory,
        "prompt_file": prompt_file,
        "prompt_items": prompt_items,
        "prompt_total": len(prompt_items),
        "source_kind": "upload" if kind_raw in ("upload", "uploaded") else "reference",
        "source_label": (
            (explicit_label or source_label_for(directory, files))
            if files else prompt_source_label_for(prompt_directory) if prompt_items
            else (explicit_label or source_label_for(directory, files))
        ),
        "files": files,
        "signature": sequence_signature(files),
        "pending": bool(is_pending and files),
        "total": len(files) if files else max(0, _int(active.get("total", base.get("total")))) if (directory or prompt_directory or prompt_items) else 0,
        "current_index": max(0, _int(base.get("current_index", base.get("currentIndex", active.get("current_index"))))) if has_sequence else 0,
        "cleared_count": max(0, _int(base.get("cleared_count", base.get("clearedCount")))),
        **({"prompt_cleared": True} if prompt_cleared else {}),
        **({
            "prompt_pending_clear": True,
            "pending_prompt_directory": live_pending["directory"],
            "pending_prompt_file": live_pending["file"],
            "pending_prompt_items": live_pending["items"],
            "pending_prompt_total": len(live_pending["items"]),
        } if live_pending else {}),
        **params,
        "updated_at": _int(base.get("updated_at", base.get("updatedAt")), int(time.time() * 1000)) or int(time.time() * 1000),
    }


def preserve_loader_prompt(existing: Any, normalized: dict[str, Any]) -> dict[str, Any]:
    """Disk guard: an empty prompt field never empties a loaded folder.

    A writer that never saw the loaded folder must not erase it on disk;
    only an explicit prompt_cleared write may. A pending write parks the
    folder instead of loading it, and stale empty writes keep it pending.
    """
    old = _obj(existing)
    if normalized.get("prompt_cleared"):
        return normalized
    if normalized.get("prompt_pending_clear"):
        # Pending is deliberate: keep active empty, never refill from disk.
        out = dict(normalized)
        out["prompt_directory"] = ""
        out["prompt_file"] = ""
        out["prompt_items"] = []
        out["prompt_total"] = 0
        if not _pending_prompt(out):
            old_pending = _pending_prompt(old)
            if old_pending:
                out["pending_prompt_directory"] = old_pending["directory"]
                out["pending_prompt_file"] = old_pending["file"]
                out["pending_prompt_items"] = copy.deepcopy(old_pending["items"])
                out["pending_prompt_total"] = len(old_pending["items"])
        params = dict(_obj(out.get("params")))
        if params:
            params["prompt_directory"] = ""
            out["params"] = params
        return out
    if normalize_path(normalized.get("prompt_directory", "")):
        return normalized
    old_pending = _pending_prompt(old)
    if old_pending and not normalized.get("prompt_items"):
        # A stale writer that never saw the pending clear keeps it pending.
        out = dict(normalized)
        out["prompt_pending_clear"] = True
        out["pending_prompt_directory"] = old_pending["directory"]
        out["pending_prompt_file"] = old_pending["file"]
        out["pending_prompt_items"] = copy.deepcopy(old_pending["items"])
        out["pending_prompt_total"] = len(old_pending["items"])
        out["prompt_directory"] = ""
        out["prompt_file"] = ""
        out["prompt_items"] = []
        out["prompt_total"] = 0
        params = dict(_obj(out.get("params")))
        if params:
            params["prompt_directory"] = ""
            out["params"] = params
        return out
    old_dir = normalize_path(old.get("prompt_directory") or _obj(old.get("params")).get("prompt_directory", ""))
    if not old_dir:
        return normalized
    out = dict(normalized)
    out["prompt_directory"] = old_dir
    out["prompt_file"] = _str(out.get("prompt_file") or old.get("prompt_file", ""))
    if not out.get("prompt_items") and isinstance(old.get("prompt_items"), list):
        out["prompt_items"] = copy.deepcopy(old["prompt_items"])
        out["prompt_total"] = len(out["prompt_items"])
    params = dict(_obj(out.get("params")))
    if params:
        params["prompt_directory"] = params.get("prompt_directory") or old_dir
        out["params"] = params
    return out


def normalize_queuer_section(payload: Any = None) -> dict[str, Any]:
    base = _obj(payload)
    index = max(0, _int(base.get("index", base.get("current_index", base.get("currentIndex")))))
    # Completed never borrows the cursor index when missing.
    completed = max(0, _int(base.get("completed", base.get("completed_count", base.get("completedCount")))))
    slots_raw = base.get("slot_counts") or base.get("slotCounts")
    slots = [max(0, _int(slots_raw[i])) if isinstance(slots_raw, list) and i < len(slots_raw) else 0 for i in range(5)]
    if not isinstance(slots_raw, list):
        slots = [max(0, _int(base.get("total"))), 0, 0]
    hold_mode = _str(base.get("hold_mode") or base.get("holdMode"))
    out: dict[str, Any] = {
        "index": index,
        "completed": completed,
        "completed_count": completed,
        "total": max(0, _int(base.get("total"))),
        "slot_counts": slots,
        "status": _str(base.get("status")) or "IDLE",
        "hold": bool(base.get("hold", hold_mode)),
        "snapshot_step": max(0, _int(base.get("snapshot_step", base.get("snapshotStep")))),
        "updated_at": _int(base.get("updated_at", base.get("updatedAt")), int(time.time() * 1000)) or int(time.time() * 1000),
    }
    if hold_mode:
        out["hold_mode"] = hold_mode
    if base.get("checkpoint_id") or base.get("checkpointId"):
        out["checkpoint_id"] = _str(base.get("checkpoint_id") or base.get("checkpointId"))
    # Live run identity for workflow-switch adoption by a recreated Queuer.
    if base.get("active_prompt_id") or base.get("activePromptId"):
        out["active_prompt_id"] = _str(base.get("active_prompt_id") or base.get("activePromptId"))
    if base.get("run_id") or base.get("runId"):
        out["run_id"] = _str(base.get("run_id") or base.get("runId"))
    # Persisted graded-match confirmation: checkpoint + manifest signature.
    confirm = _obj(base.get("checkpoint_confirm") or base.get("checkpointConfirm"))
    confirm_id = _str(confirm.get("checkpoint_id") or confirm.get("checkpointId"))
    confirm_sig = _str(confirm.get("signature"))
    if confirm_id and confirm_sig:
        out["checkpoint_confirm"] = {
            "checkpoint_id": confirm_id,
            "signature": confirm_sig,
        }
    out.update(_params_field("queuer", base))
    return out


def normalize_viewer_section(payload: Any = None) -> dict[str, Any]:
    base = _obj(payload)
    raw_frames = base.get("frames") if isinstance(base.get("frames"), list) else base.get("images")
    frames = []
    for i, f in enumerate(raw_frames if isinstance(raw_frames, list) else []):
        if not isinstance(f, dict):
            continue
        frames.append({
            "step": max(1, _int(f.get("step", f.get("step_index", f.get("stepIndex"))), i + 1)),
            "sub": max(0, _int(f.get("sub", f.get("sub_index", f.get("subIndex"))))),
            "source_name": _str(f.get("source_name") or f.get("sourceName") or f.get("filename") or f.get("name")),
            "flag": _str(f.get("flag")) or "none",
            "a_cache": f.get("a_cache", f.get("aCache")),
            "a_source": f.get("a_source", f.get("aSource")),
            "b_source": f.get("b_source", f.get("bSource")),
            "b_cache": f.get("b_cache", f.get("bCache")),
            "evicted": bool(f.get("evicted")),
            "url": _str(f.get("url") or f.get("fullPath") or f.get("full_path")),
            "compare_url": _str(f.get("compare_url") or f.get("compareUrl") or f.get("comparePath") or f.get("compare_path")),
            "filename": _str(f.get("filename") or f.get("source_name") or f.get("sourceName")),
            "width": f.get("width"),
            "height": f.get("height"),
            "size_bytes": f.get("size_bytes", f.get("sizeBytes")),
        })
    split_raw = base.get("split", base.get("split_ratio", base.get("splitRatio")))
    split = _num(split_raw, 0.5) if split_raw is not None else 0.5
    completed = max(0, _int(base.get("completed", base.get("completed_count", base.get("completedCount"))), len(frames)))
    current = max(0, _int(base.get("current_index", base.get("currentIndex"))))
    out: dict[str, Any] = {
        # Viewer current_index is a 0-based gallery index; all other counts are 1-based.
        "current_index": min(current, len(frames) - 1) if frames else 0,
        "completed": completed,
        "completed_count": completed,
        "total": max(0, _int(base.get("total"), len(frames))),
        "compare_mode": _str(base.get("compare_mode") or base.get("compareMode")) or "off",
        "split": split,
        "split_ratio": split,
        "follow": bool(base["follow"]) if base.get("follow") is not None else not bool(base.get("user_locked", base.get("userLocked"))),
        "user_locked": bool(base.get("user_locked", base.get("userLocked"))) if (base.get("user_locked") is not None or base.get("userLocked") is not None) else not bool(base.get("follow", True)),
        "frames": frames,
        "images": frames,
        **_params_field("viewer", base, {"compare_mode": _str(base.get("compare_mode") or base.get("compareMode"))} if _str(base.get("compare_mode") or base.get("compareMode")) in ("wipe", "toggle") else None),
        "updated_at": _int(base.get("updated_at", base.get("updatedAt")), int(time.time() * 1000)) or int(time.time() * 1000),
    }
    if base.get("checkpoint_id") or base.get("checkpointId"):
        out["checkpoint_id"] = _str(base.get("checkpoint_id") or base.get("checkpointId"))
    return out


def normalize_saver_section(payload: Any = None) -> dict[str, Any]:
    base = _obj(payload)
    snap = _obj(base.get("snapshot")) or base
    raw_hist = snap.get("history", snap.get("historyByIndex", snap.get("history_by_index", [])))
    entries = (
        [(v.get("step", i + 1) if isinstance(v, dict) else i + 1, v) for i, v in enumerate(raw_hist)]
        if isinstance(raw_hist, list)
        else list(_obj(raw_hist).items())
    )
    history: list[dict[str, Any]] = []
    by_index: dict[str, Any] = {}
    for key, v in entries:
        if not isinstance(v, dict):
            continue
        path = _str(v.get("path") or v.get("full_path") or v.get("fullPath"))
        filename = _str(v.get("filename") or v.get("fileName") or v.get("file_name")) or (path.split("/")[-1] if path else "")
        if not filename and not path:
            continue
        step = max(1, _int(v.get("step", key), len(history) + 1))
        entry = {
            "step": step,
            "sub": max(0, _int(v.get("sub", v.get("sub_index")))),
            "path": path,
            "filename": filename,
            "full_path": path,
            "status": _str(v.get("status")) or "saved",
            "resolution": _str(v.get("resolution")),
            "file_size": v.get("file_size", v.get("fileSize", "")),
            "created": _str(v.get("created")),
            "saved_at": _saved_at_ms(v),
        }
        history.append(entry)
        by_index[str(step)] = entry
    history.sort(key=lambda e: (e["step"], e["sub"]))
    raw_stats = _obj(snap.get("stats") or snap.get("batchStats") or snap.get("batch_stats"))
    completed = max(0, _int(raw_stats.get("completed", raw_stats.get("completed_count", raw_stats.get("completedCount")))))
    saved = max(0, _int(raw_stats.get("saved", raw_stats.get("saved_count", raw_stats.get("savedCount")))))
    skipped = max(0, _int(raw_stats.get("skipped", raw_stats.get("skipped_count", raw_stats.get("skippedCount")))))
    raw_last = _obj(snap.get("last_image") or snap.get("lastImage"))
    counter = max(0, _int(raw_stats.get("counter", snap.get("counter", base.get("counter")))))
    out: dict[str, Any] = {
        "counter": counter,
        "output_dir": _str(snap.get("output_dir") or snap.get("outputDir")),
        "source_label": _str(snap.get("source_label") or snap.get("sourceLabel") or base.get("source_label")),
        "stats": {
            "completed": completed,
            "saved": saved,
            "skipped": skipped,
            "completed_count": completed,
            "saved_count": saved,
            "skipped_count": skipped,
            "counter": counter,
            "current_index": max(0, _int(raw_stats.get("current_index", raw_stats.get("currentIndex")))),
            "total_count": max(0, _int(raw_stats.get("total_count", raw_stats.get("totalCount")))),
            "overwrite_mode": _str(raw_stats.get("overwrite_mode") or raw_stats.get("overwriteMode")) or "unique",
            "format": _str(raw_stats.get("format")) or "JPG",
            "quality": _int(raw_stats.get("quality"), 95) or 95,
            "status": _str(raw_stats.get("status")) or "idle",
        },
        "history": history,
        "history_by_index": by_index,
        "last_image": {
            "filename": _str(raw_last.get("filename") or raw_last.get("fileName") or raw_last.get("file_name")),
            "full_path": _str(raw_last.get("full_path") or raw_last.get("fullPath") or raw_last.get("path")),
            "resolution": _str(raw_last.get("resolution")),
            "file_size": raw_last.get("file_size", raw_last.get("fileSize", "")),
            "created": _str(raw_last.get("created")),
            "step_index": max(0, _int(raw_last.get("step_index", raw_last.get("stepIndex")))),
        },
        "updated_at": _int(base.get("updated_at", base.get("updatedAt")), int(time.time() * 1000)) or int(time.time() * 1000),
    }
    if base.get("checkpoint_id") or base.get("checkpointId"):
        out["checkpoint_id"] = _str(base.get("checkpoint_id") or base.get("checkpointId"))
    active_tab = _str(base.get("active_tab") or base.get("activeTab") or snap.get("active_tab"))
    if active_tab in ("image", "status", "history"):
        out["active_tab"] = active_tab
    out.update(_params_field("saver", base if isinstance(base.get("params"), dict) and base.get("params") else snap))
    return out


def normalize_timer_section(payload: Any = None) -> dict[str, Any]:
    base = _obj(payload)
    progress = _obj(base.get("progress"))
    current = max(0, _int(base.get("current", progress.get("current", base.get("index")))))
    completed = max(0, _int(base.get("completed", base.get("completed_steps", base.get("completedSteps", progress.get("completedSteps")))), current))
    out: dict[str, Any] = {
        "status": _str(base.get("status") or progress.get("status")) or "READY",
        "current": current,
        "completed": completed,
        "completed_steps": completed,
        "total": max(0, _int(base.get("total", progress.get("total")))),
        "compute_ms": max(0, _num(base.get("compute_ms", base.get("computeMs", _obj(base.get("compute")).get("accumulatedMs"))))),
        "total_ms": max(0, _num(base.get("total_ms", base.get("totalMs", _obj(base.get("totalClock")).get("accumulatedMs"))))),
        "eta_ms": max(0, _num(base.get("eta_ms", base.get("etaMs", _obj(base.get("eta")).get("accumulatedMs"))))),
        "updated_at": _int(base.get("updated_at", base.get("updatedAt")), int(time.time() * 1000)) or int(time.time() * 1000),
    }
    if base.get("checkpoint_id") or base.get("checkpointId"):
        out["checkpoint_id"] = _str(base.get("checkpoint_id") or base.get("checkpointId"))
    if base.get("run_id") or base.get("runId"):
        out["run_id"] = _str(base.get("run_id") or base.get("runId"))
    active_ids = base.get("active_prompt_ids")
    if isinstance(active_ids, list) and active_ids:
        out["active_prompt_ids"] = [_str(i) for i in active_ids if _str(i)]
    out.update(_params_field("timer", base))
    return out


_NORMALIZERS = {
    "queuer": normalize_queuer_section,
    "loader": normalize_loader_section,
    "viewer": normalize_viewer_section,
    "saver": normalize_saver_section,
    "timer": normalize_timer_section,
}


def normalize_section(section: str, payload: Any = None) -> dict[str, Any]:
    fn = _NORMALIZERS.get(_str(section).lower())
    return fn(payload) if fn else {}


def empty_section(section: str) -> dict[str, Any]:
    # Empty state is a legal write; clearing must reach disk.
    return normalize_section(section, {})


def normalize_members(raw: Any = None) -> dict[str, Any]:
    base = _obj(raw)

    def uid_list(values: Any) -> list[str]:
        out: list[str] = []
        for v in values if isinstance(values, list) else []:
            uid = canonical_node_uid(v.get("node_uid") or v.get("nodeUid") if isinstance(v, dict) else v)
            if uid and uid not in out:
                out.append(uid)
        return out

    loaders = []
    for e in base.get("loaders") if isinstance(base.get("loaders"), list) else []:
        uid = canonical_node_uid(e.get("node_uid") or e.get("nodeUid") if isinstance(e, dict) else e)
        if uid:
            loaders.append({"node_uid": uid, "slot": max(1, _int(e.get("slot") if isinstance(e, dict) else 1, 1))})
    return {
        "loaders": loaders,
        "viewers": uid_list(base.get("viewers")),
        "savers": uid_list(base.get("savers")),
        "timers": uid_list(base.get("timers")),
    }


def parse_legacy_section_key(section: str, raw_key: Any, queuer_uid: str = "") -> str:
    sec = _str(section).lower()
    raw = _str(raw_key)
    if not sec or not raw or raw in ("default", "latest"):
        return ""
    if re.match(r"^wf:[^:]+:", raw, flags=re.IGNORECASE):
        return ""
    segment = re.sub(rf"^(?:{sec}:)+", "", raw, flags=re.IGNORECASE)
    uid = canonical_node_uid(segment, sec)
    if not uid or uid in ("default", "latest") or uid.isdigit():
        return ""
    # A timer entry keyed by the Queuer UID is identity pollution; drop it.
    if sec == "timer" and queuer_uid and uid == queuer_uid:
        return ""
    return uid


def _migrate_bucket(section: str, bucket: Any, queuer_uid: str, dropped: list[str]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in _obj(bucket).items():
        if not isinstance(value, dict):
            continue
        uid = parse_legacy_section_key(section, key, queuer_uid)
        if not uid:
            cand = canonical_node_uid(value.get("node_uid") or value.get("nodeUid"), section)
            if cand and (section == "queuer" or cand != queuer_uid):
                uid = cand
        if not uid:
            dropped.append(f"{section}:{key}")
            continue
        out[uid] = normalize_section(section, value)
    return out


def _collect_checkpoint(section: str, list_raw: Any, map_raw: Any, queuer_uid: str, dropped: list[str]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in _obj(map_raw).items():
        if not isinstance(value, dict):
            continue
        uid = parse_legacy_section_key(section, key, queuer_uid) or canonical_node_uid(value.get("node_uid") or value.get("nodeUid"), section)
        if uid:
            out[uid] = normalize_section(section, value)
        else:
            dropped.append(f"checkpoint:{section}:{key}")
    for entry in list_raw if isinstance(list_raw, list) else []:
        if not isinstance(entry, dict):
            continue
        uid = parse_legacy_section_key(section, entry.get("state_key") or entry.get("stateKey"), queuer_uid) or canonical_node_uid(entry.get("node_uid") or entry.get("nodeUid"), section)
        if uid:
            out[uid] = normalize_section(section, entry)
        else:
            dropped.append(f"checkpoint:{section}")
    return out


def migrate_checkpoint(raw: Any, queuer_uid: str = "", dropped: list[str] | None = None) -> dict[str, Any] | None:
    dropped = dropped if dropped is not None else []
    if not isinstance(raw, dict):
        return None
    loaders: dict[str, Any] = {}
    loader_raw = _obj(raw.get("loader"))
    # A v2 checkpoint stores loader as a nodeUid map; v1 stored one object.
    if loader_raw and all(isinstance(v, dict) for v in loader_raw.values()) and "directory" not in loader_raw and "files" not in loader_raw:
        loaders = _collect_checkpoint("loader", None, loader_raw, queuer_uid, dropped)
    else:
        loader_list = loader_raw.get("loaders") if isinstance(loader_raw.get("loaders"), list) else [loader_raw]
        for entry in loader_list:
            if not isinstance(entry, dict) or not entry:
                continue
            uid = parse_legacy_section_key("loader", entry.get("state_key") or entry.get("stateKey"), queuer_uid) or canonical_node_uid(entry.get("node_uid") or entry.get("nodeUid"), "loader")
            if uid:
                loaders[uid] = normalize_loader_section(entry)
            else:
                dropped.append("checkpoint:loader")
    viewers = _collect_checkpoint("viewer", _obj(raw.get("viewer")).get("viewers"), raw.get("viewers"), queuer_uid, dropped)
    savers = _collect_checkpoint("saver", _obj(raw.get("saver")).get("savers"), raw.get("savers"), queuer_uid, dropped)
    timers = _collect_checkpoint("timer", None, raw.get("timers"), queuer_uid, dropped)
    if not timers and isinstance(raw.get("timer"), dict):
        timer = raw["timer"]
        uid = parse_legacy_section_key("timer", timer.get("state_key") or timer.get("stateKey"), queuer_uid) or canonical_node_uid(timer.get("node_uid") or timer.get("nodeUid"), "timer")
        if uid:
            timers[uid] = normalize_timer_section(timer)
        else:
            dropped.append("checkpoint:timer")
    members = normalize_members(raw.get("members") or {
        "loaders": [{"node_uid": uid, "slot": i + 1} for i, uid in enumerate(loaders)],
        "viewers": list(viewers),
        "savers": list(savers),
        "timers": list(timers),
    })
    source_labels = {uid: e["source_label"] for uid, e in loaders.items() if e.get("source_label")}
    for uid, label in _obj(raw.get("source_labels")).items():
        if label and not (label in ("upload", "iseq") and is_synthetic_upload_path(_obj(loaders.get(uid)).get("directory"))):
            source_labels[uid] = label
    if any(is_synthetic_upload_path(e.get("directory")) for e in loaders.values()):
        for saver in savers.values():
            if saver.get("source_label") in ("upload", "iseq"):
                saver["source_label"] = ""
    completed = max(0, _int(raw.get("completed", raw.get("completed_count", raw.get("completedCount")))))
    slots_raw = raw.get("slot_counts") or raw.get("slotCounts") or []
    return {
        "checkpoint_id": _str(raw.get("checkpoint_id") or raw.get("checkpointId")),
        "snapshot_step": max(0, _int(raw.get("snapshot_step", raw.get("snapshotStep", raw.get("index"))))),
        "index": max(0, _int(raw.get("index"))),
        "completed": completed,
        "completed_count": completed,
        "total": max(0, _int(raw.get("total"))),
        "slot_counts": [max(0, _int(slots_raw[i])) if isinstance(slots_raw, list) and i < len(slots_raw) else 0 for i in range(5)],
        "members": members,
        "source_labels": source_labels,
        "loader": loaders,
        "queuer": normalize_queuer_section(raw.get("queuer")),
        "viewers": viewers,
        "savers": savers,
        "timers": timers,
        "updated_at": _int(raw.get("updated_at", raw.get("updatedAt")), int(time.time() * 1000)) or int(time.time() * 1000),
    }


# --- Slim disk codec: storage form only, expanded back on read ---
# In-memory normalized shape is unchanged; the file drops derivable duplicates
# (viewer images alias, saver history_by_index, path/filename/full_path triple)
# and declares repeated path prefixes once per section (cache_base/output_base).

def _common_dir_prefix(paths: list[str]) -> str:
    dirs = [p.rsplit("/", 1)[0] + "/" for p in paths if p and "/" in p]
    if not dirs or len(dirs) != len(paths):
        return ""
    prefix = dirs[0]
    for d in dirs[1:]:
        while not d.startswith(prefix):
            prefix = prefix[: prefix.rfind("/", 0, len(prefix) - 1) + 1] if "/" in prefix[:-1] else ""
            if not prefix:
                return ""
    return prefix if len(prefix) >= 8 else ""


def _slim_viewer(entry: dict[str, Any]) -> None:
    frames = entry.get("frames") if isinstance(entry.get("frames"), list) else entry.get("images")
    entry.pop("images", None)
    if not isinstance(frames, list):
        return
    entry["frames"] = frames
    caches = [f[k] for f in frames if isinstance(f, dict) for k in ("a_cache", "b_cache") if isinstance(f.get(k), str) and f[k]]
    base = _common_dir_prefix(caches)
    if base:
        entry["cache_base"] = base
    for f in frames:
        if not isinstance(f, dict):
            continue
        if base:
            for k in ("a_cache", "b_cache"):
                if isinstance(f.get(k), str) and f[k].startswith(base):
                    f[k] = f[k][len(base):]
        if f.get("filename") and f.get("filename") == f.get("source_name"):
            f.pop("filename", None)
        for k in ("url", "compare_url"):
            if not f.get(k):
                f.pop(k, None)
    entry.pop("completed_count", None)
    entry.pop("split_ratio", None)


def _expand_viewer(entry: dict[str, Any]) -> None:
    base = _str(entry.pop("cache_base", ""))
    frames = entry.get("frames") if isinstance(entry.get("frames"), list) else entry.get("images")
    if isinstance(frames, list) and base:
        for f in frames:
            if not isinstance(f, dict):
                continue
            for k in ("a_cache", "b_cache"):
                v = f.get(k)
                if isinstance(v, str) and v and not v.startswith(base) and "/" not in v:
                    f[k] = base + v


def _slim_saver(entry: dict[str, Any]) -> None:
    entry.pop("history_by_index", None)
    history = entry.get("history") if isinstance(entry.get("history"), list) else []
    paths = [_str(h.get("full_path") or h.get("path")) for h in history if isinstance(h, dict)]
    last = _obj(entry.get("last_image"))
    last_path = _str(last.get("full_path") or last.get("path"))
    base = _common_dir_prefix([p for p in paths + ([last_path] if last_path else []) if p])
    if base:
        entry["output_base"] = base
    for h in history:
        if not isinstance(h, dict):
            continue
        full = _str(h.pop("full_path", "") or h.pop("path", ""))
        h.pop("path", None)
        h.pop("filename", None)
        if full:
            h["file"] = full[len(base):] if base and full.startswith(base) else full
    if last_path:
        last.pop("filename", None)
        last.pop("full_path", None)
        last.pop("path", None)
        last["file"] = last_path[len(base):] if base and last_path.startswith(base) else last_path
        entry["last_image"] = last
    stats = _obj(entry.get("stats"))
    for k in ("completed_count", "saved_count", "skipped_count"):
        stats.pop(k, None)


def _expand_saver(entry: dict[str, Any]) -> None:
    base = _str(entry.pop("output_base", ""))
    history = entry.get("history") if isinstance(entry.get("history"), list) else []
    for h in history:
        if not isinstance(h, dict) or "file" not in h:
            continue
        tail = _str(h.pop("file"))
        full = base + tail if base and tail and not tail.startswith(base) and not re.match(r"^[A-Za-z]:/", tail) and not tail.startswith("/") else tail
        h["path"] = full
        h["full_path"] = full
        h["filename"] = full.rsplit("/", 1)[-1] if full else ""
    last = _obj(entry.get("last_image"))
    if "file" in last:
        tail = _str(last.pop("file"))
        full = base + tail if base and tail and not tail.startswith(base) and not re.match(r"^[A-Za-z]:/", tail) and not tail.startswith("/") else tail
        last["full_path"] = full
        last["filename"] = full.rsplit("/", 1)[-1] if full else ""
        entry["last_image"] = last


def _each_entry(doc: dict[str, Any], section: str, ckpt_key: str):
    bucket = _obj(_obj(doc.get("sections")).get(section))
    for entry in bucket.values():
        if isinstance(entry, dict):
            yield entry
    ckpt = _obj(doc.get("checkpoint"))
    for entry in _obj(ckpt.get(ckpt_key)).values():
        if isinstance(entry, dict):
            yield entry


def slim_snapshot_doc(doc: dict[str, Any]) -> dict[str, Any]:
    """Storage form of a normalized doc; expand_snapshot_doc restores it."""
    out = copy.deepcopy(doc)
    for entry in _each_entry(out, "viewer", "viewers"):
        _slim_viewer(entry)
    for entry in _each_entry(out, "saver", "savers"):
        _slim_saver(entry)
    for entry in _each_entry(out, "queuer", ""):
        entry.pop("completed_count", None)
    ckpt = _obj(out.get("checkpoint"))
    if ckpt:
        ckpt.pop("completed_count", None)
        _obj(ckpt.get("queuer")).pop("completed_count", None)
    for entry in _each_entry(out, "timer", "timers"):
        entry.pop("completed_steps", None)
    return out


def expand_snapshot_doc(raw: Any) -> Any:
    """Restore slim storage form in place; pre-slim documents pass through."""
    if not isinstance(raw, dict):
        return raw
    for entry in _each_entry(raw, "viewer", "viewers"):
        _expand_viewer(entry)
    for entry in _each_entry(raw, "saver", "savers"):
        _expand_saver(entry)
    return raw


def empty_doc(workflow_uid: str = "", queuer_uid: str = "", workflow_name: str = "", bound_path: str = "", file_name: str = "", file_path: str = "") -> dict[str, Any]:
    doc: dict[str, Any] = {
        "schema": SCHEMA,
        "workflow_uid": workflow_uid,
        "queuer_uid": queuer_uid,
        "workflow_name": workflow_name,
        "bound_path": real_bound_path(bound_path),
        "ever_saved": bool(real_bound_path(bound_path)),
        "version": 0,
        "last_writer_id": "",
        "updated_at": int(time.time() * 1000),
        "members": normalize_members(),
        "sections": {sec: {} for sec in SECTIONS},
        "checkpoint": None,
    }
    if file_name:
        doc["file_name"] = file_name
    if file_path:
        doc["file_path"] = file_path
    return doc


def migrate_doc(raw: Any, workflow_uid: str = "", queuer_uid: str = "", workflow_name: str = "", bound_path: str = "", file_name: str = "", file_path: str = "") -> tuple[dict[str, Any], list[str], bool]:
    """Read-only v1 migration; returns (v2 doc, dropped keys, rejected)."""
    doc = empty_doc(workflow_uid, queuer_uid, workflow_name, bound_path, file_name, file_path)
    raw = expand_snapshot_doc(raw)
    if not isinstance(raw, dict):
        return doc, [], False
    raw_wf = _str(raw.get("workflow_uid") or raw.get("workflowUid"))
    raw_q = _str(raw.get("queuer_uid") or raw.get("queuer_id") or raw.get("queuerId") or _obj(raw.get("checkpoint")).get("queuer_id"))
    if (workflow_uid and raw_wf and raw_wf != workflow_uid) or (queuer_uid and raw_q and raw_q != queuer_uid):
        return doc, ["identity_mismatch"], True
    dropped: list[str] = []
    doc["workflow_uid"] = workflow_uid or raw_wf
    doc["queuer_uid"] = queuer_uid or raw_q
    doc["workflow_name"] = workflow_name or _str(raw.get("workflow_name"))
    doc["bound_path"] = real_bound_path(bound_path) or real_bound_path(raw.get("bound_path"))
    # A placeholder bound path proves never-saved, even if an older build
    # wrongly stamped ever_saved from it; a real bound path proves saved.
    placeholder_bound = is_unsaved_placeholder_path(bound_path) or is_unsaved_placeholder_path(raw.get("bound_path"))
    doc["ever_saved"] = bool(doc["bound_path"] or (raw.get("ever_saved") and not placeholder_bound))
    doc["version"] = max(0, _int(raw.get("version")))
    doc["last_writer_id"] = _str(raw.get("last_writer_id"))
    doc["updated_at"] = _int(raw.get("updated_at"), int(time.time() * 1000)) or int(time.time() * 1000)
    doc["members"] = normalize_members(raw.get("members"))
    raw_sections = _obj(raw.get("sections"))
    for sec in SECTIONS:
        doc["sections"][sec] = _migrate_bucket(sec, raw_sections.get(sec), doc["queuer_uid"], dropped)
    doc["checkpoint"] = migrate_checkpoint(raw.get("checkpoint"), doc["queuer_uid"], dropped)
    if doc["checkpoint"] and not doc["members"]["loaders"]:
        doc["members"] = doc["checkpoint"]["members"]
    return doc, dropped, False


def check_expected_version(doc: dict[str, Any], expected: Any) -> tuple[bool, int]:
    current = max(0, _int(doc.get("version")))
    if expected is None:
        return True, current
    return _int(expected, -1) == current, current


def write_json_atomic(path: Path, payload: dict[str, Any]) -> None:
    # Retried replace rides out brief Windows locks (WinError 5/32/33);
    # a snapshot that still cannot be written raises, never silently lost.
    write_text_atomic(
        path,
        json.dumps(slim_snapshot_doc(payload), ensure_ascii=False, separators=(",", ":")),
    )


class SnapshotStore:
    """Locked read-modify-write over one snapshot file with optimistic versioning."""

    def __init__(self, lock: threading.RLock | None = None):
        self.lock = lock or threading.RLock()

    def read(self, path: Path | None, **identity: str) -> tuple[dict[str, Any], list[str], bool]:
        raw = None
        if path is not None and path.is_file():
            try:
                raw = json.loads(path.read_text(encoding="utf-8"))
            except Exception:
                raw = None
        return migrate_doc(raw if isinstance(raw, dict) else None, **identity)

    def mutate(self, path: Path, expected_version: Any, mutator, writer_id: str = "", **identity: str) -> tuple[dict[str, Any] | None, int, bool]:
        """Returns (doc or None on conflict, current version, rejected).

        Section writes merge under the lock, so a stale expected version from
        the same writer (one tab, many nodes writing at once, responses
        landing out of order, or a name-code variant flip) is our own last
        write and merges; only a different writer is a real conflict.
        """
        writer = str(writer_id or "").strip()
        with self.lock:
            doc, _dropped, rejected = self.read(path, **identity)
            if rejected:
                return None, doc["version"], True
            ok, current = check_expected_version(doc, expected_version)
            if not ok and not (writer and doc.get("last_writer_id") == writer):
                return None, current, False
            mutator(doc)
            doc["schema"] = SCHEMA
            if writer:
                doc["last_writer_id"] = writer
            doc["version"] = current + 1
            doc["updated_at"] = int(time.time() * 1000)
            write_json_atomic(path, doc)
            return doc, doc["version"], False


_SAFE_TOKEN_RE = re.compile(r"[^A-Za-z0-9_-]+")


def find_identity_snapshot_file(
    snap_dir: Path,
    workflow_uid: str,
    queuer_uid: str,
    preferred_name: str = "",
    bound_path: str = "",
    workflow_name: str = "",
) -> Path | None:
    """Find the snapshot for one exact identity, whatever its name code.

    The name code is cosmetic (it hashes the workflow title, which the host
    may not have settled when restore starts), so a preferred filename that
    does not exist must never shadow the real file under another code.
    Identity is workflow_uid plus queuer_uid, verified inside the document.
    """
    uid = str(workflow_uid or "").strip()
    qid = str(queuer_uid or "").strip()
    if not uid or not qid:
        return None
    base = Path(snap_dir)
    if not base.is_dir():
        return None
    preferred = Path(str(preferred_name or "")).name if preferred_name else ""
    pattern = re.compile(rf"^ss_{re.escape(uid)}_{re.escape(qid)}_[0-9a-fA-F]{{8}}\.json$")
    wanted_bound = normalize_bound_path(bound_path)
    wanted_name = normalize_workflow_name(workflow_name) if workflow_name else ""
    best: tuple[tuple, Path] | None = None
    for candidate in base.iterdir():
        if not pattern.fullmatch(candidate.name) or not candidate.is_file():
            continue
        if candidate.resolve().parent != base.resolve():
            continue
        try:
            doc = json.loads(candidate.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not isinstance(doc, dict):
            continue
        if _str(doc.get("workflow_uid") or doc.get("workflowUid")) != uid:
            continue
        if _str(doc.get("queuer_uid") or doc.get("queuer_id") or doc.get("queuerUid")) != qid:
            continue
        # Bound path first, then newest version: two name-code variants of one
        # identity must resolve to the same file whichever title the host
        # currently shows, or writes flip between files and self-conflict.
        score = (
            1 if wanted_bound and normalize_bound_path(doc.get("bound_path")) == wanted_bound else 0,
            max(0, _int(doc.get("version"))),
            _int(doc.get("updated_at")),
            1 if preferred and candidate.name == preferred else 0,
            1 if wanted_name and normalize_workflow_name(doc.get("workflow_name")) == wanted_name else 0,
            candidate.stat().st_mtime,
        )
        if best is None or score > best[0]:
            best = (score, candidate)
    return best[1] if best else None


def delete_snapshot_files(snap_dir: Path, workflow_uid: str, queuer_uid: str) -> list[str]:
    """Delete every name-code variant of one exact workflow and queuer identity."""
    uid = _SAFE_TOKEN_RE.sub("_", str(workflow_uid or "").strip()).strip("_")
    qid = _SAFE_TOKEN_RE.sub("_", str(queuer_uid or "").strip()).strip("_")
    # Incomplete identity deletes nothing.
    if not uid or not qid or uid != str(workflow_uid or "").strip() or qid != str(queuer_uid or "").strip():
        return []
    base = Path(snap_dir)
    if not base.is_dir():
        return []
    pattern = re.compile(rf"^ss_{re.escape(uid)}_{re.escape(qid)}_[0-9a-fA-F]{{8}}\.json$")
    deleted: list[str] = []
    for candidate in sorted(base.iterdir()):
        if not pattern.fullmatch(candidate.name) or not candidate.is_file():
            continue
        # A symlink escaping the snapshot directory is never followed for deletion.
        if candidate.resolve().parent != base.resolve():
            continue
        # A document naming a different identity is never deleted on filename alone.
        try:
            doc = json.loads(candidate.read_text(encoding="utf-8"))
        except Exception:
            doc = None
        if isinstance(doc, dict):
            doc_uid = str(doc.get("workflow_uid") or doc.get("workflowUid") or "").strip()
            doc_qid = str(
                doc.get("queuer_uid") or doc.get("queuer_id") or doc.get("queuerUid") or ""
            ).strip()
            if (doc_uid and doc_uid != uid) or (doc_qid and doc_qid != qid):
                continue
        candidate.unlink(missing_ok=True)
        if not candidate.exists():
            deleted.append(candidate.name)
    return deleted



def cleanup_orphan_snapshots(snap_dir: Path, open_workflow_uids, *, now_ms: int | None = None, grace_ms: int = 60_000, legacy_grace_ms: int = 30 * 24 * 3600 * 1000, only_workflow_uid: str = "", only_queuer_uid: str = "") -> list[dict[str, Any]]:
    """Delete never-saved snapshots not open/restorable; fail closed on identity."""
    base = Path(snap_dir)
    if not base.is_dir():
        return []
    open_uids = {str(u or "").strip() for u in (open_workflow_uids or []) if str(u or "").strip()}
    now = int(now_ms if now_ms is not None else time.time() * 1000)
    removed: list[dict[str, Any]] = []
    for candidate in sorted(base.iterdir()):
        m = _SNAP_FILE_RE.fullmatch(candidate.name)
        if not m or not candidate.is_file() or candidate.resolve().parent != base.resolve():
            continue
        uid, qid = m.group(1), m.group(2)
        if only_workflow_uid and (uid != only_workflow_uid or qid != only_queuer_uid):
            continue
        if uid in open_uids:
            continue
        try:
            doc = json.loads(candidate.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not isinstance(doc, dict):
            continue
        if str(doc.get("workflow_uid") or "").strip() != uid or str(doc.get("queuer_uid") or doc.get("queuer_id") or "").strip() != qid:
            continue
        placeholder_bound = is_unsaved_placeholder_path(doc.get("bound_path"))
        if real_bound_path(doc.get("bound_path")) or (doc.get("ever_saved") and not placeholder_bound):
            continue
        updated = _int(doc.get("updated_at"))
        # Legacy docs lack ever_saved; a saved workflow may predate the marker,
        # so only sweep those after a long grace. Explicit false, or a host
        # Unsaved Workflow placeholder bound path, proves never-saved and
        # sweeps fast (the placeholder is not a real saved file).
        grace = grace_ms if ("ever_saved" in doc or placeholder_bound) else legacy_grace_ms
        if not updated or now - updated < grace:
            continue
        members = normalize_members(doc.get("members"))
        candidate.unlink(missing_ok=True)
        if not candidate.exists():
            removed.append({"workflow_uid": uid, "queuer_uid": qid, "file_name": candidate.name,
                            "loaders": [m["node_uid"] for m in members["loaders"]], "viewers": members["viewers"]})
    return removed

# --- Bound-Path Adoption Candidates ---

_SNAP_FILE_RE = re.compile(r"^ss_([A-Za-z0-9]+)_([A-Za-z0-9]+)_([0-9a-fA-F]{8})\.json$")


def normalize_bound_path(raw: Any = "") -> str:
    """Mirror the frontend bound-path normalization for exact comparison."""
    text = str(raw or "").strip().replace("\\", "/")
    if text.startswith("./"):
        text = text[2:]
    text = text.rstrip("/")
    text = text.lstrip("/")
    lower = text.lower()
    marker = "/user/default/workflows/"
    idx = lower.find(marker)
    if idx >= 0:
        text = "workflows/" + text[idx + len(marker):]
    elif lower.startswith("user/default/workflows/"):
        text = text[len("user/default/"):]
    elif lower.startswith("default/workflows/"):
        text = text[len("default/"):]
    if is_unsaved_placeholder_path(text):
        return ""
    return text


def _section_entries(doc: dict[str, Any], section: str) -> list[dict[str, Any]]:
    bucket = _obj(_obj(doc.get("sections")).get(section))
    return [entry for entry in bucket.values() if isinstance(entry, dict)]


def snapshot_has_progress(doc: dict[str, Any]) -> bool:
    """Progress means a run advanced; an empty reopen orphan never qualifies."""
    if isinstance(doc.get("checkpoint"), dict) and doc["checkpoint"]:
        return True
    for entry in _section_entries(doc, "queuer"):
        if _int(entry.get("index")) > 0 or _int(entry.get("completed")) > 0 or _int(entry.get("total")) > 0:
            return True
    for entry in _section_entries(doc, "saver"):
        if isinstance(entry.get("history"), list) and entry["history"]:
            return True
    for entry in _section_entries(doc, "viewer"):
        frames = entry.get("frames") or entry.get("images")
        if isinstance(frames, list) and frames:
            return True
    for entry in _section_entries(doc, "timer"):
        if _int(entry.get("current")) > 0 or _int(entry.get("completed")) > 0:
            return True
    return False


def snapshot_has_content(doc: dict[str, Any]) -> bool:
    """Content means any section state worth restoring, progress or not."""
    if snapshot_has_progress(doc):
        return True
    for entry in _section_entries(doc, "loader"):
        files = entry.get("files")
        if _str(entry.get("directory")) or (isinstance(files, list) and files) or entry.get("pending"):
            return True
    return False


def find_adoption_candidates(
    snap_dir: Path, bound_path: str = "", workflow_uid: str = "", queuer_uid: str = ""
) -> dict[str, Any]:
    """List snapshots bound to one workflow path; identity must match the filename."""
    wanted = normalize_bound_path(bound_path)
    result: dict[str, Any] = {"candidates": [], "exact_exists": False}
    base = Path(snap_dir)
    if not base.is_dir():
        return result
    # Fast path: a complete identity only checks its own exact files, so F5
    # restore never scans and parses every snapshot in the directory.
    if workflow_uid and queuer_uid:
        exact_pattern = re.compile(
            rf"^ss_{re.escape(workflow_uid)}_{re.escape(queuer_uid)}_[0-9a-fA-F]{{8}}\.json$"
        )
        for candidate in sorted(base.iterdir()):
            if not exact_pattern.fullmatch(candidate.name) or not candidate.is_file():
                continue
            if candidate.resolve().parent != base.resolve():
                continue
            try:
                doc = json.loads(candidate.read_text(encoding="utf-8"))
            except Exception:
                continue
            if not isinstance(doc, dict):
                continue
            if _str(doc.get("workflow_uid")) == workflow_uid and _str(
                doc.get("queuer_uid") or doc.get("queuer_id")
            ) == queuer_uid:
                return {"candidates": [], "exact_exists": True}
    for candidate in sorted(base.iterdir()):
        match = _SNAP_FILE_RE.fullmatch(candidate.name)
        if not match or not candidate.is_file():
            continue
        # A symlink escaping the snapshot directory is never followed.
        if candidate.resolve().parent != base.resolve():
            continue
        try:
            doc = json.loads(candidate.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not isinstance(doc, dict):
            continue
        doc_uid = _str(doc.get("workflow_uid"))
        doc_qid = _str(doc.get("queuer_uid") or doc.get("queuer_id"))
        if doc_uid != match.group(1) or doc_qid != match.group(2):
            continue
        if workflow_uid and queuer_uid and doc_uid == workflow_uid and doc_qid == queuer_uid:
            result["exact_exists"] = True
        if not wanted or normalize_bound_path(doc.get("bound_path")) != wanted:
            continue
        result["candidates"].append({
            "workflow_uid": doc_uid,
            "queuer_uid": doc_qid,
            "workflow_name": _str(doc.get("workflow_name")),
            "bound_path": normalize_bound_path(doc.get("bound_path")),
            "members": normalize_members(doc.get("members")),
            "version": _int(doc.get("version")),
            "updated_at": _int(doc.get("updated_at")),
            "has_progress": snapshot_has_progress(doc),
            "has_content": snapshot_has_content(doc),
            "file_name": candidate.name,
        })
    result["candidates"].sort(key=lambda c: c["updated_at"], reverse=True)
    return result
