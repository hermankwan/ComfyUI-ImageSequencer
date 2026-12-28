# © 2026 Herman Kwan | Released under the MIT License
# nodes/__init__.py
# Node class and display name registry for ComfyUI-ImageSequencer nodes.
# @layer backend
# @version v1.1.0.20261227.1 | @date 2026-12-27 | Add @layer for v1.1.0 release

from __future__ import annotations

from .loader import (
    NODE_CLASS_MAPPINGS as LOADER_CLASS_MAPPINGS,
    NODE_DISPLAY_NAME_MAPPINGS as LOADER_DISPLAY_MAPPINGS,
    ImageSeqLoader,
)
from .queuer import (
    NODE_CLASS_MAPPINGS as QUEUER_CLASS_MAPPINGS,
    NODE_DISPLAY_NAME_MAPPINGS as QUEUER_DISPLAY_MAPPINGS,
    ImageSeqQueuer,
)
from .saver import (
    NODE_CLASS_MAPPINGS as SAVER_CLASS_MAPPINGS,
    NODE_DISPLAY_NAME_MAPPINGS as SAVER_DISPLAY_MAPPINGS,
    ImageSeqSaver,
)
from .timer import (
    NODE_CLASS_MAPPINGS as TIMER_CLASS_MAPPINGS,
    NODE_DISPLAY_NAME_MAPPINGS as TIMER_DISPLAY_MAPPINGS,
    ImageSeqTimer,
)
from .viewer import (
    NODE_CLASS_MAPPINGS as VIEWER_CLASS_MAPPINGS,
    NODE_DISPLAY_NAME_MAPPINGS as VIEWER_DISPLAY_MAPPINGS,
    ImageSeqViewer,
)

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

# --- Exports ---

__all__ = [
    "ImageSeqLoader",
    "ImageSeqQueuer",
    "ImageSeqSaver",
    "ImageSeqTimer",
    "ImageSeqViewer",
    "NODE_CLASS_MAPPINGS",
    "NODE_DISPLAY_NAME_MAPPINGS",
]