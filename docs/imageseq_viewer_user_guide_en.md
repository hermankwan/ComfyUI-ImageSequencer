# ImageSeq Viewer User Guide (English)

![ImageSeq Viewer node UI](../assets/imgseq_viewer_ui.png)

## 1. Role and Core Functionality

**ImageSeq Viewer** (node `ImageSeq Viewer`, category `image/sequencer`, `OUTPUT_NODE = True`) is the image preview, A/B comparison, and frame review node in **ComfyUI-ImageSequencer**. It passes through the primary image and path while providing an interactive preview stage, filmstrip thumbnails, A/B split/toggle comparison, Follow/Locked navigation, per-frame review flags, and a hover tooltip showing full path, resolution, and file size.

## 2. Interface, Slots, and Parameters

### 2.1 Input Slots

* **Required Input:**

  * **image_a (`IMAGE`):** Primary preview and pass-through image tensor.

* **Optional Inputs:**

  * **image_b (`IMAGE`):** Secondary comparison image tensor. The `A/B` mode button is enabled only when both `image_a` and `image_b` are connected.

  * **image_path (`STRING`, forceInput):** Optional image file path used to display the source filename, directory, and full-path tooltip.

### 2.2 Output Slots

* **IMAGE (`IMAGE`):** Passes through the input `image_a` tensor unchanged.

* **IMAGE_PATH (`STRING`):** Passes through the normalized (`/`-separated) `image_path` string.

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

* Only images with no readable source file are cached, as display copies (long side ≤ 2048, JPEG q90) under `.iseq_cache/v2/<workflowUid>/<viewerUid>/` with owner-checked deletion; a frame pixel-identical to `image_path` (either side) is read in place via that path. Frame step is assigned internally from the Queuer run (member) or an internal counter (generic); there is no `step` input. Quotas evict unreferenced frames first and flagged/checkpoint frames last, leaving placeholders instead of broken images. Right-click offers clear-this-Viewer and clear-all-cache; Queuer Reset clears member Viewers only.

### 3.2 Third-Party Compatibility

* Accepts standard ComfyUI `IMAGE` tensors on `image_a` / `image_b` and `STRING` on `image_path`, and outputs standard `IMAGE` and `IMAGE_PATH` for downstream save or third-party nodes.

* Works standalone with any upstream `IMAGE` nodes even without `ImageSeq Queuer`, including at the very end of a chain: a finished batch still expands into the filmstrip with A/B comparison available.

### 3.3 Current Limitations

* **Dual-Input Requirement for A/B:** Both `image_a` and `image_b` must be connected to use `Wipe` or `Toggle` modes; disconnecting either input disables A/B comparison.

* **Reset on Graph Configure:** On `onConfigure`, `compareMode` resets to `off` (while `splitRatio` restores from local storage if available, defaulting to `0.5`).

* **In-Session Flag Scope:** `Keep`, `Rework`, and `Reject` flags drive the UI button and thumbnail badges in the active session rather than writing external sidecar files on their own.