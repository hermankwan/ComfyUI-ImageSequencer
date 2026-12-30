# © 2026 Herman Kwan | Released under the MIT License
# routes.py
# HTTP endpoints for ImageSequencer; schema v2 snapshots live under snapshots/.
# @layer backend
# @version v1.1.2.20261229.1 | @date 2026-12-29 | Disk guard preserves loaded and pending prompts

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import logging
import os
import posixpath
import re
import shutil
import sys
import threading
import time
import traceback
import unicodedata
import uuid
from pathlib import Path
from typing import Any

from aiohttp import web
from PIL import Image

try:
    from server import PromptServer
except Exception as exc:
    raise RuntimeError(
        "routes.py must be imported within the ComfyUI runtime."
    ) from exc

import folder_paths

from .modules.image_processor import ImageScanner, ImageSorter, ImageValidator
from .modules.snapshot_store import (
    SnapshotStore,
    cleanup_orphan_snapshots,
    is_unsaved_placeholder_path,
    real_bound_path,
    delete_snapshot_files,
    find_adoption_candidates,
    find_identity_snapshot_file,
    canonical_node_uid,
    compute_name_code,
    empty_section,
    fnv1a_utf8,
    migrate_checkpoint,
    migrate_doc,
    normalize_members,
    normalize_section,
    parse_legacy_section_key,
    preserve_loader_prompt,
    write_json_atomic,
)
from .modules import cache_store, upload_store
from .modules.saver_open import open_saved_image
from .modules.prompt_sequence import (
    PromptFormatError,
    list_prompt_files,
    parse_import_text,
    parse_prompts_document,
    parse_single_document,
    is_multi_document,
    scan_prompt_directory,
    join_prompt_files,
    split_prompt_file,
    write_prompt_file,
)
from .modules.models import IMAGE_EXTS, THUMB_DEFAULT, THUMB_MAX, THUMB_MIN
from .modules.path_registry import (
    add_material_root,
    extract_snapshot_source_paths,
    get_material_roots,
    is_registered_source,
    is_within_material_roots,
    register_snapshot_sources,
    register_sources,
    remove_material_root,
    set_browse_enabled,
)
from .nodes.saver import (
    _CONFIG_LOCK as _SAVER_CONFIG_LOCK,
    ensure_and_read_saver_fields,
    render_saver_fields,
    save_saver_fields_config,
)
from .utils.helpers import clamp, is_supported_ext, normalize_dir

if getattr(PromptServer, "instance", None) is None:
    raise RuntimeError(
        "PromptServer.instance is not initialized yet; routes.py was imported too early."
    )

routes = PromptServer.instance.routes
_LOG = logging.getLogger(__name__)
_CONFIG_LOCK = (
    _SAVER_CONFIG_LOCK
    if isinstance(_SAVER_CONFIG_LOCK, type(threading.RLock()))
    else threading.RLock()
)
_UPLOAD_SEQ = 0
_UPLOAD_SEQ_LOCK = threading.Lock()
MAX_STEM_LEN = 64
MAX_UPLOAD_FILES = 2000
MAX_UPLOAD_FILE_BYTES = 100 * 1024 * 1024
MAX_UPLOAD_TOTAL_BYTES = 1024 * 1024 * 1024

SNAPSHOT_DIR_NAME = "snapshots"
_SAFE_TOKEN_RE = re.compile(r"[^A-Za-z0-9_-]+")
_TEMP_SEGMENT_RE = re.compile(r"(?:^|/)(?:temp|tmp|cache)(?:/|$)", re.IGNORECASE)
_VALID_SECTIONS = {"queuer", "loader", "saver", "viewer", "timer"}
_SNAPSHOT_STORE = SnapshotStore()
_SNAP_4SEG_RE = re.compile(r"^ss_([A-Za-z0-9_-]+)_([A-Za-z0-9_-]+)_([0-9a-fA-F]{8})\.json$")

# --- Path & File Helpers ---


def _next_upload_suffix() -> str:
    global _UPLOAD_SEQ
    with _UPLOAD_SEQ_LOCK:
        _UPLOAD_SEQ = (_UPLOAD_SEQ + 1) % 10000
        return f"{int(time.time()) % 100000}_{_UPLOAD_SEQ}"


def _normalize_nfc(text: str) -> str:
    return unicodedata.normalize("NFC", str(text or ""))


def _is_hidden_or_macos_meta(name_or_path: str) -> bool:
    clean = _normalize_nfc(name_or_path).strip().replace("\\", "/")
    if not clean:
        return False
    lower = clean.lower()
    if (
        "imagemetadatastrippertemp" in lower
        or "bravesoftware" in lower
        or "brave-browser" in lower
        or "user data" in lower
        or "ebwebview" in lower
        or "/appdata/local/temp" in lower
        or bool(_TEMP_SEGMENT_RE.search(clean))
    ):
        return True
    parts = [p for p in clean.split("/") if p and p not in (".", "..")]
    return any(
        part == ".DS_Store" or part.startswith("._") or part == "__MACOSX"
        for part in parts
    )


def _get_plugin_root() -> Path:
    here = Path(__file__).resolve()
    if here.parent.name in ("server", "routes", "api", "web"):
        return here.parent.parent
    return here.parent


def _get_snapshots_dir() -> Path:
    snap_dir = _get_plugin_root() / SNAPSHOT_DIR_NAME
    snap_dir.mkdir(parents=True, exist_ok=True)
    return snap_dir


def _compute_checksum(value: str) -> str:
    return fnv1a_utf8(str(value or ""))


def _sanitize_token(raw: str) -> str:
    return _SAFE_TOKEN_RE.sub("_", str(raw or "").strip()).strip("_")


def _clean_workflow_name(raw: Any, fallback: str = "") -> str:
    cleaned = _normalize_nfc(str(raw or "")).strip().replace("\\", "/")
    if "/" in cleaned:
        cleaned = cleaned.split("/")[-1].strip()
    if cleaned:
        return cleaned
    fb = _normalize_nfc(str(fallback or "")).strip().replace("\\", "/")
    if "/" in fb:
        fb = fb.split("/")[-1].strip()
    return fb


def _is_within_directory(target_path: str, base_dir: str) -> bool:
    try:
        return (
            os.path.commonpath([os.path.realpath(target_path), os.path.realpath(base_dir)])
            == os.path.realpath(base_dir)
        )
    except ValueError:
        return False


def _resolve_snapshot_file(
    workflow_uid: str = "",
    checksum: str = "",
    file_path: str = "",
    queuer_id: str = "",
    workflow_name: str = "",
    *,
    create_if_missing: bool = False,
    bound_path: str = "",
) -> tuple[str, str, Path | None]:
    """Resolve the one snapshot file; a UID mismatch returns the mismatch sentinel.

    The name code in the filename is cosmetic: when the preferred file does
    not exist (the host title may be unsettled at restore time), the real
    file for this exact identity under another code wins, so restore never
    reads an empty orphan and writes never split across two files.
    """
    snap_dir = _get_snapshots_dir()
    clean_uid = _sanitize_token(workflow_uid)
    clean_qid = _sanitize_token(queuer_id)
    raw_fp = str(file_path or "").strip().replace("\\", "/")
    if raw_fp:
        base_name = os.path.basename(raw_fp)
        m4 = _SNAP_4SEG_RE.fullmatch(base_name)
        if not m4:
            return "__mismatch__", "", None
        uid_part, q_part, cs_part = m4.group(1), m4.group(2), m4.group(3).lower()
        if (clean_uid and uid_part != clean_uid) or (clean_qid and q_part != clean_qid):
            return "__mismatch__", "", None
        candidate = (snap_dir / base_name).resolve()
        if not _is_within_directory(str(candidate), str(snap_dir)):
            return "__mismatch__", "", None
        found = find_identity_snapshot_file(
            snap_dir, uid_part, q_part, base_name, bound_path, workflow_name
        )
        if found is not None:
            return uid_part, found.name.rsplit("_", 1)[-1].removesuffix(".json").lower(), found
        if candidate.is_file():
            return uid_part, cs_part, candidate
        if create_if_missing:
            return uid_part, cs_part, candidate
        return uid_part, cs_part, None
    if not clean_uid or not clean_qid:
        return "", "", None
    clean_cs = re.sub(r"[^0-9a-fA-F]", "", str(checksum or "")).lower()[:8]
    if len(clean_cs) != 8:
        clean_cs = compute_name_code(workflow_name) if workflow_name else _compute_checksum(clean_uid)
    candidate = (snap_dir / f"ss_{clean_uid}_{clean_qid}_{clean_cs}.json").resolve()
    if not _is_within_directory(str(candidate), str(snap_dir)):
        return "__mismatch__", "", None
    found = find_identity_snapshot_file(
        snap_dir, clean_uid, clean_qid, candidate.name, bound_path, workflow_name
    )
    if found is not None:
        return clean_uid, found.name.rsplit("_", 1)[-1].removesuffix(".json").lower(), found
    if candidate.is_file():
        return clean_uid, clean_cs, candidate
    if create_if_missing:
        return clean_uid, clean_cs, candidate
    return clean_uid, clean_cs, None


