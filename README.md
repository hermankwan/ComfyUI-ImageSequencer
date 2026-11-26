# 🎞️ ComfyUI ImageSequencer

![Version](https://img.shields.io/badge/version-0.2.5%20beta-blue)
![License](https://img.shields.io/badge/license-MIT-green)
![ComfyUI](https://img.shields.io/badge/ComfyUI-custom%20node-orange)
![Platform](https://img.shields.io/badge/platform-web%20%2F%20canvas-lightgrey)
![Status](https://img.shields.io/badge/status-beta-yellow)

A clean, modular batch image sequence toolkit for ComfyUI. ComfyUI ImageSequencer brings together five dedicated nodes—**Loader**, **Queuer**, **Viewer**, **Timer**, and **Saver**—so you can scan, step through, inspect, time, and save image sequences smoothly within a single workflow.

---

## 📌 Where to Find It

Right-click on the ComfyUI canvas → **`image/sequencer`**, or search for **`ImageSeq`**.

---

## ✨ Key Features

* 📂 **ImageSeq Loader**: Scan folders, browse directories, or drag-and-drop images into isolated upload batches, with natural sorting, subfolder recursion, and file-type filtering.
* 🎛️ **ImageSeq Queuer**: Three-slot equal-priority sequence driver (`1`–`3`) featuring interactive progress scrubbing, step controls (`Prev` / `Next`), `Queue all` / `Stop`, `Hold last` / `Hold next`, checkpoint save/restore, and optional max-side sizing.
* 🖼️ **ImageSeq Viewer**: Built-in preview stage with `image_a` / `image_b` A/B comparison (`Wipe` & `Toggle`), bottom filmstrip with review flags (`Keep` / `Rework` / `Reject`), and `Follow` / `Locked` view modes.
* ⏱️ **ImageSeq Timer**: Crisp 7-segment LED readout with `ETA`, `COMPUTE`, and `TOTAL` modes, selectable LED colors, and live progress indicators.
* 💾 **ImageSeq Saver**: Flexible batch saving with path prefixes, suffixes, filename templates, date overrides, format/quality controls, workflow embedding, conflict modes (`unique` / `overwrite` / `skip`), live parameter-to-panel preview, and customizable display fields.

---

## 🚀 Quick Start

A typical pipeline connects directly from input to output:

`[Loader] → [Queuer] → [Your Processing Nodes] → [Saver] → [Viewer]`  
*(Place **`Timer`** alongside your queue or processing chain whenever you want live timing feedback.)*

1. **Load your sequence (`ImageSeq Loader`)**: Pick a folder or drag files/folders onto the node. Adjust `include_subfolders`, `file_types`, or `sort_order`, and use `Rescan` or `Clear` whenever needed.
2. **Drive steps (`ImageSeq Queuer`)**: Wire `FILE_LIST` and/or `IMAGE` outputs into slots `1`–`3`. Step manually with `Prev` / `Next`, scrub the progress bar, hold a frame with `Hold last` / `Hold next`, save a checkpoint when pausing long runs, or run the batch with `Queue all` / `Stop`.
3. **Inspect results (`ImageSeq Viewer`)**: Connect `image_a`, `image_b`, and `image_path` to review sequence frames, flag candidates on the filmstrip, or compare before-and-after results in A/B mode.
4. **Save cleanly (`ImageSeq Saver`)**: Connect `images` and `image_path`, set your naming template, format, quality, and overwrite policy, and check the `Image` and `Status` tabs as images are saved.

---

## 📋 Nodes at a Glance

### ImageSeq Loader
* **Controls**: `directory`, `include_subfolders`, `file_types`, `sort_order`, plus `Rescan`, `Clear`, file/folder picking, and drag-and-drop upload.
* **Outputs**: `DIRECTORY`, `TOTAL`, `FILE_LIST`.

### ImageSeq Queuer
* **Inputs & Controls**: Three slot pairs (`file_list_1` / `image_1` through `file_list_3` / `image_3`), `index`, `delay_sec`, `uniform_max_side`, `target_max_side`, `proportional_only`, plus transport, hold, checkpoint, `Rescan`, and `Reset` actions.
* **Outputs**: `IMAGE_1`–`3`, `IMAGE_PATH_1`–`3`, `INDEX`, `MAX_TOTAL`.

### ImageSeq Viewer
* **Inputs**: `image_a`, `image_b`, `image_path`.
* **Outputs**: `IMAGE` (pass-through).

### ImageSeq Timer
* **Inputs & Controls**: `total_images` fallback count, paired with live queue/execution progress tracking and LED display modes/colors.

### ImageSeq Saver
* **Inputs & Controls**: `images`, `image_path`, `index`, `counter`, `prefix`, `suffix`, `filename_template`, `date_override`, `format`, `quality`, `save_workflow`, `overwrite_mode`, plus `Image` / `Status` tabs and right-click **Refresh Info Fields Config**.
* **Outputs**: `IMAGE` (pass-through).

---

## ⚙️ Customizing Saver Display Fields

`ImageSeq Saver` automatically creates and maintains `config/saver_infofields.json` per node when needed without overwriting your manual edits afterward.

* Toggle visible fields using `true` / `false` (or `//` comments) in `config/saver_infofields.json`, with `quality` and `save_workflow` enabled by default alongside core file and batch status fields.
* Changing parameter controls updates previewable values in the node panel right away, and right-clicking the node → **Refresh Info Fields Config** reloads updated field visibility settings immediately without re-running the workflow.
* For fuller node-by-node details, see [docs/nodes_guide_en.md](docs/nodes_guide_en.md) and [docs/nodes_guide_cn.md](docs/nodes_guide_cn.md).

---

## 📋 Changelog

### 0.2.5 beta
* **Saver Live Sync & Field Config**: Added real-time panel updates when adjusting saver parameters, expanded available image/status display fields (with `quality` and `save_workflow` enabled by default), and added right-click **Refresh Info Fields Config** for instant config reloading.
* **Unified Node Panels & Sizing**: Refined shared upper/lower panel layout and sizing behavior across nodes for cleaner visual consistency.
* **Queuer & Loader Polish**: Streamlined multi-slot queuing controls, progress scrubbing, and folder/file selection interactions.

### 0.2.2 beta
* Integrated `Loader`, `Queuer`, `Saver`, and `Viewer` into an end-to-end sequence workflow.
* Added LED `Timer` display modes (`ETA`, `COMPUTE`, `TOTAL`) and subfolder-aware saving with filename templates.

### 0.1.0 beta
* Initial sequence loading, natural sorting, previewing, and core backend/frontend scaffolding.

---

## 📄 License

Released under the [MIT License](LICENSE).