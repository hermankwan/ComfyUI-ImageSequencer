# ImageSeq Loader 使用指南（中文版）

![ImageSeq Loader 节点界面](../assets/imgseq_loader_ui.png)

## 1. 节点定位与核心功能
**ImageSeq Loader**（节点 `ImageSeqLoader`，分类 `image/sequencer`）是 **ComfyUI-ImageSequencer** 的序列入口与文件列表生成节点。它负责扫描目标目录或接收用户上传/拖放的图片，按指定条件过滤与排序后，输出结构化的序列元数据（JSON 字符串）、图像总数、规范化目录路径，以及在启用对应输出模式时输出图像张量（`IMAGE`）。

---

## 2. 界面、槽位与参数详解

### 2.1 输出槽位（Outputs）
* **SEQUENCE（`STRING`）：** JSON 格式的图像序列条目列表，每条记录包含 `index`、`path`、`source_dir`、`filename`、`source_type` 与 `size_bytes`（默认使用此输出，无 `IMAGE` 输出，除非另行配置）。
* **IMAGE（`IMAGE`）：** 当 `output_method` 设为输出图像模式时输出的图像张量序列/批次；使用该输出时需保证图像分辨率一致（若检测到分辨率不一致，会显示红色警告提示，建议改用 `SEQUENCE` 或在加载前统一尺寸）。
* **DIRECTORY（`STRING`）：** 规范化后的当前目标目录路径（使用正斜杠 `/` 分隔）。载有参考图时它是图片文件夹；纯文生图（无图片条目、已载入提示词序列）时它改为提示词文件夹，把它接到 Viewer/Saver 的 `directory` 输入，提示词文件夹末级名即成为 `%source_folder` 的值。提示词文件夹本身名为 `prompts`（共享根目录、非项目）时，`DIRECTORY` 为空。
* **PROMPTS（`STRING`）：** 提示词编辑器文件夹中的提示词序列，有提示词时永久激活；连到 Queuer 的 `prompts` 输入（见下方提示词序列）。
* **TOTAL（`INT`）：** 当前序列匹配到的图像总数量（无图像时计提示词数）。将其直连 ImageSeq Timer 的 `total_counts`，Timer 会跟随此数量计数（见 Timer 指南）。

### 2.2 输入参数（Widgets）
* **output_method（下拉选择）：** `sequence`（默认）或 `image`。未激活的 `IMAGE`/`SEQUENCE` 输出会变灰并拒绝新连线，连错模式的输出无法接上；切换方法永不自动断开已有连线，仍连着未激活输出时会以明确错误阻止运行，断开或切回方法即可。
* **directory（`STRING`）：** 目标目录路径，可手动输入、通过文件夹选择/浏览填入，或在上传文件/文件夹后自动指向上传目录；支持使用 `@` 符号进行路径拼接/引用组合。
* **include_subfolders（`BOOLEAN`）：** 是否递归扫描子文件夹中的图片，默认为 `false`。
  * 若文件夹根目录没有图片、子文件夹有图片且 `include_subfolders` 关闭，Loader 会提示 `No images in the folder root. N image(s) found in subfolders.` 并显示 **Include subfolders & reload** 按钮；点击后自动开启 `include_subfolders` 并重新载入同一文件夹。重新载入时会清理不再引用的 scoped 上传文件，避免 `input/iseq` 累积旧副本。
* **file_types（下拉选择）：** 按文件扩展名筛选图像，可选项包括 `all`、`png`、`jpg`、`webp`、`bmp`、`gif`、`tiff`，默认 `all`。
* **sort_order（下拉选择）：** 序列排序方式，可选项包括 `natural`（自然排序）、`name`（名称排序）、`type`（类型排序）、`size`（大小排序）、`modified_time`（修改时间排序），默认 `natural`。