def _get_comfy_root_and_input() -> tuple[str, str]:
    try:
        raw_input = folder_paths.get_input_directory()
    except Exception:
        raw_input = ""
    input_dir = (
        os.path.abspath(os.path.expanduser(raw_input))
        if raw_input
        else os.path.abspath(os.path.join(os.getcwd(), "input"))
    )
    comfy_root = os.path.abspath(os.path.join(input_dir, ".."))
    return comfy_root, input_dir


def _package_prompts_dir() -> str:
    return str(Path(__file__).resolve().parent / "prompts")


def _resolve_prompt_target(raw_dir: str) -> str:
    """Prompt folders never fall back to the image input directory.

    An empty prompt browse starts at the bundled prompts example folder
    (browsing only; it becomes the prompt folder only via the check
    button or the native picker). Prompt read/write callers reject an
    empty dir before resolving.
    """
    if not str(raw_dir or "").strip():
        bundled = _package_prompts_dir()
        return bundled if os.path.isdir(bundled) else _get_comfy_root_and_input()[0]
    return _resolve_browse_target(raw_dir)


def _resolve_browse_target(raw_dir: str) -> str:
    comfy_root, input_dir = _get_comfy_root_and_input()
    cleaned = _normalize_nfc(normalize_dir(raw_dir)).strip().strip('"').strip("'")
    if not cleaned:
        return input_dir if os.path.isdir(input_dir) else comfy_root

    norm_slashes = cleaned.replace("\\", "/").strip("/")
    lower_norm = norm_slashes.lower()
    if lower_norm in ("comfyui/input", "comfyui\\input"):
        return input_dir
    if lower_norm == "comfyui":
        return comfy_root
    if lower_norm.startswith("comfyui/"):
        candidate = os.path.abspath(os.path.join(comfy_root, norm_slashes[len("comfyui/") :]))
        if os.path.exists(candidate):
            return candidate

    expanded = os.path.expanduser(cleaned)
    if os.path.isabs(expanded):
        return os.path.abspath(expanded)
    from_root = os.path.abspath(os.path.join(comfy_root, expanded))
    return from_root if os.path.exists(from_root) else os.path.abspath(os.path.join(os.getcwd(), expanded))


def _shorten_stem_if_needed(stem: str, max_len: int = MAX_STEM_LEN) -> str:
    clean_stem = _normalize_nfc(stem).strip()
    if not clean_stem:
        return ""
    if len(clean_stem) <= max_len:
        return clean_stem
    digest = hashlib.sha1(clean_stem.encode("utf-8", errors="ignore")).hexdigest()[:6]
    return f"{clean_stem[: max(8, max_len - len(digest) - 1)]}_{digest}"


def _sanitize_upload_rel_path(raw_filename: str) -> str:
    normalized = posixpath.normpath(_normalize_nfc(raw_filename).replace("\\", "/").lstrip("/"))
    if not normalized or normalized in (".", ".."):
        return ""
    parts = [p for p in normalized.split("/") if p and p != ".."]
    if not parts:
        return ""

    safe_parts: list[str] = []
    for idx, part in enumerate(parts):
        if _is_hidden_or_macos_meta(part):
            return ""
        if idx < len(parts) - 1:
            safe_parts.append(_shorten_stem_if_needed(part, max_len=40))
        else:
            stem, ext = posixpath.splitext(part)
            safe_parts.append(f"{_shorten_stem_if_needed(stem)}{(ext or '.png').lower()}")
    return "/".join(safe_parts)


# --- Snapshot Document Store ---


def _snapshot_identity(
    workflow_uid: str, queuer_id: str, rel_path: str, workflow_name: str, bound_path: str
) -> dict[str, str]:
    return {
        "workflow_uid": workflow_uid,
        "queuer_uid": queuer_id,
        "workflow_name": workflow_name,
        "bound_path": bound_path,
        "file_name": os.path.basename(rel_path),
        "file_path": rel_path,
    }


def _read_snapshot_doc(path: Path | None) -> dict[str, Any] | None:
    if not path or not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _write_json_atomic(path: Path, payload: dict[str, Any]) -> None:
    write_json_atomic(path, payload)


# --- HTTP Route Handlers ---


def _json_error(message: str, status: int = 500) -> web.Response:
    # Standard HTTP status plus the ok field older frontends branch on.
    return web.json_response({"ok": False, "error": message}, status=status)


async def _blocking(fn, *args, **kwargs):
    """Run blocking filesystem work off the event loop."""
    return await asyncio.to_thread(fn, *args, **kwargs)


def _clean_reason(raw: Any, fallback: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(raw or ""))[:80].strip("_")
    return cleaned or fallback


def _default_material_roots() -> list[str]:
    comfy_root, input_dir = _get_comfy_root_and_input()
    # The input tree itself is a root so a junctioned input dir still covers
    # scoped uploads after realpath resolution.
    return [comfy_root, input_dir]


def _is_scoped_upload_dir(directory: str) -> bool:
    """Return True for input/iseq/<workflowUid>/<nodeUid>/... upload scopes."""
    _comfy_root, input_dir = _get_comfy_root_and_input()
    upload_root = os.path.join(input_dir, "iseq")
    if not _is_within_directory(directory, upload_root):
        return False
    try:
        parts = Path(os.path.realpath(directory)).relative_to(
            Path(os.path.realpath(upload_root))
        ).parts
    except ValueError:
        return False
    return len(parts) >= 2 and _valid_scope_token(parts[0]) and _valid_scope_token(parts[1])


def _snapshot_manifest_authorizes(directory: str) -> bool:
    """Allow a directory a saved snapshot manifest already records as a source."""
    # Restore may list before the snapshot read registers its sources, and the
    # config registry may be gone while snapshots survive; the manifest the
    # user created by loading the sequence is the authorization record.
    try:
        snap_dir = _get_snapshots_dir()
        for entry in snap_dir.glob("*.json"):
            try:
                doc = json.loads(entry.read_text(encoding="utf-8"))
            except Exception:
                continue
            _files, dirs = extract_snapshot_source_paths(doc)
            for recorded in dirs:
                if _is_within_directory(directory, recorded):
                    register_sources(dirs=[recorded])
                    return True
    except Exception:
        return False
    return False


def _browse_gate(directory: str) -> web.Response | None:
    """Reject browse/list outside configured material roots or when browsing is disabled."""
    # Scoped uploads are plugin-owned state; restoring them never needs a root grant,
    # even when general browsing is disabled for remote deployments.
    if _is_scoped_upload_dir(directory):
        return None
    # A directory the user already authorized (native picker, server drawer,
    # Add root) or a snapshot manifest records restores without a new grant;
    # only never-authorized paths (hand-typed, shared workflows) need Add root.
    if is_registered_source(directory) or _snapshot_manifest_authorizes(directory):
        return None
    info = get_material_roots(_default_material_roots())
    if not info["browse_enabled"]:
        return web.json_response(
            {"ok": False, "code": "browse_disabled", "error": "Browse/list endpoints are disabled.", "roots": info["roots"]},
            status=403,
        )
    if not is_within_material_roots(directory, _default_material_roots()):
        return web.json_response(
            {
                "ok": False,
                "code": "outside_material_roots",
                "error": "Directory is outside the configured material roots; add it as a material root first.",
                "dir": _normalize_nfc(directory).replace(chr(92), "/"),
                "roots": info["roots"],
            },
            status=403,
        )
    return None


def _resolve_servable_image(raw_path: str) -> str | None:
    """Resolve only registered sources, owned cache scopes, and scoped uploads."""
    cached = cache_store.resolve_cache_path(None, raw_path)
    if cached is not None:
        return str(cached)
    path = os.path.normpath(os.path.expanduser(str(raw_path or "").replace("\\", "/")))
    if not path:
        return None
    if is_registered_source(path):
        return path
    _comfy_root, input_dir = _get_comfy_root_and_input()
    upload_root = os.path.join(input_dir, "iseq")
    if _is_within_directory(path, upload_root):
        try:
            parts = Path(os.path.realpath(path)).relative_to(
                Path(os.path.realpath(upload_root))
            ).parts
        except ValueError:
            return None
        # Scoped uploads are input/iseq/<workflowUid>/<nodeUid>/[folder/]...
        if len(parts) >= 3 and _valid_scope_token(parts[0]) and _valid_scope_token(parts[1]):
            return path
    return None


def _frame_cache_names(frames: Any, *, flagged_only: bool = False) -> list[str]:
    names: list[str] = []
    for frame in frames if isinstance(frames, list) else []:
        if not isinstance(frame, dict):
            continue
        if flagged_only and str(frame.get("flag") or "none") == "none":
            continue
        for key in ("a_cache", "b_cache"):
            name = os.path.basename(str(frame.get(key) or "").replace("\\", "/"))
            if cache_store.parse_frame_filename(name):
                names.append(name)
    return names


def _sync_viewer_cache_refs(workflow_uid: str, viewer_uid: str, section: Any) -> None:
    frames = section.get("frames") if isinstance(section, dict) else None
    cache_store.update_references(
        None,
        workflow_uid,
        viewer_uid,
        referenced=_frame_cache_names(frames),
        flagged=_frame_cache_names(frames, flagged_only=True),
    )


