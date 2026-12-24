# ImageSeq Timer 使用指南（中文版）

![ImageSeq Timer 节点界面](../assets/imgseq_timer_ui.png)

## 1. 节点定位与核心功能
**ImageSeq Timer**（节点名 `ImageSeq Timer`，分类 `image/sequencer`，输出节点 `OUTPUT_NODE = True`）是 **ComfyUI-ImageSequencer** 中的批量执行计时与进度监控节点（设计思路参考了原版 [ComfyUI-Batch-Image-Timer](https://github.com/hermankwan/ComfyUI-Batch-Image-Timer)）。它以复古七段数码管面板实时显示耗时与步骤进度，既能与包内顺序队列联动，也能监控单次执行或一般图生图工作流。

---

## 2. 界面安排与各模式用途

### 2.1 界面四大区域安排
节点面板采用黑底仪表盘布局（默认 `260 x 188`），自上而下分为四个功能区：
1. **模式标签栏（`ETA | COMPUTE | TOTAL`）：** 位于顶部，用于切换当前查看的计时模式；当前激活模式以青蓝（`#00BFFF`）高亮。
2. **七段数码管时间屏（`HH:MM:SS`）：** 位于中央，支持微弱发光效果与自定义 LED 颜色；首帧完成前 ETA 显示 `--:--:--`。
3. **LED 颜色色板：** 位于数码管下方，提供 5 个预设色块（白 `#FFFFFF`、蓝 `#00BFFF`、绿 `#00FF88`、黄 `#FFCC00`、玫红 `#FF007F`），当前选中色块带高亮边框。
4. **状态与步数计数器（`[ READY ]` / `[ X / Y ]`）：** 位于最底部，等宽字体展示当前进度与状态，并通过文字颜色反映运行状态：
   * 灰白（`#B0BEC5`）：空闲准备（`READY`）
   * 蓝色（`#00BFFF`）：正在运行（`[ X / Y ]`）
   * 绿色（`#00FF88`）：已完成
   * 黄色（`#FFCC00`）：已中断（`INTERRUPT`）
   * 红色（`#FF3333`）：出错（`ERROR`）

### 2.2 三种计时模式的用途
* **COMPUTE（计算耗时）：**
  * **用途：** 计真实执行时间，支持手动暂停/恢复，测量计算耗时时排除离开或手动暂停的时间。
* **TOTAL（总耗时）：**
  * **用途：** 衡量从开始到结束的绝对自然时钟耗时（wall-clock time）；即使 `COMPUTE` 被暂停，`TOTAL` 仍按实际流逝时间统计，适合看整段任务的总花费时间。
* **ETA（预计剩余时间）：**
  * **用途：** 用累计单步均值与最近单步耗时的平滑混合估算批次剩余时间（默认 `history_damped` 平滑：历史平均 30% + 最近一帧 70%；断点续跑以历史打底）。首步完成前显示 `--:--:--`，帧内持续倒数，完成时到达 `00:00:00`。

---

## 3. 交互细节与参数设置原则

### 3.1 交互细节
* **点击模式标签：** 单击 `ETA`、`COMPUTE` 或 `TOTAL` 切换显示的计时指标（`node.properties.displayMode`）。
* **点击颜色色板：** 单击任意色块切换七段数码管的颜色（`node.properties.activeColor`）。
* **点击七段数码管区域（通用模式）：**
  * 在 `COMPUTE` 模式下单击可在“暂停 / 恢复”之间切换；暂停不阻挡计数，`TOTAL` 照常走。
  * 双击统一清三时钟（`ETA` / `COMPUTE` / `TOTAL`）：运行中只清时钟归零续计，`[x / N]` 计数不动、继续递增；停止 / 完成 / 中断时时钟与计数一起清零并停住。运行中重置后，`ETA` 显示 `--:--:--`，等新时钟窗口内有完整一项完成才重新估算。
  * 在 `TOTAL` / `ETA` 模式下，单击运行中状态会触发短促闪烁反馈。
* **底部计数器区域：** 主要用于状态与进度只读展示。

### 3.2 `total_images` 与 `passthrough`
`ImageSeq Timer` 输入：`total_images`（`INT`，默认 `0`）与可选 ANY 透传 `passthrough`，原样输出到 `PASSTHROUGH`，方便把 Timer 串进任意链条；透传不改变成员判定、不进快照。
* **`0` / 计数 `[0/0]`：** 新建 Timer 的 `total_images` 为 `0`、计数 `[0/0]`。只要 `total_images` 为 `0` 且无任何连线（非成员、非直连 Loader `TOTAL`、非第三方），直接运行一次时参数值本身自动跳为 `1` 并保留，此后按手动值 `1` 对待（重置后空闲 `[0/1]`，断开连线也回落 `1`），计数 `[1/1]`；默认 `0`、手动改回的 `0`、旧工作流存档的 `0` 一律如此。连第三方 total 节点时采用连线值作分母逐 prompt 计数（见下），不改写参数值；成员（连 Queuer）与直连 Loader `TOTAL` 同样不改写参数值。
* **手动设 `N > 0`：** 多 prompt 批次计数：空闲 `[0/N]`，逐个 prompt 递增，超额自动开新一轮，手动值保留不被改写。手动改回 `0`：计数归零 `[0/0]`，下次无连线直接运行时与默认 `0` 一样自动跳 `1`，计数 `[1/1]`。
* **直连 Loader `TOTAL`：** 只有 `total_images` 直连 ImageSeq Loader 的 `TOTAL` 才按 batch 张数处理：计数跟随 Loader 序列总数（空闲 `[0/N]`，序列变化即跟随）。`output_method = image` 时整个 batch 在一个 prompt 内完成、无逐张进度，运行即显示满格 `[N/N]`（运行色），完成变绿，中断/错误保留 `[N/N]` 变黄/红，此类 batch 的 ETA 保持 `--:--:--`；`sequence` 时逐 prompt 跳计数。无 Queuer、非成员同样生效，不进快照。
* **连第三方 total：** 任意能提供图片数量的第三方节点（例如 SequentialImageLoader 一类节点的 total `INT` 输出）、reroute 或数学节点连到 `total_images`，通用模式即以连线值 `N` 为分母逐 prompt 计数 `[x/N]`，参数值不被改写、手动值保留作断开回落。空闲时能从上游同名 / total 类 widget 或已知输出推断出 `N` 就显示 `[0/N]` 并跟随 widget 变化；推断不到时（例如总数要扫描文件夹才算得出）空闲显示 `[0/0]`，首个 prompt 执行回传实际连线值后即校正为 `[1/N]`，此后记住该连线值，重置或重连同一上游时空闲 `[0/N]`（上游数量已变化则下次执行再校正）。连线值为 `0` 或无效时按单次 `[1/1]`。经 reroute / 数学节点转接 Loader `TOTAL` 也按第三方逐 prompt 计数，不作 `image` batch 满格；batch 满格只认直连。
* **连接 / 断开：** 断开连线值回落到手动值（从未自动跳过即 `0`，下次无连线直跑再跳 `1`；已自动跳 `1` 则回落 `1`）。中断或完成状态下手动连接 `total_images` 会重置初始化、三时钟归零，准备新一轮计时：能推断 / 已记住连线值时 `[0/N]`，推断不到的第三方先 `[0/0]`、首帧校正 `[1/N]`；随工作流恢复的既有连线不触发重置，不会清掉断点。运行中连接/断开不打断在飞计时与计数，断开回落从下一 prompt / 下一轮起生效。
* **断点续跑：** 当与 `ImageSeq Queuer` 联动且从中间步数恢复时，计时器会按剩余步数调整进度与 `ETA` 估算跨度。
* **计数与时钟解耦：** 通用模式下暂停 COMPUTE 或双击清时钟都不改变 `[x/N]`——计数是工作流事实，时钟是你的测量窗口；运行中双击后 ETA 只用新时钟窗口内完整完成的项估算。

---

## 4. 包内专用性与一般图生图工作流的通用性/兼容性

### 4.1 包内专用性（`ComfyUI-ImageSequencer`）
* 成员模式（连 Queuer `MAX_TOTAL`）：COMPUTE 只计真实 prompt 执行时间，TOTAL 是含排队与 `delay_sec` 冷却的墙钟；手动暂停/双击重置禁用，保证断点可信。通用模式只计包含自身的 prompt——不连线 `[1/1]`、直连 Loader `TOTAL` 时 `[0/N]`→`[N/N]`、连第三方 total 时逐 prompt `[x/N]`、或手动多 prompt 计数——保留手动暂停与上述解耦双击重置。多个 Timer 状态互不干扰。
* 队列发完最后一项而下游节点（如 `ImageSeq Viewer`、`ImageSeq Saver` 或放大节点）仍在完成最后一步时进入 `FINALIZING`，执行结束后干净停表。

### 4.2 与一般图生图工作流的通用性与兼容性
* **无需 `ImageSeq Queuer` 也能用：** 在标准图生图、文生图或第三方工作流中，它自动挂接 ComfyUI 的 `executing`、`execution_success`、`execution_error`、`execution_interrupted` 事件并辅以 `/prompt` 轮询。
* **非侵入放置：** 不要求连接 `IMAGE` 线，可直接放进现有图生图图里而不改采样或图像连线；也可把任意连线经 `passthrough` → `PASSTHROUGH` 串过 Timer 放在链条中间。
* **成员参数进快照：** 成员 Timer 按定义即由 Queuer `MAX_TOTAL` 连入 `total_images`，而连线 total 永不存入快照，因此成员期间 Timer 没有参数以快照为准，分母跟随 Queuer 的有效总数。你手动设的 `total_images` 值留在 widget 中作断开回落，通用模式下保持 ComfyUI 原生语义。无连线直跑时 total 为 0 跳 `1` 的既定例外不变。
