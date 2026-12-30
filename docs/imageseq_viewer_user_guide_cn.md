# ImageSeq Viewer — 使用指南

![ImageSeq Viewer 节点界面](../assets/imgseq_viewer_ui.png)

## 做什么

边生成边审帧：filmstrip、大图预览、A/B 对比、
Keep / Rework / Reject 标记。`IMAGE` 透传。

## 输入与输出

| 接口 | 意思 |
|---|---|
| `image_a`（入） | 主图（模型输出） |
| `image_b`（入，可选） | 对比图（如原图） |
| `directory`（入，可选） | 来源文件夹，通常接 Loader `DIRECTORY` |
| `IMAGE`（出） | `image_a` 透传 |

标准 `IMAGE` 与 `STRING` 接口：接任何上游节点都行，
有没有 Queuer 都行，放在链尾也行。
整批跑完仍展开进 filmstrip。

## 审帧

| 操作 | 结果 |
|---|---|
| 点 filmstrip 缩略图 | 大图显示该帧 |
| 标记按钮 | 标 **Keep** / **Rework** / **Reject**；缩略图显示徽标 |
| 重跑同一帧 | 原地替换；标记跟随该帧 |
| 右键 | 清除本 Viewer，或清除全部 Viewer 缓存 |

标记是会话内审阅记号，本身不写 sidecar 文件。

## A/B 对比

- `image_a` 与 `image_b` 都接上才能 A/B。
- 模式：**Off** / **Wipe**（拖分隔线）/ **Toggle**
  （A/B 翻转）。A、B 同等。
- 断开任一输入即禁用 A/B。

## 注意事项

- 连上 Queuer 即成员：帧与 A/B 模式随断点续跑；
  Queuer Reset 只清成员 Viewer。
- 成员 A/B 模式以快照为准：💾 冻结、🚩 恢复、Reset 清除。
- 通用 Viewer 起始 A/B Off；分隔比例从本地存储恢复
  （默认 0.5）。
- Viewer 不需要接步数线；帧位置内部跟踪。
