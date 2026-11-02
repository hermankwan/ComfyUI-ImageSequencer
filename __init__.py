"""
ComfyUI-ImageSequencer — 包入口

职责边界：
- 导出节点映射
- 声明 WEB_DIRECTORY
- 在 PromptServer 就绪后 import routes（触发路由注册）

注意：routes.py 的 import 必须放在 PromptServer.instance 存在之后，
否则 @PromptServer.instance.routes.get(...) 会拿到 None。
"""

from __future__ import annotations

import logging

from .nodes.image_sequencer import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS

WEB_DIRECTORY = "./web"

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]

logger = logging.getLogger("ComfyUI-ImageSequencer")

# 路由注册：PromptServer 就绪后再 import routes
try:
    from server import PromptServer  # type: ignore

    if getattr(PromptServer, "instance", None) is not None:
        from . import routes  # noqa: F401  （import 即注册）
        logger.info("[ImageSequencer] /iseq/* 路由已注册")
    else:
        logger.warning("[ImageSequencer] PromptServer.instance 未就绪，路由未注册")
except ImportError:
    # 在 ComfyUI 之外 import（如单元测试），静默跳过
    logger.debug("[ImageSequencer] 未检测到 ComfyUI server，跳过路由注册")