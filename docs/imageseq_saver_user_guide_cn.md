# ImageSeq Saver 使用指南（中文版）

## 1. 节点定位

**ImageSeq Saver**（节点名 `ImageSeq Saver`，分类 `image/sequencer`）把输入图片按模板目录与文件名保存到 ComfyUI 的 `output` 目录，并透传 `IMAGE` 与最后保存路径。与 `ImageSeq Queuer` 确实连线（可经第三方节点）时它是**成员节点**：计数与历史进入工作流快照、配合断点续跑；未连线时是**通用节点**，即标准保存节点，历史只活在内存。

## 2. 输入与参数

* **images（`IMAGE`）：** 待保存图片；batch 中每张都会保存并记录。
* **image_path（`STRING`）：** 当前帧源路径，供 `%filename`、`%source_folder` 与 `original` 格式判定。
* **index（`INT`）：** 当前步数，通常接 Queuer `INDEX`；供 `%index` 与历史步号。
* **counter（`INT`，默认 1）：** 每保存一张自动递增，成员节点随快照持久化，断点续跑不重号；设 `0` 禁用。外部连线输入时以输入为准且不回写。
* **prefix（`STRING`，默认 `images/%date/%source_folder`）：** `output` 下的子目录模板，不会暗中追加任何层：`%source_folder` 是显式最后一层，可移动可删除。旧工作流首次打开时一次性自动补入 `%source_folder` 以保持输出路径不变，之后删改不再补。展开后不得写出 `output` 之外。
* **suffix（`STRING`，默认 `_generated`）** 与 **filename_template（`STRING`，默认 `%filename%suffix`）：** 文件名模板，不产生子目录；非法字符替换为 `_`，不静默删除。
* **date_override（`STRING`，默认 `%date`）：** `%date` / `%time` 的展开值。
* **format（`original` / `png` / `jpg` / `webp`）：** `original` 沿用源扩展名（png/jpg/jpeg/webp），否则 png；**quality** 只作用于 JPG/WebP。
* **save_workflow（`BOOLEAN`，默认关）：** PNG 嵌入完整 workflow 与 prompt；JPG 写 EXIF UserComment，WebP 写 EXIF+XMP。元数据超限会明确报错，不静默丢弃。
* **overwrite_mode（`unique` / `overwrite` / `skip`）：** `unique` 原子追加 `_1`、`_2`…；`overwrite` 原子覆盖；`skip` 不写文件，但该帧仍计入 completed 并以 skipped 记录。Hold 重跑默认覆盖同名，调参不堆副本。

模板变量：`%filename`、`%suffix`、`%index`、`%date`、`%time`、`%counter`、`%counter<N>`（补零到 N 位）、`%source_folder`。断点续跑时 `%source_folder` 取断点冻结的源标签，素材目录搬移不分裂输出。`filename_template` 正下方 `Example:` 一行小字实时预览下一保存路径，悬停可看完整路径与变量说明。

## 3. 面板标签页

* **Image：** 所选记录的名称、类型、位置、分辨率、大小与创建时间。
* **Status：** `saved` / `skipped` / `completed` 三个累计计数分开，`completed` 与 Queuer 步数对齐；右键弹出菜单选择显示项，偏好 per-node 保存。
* **History：** 全部已保存/已跳过记录，新到旧排列，含 step.sub、文件名、状态徽标与时间；文件已不存在的记录灰显 `missing` 但不删除。点击行在 Image 页查看详情，**Open** 打开所在文件夹。历史上限 300 条。

## 4. 行为说明

* Queuer **Reset 永不删除已输出图片**，只清成员状态与历史。
* 显示字段配置 per-node 随工作流走；`config/saver_infofields.json` 中的全局 `saver:default` 只是新节点默认模板，需在节点菜单显式 **Save as global default** 才修改。
* 通用（未连线）Saver 不读不写快照，不受 Queuer Reset 影响。
