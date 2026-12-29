# ImageSeq Saver 使用指南（中文版）

![ImageSeq Saver 节点界面](../assets/imgseq_saver_ui.png)

## 1. 节点定位

**ImageSeq Saver**（节点名 `ImageSeq Saver`，分类 `image/sequencer`）把输入图片按模板目录与文件名保存到 ComfyUI 的 `output` 目录，透传 `IMAGE`，并在每次执行时生成纯文本 `REPORT` 汇总（`REPORT` 由 Saver 生成，不是输入透传）。与 `ImageSeq Queuer` 确实连线（可经第三方节点）时它是**成员节点**：计数与历史进入工作流快照、配合断点续跑；未连线时是**通用节点**，即标准保存节点，历史只活在内存。

## 2. 输入与参数

* **images（`IMAGE`）：** 待保存图片；batch 中每张都会保存并记录。
* **directory（`STRING`）：** 当前帧源目录，通常接 Loader 的 `DIRECTORY` 输出，供 `%filename`、`%source_folder` 与 `original` 格式判定。成员 Saver 会自行推断当前帧文件（Queuer 槽位 + Loader 序列 + index），把 Loader 的 `DIRECTORY` 接到这里、或不接，文件名都取源图名，绝不取目录名。纯文生图时 Loader 的 `DIRECTORY` 改为提示词项目文件夹：`%source_folder` 取该文件夹末级名（文件夹为共享 `prompts` 根目录时为空），文件名仍取提示词 `name`，提示词文件夹里偶然存在的图片不会被当作源文件。单独选文件（Select files / 无文件夹拖放）没有源文件夹：`%source_folder` 为空、该 prefix 层直接消失，不会新建 `upload` 文件夹。
* **index（`INT`）：** 当前步数，通常接 Queuer `INDEX`；供 `%index`。
* **counter（`INT`，默认 1）：** 只是起始**种子**，程序不会自行改写此参数（也不改写其他参数 widget；唯一例外是 Timer 的 `total_counts` 为 `0` 且无连线时直跑跳 `1`，见 Timer 指南）。成员 Saver 你设的种子存入快照并从快照恢复，见下文。内部 next 值每保存一张推进、在 Status 的 Counter 显示，成员节点随快照持久化、断点续跑不重号；改种子即重置 next。设 `0` 禁用；外部连线输入时以输入为准。
* **prefix（`STRING`，默认 `images/%date/%source_folder`）：** `output` 下的子目录模板，不会暗中追加任何层：`%source_folder` 是显式最后一层，可移动可删除。旧工作流首次打开时一次性自动补入 `%source_folder` 以保持输出路径不变，之后删改不再补。展开后不得写出 `output` 之外。
* **suffix（`STRING`，默认 `_generated`）** 与 **filename_template（`STRING`，默认 `%filename%suffix`）：** 文件名模板，不产生子目录；非法字符替换为 `_`，不静默删除。
* **embed_text（`STRING`，多行，默认空）：** 自定义文字（版权/免责等）只写入每张生成图的 **Description**——PNG iTXt、JPEG EXIF+XMP、WebP EXIF+XMP——逐张展开，与 `save_workflow` 独立。变量：`%copyright`（展开为 © 符号本身）、`%year`、`%user`（运行 ComfyUI 的操作系统用户显示全名，取不到时回退账号名；远程部署为服务器用户，用户主动写入才展开）、`%date`、`%time`、`%counter` / `%counter<N>`、`%filename`、`%index`、`%source_folder`、`%prompt_name`、`%prompt`。例：`%copyright %year %user`。为空不写。节点内只显示一行——长文字以省略号截断且无滚动条，悬停文字显示完整内容，多行编辑在 expand 编辑器进行。expand 编辑器不会因点击外部而关闭；只有 Cancel/Done（或 Escape）才会关闭，文字未保存时先询问 **Keep editing** / **Discard unsaved changes**。其标题栏左侧为 **Embedded information:**，右侧一排变量插入图标按钮（© = `%copyright`，另有 `%year`/`%user`/`%date`/`%time`/`%counter`/`%filename`/`%source_folder`/`%index`/`%prompt_name`/`%prompt`）；悬停看 tooltip，点击即插入光标处。expand 编辑器可拖拽任意边或角缩放（右下角把手聚焦后可用方向键，Home 恢复默认大小），所选大小会被记住，下次打开沿用。在编辑框内按住 Ctrl 滚动鼠标滚轮（macOS 用 Cmd+滚轮）可缩放文字（9–24px，大小会被记住）；普通滚轮仍照常滚动，编辑框 tooltip 显示当前字号。
* **overwrite_mode（`unique` / `overwrite` / `skip`）：** `unique` 原子追加 `_1`、`_2`…；`overwrite` 原子覆盖；`skip` 不写文件，但该帧仍计入 completed 并以 skipped 记录。Hold 重跑默认覆盖同名，调参不堆副本。
* **format（`original` / `png` / `jpg` / `webp`）：** `original` 沿用源扩展名（png/jpg/jpeg/webp），否则 png；**quality** 只作用于 JPG/WebP。
* **save_workflow（`BOOLEAN`，默认关）：** PNG 嵌入完整 workflow 与 prompt；JPG 写 EXIF UserComment，WebP 写 EXIF+XMP。元数据超限会明确报错，不静默丢弃。

