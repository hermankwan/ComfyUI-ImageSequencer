===== 对话迁移包 — ComfyUI-ImageSequencer =====



【项目身份】

仓库名：ComfyUI-ImageSequencer

类名：ImageSequencer

显示名：Image Sequencer (folder)

节点类别：image/sequencer

Python 入口：nodes/image_sequencer.py

前端入口：web/js/image_sequencer.js

WEB_DIRECTORY = "./web"

路由前缀：/iseq/*

DOM widget 名：iseq_panel

全局 hook flag：app._ISeqQueueHookInstalled

localStorage key：ISeq.lastDir、ISeq.progress.<workflowId>.<nodeId>

Timer 事件：iseq:auto-start / iseq:auto-end / iseq:auto-abort



【架构决策（已定稿，不再讨论）】

1. auto-queue 走前端驱动（选项 A），Python 侧无状态。

2. 进度持久化在 localStorage（非后端文件）。换浏览器/清缓存会丢，已知并接受。

3. 内存四态：IDLE / AUTO_RUNNING / STOPPING / ABORTED。

  持久化三态：IDLE / STOPPED / COMPLETED。两套名字禁止混用。

4. Stop 语义 = 优雅停止（处理完当前张再停），不是立即中断。

5. Outputs 顺序：IMAGE / MASK / FILENAME / TOTAL。

  MASK 遵循官方 LoadImage 规范（有 alpha 时 1-alpha/255，无 alpha 时 64x64 全零）。

6. Widgets 顺序：directory / index / sort_order / file_types / include_subdirs。

  directory 可见可手输，DOM 面板目录行双向同步。

7. 四行 DOM 面板：状态条 / 目录行 / 导航行 / 缩略图行。

8. 恢复 UI（Continue/Restart）在 V1 实现；auto-queue 在 V2。

9. 无 data/、tests/、pyproject.toml、SQLite、后端任务表。



【目录结构】

ComfyUI-ImageSequencer/

   __init__.py

   routes.py

   nodes/__init__.py

   nodes/image_sequencer.py

   modules/__init__.py

   modules/models.py

   modules/image_processor.py

   utils/__init__.py

   utils/helpers.py

   web/js/image_sequencer.js

   web/js/iseq/state.js

   web/js/iseq/api.js

   web/js/iseq/dom.js

   web/js/iseq/timer.js

   web/js/iseq/queue.js

   docs/ARCHITECTURE.md



【已完成】

步骤 1：ARCHITECTURE.md v1.1 已定稿（契约全文在 docs/ARCHITECTURE.md）。

步骤 2：Python 完整闭环已输出：

   __init__.py、routes.py、nodes/image_sequencer.py、

   modules/models.py、modules/image_processor.py、utils/helpers.py。

   三路由 /iseq/list /iseq/browse /iseq/thumb 已实现。

步骤 3：前端四文件已输出：

   web/js/image_sequencer.js、web/js/iseq/state.js、

   web/js/iseq/api.js、web/js/iseq/dom.js。

步骤 4：空壳已输出：

   web/js/iseq/timer.js、web/js/iseq/queue.js。



【当前状态】

代码全部输出完毕，尚未在 ComfyUI 中实测。

下一步：把目录放进 custom_nodes/，重启 ComfyUI，收集控制台日志与报错，

针对性修复。



【已知待确认项（实测时重点看）】

- onExecuted 的 message 字段名（filename/total 还是 FILENAME/TOTAL）。

- app.queuePrompt 的参数签名（0,1 是否当前版本正确）。

- onConfigure 时 DOM widget 是否已构建（已做 ctx.refs 保护）。

- Nodes 2.0 下 DOM widget 高度是否稳定（已设 computeHeight=260）。



【开发约定】

- 一条消息一个文件，便于复制。

- 纯文本格式（无 Markdown 代码块围栏、无 # 标题、无 * 列表、无 | 表格），

 避免客户端复制时转义污染。

- 文件之间用 <<<<FILE: 路径>>>> ... <<<<END>>>> 分隔，配 split.py 切分。

- 修改契约必须先改 ARCHITECTURE.md 并升 version，再改代码。

===== 迁移包结束 =====

