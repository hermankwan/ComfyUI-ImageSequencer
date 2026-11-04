"""
ImageSeqSaver — 基础图片保存节点
"""

import os
import time
import folder_paths
from PIL import Image
from typing import Any
import numpy as np


class ImageSeqSaver:
    CATEGORY = "image/sequencer"
    FUNCTION = "save"
    RETURN_TYPES = ()
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls) -> dict[str, Any]:
        return {
            "required": {
                "images": ("IMAGE",),
                "image_path": ("STRING", {"default": ""}),
            },
            "optional": {
                # 通用接口：允许用户把 Loader 的 DIRECTORY 连过来
                "base_dir": ("STRING", {"default": ""}),
            }
        }

    def save(self, images: Any, image_path: str, base_dir: str = ""):
        if images is None:
            raise ValueError("No images provided.")

        clean_path = str(image_path).strip().strip('"').strip("'").replace('\n', '')
        clean_base = str(base_dir).strip().strip('"').strip("'").replace('\n', '')

        if not clean_path:
            raise ValueError("No image_path provided.")

        orig_name = os.path.basename(clean_path)
        out_root = folder_paths.get_output_directory()

        # ── 计算相对路径的核心逻辑 ──
        rel_dir = ""

        # 优先级 1：如果用户连了 base_dir，就严格按 base_dir 算相对路径
        if clean_base and clean_path.startswith(clean_base):
            rel_dir = os.path.dirname(clean_path[len(clean_base):]).lstrip("\\/")
        else:
            # 优先级 2：如果没连 base_dir，尝试用 ComfyUI 默认的 input 目录作为相对基准
            input_root = folder_paths.get_input_directory()
            if clean_path.startswith(input_root):
                rel_dir = os.path.dirname(clean_path[len(input_root):]).lstrip("\\/")
            else:
                # 优先级 3：都不匹配，说明是完全的外部路径，只能把文件名平铺在 output 根目录
                rel_dir = ""

        # 构造最终的输出路径
        final_dir = os.path.join(out_root, rel_dir) if rel_dir else out_root
        os.makedirs(final_dir, exist_ok=True)
        save_path = os.path.join(final_dir, orig_name)

        # 如果文件已存在，加时间戳防覆盖
        if os.path.exists(save_path):
            name, ext = os.path.splitext(orig_name)
            orig_name = f"{name}_{int(time.time())}{ext}"
            save_path = os.path.join(final_dir, orig_name)

        # 写入图像
        for i, img_tensor in enumerate(images):
            img_np = (img_tensor.cpu().numpy() * 255.0).clip(0, 255).astype(np.uint8)
            pil_img = Image.fromarray(img_np)
            pil_img.save(save_path)
            break

        return {"ui": {"text": [save_path]}, "result": ()}


NODE_CLASS_MAPPINGS = {"ImageSeqSaver": ImageSeqSaver}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageSeqSaver": "ImageSeq Saver"}