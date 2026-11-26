# ComfyUI-ImageSequencer Node UI and Usage Guide

This document describes the UI layout, controls/inputs/outputs, runtime and configuration behavior, and common usage patterns for the five core nodes in **ComfyUI-ImageSequencer**.

## 0. Global Configuration and Persistence Notes

Before using each node, review how local configuration files are created and cleaned up (this extension automatically loads its frontend via `imgseq_init.js` with no manual import required):

* **Created locally on demand**: `loader_sequences.json`, `queuer_checkpoints.json`, and `saver_infofields.json` are generated on demand during local execution, so cloning the node package does not include these runtime state/config files.
* **Deleting a node does not automatically remove its entry**: Deleting a node on the canvas (or reloading/switching workflows and disposing the node) does **not** automatically remove that node's record from the configuration files above.
  * `ImageSeqLoader`: Cleans up sequence records for that node only when `Clear` is clicked.
  * `ImageSeqQueuer`: Updates or clears entries when a sequence finishes, when `Reset` is clicked to clear a checkpoint, or when a new checkpoint is saved.
  * `ImageSeqSaver`: Reads `config/saver_infofields.json` using a "generate/fill defaults on first encounter, read-only afterwards without overwriting" strategy, supports controlling displayed items via `//` comments or `true`/`false` flags, and never overwrites manual user edits at runtime.

## 1. `ImageSeqLoader`

Scans local directories, browses server directories, or uploads image files to produce an image sequence list for downstream nodes.

### UI and Controls

* **Parameter widgets**:
  * `directory`: Target directory path (supports manual input, local folder picker, server directory browser, or drag-and-drop file/folder upload).
  * `include_subfolders`: Whether to recursively scan subdirectories.
  * `file_types`: Filter image types (such as `all` or specific formats).
  * `sort_order`: Sequence sorting rule (such as natural sort `natural`).
* **Actions and status area**:
  * Folder picker / server browser / file upload and drag-and-drop dropzone.
  * `Rescan`: Re-scans the current directory and refreshes the sequence snapshot.
  * `Clear`: Clears uploaded files and persisted sequence data recorded for the current node, resetting the directory to empty.
  * Status bar: Displays current loading status (such as unselected, uploading, browsing, loaded count, or error messages).

### Inputs and Outputs

* **Outputs**: Image sequence list / sequence snapshot metadata (for connecting to `ImageSeqQueuer`, `ImageSeqViewer`, etc.).

### Usage Tips

* Toggling `include_subfolders` or changing `file_types` or `sort_order` automatically re-syncs and updates the sequence record; if external folder contents change, click `Rescan` to refresh manually.

## 2. `ImageSeqQueuer`

An equal-priority three-slot sequence scheduler supporting step progression, continuous execution (`Queue all`), hold/pause (`Hold last` / `Hold next`), checkpoints, and dimension policy pass-through.

### UI and Controls

* **Parameter widgets**:
  * `index`: Current sequence step index (starting from `0`).
  * `uniform_max_side`: Whether to enable a uniform maximum side limit.
  * `target_max_side`: Target maximum side length in pixels (typically active when `uniform_max_side` is enabled).
  * `proportional_only`: Whether scaling is constrained strictly to aspect-preserving ratios.
* **Scheduling and progress area**:
  * **Progress bar and status labels**: Displays `[ current_step / total_steps ]`, hold indicator (`HELD`), saved indicator (`Saved`), and current filename; supports clicking the progress bar to jump steps during auto-run.
  * **Checkpoint button (`💾` / `🚩`)**: Saves the current step checkpoint when unsaved; displays `🚩` when saved, and clicking restores to the saved step position.
  * **`Queue all` / `Stop` / `Stopping...`**: Starts continuous queue execution; clicking while running switches to `Stop` to halt subsequent steps and clear pending queue items.
  * **`Prev` / `Next`**: Manually steps backward or forward through the index when not running or held.
  * **`Hold last` / `Hold next` (and `▶ Resume`)**: Holds/steps back or holds/continues at the current step position; clicking again resumes (`▶ Resume`).
  * **`Reset`**: Resets step state, clears checkpoints, and attempts to interrupt/clear active queue tasks.
  * **`Rescan`**: Re-reads sequence lengths and slot summaries (`Slots: ... -> Max Total: ...`) from connected input slots.

