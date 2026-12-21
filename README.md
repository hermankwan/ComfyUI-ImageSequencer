# 🎞️ ComfyUI ImageSequencer

![Version](https://img.shields.io/badge/version-1.0.3-blue)
![License](https://img.shields.io/badge/license-MIT-green)
![ComfyUI](https://img.shields.io/badge/ComfyUI-custom%20node-orange)
![Platform](https://img.shields.io/badge/platform-web%20%2F%20canvas-lightgrey)

A modular batch image sequence toolkit for ComfyUI. **ComfyUI ImageSequencer** brings together five dedicated nodes—**Loader**, **Queuer**, **Viewer**, **Timer**, and **Saver**—so you can scan, step through, inspect, time, and save image sequences smoothly within a single workflow.

> ⭐ **Headline Feature — Checkpoint Resume:** Long batches (50–100+ images) survive refresh, reopen, and even a crash. Interrupt a run, save a checkpoint, and later resume exactly at the next unfinished frame instead of starting over.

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

### ⭐ Checkpoint resume

State is written continuously to `snapshots/ss_<workflowUid>_<queuerUid>_<nameCode>.json`, so refresh, reopen, and even a crash recover the last completed frame. Interrupt a run (or let it finish), press 💾 to freeze a checkpoint, then 🚩 loads it back—repeatably—until Reset. Reopening with a checkpoint shows its frame and **Queue all** resumes directly; reopening without one keeps the interrupted frame on display and **Queue all** starts from the head. `index = N` means frame N is done; resume continues at `N + 1`. Saving is refused while running, in Hold, or after manual stepping. If the source folder moved, a tiered match asks and resumes keeping the original output folder label; a changed list warns; a different count is refused. While a saved workflow is being restored after refresh or reopen, the Queuer shows `Restoring...` and **Queue all** stays disabled until restoration settles; an idle, not-yet-run sequence shows `[0/N]` at 0%. Loader **Clear** is two-stage: first click marks the sequence *pending* (full list in the snapshot, Reload available, uploaded files kept), second click removes it and deletes that Loader's scoped upload folder; referenced source folders are never deleted. Queuer Reset never clears a loaded or pending Loader sequence and never deletes Saver output images; when Reset deletes a proven-empty snapshot it also cleans member Loaders' residual scoped uploads.

### Scheduling

Queuer aligns up to three sequence/image slots: total is the longest slot automatically, shorter slots **wrap** around, and a wired `max_total` acts only as an optional maximum (shown as `(max)`; unconnected shows `(auto)`). The slot summary reads e.g. `Slot: i1/s1=54; i2/s2=0; i3/s3=0 | Total: 54 (max)`. **Hold** is a single switch locking the current frame so you can press ComfyUI Queue repeatedly to tune parameters on one image without advancing progress. `delay_sec` is a cooling pause between `Queue all` frames only. Execution is tracked by claimed prompt ids, so manual prompts and other workflows never advance or interrupt a run, and Stop only removes this run's own pending prompts.

### Files, material roots, and cache

Loader reads real local paths **in place** whenever the browser exposes them; uploads are the fallback and land in `input/iseq/<workflowUid>/<nodeUid>/<source folder>/`, never shared between workflows. Server browsing is limited to configurable **material roots** (ComfyUI directory by default; folders you pick in the native dialog or server drawer are authorized automatically and restore directly on reopen; only never-authorized paths, such as a shared workflow's folders, prompt for Add root). Viewer caches only images with no readable source file, as bounded display copies under `.iseq_cache/v2/<workflowUid>/<viewerUid>/` with owner-checked deletion and quota eviction that protects flagged and checkpoint frames; evicted frames show placeholders, not broken images. Registered source paths (`config/source_registry.json`, used to gate image serving) are timestamped and cleaned up periodically: entries whose path no longer exists or has long been unused are dropped, and snapshot restore re-registers what it needs, so checkpoint resume is unaffected.

## ✨ Key Features

* 📂 **ImageSeq Loader**: Scan, browse, native-pick, select, or drag-and-drop folders/files with natural sorting, subfolder recursion, and file-type filtering. `output_method` `sequence` (default) or `image`; wiring the wrong output blocks the run with a clear error instead of a black placeholder. While images load the status shows `Images loading...`, then `N images loaded`; folder picking keeps the status area quiet. The on-node introduction reads:
- **SEQUENCE / IMAGE:** File list only; no images are actually loaded / Batch tensor; requires matching image dimensions.
- **Select files / folder / Drag & drop:** Direct access when available; otherwise, scoped upload to ComfyUI/input.
- **Select Native / Server folder:** Opens the system folder picker / Browses server folders within the node.
* 🎛️ **ImageSeq Queuer**: Three-slot driver with wrap, automatic total with optional maximum, progress scrubbing, `‹ Prev` / `Next ›`, `Queue all` / `Stop`, single-switch **Hold**, checkpoint save/load (`💾` / `🚩`), Rescan calibration, and optional max-side sizing.
* 🖼️ **ImageSeq Viewer**: A/B comparison (`Wipe` left A / right B, `Toggle` starts on A), batch frames expanded into the filmstrip (including a generic Viewer at the very end of a chain), review flags (`Keep` / `Rework` / `Reject`, pure record-keeping), `Follow` / `Locked`, scoped cache with three-tier manual clearing. The info line shows the **original** image dimensions; file size is shown only when a real source file exists, never the size of the smaller display copy.
* ⏱️ **ImageSeq Timer**: 7-segment LED `ETA` / `COMPUTE` / `TOTAL`. COMPUTE counts only real prompt execution, TOTAL is wall clock including queueing, ETA shows `--:--:--` before the first frame and counts down inside frames. `total_images` defaults to `0` with the counter at `[0/0]`: whenever it is `0` and unwired — the default, set back to `0` by hand, or restored from an old saved workflow — a direct run jumps the value itself to `1` and keeps it as a manual `1` (counter `[1/1]`), wiring it to any third-party total output (for example a SequentialImageLoader-style count, a reroute, or a math node) counts per prompt as `[x/N]` against the wired value without rewriting the parameter—idle `[0/N]` when the value can be inferred from the upstream node, otherwise `[0/0]` until the first executed return corrects it to `[1/N]`; set `N > 0` by hand for multi-prompt batches; wiring `total_images` **directly** to a Loader `TOTAL` follows that Loader's count (`[0/N]` idle, and for an `image` batch the counter shows full `[N/N]` in running colour while it runs, since a batch has no per-image progress). An optional ANY `passthrough` input / `PASSTHROUGH` output lets you slot the Timer into any chain. Member Timers cannot be hand-reset; in generic mode counting is decoupled from the clocks—a running double-click resets all three clocks while the count keeps advancing (stopped double-click clears clocks and count).
* 💾 **ImageSeq Saver**: Explicit `%source_folder` prefix layer (old workflows get it appended once); `counter` is a starting seed the program never rewrites (the internal next value is shown in Status; 0 disables); separate `saved` / `skipped` / `completed` counters; `Image` / `Status` / `History` tabs (new nodes default Status to Last / Saved / Skipped / Progress / Counter); History rows are just a global sequence number, filename, and time—click a filename to open the image, right-click to open its folder; live next-path preview; full workflow embedding (PNG; EXIF/XMP for JPG/WebP); optional `embed_text` written to each file's Description with variables such as `%copyright` (©), `%year`, and `%user` (OS display name); a plain-text `REPORT` output summarising all Image / Status / History items for downstream text nodes; and atomic `unique` / `overwrite` / `skip` handling.

## 🚀 Quick Start

`[Loader] → [Queuer] → [Your Processing Nodes] → [Viewer] → [Saver]`, with `Timer` wired from Queuer `MAX_TOTAL` and Queuer `INDEX` wired to Saver `index`. (Viewer needs no step wiring; its frame position is tracked internally.)

1. **Load** a folder or files in Loader (in-place reading preferred; add a material root when asked).
2. **Drive** with Queuer `Queue all`; interrupt, save a checkpoint, reload it, and resume where you left off.
3. **Inspect** frames and A/B comparisons in Viewer; flag keepers.
4. **Save** with Saver templates; check the History tab for every record.

## 📋 Nodes & Detailed Guides

### 1. ImageSeq Loader
Sequence scanning and file-list generation; outputs `SEQUENCE`, `TOTAL`, `DIRECTORY`, and optional `IMAGE`.
* 📖 [English User Guide](docs/imageseq_loader_user_guide_en.md) | [Chinese User Guide](docs/imageseq_loader_user_guide_cn.md)

### 2. ImageSeq Queuer
Three-slot scheduler and per-frame reader; checkpoint and Hold control centre.
* 📖 [English User Guide](docs/imageseq_queuer_user_guide_en.md) | [Chinese User Guide](docs/imageseq_queuer_user_guide_cn.md)

### 3. ImageSeq Viewer
Preview stage and filmstrip with A/B comparison, flags, and scoped display cache.
* 📖 [English User Guide](docs/imageseq_viewer_user_guide_en.md) | [Chinese User Guide](docs/imageseq_viewer_user_guide_cn.md)

### 4. ImageSeq Timer
LED batch timer with true-execution COMPUTE, wall-clock TOTAL, counting-down ETA, and an ANY passthrough.
* 📖 [English User Guide](docs/imageseq_timer_user_guide_en.md) | [Chinese User Guide](docs/imageseq_timer_user_guide_cn.md)

### 5. ImageSeq Saver
Templated batch saving with counters, history, Description embedding, a text `REPORT` output, and workflow embedding.
* 📖 [English User Guide](docs/imageseq_saver_user_guide_en.md) | [Chinese User Guide](docs/imageseq_saver_user_guide_cn.md)

Release history: [CHANGELOG.md](CHANGELOG.md).

## 🔌 Compatibility & Workflow Notes

* Ports use standard ComfyUI types (`IMAGE`, `STRING`, `INT`) except `SEQUENCE`, which is a JSON schema string consumed by Queuer.
* Sharing a workflow file shares no file lists and no snapshot; the receiver re-loads the sequence. Copying a workflow file or **Save As** forks a fresh identity without inheriting the checkpoint, so clearing or resetting the copy never touches the original workflow's snapshot or uploads; renaming keeps identity and checkpoint.
* Old workflows, snapshots, and caches migrate read-only where identity matches exactly; legacy `input/iseq/n<id>` upload sequences load with a warning and are never moved or deleted automatically.
* **Security note:** `/iseq/list` and `/iseq/browse` only serve configured material roots and can be disabled entirely; `/iseq/image` and `/iseq/thumb` only serve registered sources and owned cache scopes. Still, treat any ComfyUI instance exposed beyond localhost (`--listen`, reverse proxy) as trusted-network only.

## ⚙️ Customizing Saver Display Fields

Display-field configuration is **per Saver node** and travels with the workflow (right-click the node to choose Status fields; new Saver nodes default to Last / Saved / Skipped / Progress / Counter only, existing nodes keep their saved choice). `config/saver_infofields.json` only holds the `saver:default` template copied into new Saver nodes; update it explicitly via **Save as global default** in the node menu.

## 📄 License

Released under the [MIT License](LICENSE).
