# ImageSeq Loader 使用指南（中文版）

![ImageSeq Loader 节点界面](../assets/imgseq_loader_ui.png)

## 1. 节点定位与核心功能
**ImageSeq Loader**（节点 `ImageSeqLoader`，分类 `image/sequencer`）是 **ComfyUI-ImageSequencer** 的序列入口与文件列表生成节点。它负责扫描目标目录或接收用户上传/拖放的图片，按指定条件过滤与排序后，输出结构化的序列元数据（JSON 字符串）、图像总数、规范化目录路径，以及在启用对应输出模式时输出图像张量（`IMAGE`）。

---

## 2. 界面、槽位与参数详解

### 2.1 输出槽位（Outputs）
* **SEQUENCE（`STRING`）：** JSON 格式的图像序列条目列表，每条记录包含 `index`、`path`、`source_dir`、`filename`、`source_type` 与 `size_bytes`（默认使用此输出，无 `IMAGE` 输出，除非另行配置）。
* **IMAGE（`IMAGE`）：** 当 `output_method` 设为输出图像模式时输出的图像张量序列/批次；使用该输出时需保证图像分辨率一致（若检测到分辨率不一致，会显示红色警告提示，建议改用 `SEQUENCE` 或在加载前统一尺寸）。
* **TOTAL（`INT`）：** 当前序列匹配到的图像总数量。将其直连 ImageSeq Timer 的 `total_images`，Timer 会跟随此数量计数（见 Timer 指南）。
* **DIRECTORY（`STRING`）：** 规范化后的当前目标目录路径（使用正斜杠 `/` 分隔）。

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
* **成员参数进快照：** 本节点为成员时，`directory`、`include_subfolders`、`file_types`、`sort_order` 与 `output_method` 存入其快照 section，并以快照为准。修改任一参数即写入 live 快照（文本输入合并写入），因此未保存工作流重开时恢复的是你最后改的值，而不是工作流文件里存的 widget 值。保存断点（💾）时冻结一份副本；之后再改只改 live 值，载入断点（🚩）则恢复冻结值。Reset 清除快照，参数权威回到当前 widget 值。通用（未连线）节点永不读写这些快照参数，保持 ComfyUI 原生 widget 语义。断线后停止写快照并保留最后的值；重新连上成为成员时再以快照为准。连线输入永远优先，且永不存入快照。
* **断点序列恢复：** 载入断点（🚩）会恢复冻结参数；若 live 序列已被清空（例如误关子目录序列的 `include_subfolders`），还会以冻结的断点清单重建序列并重新校验文件夹，使 Loader 重新显示序列，而不是 Queuer 显示断点就绪、Loader 却报告无序列。
* **目录扫描与缓存依赖：** `IS_CHANGED` 基于规范化目录、`include_subfolders`、`file_types`、`sort_order` 以及目录 `stat`（`st_mtime_ns` 与顶层条目数）生成摘要；若仅深层子目录发生变化，可能需要手动点击 `Rescan` 刷新。