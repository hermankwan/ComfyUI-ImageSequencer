# ImageSeq Loader 使用指南（中文版）

## 1. 节点定位与核心功能
**ImageSeq Loader**（节点名 `ImageSeq Loader`，分类 `image/sequencer`）是 **ComfyUI-ImageSequencer** 的序列入口与文件列表生成节点。它负责扫描目标目录或接收用户上传/拖放的图片，按指定条件过滤与排序后，输出结构化的序列元数据（JSON 字符串）、图像总数、规范化目录路径，以及在启用对应输出模式时输出图像张量（`IMAGE`）。

---

## 2. 界面、槽位与参数详解

### 2.1 输出槽位（Outputs）
* **IMAGE（`IMAGE`）：** 当 `output_method` 设为输出图像模式时输出的图像张量序列/批次；使用该输出时需保证图像分辨率一致（若检测到分辨率不一致，会显示红色警告提示，建议改用 `SEQUENCE` 或在加载前统一尺寸）。
* **SEQUENCE（`STRING`）：** JSON 格式的图像序列条目列表，每条记录包含 `index`、`path`、`source_dir`、`filename`、`source_type` 与 `size_bytes` 等元数据（默认情况下优先使用 `SEQUENCE` 输出，不输出 `IMAGE`）。
* **TOTAL（`INT`）：** 当前序列匹配到的图像总数量。
* **DIRECTORY（`STRING`）：** 规范化后的当前目标目录路径（使用正斜杠 `/` 分隔）。

### 2.2 输入参数（Widgets）
* **directory（`STRING`）：** 目标目录路径，可手动输入、通过文件夹选择/浏览填入，或在上传文件/文件夹后自动指向上传目录；支持使用 `@` 符号进行路径拼接/引用组合。
* **include_subfolders（`BOOLEAN`）：** 是否递归扫描子文件夹中的图片，默认为 `false`。
* **file_types（下拉选择）：** 按文件扩展名筛选图像，可选项包括 `all`、`png`、`jpg`、`webp`、`bmp`、`gif`、`tiff`，默认 `all`。
* **sort_order（下拉选择）：** 序列排序方式，可选项包括 `natural`（自然排序）、`name`（名称排序）、`type`（类型排序）、`size`（大小排序）、`modified_time`（修改时间排序），默认 `natural`。
* **output_method（下拉选择）：** 控制输出方式（如 `sequence`、`image` 等），默认优先使用 `SEQUENCE` 且默认不输出 `IMAGE`。

### 2.3 自定义交互面板与状态区
* **拖放区与状态栏：** 支持将图片文件或文件夹直接拖入加载；正常显示如 `5 images loaded` 或 `36 images loaded`，空状态显示 `Drag & drop folder / files here`，异常或未找到目录时显示 `⚠️` 提示。
* **重载按钮（右侧暗绿回转箭头）：** 当存在上次 `Clear` 标记的序列快照时可用，点击可恢复之前的序列状态并消费待清理标记。
* **Browse... 菜单：**
  * **Select files...：** 有真实本地路径时原路径直读不上传；拿不到路径时才上传到本工作流作用域目录 `ComfyUI/input/iseq/<workflowUid>/<nodeUid>/<源文件夹名>/`，不同工作流互不清除。旧 `input/iseq/n<id>` 序列仍可载入并给出迁移提示，不会自动移动或删除。
  * **Select folder...：** 与 Select files 相同，有真实路径时原路径直读、拿不到路径才上传到作用域目录（受 `include_subfolders` 影响）。
  * **Select native folder...：** 打开服务端机器上的系统原生文件夹选择器。取消时状态栏明确提示且不载入任何内容；不可用、失败或远端浏览器时，自动展开下方服务端目录浏览器并说明原因。
  * **Select server folder...：** 直接展开下方服务端目录浏览器（不执行上传）。
* **Rescan：** 立即重新扫描当前 `directory` 及筛选、排序参数，更新状态与快照。
* **Clear：** 两段式。第一次点击把序列标记为 pending（完整清单保留在工作流快照中，Reload 亮起，上传文件保留）；第二次点击彻底移除，并删除该 Loader 的整个作用域上传目录。被引用的源文件夹永不删除。Queuer Reset 永不清 Loader 序列或 pending；当 Reset 删除已证明为空的快照时，会兜底清理残留的作用域上传。
* **底部提示行（定稿文字）：**
  * `SEQUENCE: file list | IMAGE: batch tensor, must be same W & H size`
  * `Select files / folder / Drag & drop: read in place if the path is accessible, else scoped upload`
  * `Select native: use system picker | Select server: browse folders in-node`
* **警告框 / 服务端目录浏览抽屉：** 显示状态/分辨率警告框（警告框采用半透明黄色背景与 `10.5px` 红色字体）；浏览服务端目录时切换为路径输入框、`GO`、`✓`（采用当前目录）、`✕`（关闭抽屉）以及 `..` 上级与子文件夹列表。

---

## 3. 专用性、第三方节点兼容性与当前限制

### 3.1 包内专用性
* `SEQUENCE` 输出的是包内约定的结构化 JSON 序列列表，专为 **ImageSeq Queuer** 等下游节点消费、对齐与断点校验设计。
* 上传目录与快照持久化联动，便于在清空后快速重载恢复。

### 3.2 第三方节点兼容性
* `IMAGE`、`TOTAL`（`INT`）与 `DIRECTORY`（`STRING`）可与兼容的原生或第三方节点连接使用（其中 `IMAGE` 输出要求参与批次/张量处理的图像分辨率一致）。
* `SEQUENCE` 为序列化 JSON `STRING`，并非普通单路径字符串；不了解该 JSON 结构的第三方节点无法直接将其当作路径列表读取。

### 3.3 当前已知限制
* **IMAGE 输出分辨率一致性限制：** 使用 `IMAGE` 输出时需确保加载的图像具有一致的分辨率；若检测到分辨率不一致，会弹出红色警告提示，建议改用 `SEQUENCE` 或在加载前调整尺寸。
* **上传与远端访问限制：** `Select files...`、`Select folder...` 与拖放有真实路径时原路径直读，拿不到路径才写入服务端作用域 `input/iseq/...` 目录；在远端浏览器访问时无法直接读取客户端本地任意磁盘路径，且 `Select native folder...` 在远端环境下会回退到服务端目录浏览并说明原因，`Select server folder...` 则直接打开该浏览器。
* **两段式清理机制：** `Clear` 第一次只标记 pending（清单与上传文件都保留，可 Reload；此时点 Queuer 🚩 会自动载回匹配的 pending 序列再等待 Queue All）；第二次彻底移除并整作用域删除该 Loader 的上传目录，此时点 🚩 会报错找不到匹配序列、断点保留。被引用的源文件夹永不删除。
* **成员与通用：** 连入 Queuer 槽位的 Loader 是成员，清单/pending 进入快照；未连线的 Loader 是通用节点，重开后按 `directory` 控件重扫，工作流文件不保存文件清单，分享工作流不带路径。
* **目录扫描与缓存依赖：** `IS_CHANGED` 基于规范化目录、`include_subfolders`、`file_types`、`sort_order` 以及目录 `stat`（`st_mtime_ns` 与顶层条目数）生成摘要；若仅深层子目录发生变化，可能需要手动点击 `Rescan` 刷新。