def _sync_checkpoint_cache_marks(workflow_uid: str, checkpoint: Any, members: Any) -> None:
    viewers = checkpoint.get("viewers") if isinstance(checkpoint, dict) else None
    if isinstance(viewers, dict) and viewers:
        cache_store.set_checkpoint_marks(
            None,
            workflow_uid,
            {
                uid: _frame_cache_names(entry.get("frames") if isinstance(entry, dict) else None)
                for uid, entry in viewers.items()
            },
            has_checkpoint=True,
        )
        return
    member_viewers = members.get("viewers") if isinstance(members, dict) else []
    cache_store.set_checkpoint_marks(
        None,
        workflow_uid,
        {str(uid): [] for uid in (member_viewers or [])},
        has_checkpoint=False,
    )


def _unregistered_response(path: str) -> web.Response:
    return web.json_response(
        {
            "ok": False,
            "code": "unregistered_source",
            "error": "Image path is not a registered source; load it through the Loader, browse, upload, or a snapshot first.",
            "path": _normalize_nfc(path).replace(chr(92), "/"),
        },
        status=403,
    )


def _valid_scope_token(raw: Any) -> str:
    return upload_store.valid_scope_token(raw)


def _resolve_workflow_file(raw_path: str) -> str:
    cleaned = _normalize_nfc(str(raw_path or "")).strip().strip('"').strip("'")
    if not cleaned or not cleaned.lower().endswith(".json"):
        return ""
    expanded = os.path.expanduser(cleaned.replace("\\", "/"))
    if os.path.isabs(expanded):
        return expanded if os.path.isfile(expanded) else ""
    comfy_root, _input_dir = _get_comfy_root_and_input()
    candidates = [
        os.path.join(comfy_root, expanded),
        os.path.join(comfy_root, "user", "default", expanded),
        os.path.join(comfy_root, "user", expanded),
        os.path.join(comfy_root, "user", "default", "workflows", expanded),
        os.path.join(os.getcwd(), expanded),
    ]
    for candidate in candidates:
        if os.path.isfile(candidate):
            return candidate
    return ""


def _workflow_path_exists(raw_path: str) -> bool:
    return bool(_resolve_workflow_file(raw_path))


def _workflow_file_identity_uid(path: str) -> str:
    """Identity stamped in a workflow file: extra UID, else unanimous node owner."""
    try:
        if not path or os.path.getsize(path) > 32 * 1024 * 1024:
            return ""
        with open(path, encoding="utf-8") as handle:
            doc = json.load(handle)
    except Exception:
        return ""
    if not isinstance(doc, dict):
        return ""
    extra = doc.get("extra") if isinstance(doc.get("extra"), dict) else {}
    uid = _sanitize_token(str(extra.get("iseq_workflow_uid") or "").strip())
    if uid:
        return uid
    owners = set()
    for node in doc.get("nodes") or []:
        if not isinstance(node, dict):
            continue
        props = node.get("properties") if isinstance(node.get("properties"), dict) else {}
        owner = _sanitize_token(str(props.get("iseq_owner_workflow_uid") or "").strip())
        if owner:
            owners.add(owner)
    return owners.pop() if len(owners) == 1 else ""


def _workflow_path_info(raw_path: str) -> dict[str, Any]:
    resolved = _resolve_workflow_file(raw_path)
    return {
        "exists": bool(resolved),
        "workflow_uid": _workflow_file_identity_uid(resolved) if resolved else "",
    }


@routes.post("/iseq/identity/path_exists")
async def iseq_identity_path_exists(request: web.Request) -> web.Response:
    try:
        payload = await request.json()
    except Exception:
        return _json_error("Invalid JSON payload", status=400)
    if not isinstance(payload, dict):
        return _json_error("Invalid payload object", status=400)
    info = await _blocking(_workflow_path_info, payload.get("path", ""))
    return web.json_response({"ok": True, **info})


def _list_sync(query: dict[str, str]) -> web.Response:
    directory = _normalize_nfc(normalize_dir(query.get("dir", "")))
    if not directory:
        return web.json_response({"ok": True, "dir": directory, "total": 0, "files": []})
    if not os.path.isdir(directory):
        return web.json_response(
            {"ok": False, "code": "directory_not_found", "error": f"Directory does not exist: {directory!r}", "dir": directory, "total": 0, "files": []},
            status=404,
        )
    gate = _browse_gate(directory)
    if gate is not None:
        return gate

    raw_types = query.get("types", "all")
    include_subdirs = query.get("subdirs", "0") in ("1", "true", "True", "yes")
    raw_sort = query.get("sort", "natural")

    try:
        result = ImageScanner.scan(directory, raw_types, include_subdirs)
        result.files = [
            f
            for f in result.files
            if not _is_hidden_or_macos_meta(getattr(f, "name", "") or getattr(f, "path", ""))
        ]
        result.files = ImageSorter.sort(result.files, raw_sort)
        result.total = len(result.files)
        register_sources(
            files=[getattr(f, "path", "") for f in result.files], dirs=[directory]
        )
        return web.json_response(result.to_dict())
    except Exception as exc:
        return _json_error(f"Scan failed: {exc}")


@routes.get("/iseq/list")
async def iseq_list(request: web.Request) -> web.Response:
    return await _blocking(_list_sync, dict(request.query))


def _browse_sync(query: dict[str, str], kind_override: str | None = None) -> web.Response:
    # Prompt browsing is decoupled from images: an empty prompt dir
    # starts at the bundled prompts folder, never ComfyUI input. The
    # dedicated /iseq/browse-prompts endpoint forces kind="prompts" so a
    # stale backend can never silently serve the image input folder.
    kind = kind_override or query.get("kind")
    directory = (
        _resolve_prompt_target(query.get("dir", ""))
        if kind == "prompts"
        else _resolve_browse_target(query.get("dir", ""))
    )
    if not os.path.isdir(directory):
        return _json_error(f"Directory does not exist: {directory!r}", status=404)
    if kind == "prompts" and not str(query.get("dir", "")).strip():
        # Bundled example folder is package-owned; browsing it needs no grant.
        register_sources(dirs=[directory])
    gate = _browse_gate(directory)
    if gate is not None:
        return gate

    dirs: list[dict[str, Any]] = []
    files: list[dict[str, Any]] = []
    try:
        for entry in os.scandir(directory):
            if _is_hidden_or_macos_meta(entry.name):
                continue
            try:
                st = entry.stat()
            except OSError:
                continue
            if entry.is_dir():
                dirs.append(
                    {
                        "name": _normalize_nfc(entry.name),
                        "path": _normalize_nfc(os.path.abspath(entry.path)).replace("\\", "/"),
                        "is_dir": True,
                        "mtime": st.st_mtime,
                        "size": 0,
                    }
                )
            elif entry.is_file() and (
                entry.name.lower().endswith(".json")
                if kind == "prompts"
                else is_supported_ext(entry.name, IMAGE_EXTS)
            ):
                files.append(
                    {
                        "name": _normalize_nfc(entry.name),
                        "is_dir": False,
                        "mtime": st.st_mtime,
                        "size": st.st_size,
                    }
                )
    except OSError as exc:
        return _json_error(f"Failed to read directory: {exc}")

    dirs.sort(key=lambda item: item["name"].lower())
    files.sort(key=lambda item: item["name"].lower())
    # Prompt JSON files are not image sources; only the folder grant is
    # registered so tree navigation can continue from here.
    register_sources(
        files=(
            []
            if kind == "prompts"
            else [os.path.join(directory, f["name"]) for f in files]
        ),
        dirs=[directory],
    )

    norm_dir = _normalize_nfc(os.path.abspath(directory)).replace("\\", "/")
    parent_raw = os.path.dirname(directory)
    parent = (
        None
        if parent_raw == directory
        else _normalize_nfc(os.path.abspath(parent_raw)).replace("\\", "/")
    )
    return web.json_response(
        {
            "ok": True,
            "dir": norm_dir,
            "parent": parent,
            "dirs": [{"name": d["name"], "path": d["path"]} for d in dirs],
            "total": len(files),
            "items": dirs + files,
        }
    )


@routes.get("/iseq/browse")
async def iseq_browse(request: web.Request) -> web.Response:
    return await _blocking(_browse_sync, dict(request.query))


@routes.get("/iseq/browse-prompts")
async def iseq_browse_prompts(request: web.Request) -> web.Response:
    return await _blocking(_browse_sync, dict(request.query), "prompts")


def _thumb_sync(query: dict[str, str]) -> web.Response:
    raw_path = _normalize_nfc(query.get("path", "")).strip().strip('"').strip("'")
    path = _resolve_servable_image(raw_path)
    if path is None:
        return _unregistered_response(raw_path)
    if not ImageValidator.exists(path):
        return web.Response(status=404, text="File not found.")

    try:
        size = clamp(int(query.get("size", str(THUMB_DEFAULT))), THUMB_MIN, THUMB_MAX)
    except (TypeError, ValueError):
        size = THUMB_DEFAULT

    try:
        with Image.open(path) as img:
            rgb = img.convert("RGB")
            rgb.thumbnail((size, size))
            buf = io.BytesIO()
            rgb.save(buf, format="JPEG", quality=85)
            return web.Response(
                body=buf.getvalue(),
                content_type="image/jpeg",
                headers={"Cache-Control": "public, max-age=3600"},
            )
    except Exception as exc:
        return web.Response(status=500, text=f"Thumbnail failed: {exc}")


@routes.get("/iseq/thumb")
async def iseq_thumb(request: web.Request) -> web.Response:
    return await _blocking(_thumb_sync, dict(request.query))


