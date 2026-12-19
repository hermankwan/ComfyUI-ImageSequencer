# modules/snapshot_store.py
# Pure snapshot schema v2 store logic: name code, normalization, v1 migration, version lock.
# @layer backend
# @version v1.0.2.20261218.11 | @date 2026-12-18 | Stored upload kind survives section re-normalization

from __future__ import annotations

import json
import os
import re
import threading
import time
import unicodedata
import uuid
from pathlib import Path
from typing import Any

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


def source_label_for(directory: str = "", files: list | None = None) -> str:
    parts = [p for p in normalize_path(directory).split("/") if p]
    if parts:
        return parts[-1]
    first = ""
    if files:
        f0 = files[0]
        first = normalize_path(f0.get("rel") or f0.get("path") if isinstance(f0, dict) else f0)
    parts = [p for p in first.split("/") if p]
    return parts[-2] if len(parts) >= 2 else ""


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
    # A cleared Loader keeps no counts; stale total/index must not look like a sequence.
    has_sequence = bool(directory or files)
    # A stored section carries source_kind at the top level; keep it on re-normalize.
    kind_raw = _str(
        active.get("source_kind") or active.get("sourceKind") or active.get("sourceType")
        or base.get("source_kind") or base.get("sourceKind") or base.get("sourceType")
    )
    return {
        "directory": directory,
        "include_subfolders": bool(active.get("include_subfolders", active.get("includeSubfolders", base.get("include_subfolders", False)))),
        "file_types": _str(active.get("file_types") or active.get("fileTypes") or base.get("file_types") or "all") or "all",
        "sort_order": _str(active.get("sort_order") or active.get("sortOrder") or base.get("sort_order") or "natural") or "natural",
        "output_method": _str(active.get("output_method") or active.get("outputMethod") or base.get("output_method") or "sequence") or "sequence",
        "source_kind": "upload" if kind_raw in ("upload", "uploaded") else "reference",
        "source_label": _str(active.get("source_label") or active.get("sourceLabel") or base.get("source_label")) or source_label_for(directory, files),
        "files": files,
        "signature": sequence_signature(files),
        "pending": bool(is_pending and files),
        "total": len(files) if files else max(0, _int(active.get("total", base.get("total")))) if has_sequence else 0,
        "current_index": max(0, _int(base.get("current_index", base.get("currentIndex", active.get("current_index"))))) if has_sequence else 0,
        "cleared_count": max(0, _int(base.get("cleared_count", base.get("clearedCount")))),
        "updated_at": _int(base.get("updated_at", base.get("updatedAt")), int(time.time() * 1000)) or int(time.time() * 1000),
    }


def normalize_queuer_section(payload: Any = None) -> dict[str, Any]:
    base = _obj(payload)
    index = max(0, _int(base.get("index", base.get("current_index", base.get("currentIndex")))))
    completed = max(0, _int(base.get("completed", base.get("completed_count", base.get("completedCount"))), index))
    slots_raw = base.get("slot_counts") or base.get("slotCounts")
    slots = [max(0, _int(slots_raw[i])) if isinstance(slots_raw, list) and i < len(slots_raw) else 0 for i in range(3)]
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
            "saved_at": _str(v.get("saved_at") or v.get("savedAt") or v.get("created")),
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
    source_labels.update(_obj(raw.get("source_labels")))
    completed = max(0, _int(raw.get("completed", raw.get("completed_count", raw.get("completedCount"))), _int(raw.get("index"))))
    slots_raw = raw.get("slot_counts") or raw.get("slotCounts") or []
    return {
        "checkpoint_id": _str(raw.get("checkpoint_id") or raw.get("checkpointId")),
        "snapshot_step": max(0, _int(raw.get("snapshot_step", raw.get("snapshotStep", raw.get("index"))))),
        "index": max(0, _int(raw.get("index"))),
        "completed": completed,
        "completed_count": completed,
        "total": max(0, _int(raw.get("total"))),
        "slot_counts": [max(0, _int(slots_raw[i])) if isinstance(slots_raw, list) and i < len(slots_raw) else 0 for i in range(3)],
        "members": members,
        "source_labels": source_labels,
        "loader": loaders,
        "queuer": normalize_queuer_section(raw.get("queuer")),
        "viewers": viewers,
        "savers": savers,
        "timers": timers,
        "updated_at": _int(raw.get("updated_at", raw.get("updatedAt")), int(time.time() * 1000)) or int(time.time() * 1000),
    }


def empty_doc(workflow_uid: str = "", queuer_uid: str = "", workflow_name: str = "", bound_path: str = "", file_name: str = "", file_path: str = "") -> dict[str, Any]:
    doc: dict[str, Any] = {
        "schema": SCHEMA,
        "workflow_uid": workflow_uid,
        "queuer_uid": queuer_uid,
        "workflow_name": workflow_name,
        "bound_path": bound_path,
        "version": 0,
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
    doc["bound_path"] = bound_path or _str(raw.get("bound_path"))
    doc["version"] = max(0, _int(raw.get("version")))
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
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp.{os.getpid()}.{uuid.uuid4().hex[:8]}")
    try:
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, path)
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass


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

    def mutate(self, path: Path, expected_version: Any, mutator, **identity: str) -> tuple[dict[str, Any] | None, int, bool]:
        """Returns (doc or None on conflict, current version, rejected)."""
        with self.lock:
            doc, _dropped, rejected = self.read(path, **identity)
            if rejected:
                return None, doc["version"], True
            ok, current = check_expected_version(doc, expected_version)
            if not ok:
                return None, current, False
            mutator(doc)
            doc["schema"] = SCHEMA
            doc["version"] = current + 1
            doc["updated_at"] = int(time.time() * 1000)
            write_json_atomic(path, doc)
            return doc, doc["version"], False


_SAFE_TOKEN_RE = re.compile(r"[^A-Za-z0-9_-]+")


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


# --- Bound-Path Adoption Candidates ---

_SNAP_FILE_RE = re.compile(r"^ss_([A-Za-z0-9]+)_([A-Za-z0-9]+)_([0-9a-fA-F]{8})\.json$")


def normalize_bound_path(raw: Any = "") -> str:
    """Mirror the frontend bound-path normalization for exact comparison."""
    text = str(raw or "").strip().replace("\\", "/")
    if text.startswith("./"):
        text = text[2:]
    text = text.rstrip("/")
    marker = "/user/default/workflows/"
    idx = text.lower().find(marker)
    if idx >= 0:
        text = "workflows/" + text[idx + len(marker):]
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
