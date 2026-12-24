# © 2026 Herman Kwan | Released under the MIT License
# modules/upload_store.py
# Scoped upload store: exact workflow/loader upload deletion under input/iseq.
# @layer backend
# @version v1.0.5.20261222.1 | @date 2026-12-22 | Transient-lock retry; already-gone counts as deleted

from __future__ import annotations

import logging
import os
import re
import stat
import time
import unicodedata
from pathlib import Path
from typing import Any

_SCOPE_TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_LOG = logging.getLogger(__name__)


def valid_scope_token(raw: Any) -> str:
    """Return the token only when it is one exact safe path segment."""
    token = str(raw or "").strip()
    return token if _SCOPE_TOKEN_RE.fullmatch(token) else ""


def upload_scope_dir(input_dir: str | Path, workflow_uid: str, loader_uid: str) -> Path | None:
    """Build input/iseq/<workflowUid>/<loaderUid> from validated identity only."""
    workflow = valid_scope_token(workflow_uid)
    loader = valid_scope_token(loader_uid)
    if not workflow or not loader:
        return None
    return Path(input_dir) / "iseq" / workflow / loader


def _is_link(path: Path) -> bool:
    # Junctions are links for deletion purposes even when islink says otherwise.
    if os.path.islink(path):
        return True
    is_junction = getattr(path, "is_junction", None)
    return bool(is_junction and is_junction())


def _within(path: Path, base: Path) -> bool:
    try:
        return os.path.commonpath([os.path.realpath(path), os.path.realpath(base)]) == os.path.realpath(base)
    except ValueError:
        return False


def _remove_file(path: Path) -> None:
    try:
        os.remove(path)
    except PermissionError:
        # A read-only upload is still plugin state; make it writable and retry once.
        os.chmod(path, stat.S_IWRITE | stat.S_IREAD)
        os.remove(path)


def _remove_file_retry(path: Path) -> bool:
    # Windows locks (interrupted prompt, indexer) clear after a short delay;
    # a file gone by recheck is a success, never a false failure.
    for delay in (0, 0.1, 0.3, 0.6):
        if delay:
            time.sleep(delay)
        if not os.path.lexists(path):
            return True
        try:
            _remove_file(path)
            return True
        except FileNotFoundError:
            return True
        except OSError:
            if not os.path.lexists(path):
                return True
    return not os.path.lexists(path)


def _remove_empty_dir(path: Path) -> None:
    try:
        os.rmdir(path)
    except PermissionError:
        os.chmod(path, stat.S_IWRITE | stat.S_IREAD | stat.S_IEXEC)
        os.rmdir(path)


def delete_uploaded_files(
    input_dir: str | Path,
    workflow_uid: str,
    loader_uid: str,
    files: Any,
    reason: str = "delete_uploaded_files",
) -> dict[str, Any]:
    """Delete listed files only inside the caller's exact upload scope."""
    scope = upload_scope_dir(input_dir, workflow_uid, loader_uid)
    if scope is None:
        return {"ok": False, "code": "missing_delete_scope", "deleted": 0, "rejected": [], "failed": []}
    if not isinstance(files, list) or not files:
        return {"ok": True, "deleted": 0, "rejected": [], "failed": []}

    real_scope = Path(os.path.realpath(scope))
    deleted = 0
    rejected: list[str] = []
    failed: list[str] = []
    dirs_to_clean: set[Path] = set()
    for rel in files:
        if not isinstance(rel, str) or not rel:
            rejected.append(str(rel))
            continue
        cleaned = unicodedata.normalize("NFC", rel).replace("\\", "/").lstrip("/")
        # A Windows drive path keeps its drive after slash normalization.
        candidate = Path(cleaned) if os.path.isabs(cleaned) else Path(input_dir) / cleaned
        if not _within(candidate, scope) or Path(os.path.realpath(candidate)) == real_scope:
            rejected.append(rel)
            continue
        if not os.path.lexists(candidate):
            # Already deleted (concurrent cleanup or delayed removal): goal met.
            deleted += 1
            continue
        if not candidate.is_file() or _is_link(candidate):
            rejected.append(rel)
            continue
        parent = Path(os.path.realpath(candidate)).parent
        if not _remove_file_retry(candidate):
            failed.append(rel)
            continue
        deleted += 1
        if parent != real_scope:
            dirs_to_clean.add(parent)

    for directory in sorted(dirs_to_clean, key=lambda p: len(str(p)), reverse=True):
        current = directory
        while current != real_scope and _within(current, real_scope):
            try:
                if current.is_dir() and not _is_link(current) and not os.listdir(current):
                    _remove_empty_dir(current)
                    current = current.parent
                else:
                    break
            except OSError:
                break
    _LOG.info("delete uploaded files reason=%s workflow=%s loader=%s deleted=%s", reason, workflow_uid, loader_uid, deleted)
    return {"ok": not failed, "deleted": deleted, "rejected": rejected, "failed": failed, "reason": reason}


