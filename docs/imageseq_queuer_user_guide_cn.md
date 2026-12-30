# ImageSeq Queuer 使用指南（中文版）

![ImageSeq Queuer 节点界面](../assets/imgseq_queuer_ui.png)

## 1. 节点定位与核心功能
**ImageSeq Queuer**（节点名 `ImageSeq Queuer`，分类 `image/sequencer`）是 **ComfyUI-ImageSequencer** 的五槽等优先级序列调度器与多参考图加载节点。它支持同时接入最多五路序列列表或图像（单图 / batch）输入，按最长槽位自动对齐并循环补齐较短槽位（wrap，batch 按其张数计数），驱动 ComfyUI 逐帧自动排队执行，并提供进度拖拽、Hold 锁定、断点保存/恢复以及统一的尺寸归一化策略。

---

## 2. 界面、槽位与参数详解

### 2.1 输入槽位（Inputs）
* **必选控制参数（Widgets）：**
  * **index（`INT`，默认 `0`，范围 `0 ~ 999999`）：** 已完成步数显示：`index = N` 表示第 N 帧已完成，断点续跑从 `N + 1` 继续；尚未运行的空闲序列仍显示 `[0/N]`，Reset 后 `index` 回到 `0`。
  * **delay_sec（`FLOAT`，默认 `0.0`，范围 `0.0 ~ 3600.0`）：** 仅 `Queue all` 帧间冷却暂停；手动与 Hold 运行不等待；计入 Timer 的 TOTAL，不计 COMPUTE。
  * **uniform_max_side（`BOOLEAN`，默认 `false`）：** 是否开启统一最大边尺寸策略；关闭时下方的 `target_max_side` 与 `proportional_only` 会自动置灰禁用。
  * **target_max_side（`INT`，默认 `1024`，范围 `64 ~ 8192`，步进 `8`）：** 目标最大边像素值。
  * **proportional_only（`BOOLEAN`，默认 `true`）：** 尺寸调整模式开关（详见 2.4 节）。
* **可选序列/图像输入（Optional Inputs）：**
  * **sequence / image_1（混接，强制连线）：** 第 1 槽位可接 Loader `SEQUENCE` 输出（JSON 序列）或任意 `IMAGE` 单图/批次输出，类型按来源自动判定。
  * **sequence / image_2（混接，强制连线）：** 第 2 槽位同上。
  * **sequence / image_3（混接，强制连线）：** 第 3 槽位同上。
  * **sequence / image_4（混接，强制连线）：** 第 4 槽位同上。
  * **sequence / image_5（混接，强制连线）：** 第 5 槽位同上。
  * **不支持的槽位类型：** 五个槽位中任一槽位（不只是第 5 槽）连入不支持的类型，都会显示指明该槽位的警告并禁用 `Queue all`，断开或换成支持的类型后恢复。
  * **prompts（可选输入）：** 来自 Loader `PROMPTS` 输出的提示词序列；提示词数量加入最长槽总数，并与图像槽同样 wrap。
  * **total（可选输入）：** 可选上限。不连线时有效总数自动取最长槽位并显示 `(auto)`；连线且值大于 `0` 时有效总数为 `min(最长槽位, total)` 并显示 `(max)`；连线值为 `0` 表示无上限（不限，由最长槽位决定）。把最长 Loader 的 `TOTAL` 连到这里等效于自动。

### 2.2 输出槽位（Outputs）
* **IMAGE_1（`IMAGE`）：** 第 1 槽位当前索引解析并应用尺寸策略后的图像张量（未连接时输出 `64x64` 全零占位图）。
* **IMAGE_2（`IMAGE`）：** 第 2 槽位当前解析后的图像张量。
* **IMAGE_3（`IMAGE`）：** 第 3 槽位当前解析后的图像张量。
* **IMAGE_4（`IMAGE`）：** 第 4 槽位当前解析后的图像张量。
* **IMAGE_5（`IMAGE`）：** 第 5 槽位当前解析后的图像张量。
* **PROMPT（`STRING`）：** 当前帧的提示词文本（从 `prompts` 序列 wrap 取出）；连到文本编码器。
* **INDEX（`INT`）：** 当前执行步数（从 1 起）；可接 Saver 的 `index`。Viewer 无需接步数，帧位置内部跟踪。
* **MAX_TOTAL（`INT`）：** 有效总数：五个槽位中的最长者，并受连线 `total`（大于 `0` 时）的上限截断；连线值为 `0` 或未连线表示无上限。上限截断运行时，它并不等于最长槽位长度。

### 2.3 自定义交互面板与按钮说明
* **进度条（Progress Bar）：**
  * 实时显示 `[ 当前步数 / 总步数 ]`、当前文件名以及 `HELD` / `Saved` 状态标签。未运行过时显示 `[0/N]`、0%。刷新或重开后恢复期间显示 `Restoring...`，恢复完成前 **Queue all** 禁用。
  * **运行中跳转/拖拽：** 仅在 `Queue all` 自动运行期间解锁，支持点击进度条跳转或左右拖拽快速定位目标索引（悬停提示为 `Click to jump or drag left/right to scrub`；锁定状态下若无断点则提示 `Available while running`）。
  * **断点三角标（粉色倒三角）：** 当存在已固定的断点时，在进度条底部精确标出断点位置（在 `[ 0 / 10 ]` 尚未开始运行时保存断点，三角标位于最左侧 `0%` 起点）。