@routes.get("/iseq/image")
async def iseq_image(request: web.Request) -> web.Response:
    raw_path = _normalize_nfc(request.query.get("path", "")).strip().strip('"').strip("'")
    path = _resolve_servable_image(raw_path)
    if path is None:
        return _unregistered_response(raw_path)
    if not ImageValidator.exists(path):
        return web.Response(status=404, text="File not found.")

    ext = os.path.splitext(path)[1].lower()
    mime_map = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".bmp": "image/bmp",
        ".tif": "image/tiff",
        ".tiff": "image/tiff",
    }
    return web.FileResponse(
        path=path,
        headers={"Content-Type": mime_map.get(ext, "application/octet-stream")},
    )


def _is_known_output_path(path: str) -> bool:
    """Allow existence checks only for registered sources and the output tree."""
    if is_registered_source(path):
        return True
    try:
        return _is_within_directory(path, folder_paths.get_output_directory())
    except Exception:
        return False


@routes.post("/iseq/saver/exists")
async def iseq_saver_exists(request: web.Request) -> web.Response:
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    raw_paths = payload.get("paths") if isinstance(payload, dict) else []
    exists: dict[str, bool] = {}
    for raw in (raw_paths or [])[:300]:
        path = os.path.normpath(os.path.expanduser(str(raw or "").replace("\\", "/")))
        # Unknown paths report False without leaking filesystem state.
        exists[str(raw)] = bool(path and _is_known_output_path(path) and os.path.isfile(path))
    return web.json_response({"ok": True, "exists": exists})


@routes.post("/iseq/saver/open_folder")
async def iseq_saver_open_folder(request: web.Request) -> web.Response:
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    raw = str(payload.get("path") or "") if isinstance(payload, dict) else ""
    path = os.path.normpath(os.path.expanduser(raw.replace("\\", "/")))
    folder = path if os.path.isdir(path) else os.path.dirname(path)
    if not folder or not _is_known_output_path(folder) or not os.path.isdir(folder):
        return web.json_response(
            {"ok": False, "code": "unregistered_source", "error": "Folder is not a known output location."},
            status=403,
        )
    try:
        if sys.platform.startswith("win"):
            os.startfile(folder)  # type: ignore[attr-defined]
        elif sys.platform == "darwin":
            import subprocess

            subprocess.Popen(["open", folder])
        else:
            import subprocess

            subprocess.Popen(["xdg-open", folder])
    except Exception as exc:
        return web.json_response({"ok": False, "code": "open_failed", "error": str(exc)}, status=500)
    return web.json_response({"ok": True, "dir": folder})


@routes.post("/iseq/saver/open_file")
async def iseq_saver_open_file(request: web.Request) -> web.Response:
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    raw = str(payload.get("path") or "") if isinstance(payload, dict) else ""
    result = await _blocking(
        lambda: open_saved_image(
            raw,
            output_dir=folder_paths.get_output_directory(),
            is_registered=is_registered_source,
        )
    )
    return web.json_response(
        {k: v for k, v in result.items() if k != "status"},
        status=result["status"],
    )


@routes.get("/iseq/roots")
async def iseq_roots_get(request: web.Request) -> web.Response:
    info = await _blocking(get_material_roots, _default_material_roots())
    return web.json_response({"ok": True, **info})


@routes.post("/iseq/roots")
async def iseq_roots_post(request: web.Request) -> web.Response:
    try:
        payload = await request.json()
    except Exception:
        return _json_error("Invalid JSON payload", status=400)
    if not isinstance(payload, dict):
        return _json_error("Invalid payload object", status=400)
    action = str(payload.get("action") or "add").strip().lower()
    try:
        def roots_sync() -> dict[str, Any] | None:
            if action == "add":
                return {"added": add_material_root(str(payload.get("path") or "")),
                        **get_material_roots(_default_material_roots())}
            if action == "remove":
                return {"removed": remove_material_root(str(payload.get("path") or "")),
                        **get_material_roots(_default_material_roots())}
            if action in ("set_enabled", "enable", "disable"):
                set_browse_enabled(bool(payload.get("enabled", action == "enable")))
                return get_material_roots(_default_material_roots())
            return None
        info = await _blocking(roots_sync)
        if info is not None:
            return web.json_response({"ok": True, **info})
    except ValueError as exc:
        return web.json_response({"ok": False, "code": "invalid_material_root", "error": str(exc)}, status=400)
    return _json_error("Unknown action", status=400)


def _native_pick_folder(start_dir: str, kind: str = "images", mode: str = "") -> tuple[str, str]:
    """Open the OS dialog; return (folder, chosen prompt JSON name or '')."""
    if sys.platform not in ("win32", "linux"):
        raise RuntimeError(f"native picker unsupported on {sys.platform}")
    if sys.platform == "linux" and not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
        raise RuntimeError("no desktop display on the server")
    import tkinter
    from tkinter import filedialog

    root = tkinter.Tk()
    root.withdraw()
    try:
        root.attributes("-topmost", True)
    except Exception:
        pass
    picked_file_name = ""
    try:
        if kind == "prompts" and mode == "folder":
            # New prompt file dialog: a real folder dialog (an empty
            # folder is a valid target for a brand-new JSON file).
            picked = filedialog.askdirectory(
                initialdir=start_dir if start_dir and os.path.isdir(start_dir) else None,
                mustexist=True,
                title="Select prompt folder",
            )
        elif kind == "prompts":
            # A folder dialog hides files, so prompt JSON was invisible and
            # picking the bundled prompts folder looked empty. Pick a prompt
            # JSON file instead (JSON filter); its folder is the prompt
            # folder, so choosing the bundled prompts.json loads the template.
            initial = start_dir if start_dir and os.path.isdir(start_dir) else None
            picked_file = filedialog.askopenfilename(
                initialdir=initial,
                initialfile="prompts.json" if initial and os.path.isfile(os.path.join(initial, "prompts.json")) else None,
                title="Select prompts folder (pick a prompt JSON file)",
                filetypes=[("Prompt JSON", "*.json"), ("All files", "*.*")],
            )
            picked = os.path.dirname(picked_file) if picked_file else ""
            # Keep the chosen file: its folder merges every JSON, so
            # without the name the editor cannot make this file current
            # and falls back to the folder's first (template) entry.
            picked_file_name = os.path.basename(picked_file) if picked_file else ""
        else:
            picked = filedialog.askdirectory(
                initialdir=start_dir if start_dir and os.path.isdir(start_dir) else None,
                mustexist=True,
                title="Select image folder",
            )
    finally:
        root.destroy()
    return str(picked or ""), picked_file_name


async def _pick_folder_response(request: web.Request, kind_override: str | None = None) -> web.Response:
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    start_dir = str(payload.get("dir") or "") if isinstance(payload, dict) else ""
    kind = kind_override or (str(payload.get("kind") or "images") if isinstance(payload, dict) else "images")
    mode = str(payload.get("mode") or "") if isinstance(payload, dict) else ""
    if mode not in ("", "folder"):
        mode = ""
    if kind not in ("images", "prompts"):
        kind = "images"
    if kind == "prompts" and not start_dir:
        start_dir = _package_prompts_dir()
    try:
        picked, picked_file = await asyncio.wait_for(
            asyncio.to_thread(_native_pick_folder, start_dir, kind, mode), timeout=180
        )
    except asyncio.TimeoutError:
        return web.json_response(
            {
                "ok": False,
                "code": "native_picker_timeout",
                "error": "Native folder picker timed out waiting for a selection.",
                "fallback": "server_browse",
            },
            status=503,
        )
    except Exception as exc:
        return web.json_response(
            {
                "ok": False,
                "code": "native_picker_unavailable",
                "error": f"Native folder picker is unavailable on this server ({exc}).",
                "fallback": "server_browse",
            },
            status=503,
        )
    if not picked:
        # Cancel is a user choice, not a failure: no Server drawer fallback.
        return web.json_response(
            {"ok": False, "code": "native_picker_cancelled", "error": "Folder selection was cancelled."}
        )
    picked_dir = os.path.abspath(picked)
    try:
        await _blocking(add_material_root, picked_dir)
    except ValueError as exc:
        return web.json_response({"ok": False, "code": "invalid_material_root", "error": str(exc)}, status=400)
    return web.json_response(
        {"ok": True, "kind": kind, "mode": mode, "dir": _normalize_nfc(picked_dir).replace(chr(92), "/"),
         "file": _normalize_nfc(picked_file), "added_as_root": True}
    )


@routes.post("/iseq/pick-folder")
async def iseq_pick_folder(request: web.Request) -> web.Response:
    return await _pick_folder_response(request)


# Dedicated prompt endpoint: forces the JSON-filtered prompt picker, so
# an old backend process 404s instead of opening the image
# folder dialog; the frontend then tells the user to restart ComfyUI.
@routes.post("/iseq/pick-prompt-folder")
async def iseq_pick_prompt_folder(request: web.Request) -> web.Response:
    return await _pick_folder_response(request, "prompts")


