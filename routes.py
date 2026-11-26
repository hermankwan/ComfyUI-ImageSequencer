"""ComfyUI-ImageSequencer HTTP routes (/iseq/*)."""

from __future__ import annotations

import io
import json
import os
import posixpath
import threading
import time
import traceback
from pathlib import Path

from aiohttp import web
from PIL import Image

try:
    from server import PromptServer
except Exception as exc:
    raise RuntimeError("routes.py must be imported within the ComfyUI runtime.") from exc

import folder_paths

from .modules.image_processor import ImageScanner, ImageSorter, ImageValidator
from .modules.models import (
    IMAGE_EXTS,
    THUMB_DEFAULT,
    THUMB_MAX,
    THUMB_MIN,
)
from .nodes.saver import ensure_and_read_saver_fields
from .utils.helpers import clamp, is_supported_ext, normalize_dir

if getattr(PromptServer, "instance", None) is None:
    raise RuntimeError(
        "PromptServer.instance is not initialized yet; routes.py was imported too early."
    )

routes = PromptServer.instance.routes
_CKPT_LOCK = threading.Lock()


def _json_error(message: str, status: int = 200) -> web.Response:
    return web.json_response({"ok": False, "error": message}, status=status)


def _get_plugin_root() -> Path:
    here = Path(__file__).resolve()
    if here.parent.name in ("server", "routes", "api", "web"):
        return here.parent.parent
    return here.parent


def _get_queuer_checkpoints_path() -> Path:
    config_dir = _get_plugin_root() / "config"
    config_dir.mkdir(parents=True, exist_ok=True)
    return config_dir / "queuer_checkpoints.json"


