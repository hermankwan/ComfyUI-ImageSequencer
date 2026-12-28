# ImageSeq Viewer User Guide (English)

![ImageSeq Viewer node UI](../assets/imgseq_viewer_ui.png)

## 1. Role and Core Functionality

**ImageSeq Viewer** (node `ImageSeq Viewer`, category `image/sequencer`, `OUTPUT_NODE = True`) is the image preview, A/B comparison, and frame review node in **ComfyUI-ImageSequencer**. It passes through the primary image (`image_a`) only—there is no path pass-through output—while providing an interactive preview stage, filmstrip thumbnails, A/B split/toggle comparison, Follow/Locked navigation, per-frame review flags, and a hover tooltip showing full path, resolution, and file size.

## 2. Interface, Slots, and Parameters

### 2.1 Input Slots

* **Required Input:**

  * **image_a (`IMAGE`):** Primary preview and pass-through image tensor.

* **Optional Inputs:**

  * **image_b (`IMAGE`):** Secondary comparison image tensor. The `A/B` mode button is enabled only when both `image_a` and `image_b` are connected.

  * **directory (`STRING`, forceInput):** Optional source directory, normally wired from the Loader `DIRECTORY` output, used to display the source filename, directory, and full-path tooltip. A member Viewer resolves the current frame file itself, so wiring the Loader `DIRECTORY` here still shows the source side's real file size; a generated side has no source file and shows dimensions only. In pure txt2img the Loader `DIRECTORY` carries the prompt project folder, shown as the frame source folder without inventing a source file (empty when the folder is the shared `prompts` root).

### 2.2 Output Slots

* **IMAGE (`IMAGE`):** Passes through the input `image_a` tensor unchanged.


### 2.3 Custom Controls and Status Area

* **Preview Stage:**

  * Renders the active frame centered with `object-fit: contain`, or shows `Waiting for images...` when empty.

  * Hovering over the left or right edge reveals `‹` / `›` navigation buttons.

  * When `Locked` and a new frame arrives, a `New frame ↓` button appears in the top-right corner to jump to the latest frame and resume following.

* **Filmstrip Bar:**

  * Displays thumbnails of loaded frames horizontally with mouse-wheel horizontal scrolling and `‹` / `›` buttons.

  * Highlights the active frame and shows flag badges on marked thumbnails: `K` (`Keep`), `RW` (`Rework`), or `X` (`Reject`).

* **Metadata Bar & Action Buttons:**

  * **Metadata Summary & Tooltip:** Displays the **original** image dimensions (e.g. `A: 3100 x 4096 px | 16.5 MB`), never the smaller display copy's. File size is shown only when a real source file exists; generated images with no source file show dimensions without a size. Hovering over truncated text reveals the full path in the tooltip.

  * **A/B Comparison Button (`A/B: Off` / `A/B: Wipe` / `A/B: Toggle`):**

    * Enabled only when both `image_a` and `image_b` are wired; otherwise disabled in `A/B: Off`.

    * `Off`: Displays `image_a` alone.

    * `Wipe`: Overlays `image_b` with a draggable vertical split divider and percentage badge (default `50%`).

    * `Toggle`: Clicking inside the stage switches between `image_a` and `image_b`.

  * **Review Flag Button (`Flag` -> `Keep` / `Rework` / `Reject`):**

    * Cycles the active frame's flag across `none` (`Flag`), `keep` (`Keep`, badge `K`), `rework` (`Rework`, badge `RW`), and `reject` (`Reject`, badge `X`).

  * **Follow / Lock Toggle (`Follow` / `Locked`):**

    * `Follow` (blue active): Automatically tracks incoming frames during batch runs.

    * `Locked` (yellow locked): Locks onto the selected frame when you click a thumbnail, step manually, or toggle `Locked` so batch updates do not pull your view away; click again to return to `Follow` and jump to the latest frame.

## 3. Package Specificity, Third-Party Compatibility, and Limitations

### 3.1 Package Specificity

* Suppresses ComfyUI's built-in image/text preview widgets to avoid overlapping the custom stage and filmstrip.

* Only images with no readable source file are cached, as display copies (long side ≤ 2048, JPEG q90) under `.iseq_cache/v2/<workflowUid>/<viewerUid>/` with owner-checked deletion (if the owner manifest is lost or corrupt but the folder holds only cache files, it heals automatically and clear/Reset proceeds quietly; unknown files are never deleted, and an unverifiable cache deletes nothing with a plain-language message); a frame pixel-identical to the resolved source file (either side) is read in place via that path. Frame step is assigned internally from the Queuer run (member) or an internal counter (generic); there is no `step` input. Quotas evict unreferenced frames first and flagged/checkpoint frames last, leaving placeholders instead of broken images. Right-click offers clear-this-Viewer and clear-all-cache; Queuer Reset clears member Viewers only.

### 3.2 Third-Party Compatibility

* Accepts standard ComfyUI `IMAGE` tensors on `image_a` / `image_b` and `STRING` on `directory`, and outputs standard `IMAGE` for downstream save or third-party nodes.

* Works standalone with any upstream `IMAGE` nodes even without `ImageSeq Queuer`, including at the very end of a chain: a finished batch still expands into the filmstrip with A/B comparison available.

### 3.3 Current Limitations

* **Dual-Input Requirement for A/B:** Both `image_a` and `image_b` must be connected to use `Wipe` or `Toggle` modes; disconnecting either input disables A/B comparison.

* **A/B mode restore:** A member Viewer's A/B mode (`Off` / `Wipe` / `Toggle`) restores from the snapshot (see below); a generic Viewer starts at `Off` on configure (`splitRatio` restores from local storage if available, defaulting to `0.5`).
* **Member parameters in the snapshot:** When this node is a member, its A/B compare mode (`Off` / `Wipe` / `Toggle`) is stored in its snapshot section and the snapshot is authoritative. Cycling the mode writes the live snapshot, so reopening an unsaved workflow restores the mode you last set instead of the value saved in the workflow file. Saving a checkpoint (💾) freezes a copy; changing the mode afterwards changes only the live value, and loading the checkpoint (🚩) restores the frozen one. Reset clears the stored mode with the snapshot section, so it no longer restores from the snapshot. A generic (unconnected) Viewer never reads or writes this snapshot parameter. Disconnecting stops snapshot writes and keeps the current mode; manually reconnecting as a member keeps the current mode, while reopening the workflow restores the snapshot mode.

* **In-Session Flag Scope:** `Keep`, `Rework`, and `Reject` flags drive the UI button and thumbnail badges in the active session rather than writing external sidecar files on their own.