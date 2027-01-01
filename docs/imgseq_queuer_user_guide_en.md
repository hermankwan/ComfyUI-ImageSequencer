# ImageSeq Queuer — User Guide

![ImageSeq Queuer node UI](../assets/imgseq_queuer_ui.png)

## What it does

The driver of the batch. Five image slots plus a prompt slot
step together; the longest sets the total, shorter slots
**wrap**. Owns **Queue all**, **Hold**, checkpoint
save/load (💾 / 🚩), and **Reset**.

## Inputs

| Input | Accepts |
|---|---|
| `sequence / image_1` … `image_5` | Loader `SEQUENCE` or `IMAGE`, or any IMAGE batch / path list (auto-detected per slot) |
| `prompts` | Loader `PROMPTS` |
| `total` | Optional cap on the frame count |

Info lines show `Slot: s1=N; i2=N | Prompts: N` and
`Index: N | Total: N (auto|max)`.

## Outputs

| Output | Meaning |
|---|---|
| `IMAGE_1` … `IMAGE_5` | This frame's image per slot |
| `PROMPT` | This frame's prompt text |
| `INDEX` | Current step (wire to Saver `index`) |
| `MAX_TOTAL` | Frame total (wire to Timer `total_counts`) |

Order note: `PROMPT` sits right after the images, and
`INDEX` / total come last — index and total count prompt
frames too.

## Parameters

| Parameter | Default | Meaning |
|---|---|---|
| `index` | 0 | Current step. Managed by Queue all |
| `delay_sec` | 0 | Cooling pause between frames |
| `uniform_max_side` | off | Size slot images proportionally to a long-side cap |
| `target_max_side` | 1024 | Long-side cap when sizing is on |
| `proportional_only` | on | On: keep aspect ratio. Off: centre-crop to a square |

## How the total is set

- Total = longest of (image slots, prompt count).
- Shorter slots wrap: 20 images × 6 prompts = 20 frames,
  prompts cycle.
- A wired `total` caps the count: `Total: 8 (max)`.
  Unwired it is automatic: `Total: 20 (auto)`.
- An unsupported input warns and disables Queue all.

## Running a batch

| Control | Effect |
|---|---|
| **Queue all** | Run frame by frame to the end |
| Interrupt | Stop. Finished frames stay saved |
| 💾 Save checkpoint | Freeze progress, lists, prompts, member parameters. Only after Interrupt or natural completion |
| 🚩 Load checkpoint | Restore; Queue all resumes at the next frame |
| **Hold** | Rerun the current frame without advancing (tuning). Saver overwrites by default in Hold |
| **Reset** | Clear checkpoint and member state. Never deletes saved images |

- Resume survives refresh, reopen, and crash.
- Connected Loader / Viewer / Timer / Saver are members;
  unconnected nodes are generic and untouched.
- Permanently cleared prompts block resume until reloaded
  or Reset — never an empty-prompt run.

## Scenarios

| Reference images | Prompts | Wiring sketch |
|---|---|---|
| none | sequence | One Loader, prompts only → pure txt2img |
| single | sequence | `image_1` fixed reference, prompts step |
| sequence | single | Images step, one instruction wraps |
| sequence | sequence | Both step; shorter wraps |
| multiple | any | Slots 1–5: character, clothing, scene… |

## Notes

- Member parameters freeze into the checkpoint; editing
  after 💾 changes live values only, 🚩 restores frozen ones.
- Sharing a workflow shares no lists and no snapshot.
  Copy / Save As forks fresh; renaming keeps the checkpoint.