### Inputs and Outputs

* **Inputs**: Supports 3 input slots (sequence/file lists and image inputs), automatically computing maximum sequence length and aligning slots.
* **Outputs**: Outputs the sequence/image item and scheduling state for the current step to downstream and saver nodes.

### Usage Tips

* During long batch runs, you can save a checkpoint with `💾` at any time; if interrupted or if the page reloads, the checkpoint helps restore the recorded step position, and it clears automatically upon completion.

## 3. `ImageSeqViewer`

Used to browse and inspect image contents and step previews within a sequence.

### UI and Controls

* **Preview canvas and navigation controls**: View visual output and sequence position details for the currently selected/stepped image.
* *(To be added: add specific button names, thumbnail/zoom interactions, and parameter widget details for `ImageSeqViewer` here)*

### Inputs and Outputs

* **Inputs**: Receives image or image sequence inputs.
* **Outputs**: *(Add output port details here if applicable)*

### Usage Tips

* Useful for verifying sequence ordering, resolution, or first/last frames before running a full batch save.

## 4. `ImageSeqTimer`

Used to measure or record elapsed time during sequence execution and stepping.

### UI and Controls

* **Timer display and control widgets**: Shows current or cumulative timing status.
* *(To be added: add specific display fields, reset/start-stop logic, and parameter items for `ImageSeqTimer` here)*

### Inputs and Outputs

* **Inputs**: *(Add trigger or sequence input port details here)*.
* **Outputs**: *(Add elapsed time or status output details here)*

### Usage Tips

* Can be placed in a queue or processing chain to compare execution times across different batches, sort orders, or sizing policies.

## 5. `ImageSeqSaver`

Saves batch images according to templates and directory rules, passes images through to downstream nodes, and displays saved results and status in the node panel.

### UI and Controls

* **Parameter widgets**:
  * `images`: Batch image input to save.
  * `image_path`: Source image path (used to extract original filename, extension, and parent folder name).
  * `index` / `counter`: Step index and counter (supports `%index` and `%counter` / `%counter<N>` in filename templates).
  * `prefix`: Output subdirectory prefix (supports `%date` and `%time` placeholders, saved under the ComfyUI output directory).
  * `suffix`: Filename suffix (supports `%suffix` in templates).
  * `filename_template`: Output filename template (supports `%filename`, `%suffix`, `%index`, `%date`, `%time`, and `%counter`).
  * `date_override`: Override value for the date placeholder (defaults to `%date` using the system date).
  * `format`: Output format (`original`, `png`, `jpg`, `webp`).
  * `quality`: Compression quality (`1`–`100`) for lossy formats (such as `jpg` and `webp`).
  * `save_workflow`: Whether to embed workflow metadata when saving `png` files.
  * `overwrite_mode`: Filename collision policy (`unique` auto-numbering to prevent overwrite, `overwrite`, or `skip` existing files).
* **Info panel (DOMBox)**:
  * **`Image` tab**: Displays saved image details (such as name, type, location, resolution, file size, and created time, depending on configuration).
  * **`Status` tab**: Displays save status, index, total/batch saved counts, and overwrite mode.

### Inputs and Outputs

* **Inputs**: Image tensor and naming, format, and overwrite parameters.
* **Outputs**: Passes through the original `IMAGE` input for chaining downstream nodes.

### Info Display Configuration (`config/saver_infofields.json`)

* Generates or fills in the entry for a node identifier in `config/saver_infofields.json` on first load or when an unconfigured node key is encountered.
* Afterward, the program only reads the file and **never overwrites** user edits; users can control which info fields are shown or hidden via boolean values or leading `//` comments.

## Documentation TODOs

* [ ] Add detailed controls, inputs/outputs, and examples for `ImageSeqViewer` and `ImageSeqTimer`.
* [ ] Add end-to-end sample workflows (`Loader` -> `Queuer` -> `Viewer` / `Timer` -> `Saver`).
* [ ] Verify latest parameter names and default path notes for the November 28 release.