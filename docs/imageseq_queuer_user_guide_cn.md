# ImageSeq Queuer 使用指南（中文版）

## 1. 节点定位与核心功能
**ImageSeq Queuer**（节点名 `ImageSeq Queuer`，分类 `image/sequencer`）是 **ComfyUI-ImageSequencer** 的三槽等优先级序列调度器与多参考图加载节点。它支持同时接入最多三路序列列表或单张图像输入，按最大序列长度自动对齐并循环补齐较短槽位（wrap），驱动 ComfyUI 逐帧自动排队执行，并提供进度拖拽、暂停保持（Hold）、断点保存/恢复以及统一的尺寸归一化策略。

---

> **⭐ 断点续跑是本节点包的首要特色。** 大批量（50–100+ 张）运行时成员状态持续落盘：Interrupt 中断后按 💾 冻结断点，🚩 可重复载入直至 Reset，**Queue All 从 `index + 1` 续跑**、不重跑断点帧。F5 刷新、重开工作流、切流都恢复到最后完成帧；带已存断点重开可直接续跑。成员 Loader Clear 一次后，🚩 会自动载回匹配的 pending 序列；续跑前有序列分级匹配校验（一致直续 / 文件夹搬移询问并保留原输出标签 / 清单变化警告 / 数量不同拒绝），断点永不静默续到错的图上。

## 2. 界面、槽位与参数详解

### 2.1 输入槽位（Inputs）
* **必选控制参数（Widgets）：**
  * **index（`INT`，默认 `0`，范围 `0 ~ 999999`）：** 1-based 步数显示：`index = N` 表示第 N 帧已完成，断点续跑从 `N + 1` 继续。
  * **delay_sec（`FLOAT`，默认 `0.0`，范围 `0.0 ~ 60.0`）：** 仅 `Queue all` 帧间的冷却暂停；手动与 Hold 重跑不等待。计入 Timer TOTAL、不计 COMPUTE。
  * **uniform_max_side（`BOOLEAN`，默认 `false`）：** 是否开启统一最大边尺寸策略；关闭时下方的 `target_max_side` 与 `proportional_only` 会自动置灰禁用。
  * **target_max_side（`INT`，默认 `1024`，范围 `64 ~ 8192`，步进 `8`）：** 目标最大边像素值。
  * **proportional_only（`BOOLEAN`，默认 `true`）：** 尺寸调整模式开关（详见 2.4 节）。
* **可选序列/图像输入（Optional Inputs）：**
  * **image_1（`IMAGE`）：** 第 1 槽位的单张/批次备用图像输入。
  * **sequence_1（`STRING`，强制连线）：** 第 1 槽位的序列 JSON 字符串（通常连接自 `ImageSeq Loader` 的 `SEQUENCE` 输出）。
  * **image_2（`IMAGE`）：** 第 2 槽位的备用图像输入。
  * **sequence_2（`STRING`，强制连线）：** 第 2 槽位的序列 JSON 字符串。
  * **image_3（`IMAGE`）：** 第 3 槽位的备用图像输入。
  * **sequence_3（`STRING`，强制连线）：** 第 3 槽位的序列 JSON 字符串。
  * **max_total（可选输入）：** 可选上限。未连线时总步数自动取最长槽位，面板显示 `Total: 20 (auto)`；连线时总步数为 `min(最长槽位, max_total)`，显示 `Total: 8 (max)`。把最长 Loader 的 `TOTAL` 连到这里等价于自动。

### 2.2 输出槽位（Outputs）
* **IMAGE_1（`IMAGE`）：** 第 1 槽位当前索引解析并应用尺寸策略后的图像张量（未连接时输出 `64x64` 全零占位图）。
* **IMAGE_PATH_1（`STRING`）：** 第 1 槽位当前图像的规范化文件路径（若使用 `image_1` 图像输入则为空字符串）。
* **IMAGE_2（`IMAGE`）：** 第 2 槽位当前解析后的图像张量。
* **IMAGE_PATH_2（`STRING`）：** 第 2 槽位当前图像的路径字符串。
* **IMAGE_3（`IMAGE`）：** 第 3 槽位当前解析后的图像张量。
* **IMAGE_PATH_3（`STRING`）：** 第 3 槽位当前图像的路径字符串。
* **INDEX（`INT`）：** 当前执行的 1-based 步数；接 Saver `index`。Viewer 没有 `step` 输入（步数内部赋值）。
* **MAX_TOTAL（`INT`）：** 三个槽位中有效序列的最大总长度。

### 2.3 自定义交互面板与按钮说明
* **进度条（Progress Bar）：**
  * 实时显示 `[ 当前步数 / 总步数 ]`、当前文件名以及 `HELD` / `Saved` 状态标签。
  * **运行中跳转/拖拽：** 仅在 `Queue all` 自动运行期间解锁，支持点击进度条跳转或左右拖拽快速定位目标索引（悬停提示为 `Click to jump or drag left/right to scrub`；锁定状态下若无断点则提示 `Available while running`）。
  * **断点三角标（粉色倒三角）：** 当存在已固定的断点时，在进度条底部精确标出断点位置（在 `[ 0 / 10 ]` 尚未开始运行时保存断点，三角标位于最左侧 `0%` 起点）。
