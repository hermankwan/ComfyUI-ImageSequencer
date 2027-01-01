# ImageSeq Saver — User Guide

![ImageSeq Saver node UI](../assets/imgseq_saver_ui.png)

## What it does

Saves images under ComfyUI's `output` folder with templated
folder and filename. Passes `IMAGE` through and outputs a
plain-text `REPORT` each run.

## Inputs and outputs

| Port | Meaning |
|---|---|
| `images` (in) | Images to save; every image in a batch is saved and recorded |
| `directory` (in) | Source folder, normally Loader `DIRECTORY`. Feeds `%filename`, `%source_folder`, `original` format |
| `index` (in) | Current step, normally Queuer `INDEX`. Feeds `%index` |
| `IMAGE` (out) | Passthrough |
| `REPORT` (out) | Summary of all Image / Status / History items |

A member Saver resolves the frame file itself, so naming
follows the source image (or prompt `name` in pure txt2img)
whether `directory` is wired or not.

## Parameters

| Parameter | Default | Meaning |
|---|---|---|
| `directory` | empty | See input above |
| `index` | 0 | Current step |
| `counter` | 1 | Starting seed only; never rewritten by the program. `0` disables. A wired counter wins |
| `prefix` | `images/%date/%source_folder` | Output subfolder template under `output` |
| `suffix` | `_generated` | Filename suffix |
| `filename_template` | `%filename%suffix` | Filename template; never creates subfolders |
| `embed_text` | empty | Your text written to each file's Description |
| `overwrite_mode` | `unique` | `unique` adds `_1`, `_2`…; `overwrite` replaces; `skip` writes nothing but counts the frame done |
| `format` | `original` | `original` / `png` / `jpg` / `webp`. Original keeps png/jpg/jpeg/webp source extension; other sources save as png |
| `quality` | 95 | JPG/WebP only |
| `save_workflow` | off | Embed prompt+workflow. Always the last parameter |

- Nothing is appended behind your back: `%source_folder`
  in `prefix` is an explicit layer you may move or delete.
  The expanded prefix can never escape `output`.
- Illegal filename characters become `_`.
- A quiet `Example:` line shows the exact next path;
  long paths shorten only mid-directory. Hover for full path.
- Hold reruns overwrite by default, so tuning does not
  pile up copies.

## Template variables

| Variable | Expands to |
|---|---|
| `%filename` | Source filename, or prompt `name` |
| `%suffix` | The `suffix` value |
| `%index` | Current step |
| `%counter` / `%counter<N>` | Counter, optionally zero-padded to N digits |
| `%date` / `%time` | Today / now. `%date` is always today — the prefix decides if a date layer exists |
| `%source_folder` | Source folder leaf; empty for individually picked files (layer collapses) |
| `%copyright` / `%year` / `%user` | © symbol / year / OS display name |
| `%prompt_name` | Prompt name (filename template and embed text) |
| `%prompt` | Prompt text (embed text only) |

Scope: `prefix` expands only `%date`/`%time`/`%source_folder`; `filename_template` expands the filename variables above except `%prompt`/`%copyright`/`%year`/`%user`; `embed_text` expands all of them, and `%filename` there is the final saved filename. If `counter` > 0 and the template has no `%counter`, `_0001`-style numbering is appended automatically.

On checkpoint resume, `%source_folder` uses the frozen
label, so moving the source folder does not split outputs.

## Embedded info

- `embed_text` writes **Description** only: PNG iTXt,
  JPEG EXIF + XMP, WebP EXIF + XMP. Independent of
  `save_workflow`. Empty writes nothing.
- In the node it shows one line (hover for full text);
  multi-line editing is in the expand editor, with variable
  insert buttons under **Embedded information:**.
- Expand editor: outside click never closes it; unsaved
  changes ask **Keep editing** / **Discard**. Resizable,
  Ctrl/Cmd+wheel zooms text; both remembered.
- `save_workflow`: PNG embeds full workflow+prompt;
  JPG writes EXIF UserComment; WebP writes EXIF+XMP.
  Oversized metadata fails loudly, never silently dropped.

## Panel tabs

| Tab | Shows |
|---|---|
| Image | Name, type, location, resolution, size, creation time |
| Status | Saved / skipped / completed counters, next Counter. New nodes: Last, Saved, Skipped, Progress, Counter. Right-click to choose fields, per node |
| History | Every saved/skipped image, newest first, global sequence number (`#1`…), filename, time. Click opens the image; right-click opens its folder. Missing files grey out, never deleted. Capped at 300 |

`REPORT` always lists all items, regardless of Status
field choices — wire it to a text node to display/archive.

## Notes

- Connected to a Queuer = member: counters, history, and
  parameters (`counter`, `prefix`, `suffix`,
  `filename_template`, `embed_text`, `overwrite_mode`,
  `format`, `quality`, `save_workflow`) follow the snapshot.
  💾 freezes, 🚩 restores frozen, Reset returns to widgets.
- Unconnected = generic saver; history in memory only,
  Queuer Reset does not touch it.
- Reset never deletes saved images.
- Status field choice travels with the workflow;
  `config/saver_infofields.json` only templates new nodes
  (**Save as global default** updates it explicitly).