@routes.post("/iseq/upload")
async def iseq_upload(request: web.Request) -> web.Response:
    """Validate every file first, then atomically replace one scoped source folder."""
    try:
        reader = await request.multipart()
        _comfy_root, input_dir = _get_comfy_root_and_input()
        fields: dict[str, str] = {}
        pending: list[tuple[str, bytes]] = []
        total_bytes = 0

        while True:
            part = await reader.next()
            if part is None:
                break
            if part.name in ("workflow_uid", "node_uid", "source_folder", "node_id"):
                fields[part.name] = (
                    (await part.read(decode=False)).decode("utf-8", errors="ignore").strip()
                )
                continue
            if part.name != "file" or not part.filename:
                continue
            clean_name = _normalize_nfc(part.filename)
            buf = bytearray()
            while True:
                chunk = await part.read_chunk()
                if not chunk:
                    break
                buf.extend(chunk)
                if len(buf) > MAX_UPLOAD_FILE_BYTES:
                    return web.json_response(
                        {"ok": False, "code": "upload_too_large", "error": f"File exceeds {MAX_UPLOAD_FILE_BYTES} bytes: {clean_name}"},
                        status=413,
                    )
            total_bytes += len(buf)
            if total_bytes > MAX_UPLOAD_TOTAL_BYTES or len(pending) >= MAX_UPLOAD_FILES:
                return web.json_response(
                    {"ok": False, "code": "upload_too_large", "error": "Upload exceeds the file count or total size limit."},
                    status=413,
                )
            pending.append((clean_name, bytes(buf)))

        workflow_uid = _valid_scope_token(fields.get("workflow_uid"))
        node_uid = _valid_scope_token(fields.get("node_uid"))
        if not workflow_uid or not node_uid:
            return web.json_response(
                {
                    "ok": False,
                    "code": "missing_upload_scope",
                    "error": "Upload requires valid workflow_uid and node_uid form fields.",
                },
                status=400,
            )
        if not pending:
            return web.json_response(
                {"ok": False, "code": "no_valid_files", "error": "No image files were uploaded."},
                status=400,
            )

        return await _blocking(_upload_commit_sync, fields, pending, input_dir, workflow_uid, node_uid)
    except Exception as exc:
        traceback.print_exc()
        return _json_error(f"Upload failed: {exc}")


def _upload_commit_sync(fields, pending, input_dir, workflow_uid, node_uid) -> web.Response:
    try:
        # Validate names, extensions, and image headers before touching the old sequence.
        validated: list[tuple[str, bytes]] = []
        for clean_name, data_bytes in pending:
            if _is_hidden_or_macos_meta(clean_name) or not is_supported_ext(clean_name, IMAGE_EXTS):
                return web.json_response(
                    {"ok": False, "code": "invalid_upload_file", "error": f"Unsupported upload file: {clean_name}"},
                    status=400,
                )
            rel = _sanitize_upload_rel_path(clean_name)
            if not rel or not is_supported_ext(rel, IMAGE_EXTS):
                return web.json_response(
                    {"ok": False, "code": "invalid_upload_file", "error": f"Invalid upload path: {clean_name}"},
                    status=400,
                )
            try:
                with Image.open(io.BytesIO(data_bytes)) as probe:
                    probe.verify()
            except Exception:
                return web.json_response(
                    {"ok": False, "code": "invalid_upload_file", "error": f"File is not a readable image: {clean_name}"},
                    status=400,
                )
            validated.append((rel, data_bytes))

        raw_source = fields.get("source_folder") or ""
        if not raw_source:
            first_parts = validated[0][0].split("/")
            raw_source = first_parts[0] if len(first_parts) > 1 else ""
        # Folder-less files store directly in the node scope: iseq itself is
        # the upload folder, no synthetic "upload" segment is created.
        source_folder = _shorten_stem_if_needed(
            re.sub(
                r'[<>:"|?*\x00-\x1f/\\]',
                "_",
                os.path.basename(raw_source.replace(chr(92), "/")),
            ).strip(" ."),
            max_len=40,
        )
        if source_folder == "upload":
            source_folder = ""

        scope_dir = os.path.join(input_dir, "iseq", workflow_uid, node_uid)
        target_dir = os.path.join(scope_dir, source_folder) if source_folder else scope_dir
        staging_dir = os.path.join(scope_dir, f".staging-{uuid.uuid4().hex}")
        staging_target = os.path.join(staging_dir, source_folder) if source_folder else staging_dir
        os.makedirs(staging_target, exist_ok=True)
        saved_files: list[str] = []
        try:
            for rel, data_bytes in validated:
                rel_parts = rel.split("/")
                inner_rel = "/".join(rel_parts[1:]) if rel_parts[0] == source_folder and len(rel_parts) > 1 else rel
                target = os.path.join(staging_target, inner_rel)
                if not _is_within_directory(target, staging_target):
                    continue
                os.makedirs(os.path.dirname(target), exist_ok=True)
                final_path = target
                if os.path.exists(final_path):
                    stem, ext = os.path.splitext(inner_rel)
                    final_path = os.path.join(
                        staging_target,
                        f"{_shorten_stem_if_needed(stem, max_len=MAX_STEM_LEN - 12)}_{_next_upload_suffix()}{ext}",
                    )
                with open(final_path, "wb") as f:
                    f.write(data_bytes)
                rel_saved = os.path.relpath(final_path, staging_target)
                saved_files.append(
                    _normalize_nfc(
                        os.path.join("iseq", workflow_uid, node_uid, source_folder, rel_saved)
                        if source_folder else
                        os.path.join("iseq", workflow_uid, node_uid, rel_saved)
                    ).replace(chr(92), "/")
                )
            if source_folder:
                # Swap only after staging succeeded; roll the old folder back.
                backup_dir = os.path.join(scope_dir, f".old-{uuid.uuid4().hex}")
                had_old = os.path.isdir(target_dir)
                if had_old:
                    os.replace(target_dir, backup_dir)
                try:
                    os.replace(staging_target, target_dir)
                except Exception:
                    if had_old and os.path.isdir(backup_dir) and not os.path.isdir(target_dir):
                        os.replace(backup_dir, target_dir)
                    raise
                if had_old:
                    shutil.rmtree(backup_dir, ignore_errors=True)
            else:
                # Folder-less: move staged files into the scope root and drop
                # the legacy synthetic upload folder; other source folders stay.
                os.makedirs(scope_dir, exist_ok=True)
                for rel_saved in saved_files:
                    name = os.path.basename(rel_saved)
                    os.replace(os.path.join(staging_target, name),
                               os.path.join(scope_dir, name))
                shutil.rmtree(os.path.join(scope_dir, "upload"), ignore_errors=True)
        finally:
            shutil.rmtree(staging_dir, ignore_errors=True)

        register_sources(
            files=[os.path.join(input_dir, rel) for rel in saved_files], dirs=[target_dir]
        )
        return web.json_response(
            {
                "ok": True,
                "dir": _normalize_nfc(target_dir).replace(chr(92), "/"),
                "files": saved_files,
                "workflow_uid": workflow_uid,
                "node_uid": node_uid,
                # Storage segment only; folder-less files have no source folder.
                "source_folder": source_folder,
            }
        )
    except Exception as exc:
        traceback.print_exc()
        return _json_error(f"Upload failed: {exc}")


@routes.post("/iseq/delete")
async def iseq_delete(request: web.Request) -> web.Response:
    """Delete listed files or the whole exact workflow/Loader upload scope."""
    try:
        payload = await request.json()
    except Exception:
        return _json_error("Invalid JSON payload", status=400)
    if not isinstance(payload, dict):
        return _json_error("Invalid payload object", status=400)
    workflow_uid = _valid_scope_token(payload.get("workflow_uid"))
    node_uid = _valid_scope_token(payload.get("node_uid"))
    if not workflow_uid or not node_uid:
        return web.json_response(
            {
                "ok": False,
                "code": "missing_delete_scope",
                "error": "Delete requires valid workflow_uid and node_uid; nothing was deleted.",
                "deleted": 0,
                "rejected": [],
                "failed": [],
            },
            status=400,
        )
    _comfy_root, input_dir = _get_comfy_root_and_input()
    reason = _clean_reason(payload.get("reason"), "delete_request")
    # Whole-scope cleanup never trusts a client path, only exact identity.
    if payload.get("clear_scope"):
        result = await _blocking(
            upload_store.clear_upload_scope, input_dir, workflow_uid, node_uid, reason
        )
    else:
        result = await _blocking(
            upload_store.delete_uploaded_files,
            input_dir, workflow_uid, node_uid, payload.get("files", []), reason,
        )
    # Routine no-op cleanup (empty scope) stays out of the console.
    if result.get("deleted") or not result.get("ok"):
        _LOG.info(
            "iseq delete reason=%s workflow=%s loader=%s deleted=%s ok=%s",
            reason, workflow_uid, node_uid, result.get("deleted"), result.get("ok"),
        )
    return web.json_response(result)


@routes.get("/iseq/cache/stats")
async def iseq_cache_stats(request: web.Request) -> web.Response:
    stats = await _blocking(cache_store.cache_stats, None)
    return web.json_response({"ok": True, **stats})


@routes.post("/iseq/cache/refs")
async def iseq_cache_refs(request: web.Request) -> web.Response:
    """Sync one viewer's referenced/flagged cache names for quota eviction."""
    try:
        payload = await request.json()
    except Exception:
        return _json_error("Invalid JSON payload", status=400)
    if not isinstance(payload, dict):
        return _json_error("Invalid payload object", status=400)
    updated = await _blocking(
        cache_store.update_references,
        None,
        payload.get("workflow_uid"),
        payload.get("viewer_uid"),
        referenced=payload.get("referenced") if isinstance(payload.get("referenced"), list) else None,
        flagged=payload.get("flagged") if isinstance(payload.get("flagged"), list) else None,
        member=bool(payload["member"]) if isinstance(payload.get("member"), bool) else None,
    )
    if not updated:
        return web.json_response(
            {
                "ok": False,
                "code": "cache_scope_not_found",
                "error": "Viewer cache not found.",
            },
            status=404,
        )
    return web.json_response({"ok": True})