* **断点按钮（右侧 `💾` / `🚩`）：**
  * 空闲且无固定断点时显示 `💾`（Save checkpoint），仅在 Interrupt 或自然完成后可保存断点（运行中、Hold、手动 Prev/Next 后会被拒绝并说明原因），断点冻结成员状态写入工作流快照 `snapshots/ss_<workflowUid>_<queuerUid>_<nameCode>.json`；载入后 Queue All 从 index+1 续跑，可重复载入直至 Reset。
  * 存在有效断点时变为粉色 `🚩`，点击可立即将当前进度恢复至断点位置。
  * 检测到序列内容或长度与已固定断点不一致时变为黄色警告态。
  * 成员 Loader Clear 一次后点 🚩，会先自动载回匹配的 pending 序列，再等待 Queue All 续跑；Clear 两次彻底清除后点 🚩 会报错找不到匹配序列，断点保留，可重新载入匹配序列或 Reset 清除。
* **主控制行：**
  * **Queue all / Stop / Stopping...：** 运行整段序列。🚩 载入后、或重开带已存断点的工作流时，直接从 `index + 1` 续跑、无需再点小红旗；中断后未存断点就重开时，界面显示中断帧，但 Queue All 从第 1 帧开始。运行中变为 `Stop`：当前帧跑完后停止，且只移除本轮自己的待执行 prompt，永不清空 ComfyUI 整个队列。
  * **‹ Prev / Next ›：** 空闲状态下手动向前或向后单步切换 `index`。
* **辅助控制行：**
* **Hold：** 单开关锁定当前帧供手动调参：按 ComfyUI Queue 重跑同一帧不推进进度（Viewer 原地替换、Saver 覆盖同名、Timer 不计完成）；Prev/Next 移动锁定目标，Hold 期间 Queue All 禁用。
  * **Rescan：** 按已连接 Loader 重新校准槽位数量、总步数与 index 边界。它永不载入断点；载入只由 🚩 完成。先连线后载入的 Loader 也会自动同步槽位数量。
  * **Reset：** 清除断点与成员 Viewer/Saver/Timer 状态及成员 Viewer 缓存。它永不清 Loader 序列/pending、通用（未连线）节点、其他工作流，也不删除 Saver 已输出图片。
* **底部状态摘要与提示区：**
  * 第一行显示各槽位长度，例如 `Slot: i1/s1=8 | i2/s2=20 | i3/s3=0 -> Total: 20 (auto)`；`max_total` 连线时显示 `Total: 8 (max)`。已连 `image_N`/`sequence_N` 的未连配对槽位会变灰且拒绝连接，换接需先断开。
  * 第二行在存在断点时显示 `Checkpoint saved at X / Y, click 🚩 to load or Reset to clear`；在序列变化导致断点不匹配时显示红色警告 `Sequence mismatch detected. Click Reset or reload on ImageSeq Loader.`。

### 2.4 尺寸归一化策略（SizePolicy）细节
当启用 `uniform_max_side = true` 时，节点会对所有有效槽位输出执行 `ImageTransformer.apply_size_policy_tensor`：
* **proportional_only = true（默认）：** 保持原始宽高比进行等比缩放（双三次插值 `bicubic`），使最长边不超过 `target_max_side`。默认 `allow_upscale = false`，即**仅缩小超大图、不放大原本小于 `target_max_side` 的图片**。
* **proportional_only = false：** 将图像按覆盖比例缩放到目标正方形框（`target_max_side x target_max_side`）后执行中心裁剪（`center_crop`），输出严格统一的固定宽高张量（底层亦支持 `fit_pad` 填充模式）。

---

## 3. 专用性、第三方节点兼容性与当前限制

### 3.1 包内专用性
* 三槽对齐、运行期自动连续触发 `queuePrompt`、断点持久化以及身份信封成员事件专为 **ComfyUI-ImageSequencer** 流水线设计。只有连线的节点是成员；未连线节点保持通用、不受管辖。
* `sequence_1..3` 优先识别 `ImageSeq Loader` 输出的结构化 JSON 序列，也可兼容包含文件路径字符串的 JSON 数组。

### 3.2 第三方节点兼容性
* **输出兼容性极高：** `IMAGE_1..3` 为标准 ComfyUI `[B, H, W, C]` 浮点图像张量，`IMAGE_PATH_1..3` 为标准 `STRING`，`INDEX` 与 `MAX_TOTAL` 为标准 `INT`，可直接连接任意第三方采样器、ControlNet、图像预处理或保存节点。
* **单图备用兼容：** 即使不连接 `ImageSeq Loader`，也可以直接将任意第三方图像节点接入 `image_1`、`image_2` 或 `image_3` 参与批量循环复用（`wrap`）。

### 3.3 当前已知限制
* **断点不匹配保护：** 当已固定断点（`🚩`）后修改了上游目录、增减了图片或重新过滤排序，前端会检测到槽位或文件签名变化并弹出 `Sequence mismatch detected. Click Reset or reload on ImageSeq Loader.`，此时必须点击 `Reset` 清除旧断点或恢复原序列后才能重新开始 `Queue all`。
* **Prompt 认领：** `Queue all` 只按自己认领的 prompt id 推进；手动 prompt 与其他工作流的运行永不推进或打断本轮。
* **进度条拖拽限制：** 进度条点击与拖拽仅在 `Queue all` 运行期间激活，空闲状态下请使用 `‹ Prev`、`Next ›` 或直接修改 `index` 控件调整位置。
