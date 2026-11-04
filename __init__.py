from .nodes.loader import NODE_CLASS_MAPPINGS as LOADER_MAPS, NODE_DISPLAY_NAME_MAPPINGS as LOADER_NAMES
from .nodes.queuer import NODE_CLASS_MAPPINGS as QUEUER_MAPS, NODE_DISPLAY_NAME_MAPPINGS as QUEUER_NAMES
from .nodes.viewer import NODE_CLASS_MAPPINGS as VIEWER_MAPS, NODE_DISPLAY_NAME_MAPPINGS as VIEWER_NAMES
from .nodes.timer import NODE_CLASS_MAPPINGS as TIMER_MAPS, NODE_DISPLAY_NAME_MAPPINGS as TIMER_NAMES
from .nodes.saver import NODE_CLASS_MAPPINGS as SAVER_MAPS, NODE_DISPLAY_NAME_MAPPINGS as SAVER_NAMES

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}

NODE_CLASS_MAPPINGS.update(LOADER_MAPS)
NODE_CLASS_MAPPINGS.update(QUEUER_MAPS)
NODE_CLASS_MAPPINGS.update(VIEWER_MAPS)
NODE_CLASS_MAPPINGS.update(TIMER_MAPS)
NODE_CLASS_MAPPINGS.update(SAVER_MAPS)

NODE_DISPLAY_NAME_MAPPINGS.update(LOADER_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(QUEUER_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(VIEWER_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(TIMER_NAMES)
NODE_DISPLAY_NAME_MAPPINGS.update(SAVER_NAMES)

WEB_DIRECTORY = "./web"

import logging
logger = logging.getLogger("ComfyUI-ImageSequencer")
try:
    from server import PromptServer
    if getattr(PromptServer, "instance", None) is not None:
        from . import routes
        logger.info("[ImageSequencer] /iseq/* 路由已注册")
    else:
        logger.warning("[ImageSequencer] PromptServer.instance 未就绪，路由未注册")
except ImportError:
    pass

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]