def _load_queuer_checkpoints_store(path: Path) -> dict:
    if not path.exists():
        return {"version": 1, "updatedAt": 0, "checkpoints": {}}
    try:
        with path.open("r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            return {"version": 1, "updatedAt": 0, "checkpoints": {}}
        ckpts = data.get("checkpoints")
        if not isinstance(ckpts, dict):
            ckpts = {}
        return {
            "version": int(data.get("version") or 1),
            "updatedAt": int(data.get("updatedAt") or 0),
            "checkpoints": ckpts,
        }
    except Exception:
        return {"version": 1, "updatedAt": 0, "checkpoints": {}}


def _save_queuer_checkpoints_store_atomic(path: Path, store: dict) -> None:
    tmp_path = path.with_suffix(f"{path.suffix}.tmp.{os.getpid()}")
    with tmp_path.open("w", encoding="utf-8") as f:
        json.dump(store, f, ensure_ascii=False, indent=2)
    os.replace(tmp_path, path)


def _get_loader_sequences_path() -> Path:
    config_dir = _get_plugin_root() / "config"
    config_dir.mkdir(parents=True, exist_ok=True)
    return config_dir / "loader_sequences.json"


def _load_loader_sequences_store(path: Path) -> dict:
    if not path.exists():
        return {"version": 1, "updatedAt": 0, "sequences": {}}
    try:
        with path.open("r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            return {"version": 1, "updatedAt": 0, "sequences": {}}
        seqs = data.get("sequences")
        if not isinstance(seqs, dict):
            seqs = {}
        return {
            "version": int(data.get("version") or 1),
            "updatedAt": int(data.get("updatedAt") or 0),
            "sequences": seqs,
        }
    except Exception:
        return {"version": 1, "updatedAt": 0, "sequences": {}}


def _sanitize_node_scope(raw_node_id: str) -> str:
    cleaned = "".join(
        ch if (ch.isalnum() or ch in ("_", "-")) else "_"
        for ch in str(raw_node_id or "").strip()
    )
    return cleaned[:64]


def _get_comfy_root_and_input() -> tuple[str, str]:
    """Resolve real ComfyUI root directory and input directory via folder_paths."""
    try:
        raw_input = folder_paths.get_input_directory()
    except Exception:
        raw_input = ""

    if raw_input:
        input_dir = os.path.abspath(os.path.expanduser(raw_input))
    else:
        input_dir = os.path.abspath(os.path.join(os.getcwd(), "input"))

    comfy_root = os.path.abspath(os.path.join(input_dir, ".."))
    return comfy_root, input_dir


def _resolve_browse_target(raw_dir: str) -> str:
    """Map placeholder/relative 'ComfyUI[/input]' paths to actual ComfyUI installation paths."""
    comfy_root, input_dir = _get_comfy_root_and_input()
    cleaned = normalize_dir(raw_dir).strip().strip('"').strip("'")

    if not cleaned:
        return (
            input_dir
            if os.path.isdir(input_dir)
            else (comfy_root if os.path.isdir(comfy_root) else os.path.abspath(os.getcwd()))
        )

    norm_slashes = cleaned.replace("\\", "/").strip("/")
    lower_norm = norm_slashes.lower()

    if lower_norm in ("comfyui/input", "comfyui\\input"):
        return input_dir
    if lower_norm == "comfyui":
        return comfy_root

    if lower_norm.startswith("comfyui/"):
        sub_rel = norm_slashes[len("comfyui/") :]
        candidate = os.path.abspath(os.path.join(comfy_root, sub_rel))
        if os.path.exists(candidate):
            return candidate

    expanded = os.path.expanduser(cleaned)
    if os.path.isabs(expanded):
        return os.path.abspath(expanded)

    from_root = os.path.abspath(os.path.join(comfy_root, expanded))
    if os.path.exists(from_root):
        return from_root
    return os.path.abspath(os.path.join(os.getcwd(), expanded))


def _is_within_directory(target_path: str, base_dir: str) -> bool:
    real_target = os.path.realpath(target_path)
    real_base = os.path.realpath(base_dir)
    try:
        return os.path.commonpath([real_target, real_base]) == real_base
    except ValueError:
        return False


def _sanitize_upload_rel_path(raw_filename: str) -> str:
    normalized = posixpath.normpath(raw_filename.replace("\\", "/").lstrip("/"))
    if not normalized or normalized in (".", ".."):
        return ""
    parts = [part for part in normalized.split("/") if part and part != ".."]
    if not parts:
        return ""
    rel_path = "/".join(parts)
    if not os.path.splitext(rel_path)[1]:
        rel_path = f"{rel_path}.png"
    return rel_path


@routes.get("/iseq/list")
async def iseq_list(request: web.Request) -> web.Response:
    raw_dir = request.query.get("dir", "")
    raw_types = request.query.get("types", "all")
    raw_subdirs = request.query.get("subdirs", "0")
    raw_sort = request.query.get("sort", "natural")

    directory = normalize_dir(raw_dir)
    if not directory or not os.path.isdir(directory):
        return web.json_response({"ok": True, "dir": directory, "total": 0, "files": []})

    include_subdirs = raw_subdirs in ("1", "true", "True", "yes")

    try:
        result = ImageScanner.scan(directory, raw_types, include_subdirs)
        result.files = ImageSorter.sort(result.files, raw_sort)
        result.total = len(result.files)
    except Exception as exc:
        return _json_error(f"Scan failed: {exc}")

    return web.json_response(result.to_dict())


@routes.get("/iseq/browse")
async def iseq_browse(request: web.Request) -> web.Response:
    raw_dir = request.query.get("dir", "")
    directory = _resolve_browse_target(raw_dir)

    if not os.path.isdir(directory):
        return _json_error(f"Directory does not exist or is inaccessible: {directory!r}")

    dirs: list[dict] = []
    files: list[dict] = []
    try:
        entries = list(os.scandir(directory))
    except OSError as exc:
        return _json_error(f"Failed to read directory: {exc}")

    for entry in entries:
        try:
            stat_info = entry.stat()
        except OSError:
            continue
        if entry.is_dir():
            abs_sub = os.path.abspath(entry.path).replace("\\", "/")
            dirs.append(
                {
                    "name": entry.name,
                    "path": abs_sub,
                    "is_dir": True,
                    "mtime": stat_info.st_mtime,
                    "size": 0,
                }
            )
        elif entry.is_file() and is_supported_ext(entry.name, IMAGE_EXTS):
            files.append(
                {
                    "name": entry.name,
                    "is_dir": False,
                    "mtime": stat_info.st_mtime,
                    "size": stat_info.st_size,
                }
            )

    dirs.sort(key=lambda item: item["name"].lower())
    files.sort(key=lambda item: item["name"].lower())

    norm_dir = os.path.abspath(directory).replace("\\", "/")
    parent_raw = os.path.dirname(directory)
    parent = None if parent_raw == directory else os.path.abspath(parent_raw).replace("\\", "/")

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


@routes.get("/iseq/thumb")
async def iseq_thumb(request: web.Request) -> web.Response:
    raw_path = request.query.get("path", "")
    raw_size = request.query.get("size", str(THUMB_DEFAULT))

    path = raw_path.strip().strip('"').strip("'").replace("\\", "/")
    path = os.path.normpath(os.path.expanduser(path))

    if not path or not ImageValidator.exists(path):
        return web.Response(status=404, text="File not found.")

    try:
        size = clamp(int(raw_size), THUMB_MIN, THUMB_MAX)
    except (TypeError, ValueError):
        size = THUMB_DEFAULT

    try:
        with Image.open(path) as image:
            rgb_image = image.convert("RGB")
            rgb_image.thumbnail((size, size))
            buffer = io.BytesIO()
            rgb_image.save(buffer, format="JPEG", quality=85)
            return web.Response(
                body=buffer.getvalue(),
                content_type="image/jpeg",
                headers={"Cache-Control": "public, max-age=3600"},
            )
    except Exception as exc:
        return web.Response(status=500, text=f"Thumbnail generation failed: {exc}")


@routes.post("/iseq/upload")
async def iseq_upload(request: web.Request) -> web.Response:
    try:
        reader = await request.multipart()
        _, input_dir = _get_comfy_root_and_input()
        saved_files: list[str] = []
        node_scope = ""
        pending_parts: list[tuple[str, bytes]] = []

        while True:
            part = await reader.next()
            if part is None:
                break
            if part.name == "node_id":
                raw_val = (await part.read(decode=False)).decode("utf-8", errors="ignore").strip()
                node_scope = _sanitize_node_scope(raw_val)
                continue
            if part.name != "file" or not part.filename:
                continue
            if not is_supported_ext(part.filename, IMAGE_EXTS):
                continue

            buf = bytearray()
            while True:
                chunk = await part.read_chunk()
                if not chunk:
                    break
                buf.extend(chunk)
            pending_parts.append((part.filename, bytes(buf)))

        base_target_dir = (
            os.path.join(input_dir, "iseq_uploads", f"node_{node_scope}")
            if node_scope
            else input_dir
        )
        os.makedirs(base_target_dir, exist_ok=True)

        for raw_filename, file_bytes in pending_parts:
            safe_rel_path = _sanitize_upload_rel_path(raw_filename)
            if not safe_rel_path or not is_supported_ext(safe_rel_path, IMAGE_EXTS):
                continue

            target_path = os.path.join(base_target_dir, safe_rel_path)
            if not _is_within_directory(target_path, base_target_dir):
                continue

            target_dir = os.path.dirname(target_path)
            if target_dir:
                os.makedirs(target_dir, exist_ok=True)

            final_rel_path = safe_rel_path
            final_path = target_path
            if os.path.exists(final_path):
                stem, ext = os.path.splitext(safe_rel_path)
                final_rel_path = f"{stem}_{int(time.time())}{ext}"
                final_path = os.path.join(base_target_dir, final_rel_path)

            with open(final_path, "wb") as out_file:
                out_file.write(file_bytes)

            rel_to_input = os.path.relpath(final_path, input_dir).replace("\\", "/")
            saved_files.append(rel_to_input)

        return web.json_response({
            "ok": True,
            "dir": base_target_dir.replace("\\", "/"),
            "files": saved_files,
        })
    except Exception as exc:
        traceback.print_exc()
        return _json_error(f"Upload failed: {exc}")


@routes.post("/iseq/delete")
async def iseq_delete(request: web.Request) -> web.Response:
    try:
        payload = await request.json()
        files = payload.get("files", [])
        if not files:
            return web.json_response({"ok": True, "deleted": 0})

        _, input_dir = _get_comfy_root_and_input()
        real_input_dir = os.path.realpath(input_dir)
        deleted_count = 0
        candidate_dirs: set[str] = set()

        for rel_file in files:
            if not isinstance(rel_file, str) or not rel_file:
                continue
            candidate_path = os.path.join(input_dir, rel_file.replace("\\", "/").lstrip("/"))
            if (
                _is_within_directory(candidate_path, input_dir)
                and os.path.realpath(candidate_path) != real_input_dir
                and os.path.isfile(candidate_path)
            ):
                parent_dir = os.path.dirname(os.path.realpath(candidate_path))
                os.remove(candidate_path)
                deleted_count += 1
                if parent_dir != real_input_dir:
                    candidate_dirs.add(parent_dir)

        for d in sorted(candidate_dirs, key=len, reverse=True):
            curr = d
            while curr and curr != real_input_dir and _is_within_directory(curr, real_input_dir):
                try:
                    if os.path.isdir(curr) and not os.listdir(curr):
                        os.rmdir(curr)
                        curr = os.path.dirname(curr)
                    else:
                        break
                except OSError:
                    break

        return web.json_response({"ok": True, "deleted": deleted_count})
    except Exception as exc:
        return _json_error(f"Delete failed: {exc}")


@routes.post("/iseq/queuer_checkpoint")
async def iseq_queuer_checkpoint(request: web.Request) -> web.Response:
    try:
        payload = await request.json()
    except Exception:
        return _json_error("Invalid JSON payload", status=400)

    if not isinstance(payload, dict):
        return _json_error("Invalid payload object", status=400)

    action = str(payload.get("action") or ("clear" if payload.get("clear") else "save"))
    key = str(payload.get("key") or "").strip()
    if not key:
        return _json_error("Missing checkpoint key", status=400)

    ckpt_path = _get_queuer_checkpoints_path()
    now_ms = int(time.time() * 1000)

    try:
        with _CKPT_LOCK:
            store = _load_queuer_checkpoints_store(ckpt_path)
            ckpts = store["checkpoints"]

            if action == "get":
                return web.json_response({"ok": True, "checkpoint": ckpts.get(key)})

            if action == "clear":
                ckpts.pop(key, None)
                store["updatedAt"] = now_ms
                _save_queuer_checkpoints_store_atomic(ckpt_path, store)
                return web.json_response({"ok": True, "checkpoint": None})

            raw_ckpt = payload.get("checkpoint")
            if not isinstance(raw_ckpt, dict):
                return _json_error("Missing checkpoint object", status=400)

            incoming_ts = int(raw_ckpt.get("updatedAt") or now_ms)
            existing = ckpts.get(key)
            if isinstance(existing, dict) and int(existing.get("updatedAt") or 0) > incoming_ts:
                return web.json_response({
                    "ok": True,
                    "checkpoint": existing,
                    "ignoredStale": True,
                })

            ckpts[key] = {
                "index": max(0, int(raw_ckpt.get("index", 0))),
                "completedCount": max(0, int(raw_ckpt.get("completedCount", 0))),
                "executedStepIndex": max(-1, int(raw_ckpt.get("executedStepIndex", -1))),
                "maxTotal": max(0, int(raw_ckpt.get("maxTotal", 0))),
                "slotSignature": str(raw_ckpt.get("slotSignature") or ""),
                "filename": str(raw_ckpt.get("filename") or ""),
                "updatedAt": incoming_ts,
            }
            store["updatedAt"] = max(now_ms, incoming_ts)
            _save_queuer_checkpoints_store_atomic(ckpt_path, store)

            return web.json_response({"ok": True, "checkpoint": ckpts[key]})
    except Exception as exc:
        traceback.print_exc()
        return _json_error(f"Checkpoint persistence failed: {exc}")


@routes.post("/iseq/loader_sequences")
async def iseq_loader_sequences(request: web.Request) -> web.Response:
    try:
        payload = await request.json()
    except Exception:
        return _json_error("Invalid JSON payload", status=400)

    if not isinstance(payload, dict):
        return _json_error("Invalid payload object", status=400)

    action = str(payload.get("action") or ("clear" if payload.get("clear") else "save"))
    key = str(payload.get("key") or "").strip()
    if not key:
        return _json_error("Missing loader sequence key", status=400)

    seq_path = _get_loader_sequences_path()
    now_ms = int(time.time() * 1000)

    try:
        with _CKPT_LOCK:
            store = _load_loader_sequences_store(seq_path)
            seqs = store["sequences"]

            if action == "get":
                return web.json_response({"ok": True, "sequence": seqs.get(key)})

            if action == "clear":
                seqs.pop(key, None)
                store["updatedAt"] = now_ms
                _save_queuer_checkpoints_store_atomic(seq_path, store)
                return web.json_response({"ok": True, "sequence": None})

            raw_seq = payload.get("sequence")
            if not isinstance(raw_seq, dict):
                return _json_error("Missing sequence object", status=400)

            incoming_ts = int(raw_seq.get("updatedAt") or now_ms)
            existing = seqs.get(key)
            if isinstance(existing, dict) and int(existing.get("updatedAt") or 0) > incoming_ts:
                return web.json_response({
                    "ok": True,
                    "sequence": existing,
                    "ignoredStale": True,
                })

            uploaded_files = raw_seq.get("uploadedFiles")
            clean_uploaded = (
                [str(x) for x in uploaded_files if isinstance(x, str) and x.strip()]
                if isinstance(uploaded_files, list)
                else []
            )

            seqs[key] = {
                "directory": str(raw_seq.get("directory") or ""),
                "includeSubfolders": bool(raw_seq.get("includeSubfolders", False)),
                "fileTypes": str(raw_seq.get("fileTypes") or "all"),
                "sortOrder": str(raw_seq.get("sortOrder") or "natural"),
                "sourceType": str(raw_seq.get("sourceType") or "local_path"),
                "uploadedFiles": clean_uploaded,
                "updatedAt": incoming_ts,
            }
            store["updatedAt"] = max(now_ms, incoming_ts)
            _save_queuer_checkpoints_store_atomic(seq_path, store)

            return web.json_response({"ok": True, "sequence": seqs[key]})
    except Exception as exc:
        traceback.print_exc()
        return _json_error(f"Loader sequence persistence failed: {exc}")


@routes.post("/iseq/saver_infofields")
async def iseq_saver_infofields(request: web.Request) -> web.Response:
    try:
        payload = await request.json()
    except Exception:
        payload = {}

    if not isinstance(payload, dict):
        return _json_error("Invalid payload object", status=400)

    node_key = (
        str(payload.get("node_key") or payload.get("key") or "saver:default").strip()
        or "saver:default"
    )

    try:
        cfg = ensure_and_read_saver_fields(node_key)
        return web.json_response({"ok": True, "node_key": node_key, "config": cfg})
    except Exception as exc:
        traceback.print_exc()
        return _json_error(f"Saver display config failed: {exc}")


__all__ = ["routes"]