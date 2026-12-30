# ImageSeq Saver — 使用指南

![ImageSeq Saver 节点界面](../assets/imgseq_saver_ui.png)

## 做什么

在 ComfyUI `output` 下用模板文件夹与文件名存图。
`IMAGE` 透传，每次运行输出文本 `REPORT`。

## 输入与输出

| 接口 | 意思 |
|---|---|
| `images`（入） | 要存的图；batch 内每张都存并记录 |
| `directory`（入） | 来源文件夹，通常接 Loader `DIRECTORY`。供 `%filename`、`%source_folder`、`original` 格式判定 |
| `index`（入） | 当前步，通常接 Queuer `INDEX`。供 `%index` |
| `IMAGE`（出） | 透传 |
| `REPORT`（出） | Image / Status / History 全部项目汇总 |

成员 Saver 自己解析帧文件：无论 `directory` 接不接，
命名都跟随来源图（纯文生图跟随提示词 `name`）。

## 参数

| 参数 | 默认 | 意思 |
|---|---|---|
| `directory` | 空 | 见上方输入 |
| `index` | 0 | 当前步 |
| `counter` | 1 | 只是起始种子，程序绝不改写。`0` 禁用。连线 counter 优先 |
| `prefix` | `images/%date/%source_folder` | `output` 下的子文件夹模板 |
| `suffix` | `_generated` | 文件名后缀 |
| `filename_template` | `%filename%suffix` | 文件名模板；不建子文件夹 |
| `embed_text` | 空 | 写入每张图 Description 的文字 |
| `overwrite_mode` | `unique` | `unique` 加 `_1`、`_2`…；`overwrite` 替换；`skip` 不写但该帧计完成 |
| `format` | `original` | `original` / `png` / `jpg` / `webp`。original 保留 png/jpg/jpeg/webp 来源扩展名，其余存 png |
| `quality` | 95 | 只对 JPG/WebP |
| `save_workflow` | 关 | 嵌入 prompt+workflow。永远是最后一个参数 |

- 不会偷偷追加：`prefix` 里的 `%source_folder`
  是显式一层，可移可删。展开后绝不逃出 `output`。
- 非法文件名字符换成 `_`。
- 浅色 `Example:` 一行显示下一个确切路径；
  长路径只缩目录中间。悬停看完整路径。
- Hold 重跑默认覆盖，调参不堆副本。

## 模板变量

| 变量 | 展开为 |
|---|---|
| `%filename` | 来源文件名，或提示词 `name` |
| `%suffix` | `suffix` 的值 |
| `%index` | 当前步 |
| `%counter` / `%counter<N>` | 计数，可补零到 N 位 |
| `%date` / `%time` | 今天 / 现在。`%date` 恒为今天——有没有日期层由 prefix 决定 |
| `%source_folder` | 来源文件夹末级名；单独选文件时为空（该层折叠） |
| `%copyright` / `%year` / `%user` | © 符号 / 年份 / 操作系统显示名 |
| `%prompt_name` | 提示词名（文件名模板与 embed） |
| `%prompt` | 提示词文本（仅 embed） |

作用域：`prefix` 只展开 `%date`/`%time`/`%source_folder`；`filename_template` 展开上表文件名变量，但不含 `%prompt`/`%copyright`/`%year`/`%user`；`embed_text` 全部可展开，且其中 `%filename` 是最终保存文件名。`counter` > 0 且模板无 `%counter` 时，自动追加 `_0001` 形式编号。

断点续跑时 `%source_folder` 用冻结标签，
移动来源文件夹不会拆散输出。

## 嵌入信息

- `embed_text` 只写 **Description**：PNG iTXt、
  JPEG EXIF + XMP、WebP EXIF + XMP。与 `save_workflow`
  独立。空则不写。
- 节点内只显一行（悬停看全文）；多行在 expand
  编辑器改，**Embedded information:** 下有变量插入按钮。
- Expand 编辑器：点外不关闭；未保存先问
  **Keep editing** / **Discard**。可缩放，
  Ctrl/Cmd+滚轮缩放字号；都记忆。
- `save_workflow`：PNG 嵌完整 workflow+prompt；
  JPG 写 EXIF UserComment；WebP 写 EXIF+XMP。
  元数据过大明确报错，绝不静默丢弃。

## 面板标签

| 标签 | 显示 |
|---|---|
| Image | 名称、类型、位置、分辨率、大小、创建时间 |
| Status | saved / skipped / completed 计数与下个 Counter。新节点：Last、Saved、Skipped、Progress、Counter。右键选字段，逐节点 |
| History | 每张存/跳过的图，最新在前，全局序号（`#1`…）、文件名、时间。点击开图；右键开文件夹。文件不见了变灰划线，绝不删除。上限 300 |

`REPORT` 恒列全部项目，不受 Status 字段选择影响
——接文本节点显示/存档。

## 注意事项

- 连上 Queuer 即成员：计数、历史与参数
  （`counter`、`prefix`、`suffix`、`filename_template`、
  `embed_text`、`overwrite_mode`、`format`、`quality`、
  `save_workflow`）随快照。💾 冻结、🚩 恢复冻结、
  Reset 回 widget 值。
- 不连是通用 Saver；历史只在内存，Queuer Reset 不碰。
- Reset 绝不删已存图片。
- Status 字段选择随工作流；
  `config/saver_infofields.json` 只作新节点模板
  （**Save as global default** 才显式更新）。
