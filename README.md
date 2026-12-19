# 🎞️ ComfyUI ImageSequencer

![Version](https://img.shields.io/badge/version-1.0.2-blue)
![License](https://img.shields.io/badge/license-MIT-green)
![ComfyUI](https://img.shields.io/badge/ComfyUI-custom%20node-orange)
![Platform](https://img.shields.io/badge/platform-web%20%2F%20canvas-lightgrey)

A modular batch image sequence toolkit for ComfyUI. **ComfyUI ImageSequencer** brings together five dedicated nodes—**Loader**, **Queuer**, **Viewer**, **Timer**, and **Saver**—so you can scan, step through, inspect, time, and save image sequences smoothly within a single workflow, with checkpoint resume for long batches (50–100+ images).

## ⭐ Headline Feature: Checkpoint Resume for Long Batches

Running 50–100+ images and something interrupts the batch — a crash, a refresh, closing the tab, or pressing Interrupt to retune parameters? **You never start over.** ImageSequencer continuously persists member state to a workflow snapshot, so **F5 refresh, reopening the workflow, and switching between workflow tabs all recover the last completed frame**. Press 💾 after an Interrupt (or natural completion) to freeze a checkpoint, then 🚩 loads it back — **repeatably, until Reset** — and **Queue all resumes at `index + 1`**, never re-running the checkpoint frame. Reopening a workflow with a saved checkpoint resumes directly, no extra click. If the member Loader was cleared once, 🚩 automatically reloads its matching *pending* sequence before resuming; if the source folder moved or the list changed, tiered sequence matching verifies the list first (identical resumes, moved folder asks and keeps the original output label, changed list warns, different count is refused) so a checkpoint can never silently resume against the wrong images.

## 📌 Where to Find It

Right-click on the ComfyUI canvas → **`image/sequencer`**, or search for **`ImageSeq`**.

---

## 📦 Installation

> **Dependencies:** `aiohttp` and `Pillow` (declared in `pyproject.toml`; both normally ship with ComfyUI). `torch` and `numpy` come with ComfyUI itself. No `requirements.txt` step is needed.
>
> **Compatibility:** Developed and tested on ComfyUI 0.46–0.49, in both the legacy canvas and Nodes 2.0 (Vue) renderers; node panels stretch with the node height in both.

### Method 1: Via ComfyUI-Manager (Recommended)
1. Open ComfyUI and click on **Manager** in the menu.
2. Select **Custom Nodes Manager**.
3. Search for `ComfyUI-ImageSequencer`.
4. Click **Install** and restart your ComfyUI.

### Method 2: Manual Installation (Git Clone)
1. Navigate to your ComfyUI `custom_nodes` directory:
   ```bash
   cd ComfyUI/custom_nodes
   ```
2. Clone this repository:
   ```bash
   git clone https://github.com/hermankwan/ComfyUI-ImageSequencer
   ```
3. Restart your ComfyUI instance.

---

## 🧠 Architecture & How It Works

### Member vs generic nodes

One workflow holds at most one **Queuer**, the control centre. The other four nodes work in two modes, decided purely by wiring:

* **Member node** — actually wired to the Queuer (Loader into a slot; Viewer/Saver reachable from Queuer outputs, possibly through third-party nodes; Timer wired from `MAX_TOTAL`). Members are managed by the Queuer: their state lives in the workflow snapshot, follows checkpoint save/load, and is cleared by Queuer Reset.
* **Generic node** — not wired to the Queuer (or no Queuer in the workflow). It behaves as a standard ComfyUI node: no snapshot state, no checkpoint participation, untouched by Reset. A Viewer on a third-party output, a standalone Timer, and a plain Saver all work this way.

Multiple Loaders, Viewers, Timers, and Savers can coexist; each member keeps independent state. Workflows are fully isolated from each other—saved or unsaved, copied or renamed—so switching tabs mid-batch never cross-contaminates state, caches, or uploads.

### Checkpoint resume

State is written continuously to `snapshots/ss_<workflowUid>_<queuerUid>_<nameCode>.json`, so refresh, reopen, and even a crash recover the last completed frame. Interrupt a run (or let it finish), press 💾 to freeze a checkpoint, then 🚩 loads it back—repeatably—until Reset. Reopening with a saved checkpoint shows its frame and **Queue all** resumes directly at `index + 1` (no 🚩 click needed); reopening after an interrupt with no saved checkpoint keeps the interrupted frame on display, but **Queue all** starts from the head. `index = N` means frame N is done; resume continues at `N + 1`. Saving is refused while running, in Hold, or after manual stepping. If the source folder moved, a tiered match asks and resumes keeping the original output folder label; a changed list warns; a different count is refused. Loader **Clear** is two-stage: first click marks the sequence *pending* (full list in the snapshot, Reload available, uploaded files kept), second click removes it and deletes that Loader's scoped upload folder; referenced source folders are never deleted. Queuer Reset never clears a loaded or pending Loader sequence and never deletes Saver output images; when Reset deletes a proven-empty snapshot it also cleans member Loaders' residual scoped uploads.

### Scheduling

Queuer aligns up to three sequence/image slots: total is the longest slot automatically, shorter slots **wrap** around, and a wired `max_total` acts only as an optional maximum (shown as `(max)`; unconnected shows `(auto)`). **Hold** is a single switch locking the current frame so you can press ComfyUI Queue repeatedly to tune parameters on one image without advancing progress. `delay_sec` is a cooling pause between `Queue all` frames only. Execution is tracked by claimed prompt ids, so manual prompts and other workflows never advance or interrupt a run, and Stop only removes this run's own pending prompts.

### Files, material roots, and cache

Loader reads real local paths **in place** whenever the browser exposes them; uploads are the fallback and land in `input/iseq/<workflowUid>/<nodeUid>/<source folder>/`, never shared between workflows. Server browsing is limited to configurable **material roots** (ComfyUI directory by default; add your asset folders explicitly when prompted—loading a workflow never grants a root). Viewer caches only images with no readable source file, as bounded display copies under `.iseq_cache/v2/<workflowUid>/<viewerUid>/` with owner-checked deletion and quota eviction that protects flagged and checkpoint frames; evicted frames show placeholders, not broken images.

## ✨ Key Features

* ⭐ **Checkpoint resume (Queuer + snapshot):** Interrupt, refresh (F5), reopen, or switch workflows mid-batch and resume at `index + 1` from a repeatable single checkpoint (💾 save / 🚩 load, until Reset), with pending-sequence auto-reload and tiered sequence-match verification — built for 50–100+ image batches.

* 📂 **ImageSeq Loader**: Scan, browse, native-pick, select, or drag-and-drop folders/files with natural sorting, subfolder recursion, and file-type filtering. `output_method` `sequence` (default) or `image`; wiring the wrong output blocks the run with a clear error instead of a black placeholder.
* 🎛️ **ImageSeq Queuer**: Three-slot driver with wrap, automatic total with optional maximum, progress scrubbing, `‹ Prev` / `Next ›`, `Queue all` / `Stop`, single-switch **Hold**, checkpoint save/load (`💾` / `🚩`), Rescan calibration, and optional max-side sizing.
* 🖼️ **ImageSeq Viewer**: A/B comparison (`Wipe` left A / right B, `Toggle` starts on A), batch frames expanded into the filmstrip, review flags (`Keep` / `Rework` / `Reject`, pure record-keeping), `Follow` / `Locked`, scoped cache with three-tier manual clearing.
* ⏱️ **ImageSeq Timer**: 7-segment LED `ETA` / `COMPUTE` / `TOTAL`. COMPUTE counts only real prompt execution, TOTAL is wall clock including queueing, ETA shows `--:--:--` before the first frame and counts down inside frames. Member Timers cannot be hand-reset; generic Timers time only their own prompt (`[1/1]`).
* 💾 **ImageSeq Saver**: Explicit `%source_folder` prefix layer (old workflows get it appended once), auto-incrementing `counter` (0 disables), separate `saved` / `skipped` / `completed` counters, `Image` / `Status` / `History` tabs, live next-path preview, full workflow embedding (PNG; EXIF/XMP for JPG/WebP), and atomic `unique` / `overwrite` / `skip` handling.

## 🚀 Quick Start

`[Loader] → [Queuer] → [Your Processing Nodes] → [Viewer] → [Saver]`, with `Timer` wired from Queuer `MAX_TOTAL` and Queuer `INDEX` wired to Saver `index`. Viewer has no `step` input: its frame step is assigned internally (Queuer run state for members, an internal counter for generic use), and `image_path` passes through to the next node.

1. **Load** a folder or files in Loader (in-place reading preferred; add a material root when asked).
2. **Drive** with Queuer `Queue all`; interrupt, save a checkpoint, reload it, and resume where you left off.
3. **Inspect** frames and A/B comparisons in Viewer; flag keepers.
4. **Save** with Saver templates; check the History tab for every record.

## 📋 Nodes & Detailed Guides

### 1. ImageSeq Loader
Sequence scanning and file-list generation; outputs `SEQUENCE`, `TOTAL`, `DIRECTORY`, and optional `IMAGE`.
* 📖 [English User Guide](docs/imageseq_loader_user_guide_en.md) | [中文使用指南](docs/imageseq_loader_user_guide_cn.md)

### 2. ImageSeq Queuer
Three-slot scheduler and per-frame reader; checkpoint and Hold control centre.
* 📖 [English User Guide](docs/imageseq_queuer_user_guide_en.md) | [中文使用指南](docs/imageseq_queuer_user_guide_cn.md)

### 3. ImageSeq Viewer
Preview stage and filmstrip with A/B comparison, flags, and scoped display cache.
* 📖 [English User Guide](docs/imageseq_viewer_user_guide_en.md) | [中文使用指南](docs/imageseq_viewer_user_guide_cn.md)

### 4. ImageSeq Timer
LED batch timer with true-execution COMPUTE, wall-clock TOTAL, and counting-down ETA.
* 📖 [English User Guide](docs/imageseq_timer_user_guide_en.md) | [中文使用指南](docs/imageseq_timer_user_guide_cn.md)

### 5. ImageSeq Saver
Templated batch saving with counters, history, and workflow embedding.
* 📖 [English User Guide](docs/imageseq_saver_user_guide_en.md) | [中文使用指南](docs/imageseq_saver_user_guide_cn.md)

Release history: [CHANGELOG.md](CHANGELOG.md).

## 🔌 Compatibility & Workflow Notes

* Ports use standard ComfyUI types (`IMAGE`, `STRING`, `INT`) except `SEQUENCE`, which is a JSON schema string consumed by Queuer.
* Sharing a workflow file shares no file lists and no snapshot; the receiver re-loads the sequence. Copying a workflow file or Save As starts a fresh identity without inheriting the checkpoint; renaming keeps identity and checkpoint.
* Old workflows, snapshots, and caches migrate read-only where identity matches exactly; legacy `input/iseq/n<id>` upload sequences load with a warning and are never moved or deleted automatically.
* **Security note:** `/iseq/list` and `/iseq/browse` only serve configured material roots and can be disabled entirely; `/iseq/image` and `/iseq/thumb` only serve registered sources and owned cache scopes. Still, treat any ComfyUI instance exposed beyond localhost (`--listen`, reverse proxy) as trusted-network only.

## ⚙️ Customizing Saver Display Fields

Display-field configuration is **per Saver node** and travels with the workflow (right-click the node to choose Status fields). `config/saver_infofields.json` only holds the `saver:default` template copied into new Saver nodes; update it explicitly via **Save as global default** in the node menu.

## 📄 License

Released under the [MIT License](LICENSE).