### 2.3 自定义交互面板与状态区
* **节点简介（原文）：**
- **SEQUENCE / IMAGE:** File list only; no images are actually loaded / Batch tensor; requires matching image dimensions.
- **Select files / folder / Drag & drop:** Direct access when available; otherwise, scoped upload to ComfyUI/input.
- **Select Native / Server folder:** Opens the system folder picker / Browses server folders within the node.
* **拖放区与状态栏：** 支持将图片文件或文件夹直接拖入加载（拖放框为淡蓝色虚线，空状态文字为 muted 灰）；加载期间显示 `Images loading...`，完成显示 `N images loaded`（如 `5 images loaded`），空状态显示 `Drag & drop folder / files here`，有问题时显示 `⚠️` 错误/警告提示。
* **Reload 按钮（右侧暗绿箭头）：** 上次 `Clear` 保存了序列快照时可用；点击恢复该快照并消费 pending-clear 标记。
* **Browse... 菜单：**
  * **Select files...：** 拿得到真实路径时原路径直读；拿不到才上传到本工作流的作用域上传目录。
  * **Select folder...：** 与 Select files... 相同：有真实路径时原路径直读，拿不到才上传（受 `include_subfolders` 影响）。
  * **Select Native folder...：** 打开服务端机器上的系统原生文件夹选择器。选目录期间状态区保持简洁、不显示长句；取消不载入任何内容；不可用、失败或远端浏览器时，自动展开下方服务端目录浏览器并说明原因。
  * **Select Server folder...：** 直接展开下方服务端目录浏览器（不执行上传）。无论哪种来源，选定后加载期间都显示 `Images loading...`，完成显示 `N images loaded`。
* **Rescan：** 按当前筛选与排序参数重新扫描 `directory`。
* **Clear：** 两段式清理。第一次点击把序列标记为 **pending**（完整文件清单保留在工作流快照中，Reload 点亮）；第二次点击彻底移除，并清理该 pending 序列的作用域上传文件（当前序列仍在用的文件保留）。Queuer Reset 永不清 Loader 序列或 pending 清单。
* **底部提示区 / 服务端目录浏览抽屉：** 默认显示操作说明与状态/分辨率警告框（警告框采用半透明黄色背景与 `10.5px` 红色字体）；浏览服务端目录时切换为路径输入框、`GO`、`✓`（采用当前目录）、`✕`（关闭抽屉）以及 `..` 上级与子文件夹列表。

---

## 3. 专用性、第三方节点兼容性与当前限制

### 3.1 包内专用性
* `SEQUENCE` 输出的是包内约定的结构化 JSON 序列列表，专为 **ImageSeq Queuer** 等下游节点消费、对齐与断点校验设计。
* 有真实本地路径的文件原路径直读、永不上传。只有浏览器拿不到路径时才上传，存入作用域目录 `ComfyUI/input/iseq/<workflowUid>/<nodeUid>/<源文件夹名>/`，各工作流互不共享、互不清除对方的上传。旧 `input/iseq/n<id>` 序列仍可载入并给出迁移警告；不会自动移动或删除任何文件。

### 3.2 第三方节点兼容性
* `IMAGE`、`TOTAL`（`INT`）与 `DIRECTORY`（`STRING`）可与兼容的原生或第三方节点连接使用（其中 `IMAGE` 输出要求参与批次/张量处理的图像分辨率一致）。
* `SEQUENCE` 为序列化 JSON `STRING`，并非普通单路径字符串；不了解该 JSON 结构的第三方节点无法直接将其当作路径列表读取。