模板变量：`%filename`、`%suffix`、`%index`、`%date`（永远是今天；有没有日期层由 prefix 决定——`images/%date/%source_folder` 有，`videos/%source_folder` 没有）、`%time`、`%counter`、`%counter<N>`（补零到 N 位）、`%source_folder`。断点续跑时 `%source_folder` 取断点冻结的源标签，素材目录搬移不分裂输出。参数区下方 `Example:` 一行小字实时预览下一保存路径，长路径只缩略目录部分的中间、完整文件名保持可见；悬停可看完整路径与变量说明。

## 3. 面板标签页

* **Image：** 所选记录的名称、类型、位置、分辨率、大小与创建时间。
* **Status：** `saved` / `skipped` / `completed` 三个累计计数分开，`completed` 与 Queuer 步数对齐。**新建节点默认只显示五项——Last、Saved、Skipped、Progress、Counter**（Last 是 History 中最近保存的文件名，尚无保存记录时才显示 `n/a`；Counter 是下一次保存实际会用的有效下一值，例如种子为 `0` 而 widget 回到 `1` 时显示 `1`）；右键菜单可改显示项，偏好按节点保存，已有节点保持原选择。
* 当前焦点 tab（Image / Status / History）记在节点 properties 中、随保存的工作流走，成员与通用模式都有效；未存盘重开工作流也会保留（成员靠快照、通用靠浏览器存储）。
* **History：** 全部已保存/已跳过记录，新到旧排列，每行只有**全局顺序号**（`#1`…`#8`、次跑 `#9`…`#16`）、文件名与时间。点击文件名用系统查看器打开图片，右键打开所在文件夹；文件已不存在的记录灰色删除线显示但不删除。历史上限 300 条。
* **`REPORT` 输出：** 每次执行输出纯文本汇总，包含 Image / Status / History **全部项目**（History 每行一条），不跟随 Status 显示勾选；可接第三方 multi-text 节点显示或存档。

## 4. 行为说明

* Queuer **Reset 永不删除已输出图片**，只清成员状态与历史。
* 显示字段配置按节点随工作流走；`config/saver_infofields.json` 中的全局 `saver:default` 只是新节点默认模板，需在节点菜单显式 **Save as global default** 才修改。
* 通用（未连线）Saver 不读不写快照，不受 Queuer Reset 影响。
* **成员参数进快照：** 本节点为成员时，`counter`（种子）、`prefix`、`suffix`、`filename_template`、`embed_text`、`overwrite_mode`、`format`、`quality` 与 `save_workflow` 存入其快照 section，并以快照为准。修改任一参数即写入 live 快照（文本输入合并写入），因此未保存工作流重开时恢复的是你最后改的值，而不是工作流文件里存的 widget 值。保存断点（💾）时冻结一份副本；之后再改只改 live 值，载入断点（🚩）则恢复冻结值。Reset 清除快照，参数权威回到当前 widget 值。通用（未连线）节点永不读写这些快照参数，保持 ComfyUI 原生 widget 语义。断线后停止写快照并保留最后的值；手动重新连上成为成员时保留当前值（永不被已存 section 翻回去）并写入快照，重开工作流时则恢复快照值。连线输入永远优先，且永不存入快照。

无源图的生成图以当前提示词 `name` 命名；文件名模板可用 `%prompt_name`，embed text 可用 `%prompt_name` / `%prompt`。
