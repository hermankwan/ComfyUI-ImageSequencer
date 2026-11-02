ComfyUI-ImageSequencer — 架构契约（V1）

本文只钉死契约（接口、状态、数据结构、事件、依赖方向）。
流程性文档另见后续 DEVELOPMENT.md，V1 不写。
代码与本文冲突时，以本文为准；修订本文需显式升 version。

────────────────────────────────────────
一、项目定位
────────────────────────────────────────

ComfyUI-ImageSequencer 是一个图像序列处理引擎，不是“图片处理功能集合”。
V1 的核心能力闭环：

　1　扫描目录、自然排序、逐张加载（Python 侧，无状态）
　2　前端 DOM 面板提供目录选择、导航、缩略图、状态显示
　3　localStorage 快照支持优雅停止与下次恢复继续
　4　auto-queue（连续跑）留到 V2，V1 只搭骨架 + 空壳

明确的非目标（V1 不做）：后端任务表、SQLite、多线程调度、插件系统、
独立日志系统、独立事件总线、data/ 目录、tests/ 目录、pyproject.toml。

────────────────────────────────────────
二、目录与模块职责（定稿）
────────────────────────────────────────

　ComfyUI-ImageSequencer/
　　　__init__.py NODE_CLASS_MAPPINGS + WEB_DIRECTORY = "./web"
　　　routes.py /iseq/list、/iseq/browse、/iseq/thumb 三路由
　　　nodes/image_sequencer.py 节点类：INPUT_TYPES / RETURN_TYPES / load()
　　　modules/models.py ImageItem dataclass + 常量（IMAGE_EXTS 等）
　　　modules/image_processor.py ImageScanner / ImageSorter / ImageValidator / ImageLoader
　　　utils/helpers.py natural_sort_key、路径规范化
　　　web/js/image_sequencer.js 主入口，唯一 app.registerExtension
　　　web/js/iseq/state.js 四态状态机 + 快照读写 + requestStop/finalizeStop
　　　web/js/iseq/api.js /iseq/* fetch 封装
　　　web/js/iseq/dom.js 四行 DOM 面板 + 状态条五态 + 恢复 UI
　　　web/js/iseq/timer.js iseq:auto-* 事件契约（空壳）
　　　web/js/iseq/queue.js auto-queue（空壳，V2 填）
　　　docs/ARCHITECTURE.md 本文

模块依赖方向（硬约束，禁止反向 import）：

　nodes/image_sequencer.py 只依赖：
　　　modules/image_processor.py
　　　modules/models.py
　　　utils/helpers.py

　routes.py 只依赖：
　　　modules/image_processor.py
　　　modules/models.py
　　　utils/helpers.py

　modules/image_processor.py 只依赖：
　　　modules/models.py
　　　utils/helpers.py

禁止：
　· modules/ 依赖 nodes/ 或 routes/
　· modules/image_processor.py 依赖 ComfyUI 内部 API（PromptServer 等）
　· routes.py 依赖 nodes/
　· 前端任何模块在顶层调用 app.registerExtension（只有 image_sequencer.js 可以）

────────────────────────────────────────
三、Widget 与 Output 契约（定稿）
────────────────────────────────────────

3.1　Outputs（顺序固定，不可插队）

　顺序 1　名称 IMAGE　　　类型 IMAGE　　语义：当前图片张量
　顺序 2　名称 MASK　　　 类型 MASK　　 语义：alpha 通道；无 alpha 时返回形状 [64, 64] 全零张量（遵循 ComfyUI 官方 LoadImage 规范）
　顺序 3　名称 FILENAME　 类型 STRING　 语义：当前文件名（含扩展名，不含路径）
　顺序 4　名称 TOTAL　　　类型 INT　　　语义：待处理图片总数（供 Batch Image Timer 等节点直连）

MASK 生成规范：有 alpha 时 1.0 - alpha/255.0；无 alpha 时 torch.zeros((64, 64))。

3.2　Widgets（顺序固定，全部可见）

　顺序 1　名称 directory　　　　类型 STRING　　默认 ""　　　　　　　　　语义：目录路径。参数区可手输；DOM 面板目录行显示其值，Browse/Rescan 写入此 Widget。双向同步
　顺序 2　名称 index　　　　　　类型 INT　　　 默认 0，范围 [0, 999999]　语义：当前索引。参数区可手输；导航区 Prev/Next 修改它；状态条同步刷新
　顺序 3　名称 sort_order　　　 类型 COMBO　　 默认 "natural"　　　　　 选项：natural / mtime / name / size
　顺序 4　名称 file_types　　　 类型 COMBO　　 默认 "all"　　　　　　　 选项：all / png / jpg / webp / bmp / gif / tiff
　顺序 5　名称 include_subdirs　类型 BOOLEAN　 默认 False　　　　　　　 语义：是否递归子目录

双向同步规则（directory）：
　· 用户改参数区 Widget → DOM 面板目录行文字立即刷新
　· 用户点 Browse/Rescan 改了 DOM 面板 → 立即写回 directory Widget 的 .value 并触发 ComfyUI 的 widget 变更回调

双向同步规则（index）：
　· 用户改参数区 Widget → 导航行文字、状态条、缩略图立即刷新
　· 用户点 Prev/Next → 写回 index Widget 的 .value，导航行/状态条/缩略图刷新
　· index 越界时钳制到 [0, total-1]（total 未知时钳制到 [0, 0] 并清空显示）

────────────────────────────────────────
四、三路由契约（/iseq/*）
────────────────────────────────────────

所有路由返回 JSON（/iseq/thumb 除外，返回 binary）。

4.1　GET /iseq/list?dir=<path>&types=<csv>&subdirs=<0|1>&sort=<order>

用途：扫描目录，返回文件列表。不返回图片内容，只返回元信息。

成功响应（JSON）：
　{
　　"ok": true,
　　"dir": "/abs/path",
　　"total": 100,
　　"files": [
　　　{"name": "image_001.png", "mtime": 1730000000.0, "size": 12345}
　　]
　}

失败响应（JSON）：
　{"ok": false, "error": "<human readable message>"}

规则：
　· dir 为空或不存在 → ok: false
　· types=all 或空 → 使用 IMAGE_EXTS
　· subdirs=1 时递归；否则只扫一层
　· 接受可选 sort 参数（natural / name / mtime / size），默认 natural；返回前按该参数排序
　· 排序在 Python 侧完成（ImageSorter），保证与前端展示一致，避免 JS 侧重写一份自然排序导致两边不一致

4.2　GET /iseq/browse?dir=<path>

用途：目录选择器。返回某目录下的子目录和图片文件，供前端弹层展示。

成功响应（JSON）：
　{
　　"ok": true,
　　"dir": "/abs/path",
　　"parent": "/abs",
　　"items": [
　　　{"name": "sub_a", "is_dir": true, "mtime": 1730000000.0, "size": 0},
　　　{"name": "image_001.png", "is_dir": false, "mtime": 1730000000.0, "size": 12345}
　　]
　}

规则：
　· dir 为空 → 使用 os.getcwd()（后端无状态，不记忆上次目录；ISeq.lastDir 的记忆由前端负责，前端在请求时显式传入）
　· dir 不存在 → ok: false
　· parent 为 null 表示已在根
　· items 中 is_dir: true 排在前，再按名称自然排序；文件按相同顺序

4.3　GET /iseq/thumb?path=<abs path>&size=<int>

用途：返回缩略图 binary。Content-Type: image/jpeg（统一转 JPEG，避免格式分歧）。

规则：
　· size 默认 128，钳制到 [32, 512]
　· 文件不存在或不是图片 → 返回 404 + text/plain 错误信息
　· 实现用 PIL 的 Image.thumbnail()，保持宽高比
　· 缓存：V1 不做服务端缓存，前端 img 标签自然缓存

────────────────────────────────────────
五、内存态状态机（前端，state.js）
────────────────────────────────────────

5.1　四态定义

　IDLE　　　　　未运行
　AUTO_RUNNING　auto-queue 正在连续跑（V2 激活）
　STOPPING　　　用户点了 Stop，等当前张跑完（V2 激活）
　ABORTED　　　 已停止（当前张已确认完成，或从未开始过）

5.2　状态转移

　IDLE ──Queue all──> AUTO_RUNNING
　AUTO_RUNNING ──点 Stop──> STOPPING　　　　（不发 abort 事件，只置标志）
　STOPPING ──当前张 execution_success──> ABORTED　（写快照 STOPPED + 发 iseq:auto-abort）
　STOPPING ──当前张 execution_error──> ABORTED　　（写快照 STOPPED + lastError + 发 iseq:auto-abort）
　AUTO_RUNNING ──最后一张 execution_success──> IDLE（写快照 COMPLETED + 发 iseq:auto-end done:true）
　ABORTED ──点 Continue 或 Restart──> IDLE

5.3　硬约束：requestStop() 与 finalizeStop() 幂等

　· requestStop()：仅在 AUTO_RUNNING 下生效；重复调用无副作用、不重复写快照、不重复发事件。STOPPING / ABORTED / IDLE 下调用是 no-op。
　· finalizeStop(success, error?)：仅在 STOPPING 下生效；重复调用 no-op。内部顺序固定为：写快照 → 置 ABORTED → 发 iseq:auto-abort。
　· 前端 Stop 按钮的 click 处理器必须先调 requestStop()，再无条件 renderStatusBar()（幂等由 state 层保证，UI 层不判重）。

────────────────────────────────────────
六、持久化快照契约（localStorage）
────────────────────────────────────────

6.1　Key

　ISeq.lastDir　　　　　　　　　　　　　　　　　　　　上次浏览的目录（字符串）
　ISeq.progress.<workflowId>.<nodeId>　　　　　　　　 JSON 快照

workflowId 取 app.graph.serialize().id 或 app.graph.id（V1 实现时二选一，选定后写死）；nodeId 取 node.id。

6.2　快照结构

　{
　　"version": 1,
　　"dir": "/abs/path",
　　"index": 36,
　　"total": 100,
　　"status": "IDLE" | "STOPPED" | "COMPLETED",
　　"stoppedAt": 1730000000000,
　　"lastError": "",
　　"filesSignature": ""
　}

字段语义：

　index　　　　　 下一张待跑的索引（0-based）。优雅停止保证当前张已确认成功，所以 index 语义确定，不需要 at-least-once 兜底
　total　　　　　 快照时的总数。恢复时若与当前扫描的 total 不一致，UI 提示“目录内容已变化”，但不阻止恢复
　status　　　　　持久化态：IDLE / STOPPED / COMPLETED。与内存四态是两套名字，禁止混用
　stoppedAt　　　 毫秒时间戳；仅 STOPPED 时有意义
　lastError　　　 非空表示上次因错误停止；仅 STOPPED 时可能有值
　filesSignature　V1 留空字符串，预留用于将来检测目录内容变化

6.3　写入时机（V1 全部实现）

　用户点 “Queue all” 且当前 index === 0　 →　status: "IDLE", index: 0
　用户点 Stop → finalizeStop(true)　　　　 →　status: "STOPPED", index: 当前张 index + 1, stoppedAt: now
　用户点 Stop → finalizeStop(false, err)　 →　status: "STOPPED", index: 当前张 index（不推进，因当前张失败）, stoppedAt: now, lastError: err
　最后一张 execution_success　　　　　　　 →　status: "COMPLETED", index: total
　用户点 Restart　　　　　　　　　　　　　 →　clearSnapshot()（删 key）

V1 不实现的写入时机（V2 补）：auto-queue 运行中每张成功后的增量写入（V1 无 auto-queue，故不需要）。

6.4　读取与恢复判定

needsRecovery(snapshot) 返回 true 当且仅当：

　snapshot !== null
　&& snapshot.status === "STOPPED"
　&& snapshot.index > 0
　&& snapshot.index < snapshot.total

COMPLETED 不走 needsRecovery，走单独的“已完成提示”分支（显示 Restart 而非 Continue）。

────────────────────────────────────────
七、事件契约（Timer）
────────────────────────────────────────

命名空间前缀 iseq:。事件通过 document.dispatchEvent(new CustomEvent(...)) 派发，detail 为 payload。

7.1　iseq:auto-start

触发时机：auto-queue 每次 app.queuePrompt() 之前。

payload：
　{"nodeId": 42, "index": 36, "total": 100}

V1 状态：queue.js 空壳，事件定义在 timer.js，不实际派发（因为没有 auto-queue）。V2 激活。

7.2　iseq:auto-end

触发时机：每次 execution_success 后。

payload：
　{"nodeId": 42, "index": 36, "total": 100, "done": false}

done: true 表示这是最后一张（index === total - 1），此后 auto-queue 自然结束。

V1 状态：同 7.1，空壳不派发。

7.3　iseq:auto-abort

触发时机：finalizeStop() 内部，在当前张 execution_success 或 execution_error 之后，不是点 Stop 瞬间。

payload：
　{"nodeId": 42, "index": 36, "total": 100, "reason": "stop" | "error", "lastError": ""}

V1 状态：timer.js 提供 emitAutoAbort(payload) 函数，state.js 的 finalizeStop() 会调用它。但 V1 没有 auto-queue，finalizeStop() 不会在 V1 被调用（因为 Stop 按钮不出现）。函数就位，调用链留到 V2。

7.4　事件顺序约束

　· 最后一张成功：只发 iseq:auto-end（done:true），不发 iseq:auto-abort
　· 中途 Stop：先发 iseq:auto-end（done:false），再发 iseq:auto-abort
　· 这个顺序固定，V2 实现必须遵守

────────────────────────────────────────
八、优雅停止契约
────────────────────────────────────────

8.1　语义

用户点 Stop → 处理完当前张再停，不是立即中断。

8.2　用户可见行为

　点 Stop 瞬间　　　　　　　 状态条切 STOPPING：⏳ 正在停止…（第 N 张完成后停止），Stop 按钮禁用、文字变 停止中…
　当前张 execution_success　 状态条切 ABORTED：⏹ 已停止在第 N / 100 张，按钮变 Continue / Restart；写快照 STOPPED
　当前张 execution_error　　 状态条切错误态：⚠ 第 N 张出错后停止：<短错误>，按钮同上；写快照 STOPPED + lastError

8.3　防抖

　· Stop 按钮 click 处理器：先 requestStop()（幂等），再 renderStatusBar()
　· STOPPING / ABORTED 下点击是 no-op

8.4　index 语义（关键）

优雅停止保证当前张已确认完成，因此：

　· 成功停止：快照 index = 当前张 index + 1（下一张）
　· 失败停止：快照 index = 当前张 index（当前张重跑）

不引入 at-least-once 兜底。若将来要支持“意外中断”（浏览器崩溃等）恢复，另开 V2+ 设计（需要后端 session），不在本文范围。

────────────────────────────────────────
九、恢复 UI 契约
────────────────────────────────────────

9.1　加载时检测

onNodeCreated / onConfigure 后：

　1　readSnapshot(workflowId, nodeId)
　2　needsRecovery(snapshot) 为 true → 状态条显示 ⏸ 上次停在第 N / total 张（MM-DD HH:mm），按钮 Continue / Restart
　3　snapshot.status === "COMPLETED" → 状态条显示 ✅ 上次已跑完 total 张（MM-DD HH:mm），按钮 Restart
　4　无快照或 status === "IDLE" → 状态条显示 就绪 · 共 total 张（total 未知时显示 就绪），按钮 Queue all

9.2　Continue

　1　index Widget .value = snapshot.index
　2　清空恢复提示条（状态条切 IDLE 常规态，但保留 total）
　3　不自动 queuePrompt（保持“用户显式启动”原则）
　4　用户点 Queue all 开始

9.3　Restart

　1　clearSnapshot()
　2　index Widget .value = 0
　3　状态条切 IDLE 常规态

9.4　V1 范围

　· 9.1、9.2、9.3 全部在 V1 实现
　· 恢复 UI 不依赖 auto-queue，V1 即可验证“停止→保存→重开→恢复”链路
　· V1 的 Queue all 在 IDLE 态下就是调用一次 app.queuePrompt()（原生行为），不是 auto-queue

────────────────────────────────────────
十、明确不做的事（V1）
────────────────────────────────────────

　后端任务表 / task_manager.py　　　　　auto-queue 在前端，Python 侧无状态
　后端 progress_manager.py　　　　　　　 进度在 localStorage
　comfyui_executor.py　　　　　　　　　　走前端驱动（选项 A）
　data/ 目录　　　　　　　　　　　　　　 无后端持久化
　tests/ 目录　　　　　　　　　　　　　　V1 先跑通闭环，痛点出现再补
　pyproject.toml　　　　　　　　　　　　 V1 不发布 PyPI
　SQLite　　　　　　　　　　　　　　　　 JSON 快照足够
　多线程调度　　　　　　　　　　　　　　 单任务顺序执行
　插件扩展系统　　　　　　　　　　　　　 等真实需求
　独立日志系统　　　　　　　　　　　　　 用 Python 标准 logging + 前端 console
　意外中断恢复（浏览器崩溃）　　　　　　 需后端 session，V2+ 另设计
　filesSignature 校验　　　　　　　　　　字段预留，V1 不填不校验
　缩略图服务端缓存　　　　　　　　　　　 前端 img 标签自然缓存足够

────────────────────────────────────────
十一、版本与修订
────────────────────────────────────────

　version: 1.1 —— V1 定稿。

　1.0 → 1.1 修订：4.1 节删除重复排序规则、明确接受 sort 参数；4.2 节明确 dir 为空时使用 os.getcwd()。

　任何契约变更（Widget/Output 增删、事件 payload 改字段、状态机加态、快照结构加字段）必须先改本文并升 version，再改代码。

　V2（auto-queue）预期会修订：五节激活 AUTO_RUNNING/STOPPING、七节激活三个事件、6.3 节增加运行中增量写入、queue.js 填实现。