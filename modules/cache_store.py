# © 2026 Herman Kwan | Released under the MIT License
# modules/cache_store.py
# Scoped Viewer display-cache store: owner manifest, quotas, eviction, exact deletion.
# @layer backend
# @version v1.1.1.20261228.1 | @date 2026-12-28 | Owner manifest write retries, in-place fallback, warn once

from __future__ import annotations

import json
import os
import re
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Iterable

from PIL import Image

try:
    from .atomic_file import replace_with_retry, write_text_atomic
except ImportError:  # Standalone load: unit tests exec this file directly.
    import importlib.util as _ilu

    _atomic_spec = _ilu.spec_from_file_location(
        "_iseq_atomic_file", Path(__file__).with_name("atomic_file.py"))
    _atomic_mod = _ilu.module_from_spec(_atomic_spec)
    _atomic_spec.loader.exec_module(_atomic_mod)
    replace_with_retry = _atomic_mod.replace_with_retry
    write_text_atomic = _atomic_mod.write_text_atomic

CACHE_DIR_NAME = ".iseq_cache"
CACHE_VERSION_DIR = "v2"
OWNER_NAME = "owner.json"
DISPLAY_MAX_SIDE = 2048
JPEG_QUALITY = 90
VIEWER_QUOTA_BYTES = 256 * 1024 * 1024
GLOBAL_QUOTA_BYTES = 2 * 1024 * 1024 * 1024
ORPHAN_AGE_SECONDS = 30 * 24 * 3600
# One process session id marks universal-viewer scopes as session-level cache.
PROCESS_SESSION_ID = uuid.uuid4().hex

_PLUGIN_ROOT = Path(__file__).resolve().parent.parent
_TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_FRAME_RE = re.compile(r"^s(\d{6})_(\d+)_([ab])_([0-9a-f]{12})\.jpg$")
_TMP_RE = re.compile(
    r"^\.(?:owner\.json|s\d{6}_\d+_[ab]_[0-9a-f]{12}\.jpg)"
    r"\.(?:\d+\.\d+|\d+\.[0-9a-f]{12})\.tmp$"
)
_OWNER_WARNED: set[str] = set()
_LOCK = threading.RLock()