### 3.3 当前已知限制
* **IMAGE 输出分辨率一致性限制：** 使用 `IMAGE` 输出时需确保加载的图像具有一致的分辨率；若检测到分辨率不一致，会弹出红色警告提示，建议改用 `SEQUENCE` 或在加载前调整尺寸。
* **上传与远端访问限制：** `Select files...`、`Select folder...` 与拖放会把文件写入服务端 `input` 目录；在远端浏览器访问时无法直接读取客户端本地任意磁盘路径，且 `Select Native folder...` 在远端环境下会回退到服务端目录浏览并说明原因，`Select Server folder...` 则直接打开该浏览器。
* **成员 vs 通用：** 连到 Queuer 槽位的 Loader 是成员节点，其清单/pending 状态存于快照。未连线的 Loader 是通用节点：重载后按 `directory` widget 重新扫描，工作流文件不存文件清单，分享的工作流不带路径。
* **成员参数进快照：** 本节点为成员时，`directory`、`include_subfolders`、`file_types`、`sort_order` 与 `output_method` 存入其快照 section，并以快照为准。修改任一参数即写入 live 快照（文本输入合并写入），因此未保存工作流重开时恢复的是你最后改的值，而不是工作流文件里存的 widget 值。保存断点（💾）时冻结一份副本；之后再改只改 live 值，载入断点（🚩）则恢复冻结值。Reset 清除快照，参数权威回到当前 widget 值。通用（未连线）节点永不读写这些快照参数，保持 ComfyUI 原生 widget 语义。断线后停止写快照并保留最后的值；手动重新连上成为成员时保留当前值（永不被已存 section 翻回去）并写入快照，重开工作流时则恢复快照值。连线输入永远优先，且永不存入快照。
* **断点序列恢复：** 载入断点（🚩）会恢复冻结参数；若 live 序列已被清空（例如误关子目录序列的 `include_subfolders`），还会以冻结的断点清单重建序列并重新校验文件夹，使 Loader 重新显示序列，而不是 Queuer 显示断点就绪、Loader 却报告无序列。
* **目录扫描与缓存依赖：** `IS_CHANGED` 基于规范化目录、`include_subfolders`、`file_types`、`sort_order` 以及目录 `stat`（`st_mtime_ns` 与顶层条目数）生成摘要；若仅深层子目录发生变化，可能需要手动点击 `Rescan` 刷新。

## 提示词序列（文生图）

