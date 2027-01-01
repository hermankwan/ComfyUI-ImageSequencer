# ImageSeq Loader — 使用指南

![ImageSeq Loader 节点界面](../assets/imgseq_loader_ui.png)

## 做什么

载入一批任务要用的材料：

- 图片文件夹（或选文件/拖放），以及
- 提示词序列（永久可用，与图片并行）。

一个 Loader 可只带图片、只带提示词、或两者都带。
参考槽不够就加 Loader。

## 输出接口

| 输出 | 意思 |
|---|---|
| `SEQUENCE` | 有序文件清单（`output_method` = `sequence`） |
| `IMAGE` | 图片 batch（`output_method` = `image`） |
| `DIRECTORY` | 图片文件夹；纯文生图时为提示词项目文件夹（末级名为 `prompts` 时为空） |
| `PROMPTS` | 提示词序列，接 Queuer `prompts` |
| `TOTAL` | 图片数；未载入图片时为提示词数 |

`SEQUENCE` / `IMAGE` 互斥，未激活的变灰。
`PROMPTS` 永久激活、与两者并行，
不进 `output_method` 单选。

## 参数

| 参数 | 默认 | 意思 |
|---|---|---|
| `output_method` | `sequence` | `sequence` = 文件清单；`image` = batch |
| `directory` | 空 | 图片文件夹。提示词 JSON 有自己的文件夹 |
| `include_subfolders` | 关 | 连子文件夹图片一起载入 |
| `file_types` | `all` | 要载入的图片格式 |
| `sort_order` | `natural` | 序列排序方式 |

- Browse 有 **Select Native folder...** 与
  **Select Server folder...**；拖放、选文件也可以。
- 根目录无图、子文件夹有图时，警告区给出
  **Include subfolders & reload**：一键开启
  `include_subfolders` 并重载。
- 无文件夹单独选的文件没有来源文件夹：
  Saver 的 `%source_folder` 为空。

## 提示词序列（文生图）

提示词与图片完全分开：自己的文件夹、编辑器、文件过滤。
可与图片一起用，也可单独纯文生图。

### 提示词放哪

- 在提示词编辑器里选提示词文件夹。
- 图片 `directory` 绝不显示提示词文件夹。
- 纯文生图时 Loader `DIRECTORY` 带提示词项目文件夹，
  末级名成 `%source_folder`
  （文件夹是共享 `prompts` 根时为空）。

### 文件格式

严格 `{name, prompt}` 条目，支持多行：

```json
{
  "version": 1,
  "prompts": [
    { "name": "scene01", "prompt": "A harbour at dawn." },
    { "name": "scene02", "prompt": "The same harbour at dusk." }
  ]
}
```

| 规则 | 说明 |
|---|---|
| 一文件多条 | 一个 `prompts.json` 装多条 |
| 多文件各一条 | 每文件一条 `{"name": …, "prompt": …}`，合并为一条序列 |
| 合并顺序 | `prompts.json` 在前，其余按 natural sort |
| 不同项目 | 各放一个子文件夹 |
| 格式错误 | 拒绝，报错指出文件与条目 |
| `name` | 决定存出图名（`%prompt_name`） |
| seed / 负面提示词 | 不进序列。seed 用你平常的节点；负面序列用第二个 Loader |

在编辑器选文件只是选当前编辑的文件。
序列仍是该文件夹顶层全部 JSON 合并。

### 编辑器

| 工具 | 作用 |
|---|---|
| 节点内表格 | 恰 5 行、编号；运行中跟随高亮当前提示词 |
| Expand 窗口 | 目录树（顶部 `...` 行回上一层），完整编辑 |
| 打开 / 新建 | 选提示词文件夹 / 新建空白提示词文件 |
| Import prompts | 粘贴，或 **Pick a file (.txt / .csv / .json)…**；通用导入，不绑定网站 |
| Add / Delete / Save | 增删条目；Save 写 JSON |
| Reload | 外部改过后重读 |
| 拆分 / 合并（expand 工具条） | 拆成每条一个 `<name>.json`，或全部并回 `prompts.json`。Save 时删原文件 |
| Clear（橡皮擦） | 两段式清除，见下。绝不删文件 |

- Expand 对话框点外不关闭。
- 未保存关闭先问 **Keep editing** / **Discard**。
- Expand 窗口与字号可调并记忆。

### 清除提示词（两段式）

| 操作 | 结果 |
|---|---|
| 第一次 Clear | 提示词暂存 pending（`Prompts: 0`）。提示词 Reload 或 Queuer 🚩 可载回，未存盘重开也可 |
| pending 时再 Clear | 永久清除。若断点冻结了这些提示词，🚩 与 Queue all 拒绝无提示词续跑，直到重新载入或 Reset 断点 |

绝不以空提示词续跑。
已载入时 Reload 是重读磁盘 JSON。

## 常用接法

| 目的 | 接线 |
|---|---|
| 图片序列 | `SEQUENCE` → Queuer `sequence / image_1` |
| 单图 / batch 参考 | `IMAGE` → 任一 Queuer `image_x` 槽 |
| 提示词 | `PROMPTS` → Queuer `prompts` |
| 来源文件夹 | `DIRECTORY` → Saver / Viewer `directory` |
| 只要计数 | `TOTAL` → Timer `total_counts` |

## 注意事项

- 连上 Queuer 即成员：清单与提示词冻结进断点随续跑。
  冻结后磁盘上提示词被改/删，续跑会警告。
- 不连是通用 Loader，任何工作流可用。
- 纯路径 JSON 数组也可作 sequence 接 Queuer。
