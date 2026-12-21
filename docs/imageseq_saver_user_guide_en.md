# ImageSeq Saver User Guide (English)

![ImageSeq Saver node UI](../assets/imgseq_saver_ui.png)

## 1. Role

**ImageSeq Saver** (node `ImageSeq Saver`, category `image/sequencer`) saves incoming images under ComfyUI's `output` directory with templated folders and filenames, then passes `IMAGE`, the last saved path (`IMAGE_PATH`), and a plain-text `REPORT` through. Connected (directly or through other nodes) to an `ImageSeq Queuer` it is a **member node**: its counters and history live in the workflow snapshot and follow checkpoint resume. Unconnected it is a **generic node**: a standard saver whose history lives only in memory.

## 2. Inputs and Parameters

* **images (`IMAGE`):** Images to save; every image in a batch is saved and recorded.
* **image_path (`STRING`):** Source path of the current frame; feeds `%filename`, `%source_folder`, and `original` format detection.
* **index (`INT`):** Current step, normally wired from Queuer `INDEX`; feeds `%index`.
* **counter (`INT`, default 1):** A starting **seed** only—the program never rewrites this parameter (nor any other parameter widget; the sole exception is the Timer zero-total jump to `1` on an unlinked direct run, see the Timer guide). An internal next value advances after each saved image, is shown as Counter in Status, persists for member nodes across checkpoint resume, and resets when you edit the seed. Set `0` to disable the counter. A wired counter input wins.
* **prefix (`STRING`, default `images/%date/%source_folder`):** Output subfolder template under `output`. Nothing is appended behind your back: `%source_folder` is an explicit last layer you may move or delete. Old workflows get `%source_folder` appended once on first open so their output path does not change; deleting it afterwards sticks. The expanded prefix can never escape `output`.
* **suffix (`STRING`, default `_generated`)** and **filename_template (`STRING`, default `%filename%suffix`)**: Filename template; it never creates subfolders. Illegal characters are replaced with `_`, never silently deleted.
* **embed_text (`STRING`, multi-line, default empty):** Your own text (copyright, disclaimer, …) written to each saved file's **Description** only—PNG iTXt, JPEG EXIF + XMP, WebP XMP—expanded per image and independent of `save_workflow`. Variables: `%copyright` (expands to the © symbol itself), `%year`, `%user` (operating-system display name of the user running ComfyUI, falling back to the account name; on a remote deployment that is the server user, expanded only when you write it), `%date`, `%time`, `%counter` / `%counter<N>`, `%filename`, `%index`, `%source_folder`. Example: `%copyright %year %user`. Empty writes nothing.
* **date_override (`STRING`, default `%date`):** Value used for `%date` / `%time` expansion.
* **format (`original` / `png` / `jpg` / `webp`):** `original` keeps the source extension (png/jpg/jpeg/webp), otherwise png. **quality** applies to JPG/WebP only.
* **save_workflow (`BOOLEAN`, default off):** PNG embeds the full workflow and prompt; JPG writes EXIF UserComment and WebP writes EXIF+XMP. Oversized metadata fails loudly instead of being silently dropped.
* **overwrite_mode (`unique` / `overwrite` / `skip`):** `unique` appends `_1`, `_2`, ... atomically; `overwrite` replaces atomically; `skip` writes nothing but still counts the frame as completed and records it as skipped. Hold re-runs overwrite by default so parameter tuning does not pile up copies.

Template variables: `%filename`, `%suffix`, `%index`, `%date`, `%time`, `%counter`, `%counter<N>` (zero-padded to N digits), `%source_folder`. On checkpoint resume `%source_folder` uses the label frozen in the checkpoint, so moving the source folder does not split outputs. A quiet live `Example:` line under the parameters shows the exact next path; hover it for the full path and variable list.

## 3. Panel Tabs

* **Image:** Name, type, location, resolution, size, and creation time of the selected record.
* **Status:** `saved` / `skipped` / `completed` are separate cumulative counters; `completed` matches the Queuer step count. **New nodes default to five fields only—Last, Saved, Skipped, Progress, Counter** (Counter shows the internal next value); right-click to choose fields, the choice is per node, and existing nodes keep their saved choice.
* **History:** Every saved or skipped image, newest first, with a **global sequence number** (`#1`…`#8`, next run `#9`…`#16`), filename, and time—nothing else. Click a filename to open the image in the system viewer; right-click a row to open its folder. Records whose file no longer exists are greyed with strikethrough but never deleted. History is capped at 300 records.
* **`REPORT` output:** Each execution outputs a plain-text summary of **all** Image / Status / History items (one History line per record), regardless of the Status display-field choices—wire it to a third-party multi-text node to display or archive it.

## 4. Behaviour Notes

* Queuer **Reset never deletes saved output images**; it only clears member state and history.
* Display-field configuration is per node and travels with the workflow. The global `saver:default` entry in `config/saver_infofields.json` is only the template copied into new Saver nodes; change it explicitly with **Save as global default** in the node menu.
* A generic (unconnected) Saver does not read or write snapshots and is not cleared by Queuer Reset.
