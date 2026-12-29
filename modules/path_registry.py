# © 2026 Herman Kwan | Released under the MIT License
# modules/path_registry.py
# Configurable material roots and registered source paths gating browse/list/image/thumb.
# @layer backend
# @version v1.1.1.20261228.1 | @date 2026-12-28 | Registry writes use shared atomic helper with lock retry

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from typing import Any, Iterable

try:
    from .atomic_file import write_text_atomic
except ImportError:  # Standalone load: unit tests exec this file directly.
    import importlib.util as _ilu

    _atomic_spec = _ilu.spec_from_file_location(
        "_iseq_atomic_file", Path(__file__).with_name("atomic_file.py"))
    _atomic_mod = _ilu.module_from_spec(_atomic_spec)
    _atomic_spec.loader.exec_module(_atomic_mod)
    write_text_atomic = _atomic_mod.write_text_atomic

_PLUGIN_ROOT = Path(__file__).resolve().parent.parent
_CONFIG_DIR = _PLUGIN_ROOT / "config"
_ROOTS_FILE = _CONFIG_DIR / "material_roots.json"
_REGISTRY_FILE = _CONFIG_DIR / "source_registry.json"
_LOCK = threading.RLock()
_MAX_DIRS = 2000
_MAX_FILES = 50000
_MAX_AGE_SEC = 90 * 24 * 3600
_CLEANUP_INTERVAL_SEC = 24 * 3600

# In-memory registry cache; the JSON file is the durable copy across restarts.
_cache: dict[str, Any] = {"mtime": None, "dirs": [], "files": [], "last_cleanup": 0.0}


def _norm(path: str) -> str:
    """Return the real absolute path used for every registry comparison."""
    return os.path.realpath(os.path.expanduser(str(path or "").strip()))


def _key(path: str) -> str:
    return os.path.normcase(_norm(path))


def _is_within(target: str, root: str) -> bool:
    try:
        return os.path.commonpath([_key(target), _key(root)]) == _key(root)
    except ValueError:
        return False


