# ImageSeq Viewer 使用指南（中文版）

## 1. 节点定位与核心功能
**ImageSeq Viewer**（节点名 `ImageSeq Viewer`，分类 `image/sequencer`，输出节点 `OUTPUT_NODE = True`）是 **ComfyUI-ImageSequencer** 的图像预览、A/B 对比与审阅标记节点。它在工作流中透传主图像与路径，同时在节点面板中提供预览舞台、胶片缩略图条、A/B 对比（分屏拖拽与点击切换）、跟随/锁定模式以及帧审阅标记，并在悬停提示中完整呈现路径、分辨率与文件大小。

---

## 2. 界面、槽位与参数详解

### 2.1 输入槽位（Inputs）
* **必选输入：**
  * **image_a（`IMAGE`）：** 主预览与透传图像张量。
* **可选输入：**
  * **image_b（`IMAGE`）：** 对比图像张量（当 `image_a` 与 `image_b` 同时连接时，底部的 `A/B` 对比按钮才会解锁）。
  * **image_path（`STRING`，强制连线）：** 图像文件路径字符串，用于辅助显示原始文件名、目录与完整路径提示。

### 2.2 输出槽位（Outputs）
* **IMAGE（`IMAGE`）：** 透传输入的 `image_a` 图像张量（不做缩放或修改）。
* **IMAGE_PATH（`STRING`）：** 透传并规范化（正斜杠 `/`）后的 `image_path` 字符串。

### 2.3 自定义交互面板与按钮说明
* **主图像舞台（Stage）：**
  * 默认以自适应比例（`object-fit: contain`）居中显示当前选中帧；无图像时显示 `Waiting for images...`。
  * 悬停舞台左右两侧时浮现 `‹` / `›` 快捷翻页按钮。
  * 在 `Locked` 状态下收到新帧时，右上角会出现 `New frame ↓` 提示按钮，点击可立即跳回最新帧并恢复跟随。
* **胶片缩略图条（Filmstrip）：**
  * 横向展示当前序列/批次中已加载的帧缩略图，支持鼠标滚轮横向滚动与左右 `‹` / `›` 翻页。
  * 当前选中帧高亮边框；已打标的帧会在缩略图右上角显示徽标：`K`（Keep）、`RW`（Rework）、`X`（Reject）。
* **底部元数据栏与控制按钮：**
  * **元数据摘要与悬停提示：** 底部单行显示 `文件名 | 宽 x 高 px | 文件大小`，舞台角标为 `A: 1234 x 4567 px | 150 KB` 形式；当长文件名被截断时，鼠标悬停可通过 `title` 提示同时查看**完整路径**、**分辨率**与**文件大小**。
  * **A/B 对比按钮（`A/B: Off` / `A/B: Wipe` / `A/B: Toggle`）：**
    * 仅在 `image_a` 与 `image_b` 均已连线时可用；未同时连线时禁用并显示 `A/B: Off`。
    * `Off`：单图显示 `image_a`。
    * `Wipe`：叠加 `image_b` 分屏对比，中间提供垂直分割线与百分比手柄（默认 `50%`），可左右拖拽调整分割比例。
    * `Toggle`：点击舞台画面可在 `image_a` 与 `image_b` 之间快速切换查看。
  * **审阅标记按钮（`Flag` -> `Keep` / `Rework` / `Reject`）：**
    * 点击在 `none`（`Flag`）-> `keep`（`Keep`，徽标 `K`）-> `rework`（`Rework`，徽标 `RW`）-> `reject`（`Reject`，徽标 `X`）之间循环切换当前帧的标记状态。
  * **跟随/锁定按钮（`Follow` / `Locked`）：**
    * `Follow`（蓝色激活态）：新帧到达或批量推进时自动跟随最新帧。
    * `Locked`（黄色锁定态）：手动点击缩略图、翻页或点击 `Locked` 切换后锁定在当前查看帧，避免批量运行时画面跳走；再次点击可切回 `Follow` 并跳至最新帧。

---

## 3. 专用性、第三方节点兼容性与当前限制

### 3.1 包内专用性
* 节点会自动屏蔽 ComfyUI 原生图像/文本预览组件，避免与自定义舞台及胶片条重叠。
* 只有无来源可重读的图才缓存为显示副本（长边 ≤2048、JPEG q90），存于 `.iseq_cache/v2/<workflowUid>/<viewerUid>/` 并以 owner 校验删除；与 `image_path` 像素一致的帧（A、B 都比对同一路径）经该路径直读。帧步数内部赋值：成员取 Queuer 运行状态、通用内部递增，无 `step` 输入。配额淘汰先未引用帧、Flag/断点帧最后，被淘汰帧显示占位不破图。右键可清本节点或全局缓存；Queuer Reset 只清成员 Viewer。

### 3.2 第三方节点兼容性
* `image_a`、`image_b` 为标准 ComfyUI `IMAGE` 张量，`image_path` 为标准 `STRING`，可直接接入任意上游生成/处理节点，输出 `IMAGE` 与 `IMAGE_PATH` 也可直接连入下游保存节点或第三方节点。
* 即使不经过 `ImageSeq Queuer`，单独连接 `image_a` 与 `image_b` 也能正常进行 A/B 分屏/切换预览。

### 3.3 当前已知限制
* **A/B 对比依赖双输入连线：** 必须同时连接 `image_a` 和 `image_b` 才能启用 `A/B: Wipe` 与 `A/B: Toggle`；断开任一输入后会自动回退到 `Off`。
* **重载/重新打开工作流后的对比模式：** 为避免重载时分屏遮挡或状态残留，工作流重新配置（`onConfigure`）时 `compareMode` 会重置为 `off`（`splitRatio` 会尝试恢复本地记录，默认 `0.5`）。
* **审阅标记（Flag）状态范围：** `Keep` / `Rework` / `Reject` 是纯记录（按钮与缩略图徽标），不影响执行、不写外部文件。batch 输入会全部展开为胶片条帧；重跑同一帧原地替换并保留其 Flag。A/B 同等地位，都对 `image_path` 直读。