@routes.post("/iseq/cache/clear")
async def iseq_cache_clear(request: web.Request) -> web.Response:
    """Exact scoped deletion only; legacy guess payloads delete nothing."""
    try:
        payload = await request.json()
    except Exception:
        return _json_error("Invalid JSON payload", status=400)
    if not isinstance(payload, dict):
        return _json_error("Invalid payload object", status=400)
    try:
        if payload.get("scope") == "all":
            if payload.get("confirm") is not True:
                return web.json_response(
                    {
                        "ok": False,
                        "code": "confirmation_required",
                        "error": "Global cache clear requires confirm=true.",
                        **await _blocking(cache_store.cache_stats, None),
                    },
                    status=400,
                )
            result = await _blocking(cache_store.clear_all, None)
        else:
            viewer_uids = payload.get("viewer_uids")
            if not isinstance(viewer_uids, list):
                raise cache_store.CacheScopeError(
                    "missing_cache_scope",
                    "Cache clear requires workflow_uid and viewer_uids, or scope=all with confirm.",
                )
            result = await _blocking(cache_store.clear_scopes, None, payload.get("workflow_uid"), viewer_uids)
    except cache_store.CacheScopeError as exc:
        return web.json_response(
            {"ok": False, "code": exc.code, "error": str(exc), "removed_files": 0},
            status=400,
        )
    return web.json_response(
        {
            "ok": True,
            "deleted": result["removed_files"],
            "removed": result["removed_files"],
            **result,
        }
    )


@routes.post("/iseq/queuer_checkpoint")
async def iseq_queuer_checkpoint(request: web.Request) -> web.Response:
    try:
        payload = await request.json()
    except Exception:
        return _json_error("Invalid JSON payload", status=400)
    if not isinstance(payload, dict):
        return _json_error("Invalid payload object", status=400)
    return await _blocking(_queuer_checkpoint_sync, payload)


def _queuer_checkpoint_sync(payload: dict[str, Any]) -> web.Response:
    action = str(payload.get("action") or "get").strip().lower()
    if action not in ("get", "save", "clear"):
        return _json_error("Unknown action", status=400)
    wf_uid = _sanitize_token(str(payload.get("workflow_uid") or "").strip())
    queuer_id = _sanitize_token(str(payload.get("queuer_id") or "").strip())
    wf_name = _clean_workflow_name(payload.get("workflow_name"), "")
    checksum = str(payload.get("name_code") or payload.get("checksum") or "").strip()
    file_path = str(payload.get("file_path") or "").strip()
    bound_path = str(payload.get("bound_path") or "").strip().replace("\\", "/")
    raw_ckpt = payload.get("checkpoint") if isinstance(payload.get("checkpoint"), dict) else None
    expected_version = payload.get("expected_version")

    resolved_uid, resolved_cs, target_file = _resolve_snapshot_file(
        wf_uid, checksum, file_path, queuer_id, wf_name,
        create_if_missing=(action == "save"), bound_path=bound_path,
    )
    if resolved_uid == "__mismatch__":
        return _json_error("Snapshot file_path UID mismatch", status=400)
    if not resolved_uid or not queuer_id:
        return _json_error("Invalid or missing workflow_uid/queuer_id", status=400)
    rel_path = f"{SNAPSHOT_DIR_NAME}/{target_file.name}" if target_file else (
        f"{SNAPSHOT_DIR_NAME}/ss_{resolved_uid}_{queuer_id}_{resolved_cs}.json"
    )
    identity = _snapshot_identity(resolved_uid, queuer_id, rel_path, wf_name, bound_path)

    try:
        if action == "get":
            doc, dropped, rejected = _SNAPSHOT_STORE.read(target_file, **identity)
            if rejected:
                return _json_error("Snapshot identity mismatch", status=400)
            register_snapshot_sources(doc)
            return web.json_response({
                "ok": True,
                "checkpoint": doc["checkpoint"],
                "doc": doc,
                "version": doc["version"],
                "dropped_legacy_keys": dropped,
                "file_path": rel_path,
            })
        if target_file is None:
            _, _, target_file = _resolve_snapshot_file(
                wf_uid, checksum, file_path, queuer_id, wf_name, create_if_missing=True, bound_path=bound_path
            )
            if target_file is None:
                return _json_error("Failed to resolve snapshot file", status=400)
            rel_path = f"{SNAPSHOT_DIR_NAME}/{target_file.name}"
            identity = _snapshot_identity(resolved_uid, queuer_id, rel_path, wf_name, bound_path)
        if action == "save" and raw_ckpt is None:
            return _json_error("Missing checkpoint object", status=400)
        checkpoint = migrate_checkpoint(raw_ckpt, queuer_id) if action == "save" else None
        if action == "save" and checkpoint is None:
            return _json_error("Invalid checkpoint object", status=400)
        members = normalize_members(payload.get("members") or (checkpoint or {}).get("members"))

        def apply(doc: dict[str, Any]) -> None:
            doc["checkpoint"] = checkpoint
            if members["loaders"] or members["viewers"] or members["savers"] or members["timers"]:
                doc["members"] = members
            if wf_name:
                doc["workflow_name"] = wf_name
            real_bound = real_bound_path(bound_path)
            if real_bound:
                doc["bound_path"] = real_bound
                doc["ever_saved"] = True
            elif (payload.get("is_saved") or payload.get("ever_saved")) and not is_unsaved_placeholder_path(bound_path):
                doc["ever_saved"] = True

        doc, version, rejected = _SNAPSHOT_STORE.mutate(
            target_file, expected_version, apply,
            writer_id=_sanitize_token(str(payload.get("writer_id") or "").strip()),
            **identity,
        )
        if rejected:
            return _json_error("Snapshot identity mismatch", status=400)
        if doc is None:
            return web.json_response(
                {"ok": False, "error": "version_conflict", "version": version, "file_path": rel_path},
                status=409,
            )
        register_snapshot_sources(doc)
        _sync_checkpoint_cache_marks(resolved_uid, doc["checkpoint"], doc.get("members"))
        return web.json_response({
            "ok": True,
            "checkpoint": doc["checkpoint"],
            "doc": doc,
            "version": version,
            "file_path": rel_path,
        })
    except Exception as exc:
        traceback.print_exc()
        return _json_error(f"Checkpoint persistence failed: {exc}")


@routes.post("/iseq/snapshot_state")
async def iseq_snapshot_state(request: web.Request) -> web.Response:
    try:
        payload = await request.json()
    except Exception:
        return _json_error("Invalid JSON payload", status=400)
    if not isinstance(payload, dict):
        return _json_error("Invalid payload object", status=400)
    return await _blocking(_snapshot_state_sync, payload)