def _read_json(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _write_json_atomic(path: Path, payload: dict[str, Any]) -> None:
    # Retried replace rides out brief Windows locks; failure still raises.
    write_text_atomic(path, json.dumps(payload, ensure_ascii=False, indent=2) + "\n")


# --- Material roots ---


def get_material_roots(default_roots: Iterable[str] = ()) -> dict[str, Any]:
    """Return browse enablement plus default and user-added material roots."""
    with _LOCK:
        doc = _read_json(_ROOTS_FILE)
    user_roots = [
        _norm(p) for p in doc.get("roots", []) if isinstance(p, str) and p.strip()
    ]
    roots: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw in list(default_roots) + user_roots:
        path = _norm(raw)
        if not path or _key(path) in seen:
            continue
        seen.add(_key(path))
        roots.append(
            {
                "path": path.replace("\\", "/"),
                "default": _key(path) not in {_key(p) for p in user_roots},
                "exists": os.path.isdir(path),
            }
        )
    return {
        "browse_enabled": doc.get("browse_enabled", True) is not False,
        "roots": roots,
        "user_roots": [p.replace("\\", "/") for p in user_roots],
    }


def add_material_root(path: str) -> dict[str, Any]:
    """Persist one user material root after verifying it is an existing directory."""
    target = _norm(path)
    if not target or not os.path.isdir(target):
        raise ValueError(f"Material root is not an existing directory: {path!r}")
    with _LOCK:
        doc = _read_json(_ROOTS_FILE)
        roots = [p for p in doc.get("roots", []) if isinstance(p, str) and p.strip()]
        if _key(target) not in {_key(p) for p in roots}:
            roots.append(target)
        doc.update({"version": 1, "roots": roots, "updated_at": int(time.time() * 1000)})
        doc.setdefault("browse_enabled", True)
        _write_json_atomic(_ROOTS_FILE, doc)
    register_sources(dirs=[target])
    return {"path": target.replace("\\", "/"), "exists": True, "default": False}


def remove_material_root(path: str) -> bool:
    """Remove one user material root; default roots are not stored and cannot be removed."""
    target = _key(path)
    with _LOCK:
        doc = _read_json(_ROOTS_FILE)
        roots = [p for p in doc.get("roots", []) if isinstance(p, str) and p.strip()]
        kept = [p for p in roots if _key(p) != target]
        if len(kept) == len(roots):
            return False
        doc.update({"version": 1, "roots": kept, "updated_at": int(time.time() * 1000)})
        _write_json_atomic(_ROOTS_FILE, doc)
        return True


def set_browse_enabled(enabled: bool) -> bool:
    """Persist the one-switch disable for browse/list endpoints."""
    with _LOCK:
        doc = _read_json(_ROOTS_FILE)
        doc.update(
            {
                "version": 1,
                "browse_enabled": bool(enabled),
                "updated_at": int(time.time() * 1000),
            }
        )
        doc.setdefault("roots", [])
        _write_json_atomic(_ROOTS_FILE, doc)
    return bool(enabled)


def is_within_material_roots(path: str, default_roots: Iterable[str] = ()) -> bool:
    """Return True when path equals or sits under any configured material root."""
    info = get_material_roots(default_roots)
    return any(_is_within(path, root["path"]) for root in info["roots"])


# --- Registered source paths ---

# Entries carry registered_at and last_used_at; legacy string lists migrate
# with the migration time so they are not instantly treated as long unused.
def _entry(raw: Any, now: float) -> dict[str, Any] | None:
    if isinstance(raw, str) and raw.strip():
        return {"path": _norm(raw), "registered_at": now, "last_used_at": now}
    if isinstance(raw, dict) and str(raw.get("path") or "").strip():
        registered = float(raw.get("registered_at") or now)
        return {
            "path": _norm(str(raw["path"])),
            "registered_at": registered,
            "last_used_at": float(raw.get("last_used_at") or registered),
        }
    return None


def _load_registry_locked() -> None:
    try:
        mtime = _REGISTRY_FILE.stat().st_mtime_ns
    except OSError:
        mtime = None
    if _cache["mtime"] == mtime and mtime is not None:
        return
    doc = _read_json(_REGISTRY_FILE) if mtime is not None else {}
    now = time.time()
    _cache["dirs"] = [e for e in (_entry(v, now) for v in doc.get("dirs", [])) if e]
    _cache["files"] = [e for e in (_entry(v, now) for v in doc.get("files", [])) if e]
    _cache["mtime"] = mtime


def _persist_registry_locked() -> None:
    _write_json_atomic(
        _REGISTRY_FILE,
        {
            "version": 2,
            "dirs": _cache["dirs"][-_MAX_DIRS:],
            "files": _cache["files"][-_MAX_FILES:],
            "updated_at": int(time.time() * 1000),
        },
    )
    try:
        _cache["mtime"] = _REGISTRY_FILE.stat().st_mtime_ns
    except OSError:
        _cache["mtime"] = None


def _cleanup_locked(now: float, max_age_sec: float = _MAX_AGE_SEC) -> int:
    """Drop missing paths and entries unused beyond the age limit."""
    removed = 0
    for bucket, exists in (("dirs", os.path.isdir), ("files", os.path.isfile)):
        kept = []
        for entry in _cache[bucket]:
            stale = now - float(entry.get("last_used_at") or 0) > max_age_sec
            if stale or not exists(entry["path"]):
                removed += 1
                continue
            kept.append(entry)
        _cache[bucket] = kept
    _cache["last_cleanup"] = now
    return removed


def cleanup_source_registry(
    now: float | None = None, max_age_sec: float = _MAX_AGE_SEC
) -> int:
    """Explicit registry cleanup; snapshot reads re-register live sources."""
    with _LOCK:
        _load_registry_locked()
        removed = _cleanup_locked(time.time() if now is None else now, max_age_sec)
        if removed:
            try:
                _persist_registry_locked()
            except OSError:
                pass
        return removed


def register_sources(
    files: Iterable[str] = (), dirs: Iterable[str] = ()
) -> int:
    """Register sources; a registered directory covers its files wholesale."""
    added = 0
    now = time.time()
    with _LOCK:
        _load_registry_locked()
        removed = 0
        if now - float(_cache.get("last_cleanup") or 0) > _CLEANUP_INTERVAL_SEC:
            removed = _cleanup_locked(now)
        dir_entries = { _key(e["path"]): e for e in _cache["dirs"] }
        for raw in dirs:
            if not isinstance(raw, str) or not raw.strip():
                continue
            path = _norm(raw)
            existing = dir_entries.get(_key(path))
            if existing:
                existing["last_used_at"] = now
                continue
            entry = {"path": path, "registered_at": now, "last_used_at": now}
            _cache["dirs"].append(entry)
            dir_entries[_key(path)] = entry
            added += 1
        _cache["dirs"] = _cache["dirs"][-_MAX_DIRS:]
        # Files under a registered directory need no per-file entry.
        before = len(_cache["files"])
        _cache["files"] = [
            e for e in _cache["files"]
            if not any(_is_within(e["path"], d["path"]) for d in _cache["dirs"])
        ]
        removed += before - len(_cache["files"])
        file_entries = {_key(e["path"]): e for e in _cache["files"]}
        for raw in files:
            if not isinstance(raw, str) or not raw.strip():
                continue
            path = _norm(raw)
            if any(_is_within(path, d["path"]) for d in _cache["dirs"]):
                continue
            existing = file_entries.get(_key(path))
            if existing:
                existing["last_used_at"] = now
                continue
            entry = {"path": path, "registered_at": now, "last_used_at": now}
            _cache["files"].append(entry)
            file_entries[_key(path)] = entry
            added += 1
        _cache["files"] = _cache["files"][-_MAX_FILES:]
        if added or removed:
            try:
                _persist_registry_locked()
            except OSError:
                pass  # The in-memory registry still serves this process.
    return added


def is_registered_source(path: str) -> bool:
    """Return True for a registered file or any file under a registered directory."""
    if not path:
        return False
    target = _key(path)
    now = time.time()
    with _LOCK:
        _load_registry_locked()
        for entry in _cache["files"]:
            if target == _key(entry["path"]):
                entry["last_used_at"] = now
                return True
        for entry in _cache["dirs"]:
            if _is_within(path, entry["path"]):
                entry["last_used_at"] = now
                return True
        return False


def extract_snapshot_source_paths(doc: Any) -> tuple[list[str], list[str]]:
    """Collect loader file paths and directories from a snapshot document."""
    files: list[str] = []
    dirs: list[str] = []

    def walk_loader(entry: Any) -> None:
        if not isinstance(entry, dict):
            return
        directory = str(entry.get("directory") or "").strip()
        if directory:
            dirs.append(directory)
        for item in entry.get("files") or entry.get("items") or []:
            if isinstance(item, str) and item.strip():
                files.append(item)
            elif isinstance(item, dict):
                path = str(item.get("path") or "").strip()
                rel = str(item.get("rel") or item.get("rel_path") or "").strip()
                if path:
                    files.append(path)
                elif directory and rel:
                    files.append(os.path.join(directory, rel))

    if isinstance(doc, dict):
        sections = doc.get("sections") if isinstance(doc.get("sections"), dict) else {}
        loader_sec = sections.get("loader") if isinstance(sections, dict) else {}
        if isinstance(loader_sec, dict):
            for entry in loader_sec.values():
                walk_loader(entry)
        checkpoint = doc.get("checkpoint") if isinstance(doc.get("checkpoint"), dict) else {}
        ck_loader = checkpoint.get("loader") if isinstance(checkpoint, dict) else {}
        if isinstance(ck_loader, dict):
            for entry in ck_loader.values():
                walk_loader(entry)
    return files, dirs


def register_snapshot_sources(doc: Any) -> int:
    """Register every loader source named by a snapshot document."""
    files, dirs = extract_snapshot_source_paths(doc)
    return register_sources(files=files, dirs=dirs) if files or dirs else 0


__all__ = [
    "add_material_root",
    "cleanup_source_registry",
    "extract_snapshot_source_paths",
    "get_material_roots",
    "is_registered_source",
    "is_within_material_roots",
    "register_snapshot_sources",
    "register_sources",
    "remove_material_root",
    "set_browse_enabled",
]