def clear_upload_scope(
    input_dir: str | Path,
    workflow_uid: str,
    loader_uid: str,
    reason: str = "clear_scope",
) -> dict[str, Any]:
    """Delete one Loader scope whole; identity or link mismatch deletes nothing."""
    workflow = valid_scope_token(workflow_uid)
    loader = valid_scope_token(loader_uid)
    scope = upload_scope_dir(input_dir, workflow, loader)
    if scope is None:
        return {
            "ok": False,
            "code": "missing_delete_scope",
            "error": "Delete requires valid workflow_uid and node_uid; nothing was deleted.",
            "deleted": 0,
            "removed_dirs": 0,
            "failed": [],
        }
    upload_root = Path(input_dir) / "iseq"
    workflow_dir = upload_root / workflow
    if not scope.exists() and not _is_link(scope):
        return {"ok": True, "deleted": 0, "removed_dirs": 0, "failed": []}

    # A linked workflow or loader segment could point outside the scope; fail closed.
    if _is_link(workflow_dir) or _is_link(scope) or not scope.is_dir():
        return {
            "ok": False,
            "code": "upload_scope_mismatch",
            "error": "Upload scope identity check failed; nothing was deleted.",
            "deleted": 0,
            "removed_dirs": 0,
            "failed": [str(scope)],
        }
    try:
        parts = Path(os.path.realpath(scope)).relative_to(Path(os.path.realpath(upload_root))).parts
    except ValueError:
        parts = ()
    if len(parts) != 2 or os.path.normcase(parts[0]) != os.path.normcase(workflow) \
            or os.path.normcase(parts[1]) != os.path.normcase(loader):
        return {
            "ok": False,
            "code": "upload_scope_mismatch",
            "error": "Upload scope identity check failed; nothing was deleted.",
            "deleted": 0,
            "removed_dirs": 0,
            "failed": [str(scope)],
        }

    deleted = 0
    removed_dirs = 0
    failed: list[str] = []
    # Bottom-up walk removes source folders before their empty parents.
    for root, dirs, names in os.walk(scope, topdown=False, followlinks=False):
        root_path = Path(root)
        for name in names:
            target = root_path / name
            if _remove_file_retry(target):
                deleted += 1
            else:
                failed.append(str(target))
        for name in dirs:
            target = root_path / name
            if _is_link(target):
                # Removing a link never touches its target.
                try:
                    _remove_file(target)
                    removed_dirs += 1
                except OSError:
                    failed.append(str(target))
                continue
            try:
                _remove_empty_dir(target)
                removed_dirs += 1
            except OSError:
                if target.exists():
                    failed.append(str(target))
    # The loader layer goes, then the workflow layer only when it is empty.
    for directory in (scope, workflow_dir):
        try:
            if directory.is_dir() and not _is_link(directory) and not os.listdir(directory):
                _remove_empty_dir(directory)
                removed_dirs += 1
        except OSError:
            if directory.exists() and not os.listdir(directory):
                failed.append(str(directory))

    result: dict[str, Any] = {
        "ok": not failed,
        "deleted": deleted,
        "removed_dirs": removed_dirs,
        "failed": failed,
        "reason": reason,
    }
    _LOG.info(
        "clear upload scope reason=%s workflow=%s loader=%s deleted=%s",
        reason, workflow, loader, deleted,
    )
    if failed:
        result["code"] = "upload_delete_failed"
        result["error"] = f"Could not delete {len(failed)} uploaded item(s) in this Loader scope."
    return result