提示词 JSON 放在独立文件夹，与图像 `directory` 解耦（`directory` 永不显示提示词目录）；用下方提示词编辑器的文件夹图标选择（原生 **Select prompts folder** 选择器（JSON 过滤；选一个提示词 JSON 文件即用其所在文件夹，并将该文件设为编辑器当前文件（空白文件显示为空白，可直接添加条目））；展开窗口的目录树是回退方式，起始于包内附带的 `prompts` 示例文件夹）：`prompts.json`，格式 `{"version": 1, "prompts": [{"name": "...", "prompt": "..."}]}`；或顶层其它任意提示词 `.json` 文件——多条目或单提示词 `{"name": "...", "prompt": "..."}`。顶层每一个提示词 JSON 都合并为一个序列（`prompts.json` 在前，其余按文件名 natural sort）；`name` 可选，用于命名生成图。格式严格——未知字段、`prompt` 为空、或 `name` 不能用作文件名都会被拒绝并指明文件与条目，这类文件在编辑器中不可编辑。`PROMPTS` 与 `sequence`/`image` 并行、永久激活，无需选择提示词模式；提示词文件夹中有提示词 JSON 即输出，是否使用取决于是否连到 Queuer 的 `prompts` 输入。纯提示词设置无需图像、也不显示无图像警告（此时 `TOTAL` 计提示词数），一个 Loader 可同时喂图像槽与提示词槽。说明文字在各输出与控件的 tooltip 中（悬停 `SEQUENCE`、`PROMPTS`、`output_method`、拖放区、Browse...）。蓝色导入图标打开 **Import prompts** 对话框，可导入任意来源的外部提示词——粘贴文本（提示 **Paste prompts here, one per line — or separate entries with a blank line or ---.**），或 **Pick a file (.txt / .csv / .json)…** 选文件；具体为粘贴文本（每行一条、空行分块、或 `---` 分隔），或选 `.txt`/`.csv`（`name,prompt`）/`.json`（数组或 `{prompts:[...]}`）文件——转换成 `prompts.json`，可追加或替换；导入失败不写任何文件、已载入提示词与工具条保持可用，错误显示在导入对话框中可修改重试，编辑器里留一条可关闭的消息（点 ✕、下一次操作或之后成功即清除）。提示词载入时，刷新图标从磁盘重读提示词 JSON——在 ComfyUI 外改过文件后用它。清除已载入的橡皮擦图标（在刷新旁）与图像 Clear 一样是两段式：第一次点击把已载入提示词停放为 *pending*（`Prompts: 0`、Queuer 提示词计数归零、不删除任何 JSON 文件），此时刷新图标（tooltip **Reload cleared prompts**）或 Queuer 🚩 断点旗可将其恢复——即使未存盘关标签重开也可恢复。pending 状态下再点一次 Clear（tooltip **Clear cleared prompts permanently**）则永久移除，Reload、🚩 与重开都不会再带回。文件夹载入失败时 Clear 依然可用，只有未保存编辑会被丢弃时才先询问。这与垃圾桶图标不同：垃圾桶只删除所选条目（属编辑，保存时才写入文件）。已保存的断点保留其冻结的提示词副本不动，但永不复活已永久清除的提示词：若断点保存时带提示词，🚩 与 **Queue all** 会拒绝无提示词续跑（`Prompts cleared permanently; checkpoint cannot resume. Reset or reload the matching prompts.`），重新载入提示词或 Reset 清除断点后才解除。所选提示词文件夹与文件会记录在快照中，下次载入工作流时恢复，与节点其它参数一样。提示词条目随图像清单一起冻结进快照/断点；断点后提示词 JSON 被改或被删时，恢复时 Loader 会警告（被改：按当前文件续跑；缺失：先恢复文件）。下容器是提示词编辑器：条目以表格显示（编号、name、来源文件；可见五行、隔行底纹；条目超过五条时表格会自动滚动，使高亮条目始终位于画面上第 5 条位置，点击选中、运行时跟随或新增条目都一样），选条目、编辑 `name`/`prompt`，用蓝色工具条图标（打开文件夹、新建文件、导入、添加、删除条目、保存、刷新、清除已载入、展开）。运行时编辑器跟随当前提示词：Queuer 派发的条目在节点内列表与展开编辑器中高亮（与 Queuer 同样 wrap），完成保持最后一条，Reset 回到第一条；有未保存编辑或焦点在 name/prompt 输入框时跟随暂停，点击其他条目可暂时覆盖、下一帧派发时恢复跟随。展开图标打开窗口，左栏是目录树，两个框上方各有图标工具条（左：原生选择/打勾确认，目录列表顶部有文件夹 `...` 行回到上一层目录（tooltip **Up to parent folder**）；右：新建文件/导入/拆分/合并/添加/删除条目/保存/清除已载入，全部带 tooltip）：可进入子文件夹、点击提示词 JSON 文件编辑其条目（正在编辑的文件在目录树中保持高亮，条目编号按该文件从 1 开始；节点内列表按合并序列编号），或点打勾按钮将该目录设为提示词文件夹。提示词文件夹永不回退到图像目录或 ComfyUI `input`；未设置提示词文件夹即无提示词。新建文件图标创建一个空白的、格式合法的多条目 JSON（文件夹可改、文件名不带后缀编辑（输入框右边固定显示 `.json`）——`Prompt folder:` 输入框右边的黄色文件夹按钮打开原生目录选择窗口并填入路径，空文件夹也可选择；已有同名文件不会被静默覆盖），并将其设为编辑器当前文件（不再残留上一文件的所选条目），点添加即创建它的第一条。保存磁盘点击即直接保存到原文件，不弹对话框（新建文件对话框已可选目录与文件名）；多条目文档在任意 `.json` 文件名下都接受，并像 `prompts.json` 一样合并。 仅 expand 编辑器工具条有拆分/合并两个蓝色图标切换按钮（节点内工具条没有），位于 Import 与添加条目图标之间、合并在拆分右边，同一时间只能开启一个（默认关闭，开启时按钮为填充底色）。拆分（四向外箭头，tooltip **Split into <name>.json files on Save (original file is deleted), by default all entries stay in one file.**）仅当当前提示词文件是整合的多条目文件时可用；开启后点击保存，会将每个条目写成同目录下以条目名称命名的独立 `<name>.json` 单提示词文件，然后删除原来的多条目文件（例如含 12 条带 name 条目的 `prompts.json` 会变成 12 个以名称命名的文件），合并序列立即刷新（单文件按文件名 natural sort 合并，所以序列顺序随文件名）。拆分要求每个条目都有非空、不重复且可用作文件名的 name，且目标文件不能已存在——否则不写任何文件、原文件保持完整，原因显示在编辑器中。合并（四向内箭头，tooltip **Join all files as entries into the prompts.json on Save (original files are deleted).**）仅当已载入文件夹至少有两个有效的提示词文件且合计至少一个条目时可用；开启后点击保存，会按合并顺序将所有文件的条目（包括当前文件未保存的编辑）写入 `prompts.json`，然后删除其它原文件（例如 12 个以名称命名的独立文件变回一个含 12 条条目的 `prompts.json`）。若文件自编辑器载入后已在磁盘上变化，或任一步失败，则不合并、不删除，原因显示在编辑器中。合并成功后只剩 `prompts.json`，合并开关会自动关闭并禁用，不显示警告。 包内附带示例 `prompts/prompts.json`（六条带 name 的提示词）供测试——在提示词编辑器中选择 `prompts` 文件夹，或复制后编辑。expand 编辑器、Import 与新建 prompt 文件对话框都不会因点击外部而关闭；只有明确的关闭/取消控件（或 Escape）才会关闭，有未保存修改时先询问 **Keep editing** / **Discard unsaved changes**。expand 编辑器可拖拽任意边或角缩放（右下角把手聚焦后可用方向键，Home 恢复默认大小），所选大小会被记住，下次打开沿用。窗口内可拖动条目表格与编辑框之间的分隔条调整两者高度（同样会被记住）；新增条目会自动高亮选中最后加入的条目，`Prompts: N` 随增删即时更新，当前目录路径只缩略中间部分、最后的文件夹名称完整显示。在 expand 编辑器的 name/prompt 编辑框内按住 Ctrl 滚动鼠标滚轮（macOS 用 Cmd+滚轮）可缩放文字（9–24px，大小会被记住）；普通滚轮仍照常滚动，输入框 tooltip 显示当前字号。节点内 prompt 编辑器保持固定默认字号，不受 expand 编辑器缩放影响。在节点内 name/prompt 编辑框里右键会弹出浏览器原生文本菜单（Undo/Cut/Copy/Paste/Select all），与 expand 编辑器相同。