* **断点按钮（右侧 `💾` / `🚩`）：**
  * Interrupt 或自然完成后显示 `💾`（Save checkpoint）；运行中、Hold 中或手动 Prev/Next 后保存会被拒绝并说明原因。断点把成员状态冻结进工作流快照（`snapshots/ss_<workflowUid>_<queuerUid>_<nameCode>.json`）。
  * 存在断点时变为粉色 `🚩`；点击载入（冻结值优先），下一次 `Queue all` 从 `index + 1` 续跑。Reset 前可重复载入。
  * 检测到序列内容或长度与已固定断点不一致时变为黄色警告态。
  * 成员 Loader Clear 一次后点 🚩，会先自动载回匹配的 pending 序列，再等待 Queue All 续跑；Clear 两次彻底清除后点 🚩 会报错找不到匹配序列，断点保留，可重新载入匹配序列或 Reset 清除。提示词同理：pending 提示词（提示词 Clear 一次）可经 🚩 或已 arm 的 **Queue all** 恢复；提示词 Clear 两次后，带提示词保存的断点拒绝无提示词续跑——🚩 与 **Queue all** 都会报 `Prompts cleared permanently; checkpoint cannot resume. Reset or reload the matching prompts.`，重新载入提示词或 Reset 清除断点后才解除。保存时无提示词的断点不受影响。
* **主控制行：**
  * **Queue all / Stop / Stopping...：** 运行整个序列，或在载入断点后从断点续跑；未载入断点时永远从第 1 帧开始。Stop 让当前帧跑完后中断，且只移除本次运行自己的挂起 prompt，绝不清整个 ComfyUI 队列。
  * **‹ Prev / Next ›：** 空闲状态下手动向前或向后单步切换 `index`。
* **辅助控制行：**
  * **Hold：** 单开关锁定当前帧供手动调参：按 ComfyUI Queue 重跑同一帧不推进进度（Viewer 原地替换、Saver 覆盖同名、Timer 不计完成）；Prev/Next 移动锁定目标，Hold 期间 Queue All 禁用。
  * **Rescan：** 从每一个已连接的槽位来源重新校准槽位计数、total 与 index 边界，成员 Loader 与第三方 `IMAGE`/序列输入都包括在内（第三方计数空闲时读不到的，由首个执行帧校正）。它永不载入断点；只有 🚩 按钮才载入。
  * **Reset：** 清除断点与成员 Viewer/Saver/Timer 状态及成员 Viewer 缓存。它永不清 Loader 序列/pending、通用（未连线）节点、其他工作流或 Saver 输出图。
* **底部状态摘要与提示区：**
  * 第一行显示各槽位长度与提示词数，例如 `Slot: s1= 54; i2= 1; s3= 0; s4= 0; s5= 0 | Prompts: 6`——槽位间分号。第二行显示 `Index: N | Total: N (auto)`，`total` 连线时显示 `(max)`，因为 Total 包括提示词数量。每槽前缀按连入类型实时显示：序列 `s`、图像 tensor `i`。
  * 第二行在存在断点时显示 `Checkpoint saved at X / Y, click 🚩 to load or Reset to clear`；在序列变化导致断点不匹配时显示红色警告 `Sequence mismatch detected. Click Rescan after reloading the matched one, or Reset to clear.`。若任一成员 Loader 只是 Clear 一次（不论槽位大小），则显示琥珀色提示 `Sequence pending (cleared). Click 🚩 to reload and resume checkpoint [X/Y].`，进度保持断点位置；序列已与断点不同时提示 `Sequence pending, changed since checkpoint. Click 🚩 to review.`（仍载入时为 `Sequence changed since checkpoint. Click 🚩 to review.`），pending 提示词则提示 `Prompts pending (cleared). Click 🚩 to reload and resume checkpoint [X/Y].`（两者都 pending 时为 `Sequence and prompts pending (cleared). ...`），图片数量改变、图片第二次 Clear，或带提示词断点的提示词第二次 Clear，则保持红色警告。

### 2.4 尺寸归一化策略（SizePolicy）细节
当启用 `uniform_max_side = true` 时，节点会对所有有效槽位输出执行 `ImageTransformer.apply_size_policy_tensor`：
* **proportional_only = true（默认）：** 保持原始宽高比进行等比缩放（双三次插值 `bicubic`），使最长边不超过 `target_max_side`。默认 `allow_upscale = false`，即**仅缩小超大图、不放大原本小于 `target_max_side` 的图片**。
* **proportional_only = false：** 将图像按覆盖比例缩放到目标正方形框（`target_max_side x target_max_side`）后执行中心裁剪（`center_crop`），输出严格统一的固定宽高张量。

