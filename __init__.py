"""ComfyUI-ImageSequencer package entry point."""

from __future__ import annotations

import logging

from .nodes.loader import (
    NODE_CLASS_MAPPINGS as LOADER_CLASS_MAPPINGS,
    NODE_DISPLAY_NAME_MAPPINGS as LOADER_DISPLAY_MAPPINGS,
)
from .nodes.queuer import (
    NODE_CLASS_MAPPINGS as QUEUER_CLASS_MAPPINGS,
    NODE_DISPLAY_NAME_MAPPINGS as QUEUER_DISPLAY_MAPPINGS,
)
from .nodes.saver import (
    NODE_CLASS_MAPPINGS as SAVER_CLASS_MAPPINGS,
    NODE_DISPLAY_NAME_MAPPINGS as SAVER_DISPLAY_MAPPINGS,
)
from .nodes.timer import (
    NODE_CLASS_MAPPINGS as TIMER_CLASS_MAPPINGS,
    NODE_DISPLAY_NAME_MAPPINGS as TIMER_DISPLAY_MAPPINGS,
)
from .nodes.viewer import (
    NODE_CLASS_MAPPINGS as VIEWER_CLASS_MAPPINGS,
    NODE_DISPLAY_NAME_MAPPINGS as VIEWER_DISPLAY_MAPPINGS,
)

logger = logging.getLogger("ComfyUI-ImageSequencer")

# --- Node Mappings ---

NODE_CLASS_MAPPINGS: dict = {}
NODE_DISPLAY_NAME_MAPPINGS: dict = {}

for _class_map, _display_map in (
    (LOADER_CLASS_MAPPINGS, LOADER_DISPLAY_MAPPINGS),
    (QUEUER_CLASS_MAPPINGS, QUEUER_DISPLAY_MAPPINGS),
    (VIEWER_CLASS_MAPPINGS, VIEWER_DISPLAY_MAPPINGS),
    (TIMER_CLASS_MAPPINGS, TIMER_DISPLAY_MAPPINGS),
    (SAVER_CLASS_MAPPINGS, SAVER_DISPLAY_MAPPINGS),
):
    NODE_CLASS_MAPPINGS.update(_class_map)
    NODE_DISPLAY_NAME_MAPPINGS.update(_display_map)

del _class_map, _display_map

# --- Web & Server Registration ---

WEB_DIRECTORY = "web"

try:
    from server import PromptServer

    if getattr(PromptServer, "instance", None) is not None:
        from . import routes  # noqa: F401

        logger.debug("[ImageSequencer] HTTP routes registered.")
    else:
        logger.warning(
            "[ImageSequencer] PromptServer.instance is not ready; HTTP routes were not registered."
        )
except ImportError:
    logger.debug("[ImageSequencer] ComfyUI server module not available during import.")
except Exception as exc:
    logger.warning("[ImageSequencer] Failed to register HTTP routes: %s", exc)

__all__ = [
    "NODE_CLASS_MAPPINGS",
    "NODE_DISPLAY_NAME_MAPPINGS",
    "WEB_DIRECTORY",
]