**一个提示词文件夹 = 一条合并序列。** 所选提示词文件夹顶层的每一个提示词 JSON 文件都会进入同一条 `PROMPTS` 序列：`prompts.json` 在前，其余 JSON 文件按文件名 natural sort，各文件内部的条目顺序保持不变。选择或打开某一个 JSON 文件，只是将其设为编辑器当前编辑文件；这不会把序列、`Prompts: N` 或 Queuer 的提示词计数缩小到该文件。互不相关的项目应放在不同文件夹或子文件夹中（例如 `Documents/prompts/project-a/` 与 `Documents/prompts/project-b/`），运行时选择要用的项目文件夹。子文件夹内的 JSON 不会被包含，直到该子文件夹本身被选为提示词文件夹；反之，如果多个项目的 JSON 都直接放在 `Documents/prompts/` 中，选择 `Documents/prompts/` 就会把它们全部合并。

## 全能批量生图场景

将 `PROMPTS` 连到 Queuer 后，一个或多个 Loader 可覆盖：(1) 无参考图 + 单提示词/提示词序列（纯文生图）；(2) 单参考图 + 单提示词；(3) 单参考图 + 提示词序列；(4) 参考图序列 + 单提示词；(5) 参考图序列 + 提示词序列；(6) 多参考图 + 单提示词；(7) 多参考图 + 提示词序列；(8) 多参考图序列 + 单提示词；(9) 多参考图序列 + 提示词序列。最长槽决定总数、较短槽 wrap；断点续跑、Hold 与按提示词名称保存对九种场景一致适用。
