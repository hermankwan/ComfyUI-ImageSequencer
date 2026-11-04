ComfyUI-ImageSequencer — 架构契约（V2）

本文只钉死契约（接口、状态、数据结构、事件、依赖方向）。
V2 核心变更：从单节点重构为 ImageSeq 工具箱（Loader / Queuer / Viewer / Timer）。
代码与本文冲突时，以本文为准；修订本文需显式升 version。

────────────────────────────────────────
一、项目定位与核心理念
────────────────────────────────────────

ComfyUI-ImageSequencer 是一个专为“批量图片流水线”设计的工具箱。
它解耦为多个专注单一职责的节点，彻底摒弃了传统单节点大包大揽的模式。

核心理念：
　[1] 数据与控制分离。Loader 只负责读图，Queuer 只负责调度。
　[2] 前端驱动。Queuer 在浏览器端控制队列的连续触发。
　[3] 极简专注。不做大而全的通用工具，每个节点只服务于批量处理场景。

────────────────────────────────────────
二、目录与模块职责（定稿）
────────────────────────────────────────

　ComfyUI-ImageSequencer/
　　　init.py 注册 4 个节点映射
　　　routes.py /iseq/* 接口
　　　nodes/loader.py ImageSeqLoader
　　　nodes/queuer.py ImageSeqQueuer
　　　nodes/viewer.py ImageSeqViewer
　　　nodes/timer.py ImageSeqTimer
　　　modules/models.py 数据模型（支持 file list）
　　　modules/image_processor.py 扫描、加载、校验
　　　web/js/image_seq_init.js 前端唯一入口
　　　web/js/iseq/core/state.js 状态机与快照读写
　　　web/js/iseq/core/api.js fetch 封装
　　　web/js/iseq/nodes/loader_ui.js
　　　web/js/iseq/nodes/queuer_ui.js
　　　web/js/iseq/nodes/viewer_ui.js
　　　web/js/iseq/nodes/timer_ui.js

依赖方向（硬约束）：
　nodes/loader.py 依赖-> modules/image_processor.py, modules/models.py
　routes.py 依赖-> modules/image_processor.py, modules/models.py
　modules/ 禁止依赖 nodes/
　web/js/ 禁止跨层引用旧的 iseq/dom.js

────────────────────────────────────────
三、节点接口契约
────────────────────────────────────────

3.1　ImageSeqLoader（数据源）
　职责：接收前端传来的文件列表（或目录），读取指定 index 的图片。

　输入（Widgets）：
　　　source (STRING): 显示当前目录或 "N files selected"
　　　index (INT): 当前读取的索引
　　　sort_order (COMBO), file_types (COMBO), include_subdirs (BOOLEAN)

　隐藏数据：
　　　前端 JS 将文件列表（base_dir 和 files 数组）保存在 node.properties.iseq_files 中。
　　　后端通过 init.py 或 Python 端解析该属性（通过读取额外的隐藏输入）。

　输出（顺序固定）：
　　　[1] IMAGE (IMAGE)
　　　[2] MASK (MASK, 官方规范)
　　　[3] FILENAME (STRING)
　　　[4] IMAGE_PATH (STRING, 绝对路径)
　　　[5] TOTAL (INT)

3.2　ImageSeqQueuer（调度控制）
　职责：管理自动队列、进度快照、优雅停止。

　输入（Widgets）：
　　　total_images (INT, 可选，用于计算进度和兜底)
　　　delay_sec (FLOAT, 默认 0.0)

　输出：
　　　[1] current_index (INT, 连接到 Loader 的 index)
　　　[2] is_running (BOOLEAN)

　内存四态：IDLE / AUTO_RUNNING / STOPPING / ABORTED
　持久化三态：IDLE / STOPPED / COMPLETED

　逻辑硬约束：
　　　- Queue all 时，前端 JS 接管后续的 queuePrompt。
　　　- Stop 是优雅停止（当前张跑完后才停下，状态切 STOPPING）。
　　　- 进度存入 ISeq.progress.<workflowId>.<nodeId>。

3.3　ImageSeqViewer（图片查看）
　职责：直观查看当前批次图片，不做图片处理。

　输入：
　　　IMAGE (IMAGE, 可选), IMAGE_PATH (STRING, 可选)
　　　index (INT, 可选，用来自动翻页)

　输出：
　　　IMAGE (IMAGE, 直通)

　UI 契约：
　　　- 240px 大图 + 悬停显示 ◀ ▶ 切换。
　　　- 底部 48px 高 Filmstrip，左右滚动，点击可跳转。
　　　- 支持双击放大，不做复杂缩放平移。

3.4　ImageSeqTimer（批处理计时）
　职责：监控整个批次耗时。

　输入：
　　　total_images (INT, 兜底)

　UI 契约：
　　　- 7 段式数码管（DOM 重构）。
　　　- 支持 COMPUTE / TOTAL / ETA 三种模式。
　　　- 依赖全局 execution_start / execution_success 自动计时。
　　　- 防死锁：10 分钟无响应自动停表。

────────────────────────────────────────
四、统一数据抽象与跨节点通信
────────────────────────────────────────

4.1　文件列表的统一存储
　无论用户是“选目录”、“多选”还是“拖拽”，前端 JS 统一将数据存入节点属性：
　　　node.properties.iseq_files = {
　　　　"base_dir": "E:/AI/ComfyUI/input",
　　　　"files": ["a.jpg", "sub/b.jpg"]
　　　}
　Python 节点内部读取此属性进行加载。

4.2　Index 的主控权
　Queuer 的 current_index 连接到 Loader 的 index 时，前端 JS 必须锁定 Loader 的 index Widget（disabled），防止用户冲突修改。
　如果没有连接，Loader 的 index Widget 开放给用户手动修改。

4.3　Timer 全局监听
　Timer 不需要连数据流就能跑，它监听浏览器全局事件。
　如果连了 total_images，则在 current >= total_images 时强制结算。

────────────────────────────────────────
五、事件契约（Timer）
────────────────────────────────────────

命名空间前缀 iseq:。通过 document.dispatchEvent(new CustomEvent(...)) 派发。

5.1　iseq:auto-start
　触发时机：Queuer 每次 app.queuePrompt() 之前。
　payload: {"nodeId": 42, "index": 36, "total": 100}

5.2　iseq:auto-end
　触发时机：每次 execution_success 后。
　payload: {"nodeId": 42, "index": 36, "total": 100, "done": false}

5.3　iseq:auto-abort
　触发时机：finalizeStop() 内部，当前张结束之后。
　payload: {"nodeId": 42, "index": 36, "total": 100, "reason": "stop" | "error"}

────────────────────────────────────────
六、V2 开发步骤与交付
────────────────────────────────────────

　[1] 实现 4 个 Python 节点骨架，能在菜单里拖出来。
　[2] 重构前端入口 image_seq_init.js，拆分注册 4 个 DOM 插件。
　[3] 实现 Loader 与 Queuer 的数据流对接（index 与 file list）。
　[4] 实现 Viewer 的静态大图与 Filmstrip 渲染。
　[5] 实现 Timer 的 DOM 计时器替换。
　[6] 跑通闭环测试后，清理 V1 的废弃文件。
　[7] 更新 README.md。