def _snapshot_state_sync(payload: dict[str, Any]) -> web.Response:
    action = str(payload.get("action") or "get").strip().lower()
    if action not in ("get", "save", "clear", "clear_sections", "delete_file", "adopt_lookup", "cleanup_orphans", "discard_workflow"):
        return _json_error("Unknown action", status=400)

    if action in ("cleanup_orphans", "discard_workflow"):
        open_uids = payload.get("open_workflow_uids") if isinstance(payload.get("open_workflow_uids"), list) else []
        if action == "discard_workflow":
            uid = _sanitize_token(str(payload.get("workflow_uid") or "").strip())
            qid = _sanitize_token(str(payload.get("queuer_id") or "").strip())
            if not uid or not qid:
                return _json_error("Missing workflow identity; nothing was deleted.", status=400)
            with _SNAPSHOT_STORE.lock:
                removed = cleanup_orphan_snapshots(_get_snapshots_dir(), [], grace_ms=0, legacy_grace_ms=0, only_workflow_uid=uid, only_queuer_uid=qid)
            for entry in removed:
                if entry["viewers"]:
                    try: cache_store.clear_scopes(None, entry["workflow_uid"], entry["viewers"])
                    except Exception: pass
                _root, input_dir = _get_comfy_root_and_input()
                for loader_uid in entry["loaders"]:
                    try: upload_store.clear_upload_scope(input_dir, entry["workflow_uid"], loader_uid, "discard_unsaved_workflow")
                    except Exception: pass
            return web.json_response({"ok": True, "removed": removed})
        with _SNAPSHOT_STORE.lock:
            removed = cleanup_orphan_snapshots(_get_snapshots_dir(), open_uids)
        for entry in removed:
            if entry["viewers"]:
                try: cache_store.clear_scopes(None, entry["workflow_uid"], entry["viewers"])
                except Exception: pass
            _root, input_dir = _get_comfy_root_and_input()
            for loader_uid in entry["loaders"]:
                try: upload_store.clear_upload_scope(input_dir, entry["workflow_uid"], loader_uid, "orphan_cleanup")
                except Exception: pass
        if removed:
            _LOG.info("iseq orphan snapshot cleanup removed=%s", [r["file_name"] for r in removed])
        return web.json_response({"ok": True, "removed": removed})
    if action == "adopt_lookup":
        # Adoption lookup only lists candidates; the frontend decision stays pure.
        found = find_adoption_candidates(
            _get_snapshots_dir(),
            str(payload.get("bound_path") or ""),
            _sanitize_token(str(payload.get("workflow_uid") or "").strip()),
            _sanitize_token(str(payload.get("queuer_id") or "").strip()),
        )
        return web.json_response({"ok": True, **found})
    section = str(payload.get("section") or "").strip().lower()
    if action not in ("delete_file", "clear_sections") and section not in _VALID_SECTIONS:
        return _json_error("Invalid snapshot section", status=400)
    clear_section_flag = bool(payload.get("clear_section"))
    raw_node_key = str(payload.get("node_key") or "").strip()
    node_uid = ""
    # Batched Reset clear: many member sections plus the checkpoint in one
    # mutation, instead of one whole-file rewrite per member.
    batch_clears: list[tuple[str, str]] = []
    if action == "clear_sections":
        raw_clears = payload.get("clears") if isinstance(payload.get("clears"), list) else []
        for entry in raw_clears[:64]:
            if not isinstance(entry, dict):
                continue
            sec = str(entry.get("section") or "").strip().lower()
            if sec not in _VALID_SECTIONS:
                return _json_error("Invalid snapshot section", status=400)
            uid = parse_legacy_section_key(sec, str(entry.get("node_key") or "")) or canonical_node_uid(str(entry.get("node_key") or ""), sec)
            if not uid or uid.isdigit() or uid in ("default", "latest"):
                return _json_error("Missing or invalid node_key", status=400)
            if (sec, uid) not in batch_clears:
                batch_clears.append((sec, uid))
        if not batch_clears and not payload.get("clear_checkpoint"):
            return _json_error("Nothing to clear", status=400)
    if action not in ("delete_file", "clear_sections") and not clear_section_flag:
        node_uid = parse_legacy_section_key(section, raw_node_key) or canonical_node_uid(raw_node_key, section)
        if not node_uid or node_uid.isdigit() or node_uid in ("default", "latest"):
            return _json_error("Missing or invalid node_key", status=400)

    wf_uid = _sanitize_token(str(payload.get("workflow_uid") or "").strip())
    queuer_id = _sanitize_token(str(payload.get("queuer_id") or "").strip())
    wf_name = _clean_workflow_name(payload.get("workflow_name"), "")
    checksum = str(payload.get("name_code") or payload.get("checksum") or "").strip()
    file_path = str(payload.get("file_path") or "").strip()
    bound_path = str(payload.get("bound_path") or "").strip().replace("\\", "/")
    expected_version = payload.get("expected_version")

    resolved_uid, resolved_cs, target_file = _resolve_snapshot_file(
        wf_uid, checksum, file_path, queuer_id, wf_name,
        create_if_missing=(action == "save"), bound_path=bound_path,
    )
    if resolved_uid == "__mismatch__":
        return _json_error("Snapshot file_path UID mismatch", status=400)
    if not resolved_uid or not queuer_id:
        return _json_error("Invalid or missing workflow_uid/queuer_id", status=400)
    rel_path = f"{SNAPSHOT_DIR_NAME}/{target_file.name}" if target_file else (
        f"{SNAPSHOT_DIR_NAME}/ss_{resolved_uid}_{queuer_id}_{resolved_cs}.json"
    )
    identity = _snapshot_identity(resolved_uid, queuer_id, rel_path, wf_name, bound_path)

    try:
        if action == "get":
            doc, _dropped, rejected = _SNAPSHOT_STORE.read(target_file, **identity)
            if rejected:
                return _json_error("Snapshot identity mismatch", status=400)
            register_snapshot_sources(doc)
            state = doc["sections"].get(section, {}).get(node_uid)
            return web.json_response({
                "ok": True, "state": state, "version": doc["version"], "file_path": rel_path,
            })
        if action == "delete_file":
            _LOG.info(
                "iseq delete snapshot reason=%s workflow=%s queuer=%s",
                _clean_reason(payload.get("reason"), "delete_file"), resolved_uid, queuer_id,
            )
            with _SNAPSHOT_STORE.lock:
                if bool(payload.get("delete_all_identity_files")):
                    # Reset and Queuer removal delete every name-code variant of this identity.
                    deleted_names = delete_snapshot_files(
                        _get_snapshots_dir(), resolved_uid, queuer_id
                    )
                    deleted = bool(deleted_names)
                else:
                    # Single-file delete only on exact name match: identity
                    # resolution may point at the live file under another
                    # name code, and that file must never be deleted here.
                    requested_name = os.path.basename(
                        str(file_path or "").strip().replace("\\", "/")
                    )
                    deleted = bool(
                        target_file is not None
                        and requested_name
                        and requested_name == target_file.name
                        and target_file.is_file()
                    )
                    deleted_names = [target_file.name] if deleted else []
                    if deleted:
                        target_file.unlink(missing_ok=True)
            return web.json_response({
                "ok": True,
                "deleted": deleted,
                "deleted_count": len(deleted_names),
                "file_path": rel_path,
            })
        if target_file is None:
            _, _, target_file = _resolve_snapshot_file(
                wf_uid, checksum, file_path, queuer_id, wf_name, create_if_missing=True, bound_path=bound_path
            )
            if target_file is None:
                return _json_error("Failed to resolve snapshot file", status=400)
            rel_path = f"{SNAPSHOT_DIR_NAME}/{target_file.name}"
            identity = _snapshot_identity(resolved_uid, queuer_id, rel_path, wf_name, bound_path)

        members = normalize_members(payload.get("members"))
        state_payload = payload.get("state")
        if action == "save" and not isinstance(state_payload, dict):
            return _json_error("Missing state object", status=400)
        # Empty state is a legal write; clearing must reach disk.
        normalized = (
            {**empty_section(section), "node_uid": node_uid}
            if action == "save" and not state_payload
            else {**normalize_section(section, state_payload), "node_uid": node_uid}
            if action == "save"
            else None
        )

        def apply(doc: dict[str, Any]) -> None:
            nonlocal normalized
            if action == "clear_sections":
                for sec, uid in batch_clears:
                    doc["sections"].setdefault(sec, {})[uid] = {
                        **empty_section(sec), "node_uid": uid,
                    }
                if payload.get("clear_checkpoint"):
                    doc["checkpoint"] = None
            elif action == "save":
                # A write that omits params keeps the stored member params;
                # an explicit params object (even empty) replaces them, so
                # clearing a section still clears its params.
                if (
                    isinstance(state_payload, dict)
                    and state_payload
                    and "params" not in state_payload
                    and normalized is not None
                    and "params" not in normalized
                ):
                    existing = doc["sections"].get(section, {}).get(node_uid)
                    if isinstance(existing, dict) and isinstance(existing.get("params"), dict) and existing["params"]:
                        normalized["params"] = existing["params"]
                # Same preservation for the persisted checkpoint confirmation
                # and the Saver focused tab: omitted keeps, explicit clears.
                if isinstance(state_payload, dict) and state_payload and normalized is not None:
                    existing = doc["sections"].get(section, {}).get(node_uid)
                    if isinstance(existing, dict):
                        for field in ("checkpoint_confirm", "active_tab"):
                            if field not in state_payload and field not in normalized and existing.get(field):
                                normalized[field] = existing[field]
                if section == "loader" and normalized is not None:
                    # Final disk guard: an empty prompt field cannot erase a
                    # stored folder or pending copy; only prompt_cleared may.
                    normalized = preserve_loader_prompt(
                        doc["sections"].get(section, {}).get(node_uid), normalized)
                doc["sections"].setdefault(section, {})[node_uid] = normalized
            elif clear_section_flag:
                doc["sections"][section] = {}
            else:
                doc["sections"].setdefault(section, {})[node_uid] = {
                    **empty_section(section), "node_uid": node_uid,
                }
            if members["loaders"] or members["viewers"] or members["savers"] or members["timers"]:
                doc["members"] = members
            if wf_name:
                doc["workflow_name"] = wf_name
            real_bound = real_bound_path(bound_path)
            if real_bound:
                doc["bound_path"] = real_bound
                doc["ever_saved"] = True
            elif (payload.get("is_saved") or payload.get("ever_saved")) and not is_unsaved_placeholder_path(bound_path):
                doc["ever_saved"] = True

        doc, version, rejected = _SNAPSHOT_STORE.mutate(
            target_file, expected_version, apply,
            writer_id=_sanitize_token(str(payload.get("writer_id") or "").strip()),
            **identity,
        )
        if rejected:
            return _json_error("Snapshot identity mismatch", status=400)
        if doc is None:
            return web.json_response(
                {"ok": False, "error": "version_conflict", "version": version, "file_path": rel_path},
                status=409,
            )
        register_snapshot_sources(doc)
        for sec, uid in batch_clears:
            if sec == "viewer":
                _sync_viewer_cache_refs(
                    resolved_uid, uid, doc["sections"].get(sec, {}).get(uid),
                )
        if payload.get("clear_checkpoint"):
            _sync_checkpoint_cache_marks(resolved_uid, None, doc.get("members"))
        if section == "viewer" and node_uid:
            _sync_viewer_cache_refs(
                resolved_uid,
                node_uid,
                doc["sections"].get(section, {}).get(node_uid),
            )
        return web.json_response({
            "ok": True,
            "state": doc["sections"].get(section, {}).get(node_uid) if node_uid else None,
            "version": version,
            "file_path": rel_path,
        })
    except Exception as exc:
        traceback.print_exc()
        return _json_error(f"Snapshot state failed: {exc}")


