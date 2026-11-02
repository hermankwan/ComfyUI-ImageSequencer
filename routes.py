"""
ComfyUI-ImageSequencer — HTTP 路由（/iseq/*）

职责边界：
- 只处理 HTTP 请求/响应，调用 image_processor 完成业务
- 不 import nodes/
- 不持有状态（无缓存、无 session）

注册方式：由 __init__.py 在 PromptServer.instance 就绪后 import 本模块。
本模块在 import 时通过 @PromptServer.instance.routes.get(...) 完成注册。
"""

from __future__ import annotations

import io
import os

from aiohttp import web
from PIL import Image

try:
    from server import PromptServer
except Exception as e:  # pragma: no cover
    raise RuntimeError("routes.py 必须在 ComfyUI 运行时被导入") from e

from .modules.image_processor import ImageScanner, ImageSorter, ImageValidator
from .modules.models import (
    FILE_TYPE_MAP,
    IMAGE_EXTS,
    THUMB_DEFAULT,
    THUMB_MAX,
    THUMB_MIN,
)
from .utils.helpers import clamp, is_supported_ext, normalize_dir


# 确保 PromptServer 已就绪
if not hasattr(PromptServer, "instance") or PromptServer.instance is None:
    raise RuntimeError("PromptServer.instance 尚未就绪，routes.py 导入过早")

routes = PromptServer.instance.routes


# ────────────────────────────────────────────────────────────────
# 公共辅助
# ────────────────────────────────────────────────────────────────

def _json_error(msg: str, status: int = 200) -> web.Response:
    return web.json_response({"ok": False, "error": msg}, status=status)


def _parse_file_types(raw: str) -> tuple[str, ...]:
    """把 'png,jpg' 或 'all' 解析成扩展名元组。"""
    if not raw or raw.strip().lower() == "all":
        return IMAGE_EXTS
    exts: list[str] = []
    for token in raw.split(","):
        token = token.strip().lower()
        if token in FILE_TYPE_MAP:
            exts.extend(FILE_TYPE_MAP[token])
        elif token.startswith(".") and token in IMAGE_EXTS:
            exts.append(token)
    return tuple(exts) or IMAGE_EXTS


# ────────────────────────────────────────────────────────────────
# GET /iseq/list
# ────────────────────────────────────────────────────────────────

@routes.get("/iseq/list")
async def iseq_list(request: web.Request) -> web.Response:
    raw_dir = request.query.get("dir", "")
    raw_types = request.query.get("types", "all")
    raw_subdirs = request.query.get("subdirs", "0")
    raw_sort = request.query.get("sort", "natural")

    d = normalize_dir(raw_dir)
    if not d or not os.path.isdir(d):
        return _json_error(f"目录不存在或不可访问: {raw_dir!r}")

    include_subdirs = raw_subdirs in ("1", "true", "True", "yes")

    try:
        result = ImageScanner.scan(d, raw_types, include_subdirs)
    except FileNotFoundError as e:
        return _json_error(str(e))
    except Exception as e:
        return _json_error(f"扫描失败: {e}")

    result.files = ImageSorter.sort(result.files, raw_sort)
    result.total = len(result.files)
    return web.json_response(result.to_dict())


# ────────────────────────────────────────────────────────────────
# GET /iseq/browse
# ────────────────────────────────────────────────────────────────

@routes.get("/iseq/browse")
async def iseq_browse(request: web.Request) -> web.Response:
    raw_dir = request.query.get("dir", "")
    d = normalize_dir(raw_dir)

    if not d:
        d = os.path.abspath(os.getcwd())
    if not os.path.isdir(d):
        return _json_error(f"目录不存在或不可访问: {raw_dir!r}")

    dirs: list[dict] = []
    files: list[dict] = []
    try:
        entries = list(os.scandir(d))
    except OSError as e:
        return _json_error(f"无法读取目录: {e}")

    for entry in entries:
        try:
            st = entry.stat()
        except OSError:
            continue
        if entry.is_dir():
            dirs.append({
                "name": entry.name,
                "is_dir": True,
                "mtime": st.st_mtime,
                "size": 0,
            })
        elif entry.is_file() and is_supported_ext(entry.name, IMAGE_EXTS):
            files.append({
                "name": entry.name,
                "is_dir": False,
                "mtime": st.st_mtime,
                "size": st.st_size,
            })

    dirs.sort(key=lambda it: it["name"].lower())
    files.sort(key=lambda it: it["name"].lower())

    parent = None if os.path.dirname(d) == d else os.path.dirname(d)

    return web.json_response({
        "ok": True,
        "dir": d,
        "parent": parent,
        "items": dirs + files,
    })


# ────────────────────────────────────────────────────────────────
# GET /iseq/thumb
# ────────────────────────────────────────────────────────────────

@routes.get("/iseq/thumb")
async def iseq_thumb(request: web.Request) -> web.Response:
    raw_path = request.query.get("path", "")
    raw_size = request.query.get("size", str(THUMB_DEFAULT))

    path = os.path.expanduser(raw_path.strip())
    if not path or not ImageValidator.exists(path):
        return web.Response(status=404, text="file not found")

    try:
        size = clamp(int(raw_size), THUMB_MIN, THUMB_MAX)
    except (TypeError, ValueError):
        size = THUMB_DEFAULT

    try:
        with Image.open(path) as im:
            im = im.convert("RGB")
            im.thumbnail((size, size))
            buf = io.BytesIO()
            im.save(buf, format="JPEG", quality=85)
            return web.Response(
                body=buf.getvalue(),
                content_type="image/jpeg",
                headers={"Cache-Control": "public, max-age=3600"},
            )
    except Exception as e:
        return web.Response(status=500, text=f"thumbnail failed: {e}")


__all__ = ["routes"]