# 🎞️ ComfyUI ImageSequencer

![Version](https://img.shields.io/badge/version-1.1.2-blue)
![License](https://img.shields.io/badge/license-MIT-green)
![ComfyUI](https://img.shields.io/badge/ComfyUI-custom%20node-orange)
![Platform](https://img.shields.io/badge/platform-web%20%2F%20canvas-lightgrey)

**An all-purpose batch image generation toolkit for ComfyUI — text-to-image and image-to-image in one workflow.** **ComfyUI ImageSequencer** brings together five dedicated nodes—**Loader**, **Queuer**, **Viewer**, **Timer**, and **Saver**—so image sequences, single/batch reference images, and prompt sequences are orchestrated together: scan, step through, inspect, time, and save smoothly within a single workflow.

> ⭐ **Headline Feature — Checkpoint Resume:** Long batches (50–100+ images) survive refresh, reopen, and even a crash. Interrupt a run, save a checkpoint, and later resume exactly at the next unfinished frame instead of starting over.

![ImageSequencer txt2img batch workflow](assets/imgseq_single_instance_pure_prompts.png)

## All-purpose batch generation: txt2img + img2img

One Queuer orchestrates every combination, all with the same checkpoint resume, Hold, Viewer review, Timer, and Saver naming/history:

| # | Reference images | Prompts | Typical use |
|---|---|---|---|
| 1 | none | single / sequence | pure txt2img, model/style testing |
| 2 | single | single | one-off edit, parameter tuning with Hold |
| 3 | single | sequence | one character/product × many scenes or outfits |
| 4 | sequence | single | batch edit/restyle a whole folder with one instruction |
| 5 | sequence | sequence | paired or wrapping image × prompt batches |
| 6 | multiple singles | single | multi-reference edit (character + clothing + scene) |
| 7 | multiple singles | sequence | fixed reference set × many instructions |
| 8 | multiple sequences | single | aligned multi-reference sequences, one instruction |
| 9 | multiple sequences | sequence | full orchestration: every slot wraps to the longest |

![ImageSequencer multi-reference image-edit workflow with a prompt sequence](assets/imgseq_multi_instance_image_edit_prompts.png)

The longest slot (image slots and the prompt count together) sets the total; shorter slots **wrap**. Prompt JSON lives in its own editor-chosen folder, fully decoupled from the image directory (every top-level prompt JSON in the folder merges into one sequence — a multi-entry `prompts.json`, single-prompt files, or any mix; strict `{name, prompt}` format, multi-line supported). The built-in prompt editor (in-node table plus expand window with directory tree, whose top folder `...` row goes up to the parent folder) can open a folder, create a new blank prompt file, import external prompts from any source (the **Import prompts** dialog: paste, or **Pick a file (.txt / .csv / .json)…**), add/delete/save entries, reload after external edits, split a multi-entry file into one named JSON per entry or join every file back into `prompts.json` (blue split/join toggle buttons in the **expand editor toolbar only**, between Import and Add entry, join at split's right; tooltips **Split into <name>.json files on Save (original file is deleted), by default all entries stay in one file.** and **Join all files as entries into the prompts.json on Save (original files are deleted).**; split is enabled only while the current prompt file is a consolidated multi-entry file, join only while the folder holds at least two valid prompt files (after joining, the join toggle turns itself off and disables, with no warning); then Save — the original file(s) are deleted, and a failure changes nothing), and clear the loaded prompts two-stage without deleting files (first Clear parks them as pending at `Prompts: 0` — the prompt Reload icon or the Queuer 🚩 flag restores them, even after an unsaved reopen; Clear again while pending removes them permanently — and if a checkpoint was saved with those prompts, 🚩 and **Queue all** then refuse to resume promptless until the prompts are reloaded or the checkpoint is Reset); during a run it follows and highlights the current prompt (the in-node table auto-scrolls so the highlighted entry sits on the fifth visible row). Both expand editors (prompt and Saver `embed_text`) can be resized by dragging any edge or corner, and the chosen size is remembered; Ctrl+mouse wheel inside the prompt expand editor or the `embed_text` expand editor zooms the text (9–24px, remembered separately; the in-node prompt editor keeps its fixed size), while a plain wheel still scrolls. A ready-to-try example ships in `prompts/prompts.json` (six named prompts) — choose that folder with the prompt editor open-folder icon, or copy and edit it. See the Loader and Queuer guides.

> **Prompt folder = one merged sequence:** Every prompt JSON file directly inside the selected prompt folder is merged into the single `PROMPTS` sequence — `prompts.json` first, then the other JSON files in natural filename order, with entry order inside each file preserved. Selecting or opening one JSON file only makes it the editor's current file for editing; it does **not** narrow the sequence or `Prompts: N` to that file. Keep unrelated projects in separate folders or subfolders (for example `Documents/prompts/project-a/` and `Documents/prompts/project-b/`) and select the project folder you want to run. JSON files inside subfolders are not included until that subfolder itself is selected; conversely, if several project JSON files sit directly in `Documents/prompts/`, selecting `Documents/prompts/` merges all of them. In pure txt2img (no reference images loaded, prompts loaded) the Loader `DIRECTORY` output carries that prompt project folder instead of an image folder — wire it to the Viewer/Saver `directory` input and its leaf name becomes `%source_folder` (for example `project-a`); when the prompt folder itself is named `prompts` (the shared root), `DIRECTORY` is empty and `%source_folder` stays empty. With reference images loaded, `DIRECTORY` remains the image folder.

## 📌 Where to Find It

Right-click on the ComfyUI canvas → **`image/sequencer`**, or search for **`ImageSeq`**.

---

## 📦 Installation

> **Dependencies:** `aiohttp` and `Pillow` (declared in `pyproject.toml`; both normally ship with ComfyUI). `torch` and `numpy` come with ComfyUI itself. No `requirements.txt` step is needed.
>
> **Compatibility:** Developed and tested on ComfyUI 0.46–0.50, in both the legacy canvas and Nodes 2.0 (Vue) renderers; node panels stretch with the node height in both.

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

State is written continuously to `snapshots/ss_<workflowUid>_<queuerUid>_<nameCode>.json`, so refresh, reopen, and even a crash recover the last completed frame. Interrupt a run (or let it finish), press 💾 to freeze a checkpoint, then 🚩 loads it back—repeatably—until Reset. Reopening with a checkpoint shows its frame and **Queue all** resumes directly; reopening without one keeps the interrupted frame on display and **Queue all** starts from the head. `index = N` means frame N is done; resume continues at `N + 1`. Saving is refused while running, in Hold, or after manual stepping. If the source folder moved, a tiered match asks and resumes keeping the original output folder label; a changed list warns; a different count is refused. The same applies to prompts: a checkpoint saved with prompts cannot resume after the prompts are cleared permanently (`Prompts cleared permanently; checkpoint cannot resume. Reset or reload the matching prompts.`), while pending prompts restore via 🚩 or an armed **Queue all**. While a saved workflow is being restored after refresh or reopen, the Queuer shows `Restoring...` and **Queue all** stays disabled until restoration settles; an idle, not-yet-run sequence shows `[0/N]` at 0%. Loader **Clear** is two-stage: first click marks the sequence *pending* (full list in the snapshot, Reload available, uploaded files kept), second click removes it and deletes that Loader's scoped upload folder; referenced source folders are never deleted. Queuer Reset never clears a loaded or pending Loader sequence and never deletes Saver output images; when Reset deletes a proven-empty snapshot it also cleans member Loaders' residual scoped uploads.

### Scheduling

Queuer aligns up to five mixed `sequence / image_1..5` slots, each accepting a Loader `SEQUENCE` list or any `IMAGE` single/batch output, detected automatically: total is the longest slot automatically, shorter slots **wrap** around, and a wired `total` acts only as an optional maximum (shown as `(max)`; unconnected shows `(auto)`; a wired `0` means no cap). `MAX_TOTAL` reports that effective, capped total. Connecting an unsupported type to any slot warns and disables **Queue all**. The info area reads e.g. `Slot: s1= 54; i2= 1; s3= 0; s4= 0; s5= 0 | Prompts: 6` over `Index: 3 | Total: 54 (max)`. **Hold** is a single switch locking the current frame so you can press ComfyUI Queue repeatedly to tune parameters on one image without advancing progress. `delay_sec` is a cooling pause between `Queue all` frames only. Execution is tracked by claimed prompt ids, so manual prompts and other workflows never advance or interrupt a run, and Stop only removes this run's own pending prompts.

### Member parameters in the snapshot

Member node parameters (Loader, Queuer, Viewer A/B mode, and Saver parameters including `format`) are stored in the snapshot and frozen with the checkpoint: reopening an unsaved workflow restores the values you last set, loading a checkpoint restores the frozen values, and Reset returns authority to the widget values. Generic (unconnected) nodes keep native ComfyUI behaviour, and linked inputs always win and are never stored. Loading a checkpoint also rebuilds a member Loader's sequence from the frozen manifest when its live sequence was emptied (for example by accidentally turning `include_subfolders` off), so Loader and Queuer stay consistent. Confirming a moved or changed sequence at checkpoint load is likewise remembered in the snapshot (checkpoint identity plus manifest signature), so refreshing or reopening does not ask again for the same sequence; any further change asks again.

### Files, material roots, and cache

Loader reads real local paths **in place** whenever the browser exposes them; uploads are the fallback and land in `input/iseq/<workflowUid>/<nodeUid>/ (folder selections keep their source folder below it)`, never shared between workflows. Server browsing is limited to configurable **material roots** (ComfyUI directory by default; folders you pick in the native dialog or server drawer are authorized automatically and restore directly on reopen; only never-authorized paths, such as a shared workflow's folders, prompt for Add root). Viewer caches only images with no readable source file, as bounded display copies under `.iseq_cache/v2/<workflowUid>/<viewerUid>/` with owner-checked deletion (a lost/corrupt owner manifest in a folder holding only cache files heals automatically; unknown files are never deleted) and quota eviction that protects flagged and checkpoint frames; evicted frames show placeholders, not broken images. Registered source paths (`config/source_registry.json`, used to gate image serving) are timestamped and cleaned up periodically: entries whose path no longer exists or has long been unused are dropped, and snapshot restore re-registers what it needs, so checkpoint resume is unaffected. Closing a never-saved workflow tab (after the host unsaved-changes prompt) deletes its snapshot, Viewer cache, and scoped uploads instead of leaving an orphan behind; refreshing or crash-restoring keeps them, and snapshots of ever-saved workflows are always retained. The host offers no public close hook, so this relies on polling the host workflow list; when that list is unavailable, a startup sweep is the fallback, removing never-saved snapshots whose workflow is no longer open (snapshots from before the ever-saved marker get a 30-day grace period).

## ✨ Key Features

* 📂 **ImageSeq Loader**: Scan, browse, native-pick, select, or drag-and-drop folders/files with natural sorting, subfolder recursion, and file-type filtering. `output_method` `sequence` (default) or `image`; the inactive `IMAGE`/`SEQUENCE` output is greyed and refuses new links, and a still-connected inactive output blocks the run with a clear error instead of a black placeholder. If the folder root has no images but subfolders do and `include_subfolders` is off, the Loader warns `No images in the folder root. N image(s) found in subfolders.` and offers an **Include subfolders & reload** button that turns the parameter on and reloads the same folder. While images load the status shows `Images loading...`, then `N images loaded`; folder picking keeps the status area quiet. The on-node introduction reads:
- **SEQUENCE / IMAGE:** File list only; no images are actually loaded / Batch tensor; requires matching image dimensions.
- **Select files / folder / Drag & drop:** Direct access when available; otherwise, scoped upload to ComfyUI/input.
- **Select Native / Server folder:** Opens the system folder picker / Browses server folders within the node.
* 🎛️ **ImageSeq Queuer**: Five mixed `sequence / image` slots with wrap, automatic total with optional maximum (`total` input; `MAX_TOTAL` is the effective capped total), an unsupported slot type warns and disables `Queue all`, progress scrubbing, `‹ Prev` / `Next ›`, `Queue all` / `Stop`, single-switch **Hold**, checkpoint save/load (`💾` / `🚩`), Rescan calibration, and optional max-side sizing.
* 🖼️ **ImageSeq Viewer**: A/B comparison (`Wipe` left A / right B, `Toggle` starts on A), batch frames expanded into the filmstrip (including a generic Viewer at the very end of a chain), review flags (`Keep` / `Rework` / `Reject`, pure record-keeping), `Follow` / `Locked`, scoped cache with three-tier manual clearing. The info line shows the **original** image dimensions; file size is shown only when a real source file exists, never the size of the smaller display copy.
* ⏱️ **ImageSeq Timer**: 7-segment LED `ETA` / `COMPUTE` / `TOTAL`. COMPUTE counts only real prompt execution, TOTAL is wall clock including queueing, ETA shows `--:--:--` before the first frame and counts down inside frames. `total_counts` defaults to `0` with the counter at `[0/0]`: whenever it is `0` and unwired — the default, set back to `0` by hand, or restored from an old saved workflow — a direct run jumps the value itself to `1` and keeps it as a manual `1` (counter `[1/1]`), wiring it to any third-party total output (for example a SequentialImageLoader-style count, a reroute, or a math node) counts per prompt as `[x/N]` against the wired value without rewriting the parameter—idle `[0/N]` when the value can be inferred from the upstream node, otherwise `[0/0]` until the first executed return corrects it to `[1/N]`; set `N > 0` by hand for multi-prompt batches; wiring `total_counts` **directly** to a Loader `TOTAL` follows that Loader's count (`[0/N]` idle, and for an `image` batch the counter shows full `[N/N]` in running colour while it runs, since a batch has no per-image progress). An optional ANY `passthrough` input / `PASSTHROUGH` output lets you slot the Timer into any chain. Member Timers cannot be hand-reset; in generic mode counting is decoupled from the clocks—a running double-click resets all three clocks while the count keeps advancing (stopped double-click clears clocks and count).
* 💾 **ImageSeq Saver**: Explicit `%source_folder` prefix layer (old workflows get it appended once); `counter` is a starting seed the program never rewrites (the internal next value is shown in Status; 0 disables); separate `saved` / `skipped` / `completed` counters; `Image` / `Status` / `History` tabs (new nodes default Status to Last / Saved / Skipped / Progress / Counter; the focused tab travels with the saved workflow and also survives reopening an unsaved workflow, via the member snapshot or generic browser storage); History rows are just a global sequence number, filename, and time—click a filename to open the image, right-click to open its folder; live next-path preview; full workflow embedding (PNG; EXIF+XMP for JPG/WebP); optional `embed_text` (one ellipsized line in the node, full text on hover, multi-line in its expand editor) written to each file's Description with variables such as `%copyright` (©), `%year`, and `%user` (OS display name); a plain-text `REPORT` output summarising all Image / Status / History items for downstream text nodes; parameters after `filename_template` run `embed_text`, `overwrite_mode`, `format`, `quality`, with `save_workflow` always last; `%date` is always today and the prefix decides whether a date layer exists (`images/%date/%source_folder` keeps one, `videos/%source_folder` has none); and atomic `unique` / `overwrite` / `skip` handling.

## 🚀 Quick Start

`[Loader] → [Queuer] → [Your Processing Nodes] → [Viewer] → [Saver]`, with `Timer` wired from Queuer `MAX_TOTAL` and Queuer `INDEX` wired to Saver `index`. (Viewer needs no step wiring; its frame position is tracked internally.)

1. **Load** a folder or files in Loader (in-place reading preferred; add a material root when asked).
2. **Drive** with Queuer `Queue all`; interrupt, save a checkpoint, reload it, and resume where you left off.
3. **Inspect** frames and A/B comparisons in Viewer; flag keepers.
4. **Save** with Saver templates; check the History tab for every record.

## 🧪 Example workflows (no model download needed)

Two ready-to-open workflows ship in `example_workflows/`. Both use **only ComfyUI native nodes** besides ImageSequencer itself — no third-party model or node pack — so the full mechanism (prompt/image sequences, wrap, Queue all, Hold, checkpoint resume, Viewer flags and A/B, Timer ETA, Saver naming/history/embed) can be tried immediately:

* **`imgseq_single_instance_example.json` — pure txt2img.** One Loader carries only a prompt sequence (choose the bundled `prompts` folder); native **Empty Image** + **Image Composite Masked** + **Blur Image** paint a simple sample scene (sky, meadow, sun) and native **Draw Text Overlay** adds each dispatched Queuer `PROMPT` as a small strip along the bottom, with **Invert Image** as the Viewer B side (the native placeholder chain is tucked into a subgraph). Saver names files from the prompt `name` and embeds `%prompt_name` / `%prompt`. To make it real txt2img, replace the native sample-scene nodes with your model chain and wire `PROMPT` into your CLIP text encode node.
* **`imgseq_multi_instance_example.json` — img2img, mixed slots.** Loader A carries an image sequence plus the prompt sequence, Loader B a single/batch reference image; the Queuer wraps the shorter slots to the longest total. Native **Blur Image** + **Draw Text Overlay** stand in for the edit model (Viewer 1 A/B: processed vs original), native **Upscale Image By** drives the reference branch (Viewer 2) — all inside a **Processing Subgraph** — and two Savers keep independent History/counters. To make it real img2img, replace Blur + Text Overlay with your edit-model chain (`IMAGE_1` source, `IMAGE_2` reference, `PROMPT` instruction).

Each workflow opens with a **Start here** note covering setup, a checkpoint-resume test (Stop → 💾 → refresh/reopen → 🚩 → Queue all), Hold, and how to swap in a real model. Sharing these files shares no file lists and no snapshot; choose your own image/prompt folders after opening.

## 📋 Nodes & Detailed Guides

### 1. ImageSeq Loader
Sequence scanning and file-list generation; outputs, in order, `SEQUENCE`, `IMAGE`, `DIRECTORY`, `PROMPTS`, and `TOTAL` (`PROMPTS` always active when the prompt folder holds prompt JSON) (the inactive `SEQUENCE`/`IMAGE` output is greyed by `output_method`).
* 📖 [English User Guide](docs/imageseq_loader_user_guide_en.md) | [Chinese User Guide](docs/imageseq_loader_user_guide_cn.md)

### 2. ImageSeq Queuer
Five-slot mixed sequence/image scheduler and per-frame reader; checkpoint and Hold control centre.
* 📖 [English User Guide](docs/imageseq_queuer_user_guide_en.md) | [Chinese User Guide](docs/imageseq_queuer_user_guide_cn.md)

### 3. ImageSeq Viewer
Preview stage and filmstrip with A/B comparison, flags, and scoped display cache. Its source input is `directory` (normally wired from Loader `DIRECTORY`); there is no `IMAGE_PATH` pass-through output.
* 📖 [English User Guide](docs/imageseq_viewer_user_guide_en.md) | [Chinese User Guide](docs/imageseq_viewer_user_guide_cn.md)

### 4. ImageSeq Timer
LED batch timer with true-execution COMPUTE, wall-clock TOTAL, counting-down ETA, and an ANY passthrough.
* 📖 [English User Guide](docs/imageseq_timer_user_guide_en.md) | [Chinese User Guide](docs/imageseq_timer_user_guide_cn.md)

### 5. ImageSeq Saver
Templated batch saving with counters, history, Description embedding, a generated text `REPORT` output, and workflow embedding. Its source input is `directory` (normally wired from Loader `DIRECTORY`); there is no `IMAGE_PATH` pass-through output.
* 📖 [English User Guide](docs/imageseq_saver_user_guide_en.md) | [Chinese User Guide](docs/imageseq_saver_user_guide_cn.md)

Release history: [CHANGELOG.md](CHANGELOG.md).

## 🔌 Compatibility & Workflow Notes

* Ports use standard ComfyUI types (`IMAGE`, `STRING`, `INT`) except `SEQUENCE`, which is a JSON schema string consumed by Queuer.
* Sharing a workflow file shares no file lists and no snapshot; the receiver re-loads the sequence. Copying a workflow file or **Save As** forks a fresh identity without inheriting the checkpoint, so clearing or resetting the copy never touches the original workflow's snapshot or uploads; renaming keeps identity and checkpoint.
* Old workflows, snapshots, and caches migrate read-only where identity matches exactly; legacy `input/iseq/n<id>` upload sequences load with a warning and are never moved or deleted automatically. In 1.0.5 the Queuer `IMAGE_PATH_1..3` outputs and the Viewer/Saver `IMAGE_PATH` pass-through outputs are removed, and the Viewer/Saver `image_path` inputs are renamed `directory` (member nodes resolve the current frame file themselves, so naming and source-size display are unchanged); old workflows migrate on open, keeping the `directory` link and dropping removed-output links.
* In 1.1.1 the Timer `total_images` input is renamed `total_counts` (the count covers prompt-only frames too), the Saver `date_override` parameter is removed (`%date` is always today), and Saver parameters after `filename_template` run `embed_text`, `overwrite_mode`, `format`, `quality`, `save_workflow` last; old workflows migrate on open by name — links and saved values are preserved, a frozen `date_override` in an old checkpoint is ignored.
* **Upgrading:** if you have a saved checkpoint, keep your existing nodes and resume from it as usual — checkpoints carry over. If you have no saved checkpoint, it is strongly recommended to delete old ImageSequencer nodes and add fresh ones instead of relying on old-workflow migration.
* **Security note:** `/iseq/list` and `/iseq/browse` only serve configured material roots and can be disabled entirely; `/iseq/image` and `/iseq/thumb` only serve registered sources and owned cache scopes. Still, treat any ComfyUI instance exposed beyond localhost (`--listen`, reverse proxy) as trusted-network only.

## ⚙️ Customizing Saver Display Fields

Display-field configuration is **per Saver node** and travels with the workflow (right-click the node to choose Status fields; new Saver nodes default to Last / Saved / Skipped / Progress / Counter only, existing nodes keep their saved choice). `config/saver_infofields.json` only holds the `saver:default` template copied into new Saver nodes; update it explicitly via **Save as global default** in the node menu.

## 📄 License

Released under the [MIT License](LICENSE).