---

## 3. 专用性、第三方节点兼容性与当前限制

### 3.1 包内专用性
* 五槽对齐、带 prompt-id claiming 的顺序 `queuePrompt` 编排、断点持久化与 identity-envelope 成员事件专为 **ComfyUI-ImageSequencer** 工作流设计。只有连线的节点是成员；未连线节点保持通用、不受影响。
* 混接槽位优先识别 `ImageSeq Loader` 输出的结构化 JSON 序列，也可兼容包含文件路径字符串的 JSON 数组。

### 3.2 第三方节点兼容性
* **输出兼容性极高：** `IMAGE_1..5` 为标准 ComfyUI `[B, H, W, C]` 浮点图像张量，`INDEX` 与 `MAX_TOTAL` 为标准 `INT`，可直接连接任意第三方采样器、ControlNet、图像预处理或保存节点。
* **直接图像输入支持：** 即使不连接 `ImageSeq Loader`，也可以直接将任意第三方图像节点的 `IMAGE` 输出（单图或 batch）接入任一 `sequence / image_N` 槽位；batch 按其张数计数，较短的槽位在整个序列长度内循环复用（`wrap`）。

### 3.3 当前已知限制
* **升级提示：**若已有保存的断点，保留现有节点、照常载入断点续跑即可，断点会保留；若没有保存的断点，强烈建议删掉旧的 ImageSequencer 节点、换上新节点，不要依赖旧工作流迁移。
* **分级序列匹配：** 载入断点时比对冻结的文件清单：清单相同直接续跑；目录搬移但相对清单相同则先询问，确认后续跑并保留原源文件夹标签；数量相同但清单变化则警告待确认；数量不同则拒绝。确认结果会连同断点与清单签名存入快照，刷新或重开同一序列不再重复询问；清单再变化则重新询问。
* **Prompt claiming：** `Queue all` 只按自己 claim 的 prompt id 推进；手动 prompt 和其他工作流的运行永不推进或中断它。
* **切流续跑：** 运行中切到其它工作流再切回，`Queue all` 不停摆：切走期间完成的帧在切回时提交并继续派发到完成；下一帧绝不会误排进其它工作流，因此停留在其它工作流期间，在飞帧会跑完、后续派发等你切回再继续。
* **进度条拖拽限制：** 进度条点击与拖拽仅在 `Queue all` 运行期间激活，空闲状态下请使用 `‹ Prev`、`Next ›` 或直接修改 `index` 控件调整位置。
* **未存盘工作流清理：** 关闭从未存盘的工作流标签（宿主未存盘提示确认后）会删除其快照、Viewer 缓存与 scoped 上传；刷新或崩溃恢复则保留。曾经存盘过的工作流快照永远保留，即使工作流已关闭。宿主没有公开的关闭钩子，关闭检测靠轮询宿主工作流列表；该列表不可用时以启动清理兜底，删除工作流已不再打开的从未存盘快照，其中 ever-saved 标记出现之前写入的旧快照有 30 天宽限期。
* **Save As 即 fork：** 另存为新工作流会建立新身份、不继承断点，在副本里 Clear/Reset 不会影响原工作流的快照与上传文件。
* **成员参数进快照：** Queuer 是控制中心，本身不分成员与通用；其 `delay_sec`、`uniform_max_side`、`target_max_side` 与 `proportional_only` 存入其快照 section，并以快照为准（`index` 是进度、`total` 是连线输入，两者都不存）。修改任一参数即写入 live 快照，因此未保存工作流重开时恢复的是你最后改的值，而不是工作流文件里存的 widget 值。保存断点（💾）时冻结一份副本；之后再改只改 live 值，载入断点（🚩）则恢复冻结值。Reset 随快照一并清除所存参数，参数权威回到当前 widget 值。

## 提示词槽（文生图）

把 Loader 的 `PROMPTS` 输出连到 `prompts` 输入。提示词数量加入最长槽总数（信息栏第一行末尾显示 `| Prompts: N`，第二行 Total 包括提示词数量），提示词与图像槽同样 wrap，单个 `PROMPT` 输出把当前提示词文本送给文本编码器。纯文生图（无图像槽）、参考图加提示词序列、图像序列加提示词序列都遵循同一 wrap 规则。没有 seed 或负面提示词输出：seed 由你的 seed 节点提供，固定负面提示词用第三方节点，负面序列可用第二个 Loader 自行接线。断点续跑对提示词批次与图像批次同样有效。`Prompts: N` 是 Loader 所选提示词文件夹顶层全部提示词 JSON 的合并总数；将某一个文件选为编辑器当前文件，并不会把序列缩小到该文件，因此互不相关的项目应放在不同提示词文件夹或子文件夹中，运行时选择要用的项目文件夹。

## 全能批量生图场景

图像槽加 `prompts` 槽覆盖纯文生图（无图像槽）、单/多参考图配单提示词或提示词序列、单/多参考图序列配单提示词或提示词序列——九种组合、同一 wrap 规则、同一断点。总数取图像槽与提示词数量的最长者。
