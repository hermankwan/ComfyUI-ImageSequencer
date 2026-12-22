# © 2026 Herman Kwan | Released under the MIT License
# __init__.py
# Package entry point for ComfyUI-ImageSequencer nodes, web assets, and HTTP routes.
# @layer backend
# @version v1.0.3.20261219.1 | @date 2026-12-19 | Stage 7 isolated node registration and routes retry

from __future__ import annotations

import importlib
import logging
import threading
import time

logger = logging.getLogger("ComfyUI-ImageSequencer")

# --- Node Registration (isolated per node) ---

_NODE_MODULES = ("loader", "queuer", "viewer", "timer", "saver")

NODE_CLASS_MAPPINGS: dict = {}
NODE_DISPLAY_NAME_MAPPINGS: dict = {}


def _load_node_mappings(importer=importlib.import_module):
    """Load each node module alone so one failure cannot block the others."""
    class_mappings: dict = {}
    display_mappings: dict = {}
    failed: list[str] = []
    for name in _NODE_MODULES:
        try:
            module = importer(f".nodes.{name}", __package__)
            class_mappings.update(module.NODE_CLASS_MAPPINGS)
            display_mappings.update(module.NODE_DISPLAY_NAME_MAPPINGS)
        except Exception:
            failed.append(name)
            logger.exception(
                "[ImageSequencer] Node module %r failed to load; "
                "the remaining nodes stay available.",
                name,
            )
    return class_mappings, display_mappings, failed


NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS, _FAILED_NODE_MODULES = (
    _load_node_mappings()
)

# --- Web & Server Registration ---

WEB_DIRECTORY = "web"

_routes_lock = threading.Lock()
_routes_registered = False


def _try_register_routes() -> bool:
    """Import routes once PromptServer exists; return True when settled."""
    global _routes_registered
    with _routes_lock:
        if _routes_registered:
            return True
        try:
            from server import PromptServer
        except ImportError:
            logger.debug(
                "[ImageSequencer] ComfyUI server module not available during import."
            )
            return True
        if getattr(PromptServer, "instance", None) is None:
            return False
        try:
            from . import routes  # noqa: F401
        except Exception:
            logger.exception(
                "[ImageSequencer] HTTP routes failed to register; "
                "nodes loaded but /iseq/* endpoints are unavailable."
            )
            _routes_registered = True
            return True
        _routes_registered = True
        logger.debug("[ImageSequencer] HTTP routes registered.")
        return True


def _register_routes_with_retry(timeout_sec: float = 30.0, interval_sec: float = 0.5):
    deadline = time.monotonic() + timeout_sec
    while not _try_register_routes():
        if time.monotonic() >= deadline:
            logger.error(
                "[ImageSequencer] PromptServer.instance never became ready; "
                "HTTP routes were not registered and /iseq/* endpoints are unavailable. "
                "Restart ComfyUI; if this persists, report the startup log."
            )
            return False
        time.sleep(interval_sec)
    return True


if not _try_register_routes():
    logger.warning(
        "[ImageSequencer] PromptServer.instance is not ready yet; "
        "retrying HTTP route registration in the background."
    )
    threading.Thread(
        target=_register_routes_with_retry,
        name="iseq-routes-retry",
        daemon=True,
    ).start()

__all__ = [
    "NODE_CLASS_MAPPINGS",
    "NODE_DISPLAY_NAME_MAPPINGS",
    "WEB_DIRECTORY",
]