@routes.post("/iseq/saver_infofields")
async def iseq_saver_infofields(request: web.Request) -> web.Response:
    """Render per-node fields from the request; saver:default is only the new-node template."""
    try:
        payload = await request.json()
    except Exception:
        payload = {}
    if not isinstance(payload, dict):
        return _json_error("Invalid payload object", status=400)

    action = str(payload.get("action") or "ensure").strip().lower()
    node_key = str(payload.get("node_key") or payload.get("key") or "").strip()
    fields = payload.get("fields") if isinstance(payload.get("fields"), dict) else None
    meta = payload.get("meta") if isinstance(payload.get("meta"), dict) else None
    save_as_default = bool(payload.get("save_as_default") or action == "save_default")
    apply_to_keys = (
        payload.get("apply_to_keys")
        if isinstance(payload.get("apply_to_keys"), list)
        else None
    )

    if not node_key and not save_as_default:
        return web.json_response(
            {
                "ok": False,
                "code": "missing_node_key",
                "error": "saver_infofields requires node_key; saver:default is only a template.",
            },
            status=400,
        )
    if node_key == "saver:default" and action in ("save", "apply_to_keys") and not save_as_default:
        return web.json_response(
            {
                "ok": False,
                "code": "template_read_only",
                "error": "saver:default is the new-node template; send per-node fields or save_as_default to change the template.",
            },
            status=400,
        )

    try:
        with _CONFIG_LOCK:
            if action in ("save", "save_default", "apply_to_keys") and (save_as_default or apply_to_keys):
                # Only template writes and explicit multi-node applies persist to the config file.
                cfg = save_saver_fields_config(
                    node_key or "saver:default",
                    fields or {},
                    meta=meta,
                    save_as_default=save_as_default,
                    apply_to_keys=apply_to_keys,
                )
            elif fields is not None:
                # Per-node configs live in node properties and are rendered, not stored server-side.
                cfg = render_saver_fields(
                    fields,
                    na_text=str(payload.get("na_text") or ""),
                    resolution_unit=str(payload.get("resolution_unit") or ""),
                    node_key=node_key,
                )
            elif node_key == "saver:default":
                cfg = render_saver_fields(None, node_key=node_key)
            else:
                cfg = ensure_and_read_saver_fields(node_key, meta=meta)
        return web.json_response({"ok": True, "node_key": node_key, "config": cfg})
    except Exception as exc:
        traceback.print_exc()
        return _json_error(f"Saver display config failed: {exc}")


# --- Prompt JSON Files ---


def _prompts_sync(query: dict[str, str]) -> web.Response:
    if not str(query.get("dir", "")).strip():
        return _json_error("A prompt directory is required.", status=400)
    directory = _resolve_prompt_target(query.get("dir", ""))
    if not os.path.isdir(directory):
        return _json_error(f"Directory does not exist: {directory!r}", status=404)
    gate = _browse_gate(directory)
    if gate is not None:
        return gate
    files = []
    for name in list_prompt_files(directory):
        path = os.path.join(directory, name)
        entry: dict[str, Any] = {"name": name, "items": [], "error": "", "format": "multi" if name.lower() == "prompts.json" else "single"}
        try:
            with open(path, encoding="utf-8") as handle:
                raw = json.load(handle)
            if name.lower() == "prompts.json" or is_multi_document(raw):
                entry["format"] = "multi"
                entry["items"] = parse_prompts_document(raw, name)
            else:
                entry["items"] = [parse_single_document(raw, name)]
        except Exception as exc:
            entry["error"] = str(exc)
        files.append(entry)
    try:
        items = scan_prompt_directory(directory)
        error = ""
    except PromptFormatError as exc:
        items, error = [], str(exc)
    return web.json_response({
        "ok": True,
        "dir": _normalize_nfc(os.path.abspath(directory)).replace("\\", "/"),
        "files": files,
        "items": items,
        "total": len(items),
        "error": error,
    })


@routes.get("/iseq/prompts")
async def iseq_prompts(request: web.Request) -> web.Response:
    return await _blocking(_prompts_sync, dict(request.query))


@routes.post("/iseq/prompts")
async def iseq_prompts_write(request: web.Request) -> web.Response:
    try:
        payload = await request.json()
    except Exception:
        return _json_error("Invalid JSON body.")
    if not str(payload.get("dir") or "").strip():
        return _json_error("A prompt directory is required.", status=400)
    directory = _resolve_prompt_target(str(payload.get("dir") or ""))
    name = os.path.basename(str(payload.get("file") or ""))
    if not name.lower().endswith(".json") or name.lower() == ".json":
        return _json_error("A prompt directory and a .json file name are required.", status=400)
    gate = _browse_gate(directory)
    if gate is not None:
        return gate
    items = payload.get("items")
    if not isinstance(items, list):
        return _json_error("items must be an array.", status=400)
    target = os.path.join(directory, name)
    if os.path.exists(target) and payload.get("overwrite") is False:
        return _json_error(f"{name} already exists; choose another name or overwrite it.", status=409)
    try:
        os.makedirs(directory, exist_ok=True)
        fmt = str(payload.get("format") or "")
        clean = write_prompt_file(target, items, multi=True if fmt == "multi" else False if fmt == "single" else None)
    except (PromptFormatError, OSError) as exc:
        return _json_error(str(exc), status=400)
    return web.json_response({"ok": True, "file": name, "dir": _normalize_nfc(os.path.abspath(directory)).replace("\\", "/"), "items": clean})


@routes.post("/iseq/prompts/split")
async def iseq_prompts_split(request: web.Request) -> web.Response:
    """Split one multi-entry prompt file into named single-prompt files."""
    try:
        payload = await request.json()
    except Exception:
        return _json_error("Invalid JSON body.")
    if not str(payload.get("dir") or "").strip():
        return _json_error("A prompt directory is required.", status=400)
    directory = _resolve_prompt_target(str(payload.get("dir") or ""))
    if not os.path.isdir(directory):
        return _json_error("A prompt directory is required.", status=400)
    gate = _browse_gate(directory)
    if gate is not None:
        return gate
    items = payload.get("items")
    if not isinstance(items, list):
        return _json_error("items must be an array.", status=400)
    try:
        files = split_prompt_file(directory, str(payload.get("file") or ""), items)
    except (PromptFormatError, OSError) as exc:
        return _json_error(str(exc), status=400)
    return web.json_response({
        "ok": True,
        "files": files,
        "dir": _normalize_nfc(os.path.abspath(directory)).replace("\\", "/"),
    })


@routes.post("/iseq/prompts/join")
async def iseq_prompts_join(request: web.Request) -> web.Response:
    """Join every prompt JSON in the folder into prompts.json."""
    try:
        payload = await request.json()
    except Exception:
        return _json_error("Invalid JSON body.")
    if not str(payload.get("dir") or "").strip():
        return _json_error("A prompt directory is required.", status=400)
    directory = _resolve_prompt_target(str(payload.get("dir") or ""))
    if not os.path.isdir(directory):
        return _json_error("A prompt directory is required.", status=400)
    gate = _browse_gate(directory)
    if gate is not None:
        return gate
    items = payload.get("items")
    files = payload.get("files")
    if not isinstance(items, list) or not isinstance(files, list):
        return _json_error("items and files must be arrays.", status=400)
    try:
        deleted = join_prompt_files(
            directory, str(payload.get("file") or ""), items,
            [str(name or "") for name in files])
    except (PromptFormatError, OSError) as exc:
        return _json_error(str(exc), status=400)
    return web.json_response({
        "ok": True,
        "file": "prompts.json",
        "deleted": deleted,
        "dir": _normalize_nfc(os.path.abspath(directory)).replace("\\", "/"),
    })


@routes.post("/iseq/prompts/import")
async def iseq_prompts_import(request: web.Request) -> web.Response:
    """Generic external import: paste/CSV/JSON text converted to prompts.json."""
    try:
        payload = await request.json()
    except Exception:
        return _json_error("Invalid JSON body.")
    if not str(payload.get("dir") or "").strip():
        return _json_error("A prompt directory is required.", status=400)
    directory = _resolve_prompt_target(str(payload.get("dir") or ""))
    if not os.path.isdir(directory):
        return _json_error("A prompt directory is required.", status=400)
    gate = _browse_gate(directory)
    if gate is not None:
        return gate
    try:
        imported = parse_import_text(str(payload.get("text") or ""), str(payload.get("filename") or ""))
        existing = []
        if str(payload.get("mode") or "append") != "replace":
            target = os.path.join(directory, "prompts.json")
            if os.path.isfile(target):
                with open(target, encoding="utf-8") as handle:
                    existing = parse_prompts_document(json.load(handle), "prompts.json")
        clean = write_prompt_file(
            os.path.join(directory, "prompts.json"), existing + imported
        )
    except (PromptFormatError, OSError, json.JSONDecodeError) as exc:
        return _json_error(str(exc), status=400)
    return web.json_response({"ok": True, "imported": len(imported), "total": len(clean)})


try:
    cache_store.cleanup_orphans(None)
except Exception:
    pass

__all__ = ["routes"]