class CacheScopeError(ValueError):
    """Raised when a cache scope identity is missing or does not match its owner."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


# --- Scope identity and paths ---


def valid_token(raw: Any) -> str:
    """Return the token when it is a safe single path segment, else empty."""
    token = str(raw or "").strip()
    return token if _TOKEN_RE.fullmatch(token) else ""


def cache_root(root: str | Path | None = None) -> Path:
    """Resolve the cache root, honoring the legacy environment override."""
    if root:
        return Path(root).expanduser().resolve()
    custom = os.environ.get("ISEQ_VIEWER_CACHE_DIR", "").strip()
    if custom:
        return Path(custom).expanduser().resolve()
    return (_PLUGIN_ROOT / CACHE_DIR_NAME).resolve()


def scope_dir(root: str | Path | None, workflow_uid: Any, viewer_uid: Any) -> Path:
    """Build one exact scope path; invalid identity raises and deletes nothing."""
    wf = valid_token(workflow_uid)
    viewer = valid_token(viewer_uid)
    if not wf or not viewer:
        raise CacheScopeError(
            "missing_cache_scope",
            "Cache scope requires valid workflow_uid and viewer_uid.",
        )
    return cache_root(root) / CACHE_VERSION_DIR / wf / viewer


def frame_filename(step: int, sub: int, kind: str, digest: str) -> str:
    """Fixed frame name; the sub-index is always present for uniform parsing."""
    clean_kind = "b" if str(kind).lower() == "b" else "a"
    clean_digest = re.sub(r"[^0-9a-f]", "", str(digest or "").lower())[:12].ljust(12, "0")
    return f"s{max(0, int(step or 0)):06d}_{max(0, int(sub or 0))}_{clean_kind}_{clean_digest}.jpg"


def parse_frame_filename(name: str) -> dict[str, Any] | None:
    match = _FRAME_RE.fullmatch(str(name or ""))
    if not match:
        return None
    return {
        "step": int(match.group(1)),
        "sub": int(match.group(2)),
        "kind": match.group(3),
        "digest": match.group(4),
    }


def cache_rel_path(workflow_uid: str, viewer_uid: str, filename: str) -> str:
    return f"{CACHE_DIR_NAME}/{CACHE_VERSION_DIR}/{workflow_uid}/{viewer_uid}/{filename}"


def _is_within(target: Path, base: Path) -> bool:
    try:
        return os.path.commonpath([str(target), str(base)]) == str(base)
    except ValueError:
        return False


# --- Owner manifest ---


def read_owner(scope: Path) -> dict[str, Any] | None:
    try:
        data = json.loads((scope / OWNER_NAME).read_text(encoding="utf-8"))
    except Exception:
        return None
    return data if isinstance(data, dict) else None


def owner_matches(scope: Path, workflow_uid: str, viewer_uid: str) -> tuple[bool, str]:
    """Validate the manifest against the exact scope; symlinked scopes never match."""
    if scope.is_symlink() or scope.parent.is_symlink():
        return False, "scope_is_symlink"
    if not scope.is_dir():
        return False, "scope_missing"
    owner = read_owner(scope)
    if owner is None:
        return False, "owner_missing"
    if owner.get("workflow_uid") != workflow_uid or owner.get("viewer_uid") != viewer_uid:
        return False, "owner_mismatch"
    return True, ""


def _known_cache_entry(entry: Path) -> bool:
    """True only for files this cache itself creates inside one exact scope."""
    if entry.is_symlink() or not entry.is_file():
        return False
    return bool(
        parse_frame_filename(entry.name)
        or _TMP_RE.fullmatch(entry.name)
        or entry.name == OWNER_NAME
    )


def _recoverable_missing_owner(scope: Path) -> bool:
    """A missing/corrupt manifest can heal only when no foreign file is present."""
    if scope.is_symlink() or scope.parent.is_symlink() or not scope.is_dir():
        return False
    try:
        entries = list(scope.iterdir())
    except OSError:
        return False
    return all(_known_cache_entry(entry) for entry in entries)


def _fresh_owner(scope: Path, workflow_uid: str, viewer_uid: str, stamp: float) -> dict[str, Any]:
    frames = sorted(
        entry.name
        for entry in scope.iterdir()
        if entry.is_file() and not entry.is_symlink() and parse_frame_filename(entry.name)
    ) if scope.is_dir() else []
    return {
        "version": 2,
        "workflow_uid": workflow_uid,
        "viewer_uid": viewer_uid,
        "created_at": stamp,
        "has_checkpoint": False,
        "referenced": frames,
        "flagged": [],
        "checkpoint_refs": [],
        "frames": {},
        "member": False,
        "session_id": PROCESS_SESSION_ID,
        "last_access": stamp,
    }


def _heal_missing_owner(
    scope: Path, workflow_uid: str, viewer_uid: str, stamp: float
) -> dict[str, Any] | None:
    """Recreate a lost manifest in an exact scope containing only cache files."""
    ok, reason = owner_matches(scope, workflow_uid, viewer_uid)
    if ok:
        return read_owner(scope) or {}
    if reason != "owner_missing" or not _recoverable_missing_owner(scope):
        return None
    owner = _fresh_owner(scope, workflow_uid, viewer_uid, stamp)
    _write_owner(scope, owner)
    return owner


def _write_owner(scope: Path, owner: dict[str, Any]) -> bool:
    """Persist the manifest; a locked owner.json must not break generation.

    The manifest is rebuildable cache metadata, so after retried replace
    and an in-place fallback it warns once per scope and returns False;
    the next sync rewrites it once the lock clears.
    """
    scope.mkdir(parents=True, exist_ok=True)
    ok = write_text_atomic(
        scope / OWNER_NAME,
        json.dumps(owner, ensure_ascii=False, indent=2) + "\n",
        fallback_in_place=True,
    )
    if not ok and str(scope) not in _OWNER_WARNED:
        _OWNER_WARNED.add(str(scope))
        print(f"[ImageSeq] Viewer cache owner.json is locked, will retry: {scope}")
    return ok


def _name_list(raw: Any) -> list[str]:
    if not isinstance(raw, Iterable) or isinstance(raw, (str, bytes)):
        return []
    return sorted({str(n) for n in raw if parse_frame_filename(str(n))})


def ensure_scope(
    root: str | Path | None,
    workflow_uid: Any,
    viewer_uid: Any,
    *,
    member: bool,
    session_id: str = PROCESS_SESSION_ID,
    now: float | None = None,
) -> tuple[Path, dict[str, Any]]:
    """Create or refresh one scope; an existing foreign owner is never adopted."""
    wf, viewer = valid_token(workflow_uid), valid_token(viewer_uid)
    scope = scope_dir(root, wf, viewer)
    stamp = float(now if now is not None else time.time())
    with _LOCK:
        if scope.exists():
            owner = _heal_missing_owner(scope, wf, viewer, stamp)
            if owner is None:
                raise CacheScopeError(
                    "cache_unverified",
                    "This Viewer's cache could not be verified, so nothing was changed.",
                )
        else:
            owner = _fresh_owner(scope, wf, viewer, stamp)
        owner["member"] = bool(member)
        owner["session_id"] = str(session_id or PROCESS_SESSION_ID)
        owner["last_access"] = stamp
        _write_owner(scope, owner)
        return scope, owner


def update_references(
    root: str | Path | None,
    workflow_uid: Any,
    viewer_uid: Any,
    *,
    referenced: Iterable[str] | None = None,
    flagged: Iterable[str] | None = None,
    checkpoint_refs: Iterable[str] | None = None,
    has_checkpoint: bool | None = None,
    member: bool | None = None,
    now: float | None = None,
) -> bool:
    """Sync playlist references into an existing scope; never creates one."""
    wf, viewer = valid_token(workflow_uid), valid_token(viewer_uid)
    if not wf or not viewer:
        return False
    scope = scope_dir(root, wf, viewer)
    if not scope.exists():
        return False
    with _LOCK:
        stamp = float(now if now is not None else time.time())
        owner = _heal_missing_owner(scope, wf, viewer, stamp)
        if owner is None:
            return False
        if referenced is not None:
            owner["referenced"] = _name_list(referenced)
        if flagged is not None:
            owner["flagged"] = _name_list(flagged)
        if checkpoint_refs is not None:
            owner["checkpoint_refs"] = _name_list(checkpoint_refs)
        if has_checkpoint is not None:
            owner["has_checkpoint"] = bool(has_checkpoint)
            if not has_checkpoint:
                owner["checkpoint_refs"] = []
        if member is not None:
            # Member marking is monotonic: a transient non-member read during
            # workflow switch must not expose a member scope to orphan cleanup.
            owner["member"] = bool(member) or bool(owner.get("member"))
        owner["last_access"] = float(now if now is not None else time.time())
        return _write_owner(scope, owner)


def set_checkpoint_marks(
    root: str | Path | None,
    workflow_uid: Any,
    refs_by_viewer: dict[str, Iterable[str]] | None,
    *,
    has_checkpoint: bool,
) -> None:
    """Mark checkpoint protection from the snapshot routes; unknown scopes are skipped."""
    for viewer_uid, refs in (refs_by_viewer or {}).items():
        update_references(
            root,
            workflow_uid,
            viewer_uid,
            checkpoint_refs=list(refs) if has_checkpoint else [],
            has_checkpoint=has_checkpoint,
        )


# --- Display copies ---


def display_copy(image: Image.Image) -> Image.Image:
    """Return an RGB display copy capped at the long-side limit; alpha flattens on white."""
    img = image
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        background = Image.new("RGB", rgba.size, (255, 255, 255))
        background.paste(rgba, mask=rgba.split()[3])
        img = background
    elif img.mode != "RGB":
        img = img.convert("RGB")
    if max(img.size) > DISPLAY_MAX_SIDE:
        scale = DISPLAY_MAX_SIDE / float(max(img.size))
        img = img.resize(
            (max(1, round(img.size[0] * scale)), max(1, round(img.size[1] * scale))),
            Image.Resampling.LANCZOS,
        )
    return img


def _scope_files(scope: Path) -> list[Path]:
    if scope.is_symlink() or not scope.is_dir():
        return []
    return [
        p
        for p in scope.iterdir()
        if p.is_file() and not p.is_symlink() and parse_frame_filename(p.name)
    ]


def _scope_bytes(scope: Path) -> int:
    total = 0
    for path in _scope_files(scope):
        try:
            total += path.stat().st_size
        except OSError:
            pass
    return total


def _iter_scopes(root: Path) -> list[tuple[str, str, Path]]:
    base = root / CACHE_VERSION_DIR
    scopes: list[tuple[str, str, Path]] = []
    if base.is_symlink() or not base.is_dir():
        return scopes
    for wf_dir in sorted(base.iterdir()):
        if wf_dir.is_symlink() or not wf_dir.is_dir() or not valid_token(wf_dir.name):
            continue
        for viewer_dir in sorted(wf_dir.iterdir()):
            if viewer_dir.is_dir() and valid_token(viewer_dir.name):
                scopes.append((wf_dir.name, viewer_dir.name, viewer_dir))
    return scopes


def _eviction_candidates(
    root: Path, scopes: list[tuple[str, str, Path]], protect: set[Path]
) -> list[dict[str, Any]]:
    candidates: list[dict[str, Any]] = []
    for wf, viewer, scope in scopes:
        ok, _reason = owner_matches(scope, wf, viewer)
        if not ok:
            continue
        owner = read_owner(scope) or {}
        referenced = set(_name_list(owner.get("referenced")))
        flagged = set(_name_list(owner.get("flagged")))
        checkpoint = set(_name_list(owner.get("checkpoint_refs")))
        universal = 0 if not owner.get("member") else 1
        for path in _scope_files(scope):
            if path.resolve() in protect:
                continue
            # Tier order: unreferenced, then oldest unflagged, checkpoint/flag last.
            if path.name in flagged or path.name in checkpoint:
                tier = 2
            elif path.name in referenced:
                tier = 1
            else:
                tier = 0
            try:
                stat = path.stat()
            except OSError:
                continue
            candidates.append(
                {
                    "workflow_uid": wf,
                    "viewer_uid": viewer,
                    "scope": scope,
                    "path": path,
                    "name": path.name,
                    "size": stat.st_size,
                    "mtime": stat.st_mtime,
                    "tier": tier,
                    "universal": universal,
                }
            )
    candidates.sort(key=lambda c: (c["tier"], c["universal"], c["mtime"], c["name"]))
    return candidates


def _evict_until(
    root: Path,
    scopes: list[tuple[str, str, Path]],
    quota: int,
    protect: set[Path],
) -> list[dict[str, str]]:
    """Evict in tier order until the scoped bytes fit the soft quota."""
    evicted: list[dict[str, str]] = []
    total = sum(_scope_bytes(scope) for _wf, _v, scope in scopes)
    if total <= quota:
        return evicted
    touched: dict[Path, dict[str, Any]] = {}
    for cand in _eviction_candidates(root, scopes, protect):
        if total <= quota:
            break
        try:
            cand["path"].unlink()
        except OSError:
            continue
        total -= cand["size"]
        evicted.append(
            {
                "workflow_uid": cand["workflow_uid"],
                "viewer_uid": cand["viewer_uid"],
                "name": cand["name"],
            }
        )
        scope = cand["scope"]
        if scope not in touched:
            touched[scope] = read_owner(scope) or {}
        owner = touched[scope]
        frames = owner.get("frames") if isinstance(owner.get("frames"), dict) else {}
        frames.pop(cand["name"], None)
        owner["frames"] = frames
        for key in ("referenced", "flagged", "checkpoint_refs"):
            owner[key] = [n for n in _name_list(owner.get(key)) if n != cand["name"]]
    for scope, owner in touched.items():
        _write_owner(scope, owner)
    return evicted


def enforce_quotas(
    root: str | Path | None,
    *,
    viewer_scope: tuple[str, str] | None = None,
    protect: Iterable[Path] = (),
    viewer_quota: int = VIEWER_QUOTA_BYTES,
    global_quota: int = GLOBAL_QUOTA_BYTES,
) -> list[dict[str, str]]:
    """Apply the per-viewer quota first, then the global soft quota."""
    base = cache_root(root)
    protected = {Path(p).resolve() for p in protect}
    evicted: list[dict[str, str]] = []
    with _LOCK:
        if viewer_scope:
            wf, viewer = viewer_scope
            evicted += _evict_until(
                base, [(wf, viewer, scope_dir(base, wf, viewer))], viewer_quota, protected
            )
        evicted += _evict_until(base, _iter_scopes(base), global_quota, protected)
    return evicted


def save_display_copy(
    root: str | Path | None,
    workflow_uid: Any,
    viewer_uid: Any,
    image: Image.Image,
    *,
    step: int,
    sub: int,
    kind: str,
    digest: str,
    member: bool,
    session_id: str = PROCESS_SESSION_ID,
    viewer_quota: int = VIEWER_QUOTA_BYTES,
    global_quota: int = GLOBAL_QUOTA_BYTES,
    now: float | None = None,
) -> dict[str, Any]:
    """Store one display copy; reruns replace the old digest, same content is not rewritten."""
    wf, viewer = valid_token(workflow_uid), valid_token(viewer_uid)
    scope, owner = ensure_scope(
        root, wf, viewer, member=member, session_id=session_id, now=now
    )
    filename = frame_filename(step, sub, kind, digest)
    target = scope / filename
    stamp = float(now if now is not None else time.time())
    replaced: list[str] = []
    reused = target.is_file() and not target.is_symlink() and target.stat().st_size > 0
    with _LOCK:
        if reused:
            os.utime(target, None)
            shown = display_copy(image)
        else:
            shown = display_copy(image)
            tmp = scope / f".{filename}.{os.getpid()}.{threading.get_ident()}.tmp"
            try:
                shown.save(tmp, format="JPEG", quality=JPEG_QUALITY)
                replace_with_retry(tmp, target)
            finally:
                tmp.unlink(missing_ok=True)
        # A rerun of the same frame removes its previous digest file.
        prefix = filename.rsplit("_", 1)[0] + "_"
        for path in _scope_files(scope):
            if path.name != filename and path.name.startswith(prefix):
                path.unlink(missing_ok=True)
                replaced.append(path.name)
        owner = read_owner(scope) or owner
        frames = owner.get("frames") if isinstance(owner.get("frames"), dict) else {}
        for name in replaced:
            frames.pop(name, None)
        frames[filename] = {
            "step": max(0, int(step or 0)),
            "sub": max(0, int(sub or 0)),
            "kind": "b" if str(kind).lower() == "b" else "a",
            "digest": filename.rsplit("_", 1)[1].removesuffix(".jpg"),
            "size": target.stat().st_size,
            "orig_width": image.size[0],
            "orig_height": image.size[1],
            "created_at": stamp,
        }
        owner["frames"] = frames
        referenced = set(_name_list(owner.get("referenced")))
        referenced.difference_update(replaced)
        referenced.add(filename)
        owner["referenced"] = sorted(referenced)
        owner["last_access"] = stamp
        _write_owner(scope, owner)
        evicted = enforce_quotas(
            root,
            viewer_scope=(wf, viewer),
            protect=[target],
            viewer_quota=viewer_quota,
            global_quota=global_quota,
        )
    return {
        "filename": filename,
        "path": str(target),
        "rel_path": cache_rel_path(wf, viewer, filename),
        "size_bytes": target.stat().st_size if target.is_file() else 0,
        "width": shown.size[0],
        "height": shown.size[1],
        "orig_width": image.size[0],
        "orig_height": image.size[1],
        "reused": reused,
        "replaced": replaced,
        "evicted": evicted,
    }


# --- Exact deletion, stats, and orphan cleanup ---


def _delete_scope_files(scope: Path) -> dict[str, Any]:
    """Delete only cache files; unknown files and their manifest stay untouched."""
    removed = removed_bytes = 0
    leftover: list[str] = []
    entries = sorted(scope.iterdir(), key=lambda entry: entry.name)
    # The manifest goes last: if an unknown file keeps the folder alive, the
    # scope stays verifiable instead of becoming an ownerless warning loop.
    for entry in entries:
        if entry.name == OWNER_NAME:
            continue
        if entry.is_symlink() or not entry.is_file() or not _known_cache_entry(entry):
            leftover.append(entry.name)
            continue
        size = entry.stat().st_size
        entry.unlink()
        removed += 1
        removed_bytes += size
    owner_path = scope / OWNER_NAME
    if not leftover and owner_path.is_file() and not owner_path.is_symlink():
        removed_bytes += owner_path.stat().st_size
        owner_path.unlink()
        removed += 1
    elif owner_path.exists() or owner_path.is_symlink():
        leftover.append(OWNER_NAME)
    scope_removed = False
    if not leftover:
        try:
            scope.rmdir()
            scope_removed = True
            scope.parent.rmdir()
        except OSError:
            pass
    return {
        "removed_files": removed,
        "removed_bytes": removed_bytes,
        "leftover": sorted(set(leftover)),
        "scope_removed": scope_removed,
    }


def clear_scopes(
    root: str | Path | None, workflow_uid: Any, viewer_uids: Iterable[Any]
) -> dict[str, Any]:
    """Delete exact scopes after validating every owner; any mismatch deletes nothing."""
    wf = valid_token(workflow_uid)
    viewers = [valid_token(v) for v in (viewer_uids or [])]
    if not wf or not viewers or any(not v for v in viewers):
        raise CacheScopeError(
            "missing_cache_scope",
            "Cache clear requires workflow_uid and a non-empty viewer_uids list.",
        )
    base = cache_root(root)
    with _LOCK:
        plan: list[tuple[str, Path, bool]] = []
        for viewer in dict.fromkeys(viewers):
            scope = scope_dir(base, wf, viewer)
            if not scope.exists():
                plan.append((viewer, scope, False))
                continue
            ok, reason = owner_matches(scope, wf, viewer)
            recoverable = reason == "owner_missing" and _recoverable_missing_owner(scope)
            if not ok and not recoverable:
                raise CacheScopeError(
                    "cache_unverified",
                    "This Viewer's cache could not be verified, so nothing was deleted.",
                )
            plan.append((viewer, scope, True))
        results = []
        removed_files = removed_bytes = leftover_files = 0
        for viewer, scope, exists in plan:
            if not exists:
                results.append({"viewer_uid": viewer, "ok": True, "removed_files": 0})
                continue
            outcome = _delete_scope_files(scope)
            removed_files += outcome["removed_files"]
            removed_bytes += outcome["removed_bytes"]
            leftover_files += len(outcome["leftover"])
            results.append({"viewer_uid": viewer, "ok": True, **outcome})
        return {
            "workflow_uid": wf,
            "removed_files": removed_files,
            "removed_bytes": removed_bytes,
            "leftover_files": leftover_files,
            "results": results,
        }


def _legacy_flat_files(root: Path) -> list[Path]:
    if root.is_symlink() or not root.is_dir():
        return []
    return [
        p
        for p in root.iterdir()
        if p.is_file()
        and not p.is_symlink()
        and p.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tmp")
    ]


def cache_stats(root: str | Path | None = None) -> dict[str, Any]:
    base = cache_root(root)
    scopes = []
    total = 0
    for wf, viewer, scope in _iter_scopes(base):
        ok, reason = owner_matches(scope, wf, viewer)
        owner = read_owner(scope) or {}
        size = _scope_bytes(scope)
        total += size
        scopes.append(
            {
                "workflow_uid": wf,
                "viewer_uid": viewer,
                "bytes": size,
                "files": len(_scope_files(scope)),
                "member": bool(owner.get("member")),
                "has_checkpoint": bool(owner.get("has_checkpoint")),
                "last_access": owner.get("last_access"),
                "valid": ok,
                "invalid_reason": reason,
            }
        )
    legacy_bytes = sum(p.stat().st_size for p in _legacy_flat_files(base))
    return {
        "total_bytes": total + legacy_bytes,
        "scoped_bytes": total,
        "legacy_bytes": legacy_bytes,
        "viewer_quota_bytes": VIEWER_QUOTA_BYTES,
        "global_quota_bytes": GLOBAL_QUOTA_BYTES,
        "scopes": scopes,
    }


def clear_all(root: str | Path | None = None) -> dict[str, Any]:
    """Clear every valid scope plus legacy flat files; invalid scopes are skipped."""
    base = cache_root(root)
    removed_files = removed_bytes = 0
    skipped: list[dict[str, str]] = []
    with _LOCK:
        for wf, viewer, scope in _iter_scopes(base):
            ok, reason = owner_matches(scope, wf, viewer)
            recoverable = reason == "owner_missing" and _recoverable_missing_owner(scope)
            if not ok and not recoverable:
                skipped.append(
                    {"workflow_uid": wf, "viewer_uid": viewer, "reason": reason}
                )
                continue
            outcome = _delete_scope_files(scope)
            removed_files += outcome["removed_files"]
            removed_bytes += outcome["removed_bytes"]
            if outcome["leftover"]:
                skipped.append(
                    {
                        "workflow_uid": wf,
                        "viewer_uid": viewer,
                        "reason": "unknown_files_left",
                    }
                )
        legacy_removed = 0
        for path in _legacy_flat_files(base):
            removed_bytes += path.stat().st_size
            path.unlink()
            legacy_removed += 1
            removed_files += 1
    return {
        "removed_files": removed_files,
        "removed_bytes": removed_bytes,
        "legacy_removed": legacy_removed,
        "skipped": skipped,
    }


def cleanup_orphans(
    root: str | Path | None = None,
    *,
    now: float | None = None,
    session_id: str = PROCESS_SESSION_ID,
    orphan_age: float = ORPHAN_AGE_SECONDS,
) -> dict[str, Any]:
    """Drop stale scopes and previous-session universal scopes without a checkpoint."""
    base = cache_root(root)
    stamp = float(now if now is not None else time.time())
    removed: list[dict[str, str]] = []
    skipped: list[dict[str, str]] = []
    with _LOCK:
        for wf, viewer, scope in _iter_scopes(base):
            ok, reason = owner_matches(scope, wf, viewer)
            if not ok:
                # An ownerless folder holding only cache files is a leftover
                # from an interrupted clear; drop it once it is stale, but
                # never touch one containing unknown files.
                if reason == "owner_missing" and _recoverable_missing_owner(scope):
                    try:
                        latest = max(
                            [scope.stat().st_mtime]
                            + [entry.stat().st_mtime for entry in scope.iterdir()]
                        )
                    except OSError:
                        latest = stamp
                    if stamp - latest > orphan_age:
                        _delete_scope_files(scope)
                        removed.append({"workflow_uid": wf, "viewer_uid": viewer})
                        continue
                skipped.append(
                    {"workflow_uid": wf, "viewer_uid": viewer, "reason": reason}
                )
                continue
            owner = read_owner(scope) or {}
            if owner.get("has_checkpoint"):
                continue
            last_access = float(owner.get("last_access") or owner.get("created_at") or 0)
            stale = stamp - last_access > orphan_age
            dead_session = (
                not owner.get("member")
                and str(owner.get("session_id") or "") != str(session_id)
            )
            if stale or dead_session:
                _delete_scope_files(scope)
                removed.append({"workflow_uid": wf, "viewer_uid": viewer})
    return {"removed_scopes": removed, "skipped": skipped}


# --- Serving gate ---


def resolve_cache_path(root: str | Path | None, raw_path: str) -> Path | None:
    """Resolve an absolute or cache-relative path only inside a valid owned scope."""
    base = cache_root(root)
    text = str(raw_path or "").strip().replace("\\", "/")
    if not text:
        return None
    if text.startswith(f"{CACHE_DIR_NAME}/"):
        candidate = base / text[len(CACHE_DIR_NAME) + 1 :]
    elif text.startswith(f"{CACHE_VERSION_DIR}/"):
        candidate = base / text
    elif os.path.isabs(text):
        candidate = Path(text)
    else:
        return None
    candidate = Path(os.path.normpath(str(candidate)))
    if candidate.is_symlink() or not _is_within(candidate, base):
        return None
    try:
        parts = candidate.relative_to(base).parts
    except ValueError:
        return None
    if len(parts) != 4 or parts[0] != CACHE_VERSION_DIR:
        return None
    _version, wf, viewer, filename = parts
    if not parse_frame_filename(filename):
        return None
    ok, _reason = owner_matches(candidate.parent, wf, viewer)
    return candidate if ok else None
