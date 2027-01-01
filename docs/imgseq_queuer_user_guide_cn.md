# ImageSeq Queuer — 使用指南

![ImageSeq Queuer 节点界面](../assets/imgseq_queuer_ui.png)

## 做什么

整批的驱动。五个图片槽加一个提示词槽一起步进；
最长的定总数，短的 **wrap** 循环。
**Queue all**、**Hold**、断点保存/载入（💾 / 🚩）、
**Reset** 都在这里。

## 输入接口

| 输入 | 接什么 |
|---|---|
| `sequence / image_1` … `image_5` | Loader `SEQUENCE` 或 `IMAGE`，或任意 IMAGE batch / 路径清单（逐槽自动判定） |
| `prompts` | Loader `PROMPTS` |
| `total` | 可选，帧数上限 |

信息栏实时显示各槽，如 `Slot: s1=N; i2=N | Prompts: N`，
另有 `Prompts: N`、`Index: N`、`Total: N (auto|max)`。

## 输出接口

| 输出 | 意思 |
|---|---|
| `IMAGE_1` … `IMAGE_5` | 本帧各槽图片 |
| `PROMPT` | 本帧提示词文本 |
| `INDEX` | 当前步（接 Saver `index`） |
| `MAX_TOTAL` | 总帧数（接 Timer `total_counts`） |

顺序说明：`PROMPT` 紧接图片之后，`INDEX` 与总数在最后
——index 与 total 都包括提示词帧。

## 参数

| 参数 | 默认 | 意思 |
|---|---|---|
| `index` | 0 | 当前步。由 Queue all 管理 |
| `delay_sec` | 0 | 帧与帧之间的冷却暂停 |
| `uniform_max_side` | 关 | 按长边上限等比缩放各槽图片 |
| `target_max_side` | 1024 | 缩放开启时的长边上限 |
| `proportional_only` | 开 | 开：保持宽高比。关：居中裁成正方形 |

## 总数怎么定

- 总数 = max(各图片槽, 提示词数)。
- 短槽 wrap：20 图 × 6 提示词 = 20 帧，提示词循环。
- 连线 `total` 封顶：`Total: 8 (max)`。
  未连线自动：`Total: 20 (auto)`。
- 不支持的输入会警告并禁用 Queue all。

## 跑一批

| 控件 | 作用 |
|---|---|
| **Queue all** | 逐帧跑到结束 |
| 中断 | 停止。已完成的帧保留 |
| 💾 存断点 | 冻结进度、清单、提示词、成员参数。只在中断或自然完成后可存 |
| 🚩 载断点 | 恢复后 Queue all 从下一帧续跑 |
| **Hold** | 重跑当前帧不推进（调参）。Hold 下 Saver 默认覆盖 |
| **Reset** | 清断点与成员状态。绝不删已存图片 |

- 续跑经得起刷新、重开、崩溃。
- 连上的 Loader / Viewer / Timer / Saver 是成员；
  不连的是通用节点，不受影响。
- 提示词被永久清除后，续跑阻断直到重新载入或 Reset，
  绝不空提示词运行。

## 场景

| 参考图 | 提示词 | 接法示意 |
|---|---|---|
| 无 | 序列 | 一个 Loader 只带提示词 → 纯文生图 |
| 单张 | 序列 | `image_1` 固定参考，提示词步进 |
| 序列 | 单条 | 图片步进，一条指令 wrap |
| 序列 | 序列 | 两边步进，短的 wrap |
| 多张 | 任意 | 槽 1–5：人物、服装、场景… |

## 注意事项

- 成员参数冻结进断点；💾 后改动只改 live 值，
  🚩 恢复冻结值。
- 分享工作流不带清单、不带快照。
  复制 / 另存为新身份；改名保留断点。
