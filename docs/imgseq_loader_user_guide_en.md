# ImageSeq Loader — User Guide

![ImageSeq Loader node UI](../assets/imgseq_loader_ui.png)

## What it does

Loads the material for a batch:

- an image folder (or picked/dropped files), and
- a prompt sequence (always available, alongside images).

One Loader can carry images, prompts, or both.
Use more Loaders for more reference slots.

## Outputs

| Output | Meaning |
|---|---|
| `SEQUENCE` | Ordered file list (`output_method` = `sequence`) |
| `IMAGE` | Image batch tensor (`output_method` = `image`) |
| `DIRECTORY` | Image folder; in pure txt2img, the prompt project folder (empty if its leaf is `prompts`) |
| `PROMPTS` | Prompt sequence, for Queuer `prompts` |
| `TOTAL` | Image count; prompt count when no images are loaded |

`SEQUENCE` / `IMAGE` are mutually exclusive: the inactive
output greys out. `PROMPTS` is always active and parallel —
it is not part of the `output_method` choice.

## Parameters

| Parameter | Default | Meaning |
|---|---|---|
| `output_method` | `sequence` | `sequence` = file list. `image` = batch tensor |
| `directory` | empty | Image folder. Prompt JSON has its own folder |
| `include_subfolders` | off | Also load images from subfolders |
| `file_types` | `all` | Image formats to load |
| `sort_order` | `natural` | Order of images in the sequence |

- Browse offers **Select Native folder...** and
  **Select Server folder...**; drag & drop and Select files
  also work.
- Root has no images but subfolders do? The warning area
  offers **Include subfolders & reload** — one click turns
  `include_subfolders` on and reloads.
- Files picked without a folder have no source folder:
  `%source_folder` stays empty in the Saver.

## Prompt sequences (txt2img)

Prompts are fully separate from images: own folder, own
editor, own file filter. Use them with images, or alone
for pure txt2img.

### Where prompts live

- Pick the prompt folder in the prompt editor.
- The image `directory` never shows the prompt folder.
- In pure txt2img, Loader `DIRECTORY` carries the prompt
  project folder; its leaf name becomes `%source_folder`
  (empty when the folder is the shared `prompts` root).

### File format

Strict `{name, prompt}` entries, multi-line supported:

```json
{
  "version": 1,
  "prompts": [
    { "name": "scene01", "prompt": "A harbour at dawn." },
    { "name": "scene02", "prompt": "The same harbour at dusk." }
  ]
}
```

| Rule | Detail |
|---|---|
| One file, many prompts | A `prompts.json` with many entries |
| Many files, one prompt each | Also fine — each file is one `{"name": …, "prompt": …}` entry; they merge into one sequence |
| Merge order | `prompts.json` first, then other files in natural sort |
| Different projects | Put each project in its own subfolder |
| Bad format | Rejected; the error names the file and entry |
| `name` | Names the saved image (`%prompt_name`) |
| Seed / negative prompt | Not in the sequence. Use your usual seed node; for a negative sequence, use a second Loader |

Selecting a file in the editor only sets the file you edit.
The sequence is still every top-level JSON in the folder.

### Editor

| Tool | Does |
|---|---|
| In-node table | 5 rows, numbered; follows and highlights the running prompt |
| Expand window | Folder tree (top `...` row = parent folder), full editing |
| Open / New | Pick a prompt folder / create a blank prompt file |
| Import prompts | Paste text, or **Pick a file (.txt / .csv / .json)…** — any source, no site binding |
| Add / Delete / Save | Edit entries; Save writes the JSON |
| Reload | Re-read after external edits |
| Split / Join (expand toolbar) | Split into one `<name>.json` per entry, or join all files into `prompts.json`. Original file(s) deleted on Save |
| Clear (eraser) | Two-stage clear, below. Never deletes files |

- Expand dialogs do not close on outside click.
- Unsaved changes ask **Keep editing** / **Discard** first.
- Expand window and text size are adjustable and remembered.

### Clearing prompts (two stages)

| Action | Result |
|---|---|
| Clear once | Prompts park as pending (`Prompts: 0`). Prompt Reload or the Queuer 🚩 flag restores them, even after an unsaved reopen |
| Clear again while pending | Removed permanently. If a checkpoint froze those prompts, 🚩 and Queue all refuse to resume promptless until prompts are reloaded or the checkpoint is Reset |

It never resumes with an empty prompt.
Reload with prompts loaded re-reads the JSON from disk.

## Common wiring

| Goal | Wiring |
|---|---|
| Image sequence | `SEQUENCE` → Queuer `sequence / image_1` |
| Single / batch reference | `IMAGE` → any Queuer `image_x` slot |
| Prompts | `PROMPTS` → Queuer `prompts` |
| Source folder | `DIRECTORY` → Saver / Viewer `directory` |
| Count only | `TOTAL` → Timer `total_counts` |

## Notes

- Connected to a Queuer = member: list and prompts freeze
  into checkpoints and resume with the run. Prompt entries
  changed or deleted on disk after freezing warn on resume.
- Unconnected = generic loader for any workflow.
- A plain JSON array of file paths is also accepted as a
  sequence by the Queuer.
