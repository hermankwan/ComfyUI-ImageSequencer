# ImageSeq Saver User Guide (English)

## 1. Role

**ImageSeq Saver** (node `ImageSeq Saver`, category `image/sequencer`) saves incoming images under ComfyUI's `output` directory with templated folders and filenames, then passes `IMAGE` and the last saved path through. Connected (directly or through other nodes) to an `ImageSeq Queuer` it is a **member node**: its counters and history live in the workflow snapshot and follow checkpoint resume. Unconnected it is a **generic node**: a standard saver whose history lives only in memory.

## 2. Inputs and Parameters

* **images (`IMAGE`):** Images to save; every image in a batch is saved and recorded.
* **image_path (`STRING`):** Source path of the current frame; feeds `%filename`, `%source_folder`, and `original` format detection.
* **index (`INT`):** Current step, normally wired from Queuer `INDEX`; feeds `%index` and history step numbers.
* **counter (`INT`, default 1):** Auto-increments after each saved image and persists for member nodes, so checkpoint resume never reuses a number. Set `0` to disable the counter. A wired counter input wins and is not written back.
* **prefix (`STRING`, default `images/%date/%source_folder`):** Output subfolder template under `output`. Nothing is appended behind your back: `%source_folder` is an explicit last layer you may move or delete. Old workflows get `%source_folder` appended once on first open so their output path does not change; deleting it afterwards sticks. The expanded prefix can never escape `output`.
* **suffix (`STRING`, default `_generated`)** and **filename_template (`STRING`, default `%filename%suffix`)**: Filename template; it never creates subfolders. Illegal characters are replaced with `_`, never silently deleted.
* **date_override (`STRING`, default `%date`):** Value used for `%date` / `%time` expansion.
* **format (`original` / `png` / `jpg` / `webp`):** `original` keeps the source extension (png/jpg/jpeg/webp), otherwise png. **quality** applies to JPG/WebP only.
* **save_workflow (`BOOLEAN`, default off):** PNG embeds the full workflow and prompt; JPG writes EXIF UserComment and WebP writes EXIF+XMP. Oversized metadata fails loudly instead of being silently dropped.
* **overwrite_mode (`unique` / `overwrite` / `skip`):** `unique` appends `_1`, `_2`, ... atomically; `overwrite` replaces atomically; `skip` writes nothing but still counts the frame as completed and records it as skipped. Hold re-runs overwrite by default so parameter tuning does not pile up copies.

Template variables: `%filename`, `%suffix`, `%index`, `%date`, `%time`, `%counter`, `%counter<N>` (zero-padded to N digits), `%source_folder`. On checkpoint resume `%source_folder` uses the label frozen in the checkpoint, so moving the source folder does not split outputs. A quiet live `Example:` line directly under `filename_template` shows the exact next path; hover it for the full path and variable list.

## 3. Panel Tabs

* **Image:** Name, type, location, resolution, size, and creation time of the selected record.
* **Status:** `saved` / `skipped` / `completed` are separate cumulative counters; `completed` matches the Queuer step count. Right-click to choose which fields are shown; the choice is per node.
* **History:** Every saved or skipped image, newest first, with step.sub, filename, status badge, and time. Records whose file no longer exists are greyed as `missing` but never deleted. Click a row to inspect it in the Image tab; **Open** opens the containing folder. History is capped at 300 records.

## 4. Behaviour Notes

* Queuer **Reset never deletes saved output images**; it only clears member state and history.
* Display-field configuration is per node and travels with the workflow. The global `saver:default` entry in `config/saver_infofields.json` is only the template copied into new Saver nodes; change it explicitly with **Save as global default** in the node menu.
* A generic (unconnected) Saver does not read or write snapshots and is not cleared by Queuer Reset.
