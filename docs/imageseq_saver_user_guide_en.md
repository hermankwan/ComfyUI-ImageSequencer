# ImageSeq Viewer User Guide (English)

## 1. Role and Core Functionality

**ImageSeq Viewer** (node `ImageSeq Viewer`, category `image/sequencer`) is the sequence preview and A/B comparison inspection node in **ComfyUI-ImageSequencer**. It displays incoming frames, a horizontal thumbnail filmstrip, per-frame review flags, and A/B comparison views during batch runs or manual browsing, while showing filename, resolution, file size, and full path details in the bottom bar and hover tooltip.

## 2. Interface, Slots, and Parameters

### 2.1 Input Slots

* **image_a (`IMAGE`):** Primary or baseline image input, typically connected from `ImageSeq Queuer`'s `IMAGE_1` output or another upstream image node.

* **image_b (`IMAGE`):** Secondary comparison image input (such as before/after or reference output); enables A/B comparison modes when both `image_a` and `image_b` are connected.

* **image_path (`STRING`):** Source path string for the current frame, used to derive the display filename, directory path, and metadata tooltip.

### 2.2 Output Slots

* **IMAGE (`IMAGE`):** Output image tensor for the active/selected preview frame.

* **IMAGE_PATH (`STRING`):** Path string associated with the active frame.

### 2.3 Custom Controls and Status Area

* **Preview Stage:**

  * **Single & A/B Modes:** Cycles across `Off`, horizontal split `Wipe`, and click-to-flip `Toggle`; in `Wipe` mode, drag the divider or percentage handle (e.g. `50%`) to adjust the split position.

  * **Stage Navigation Buttons (`‹` / `›`):** Appear on the left and right edges when hovering over the stage to step backward or forward through loaded frames.

  * **New Frame Pill (`New frame ↓`):** Appears in the top-right corner when `Locked` on an earlier frame and a newer frame arrives; clicking jumps to the latest frame and re-enables following.

* **Thumbnail Filmstrip:**

  * Displays collected frames horizontally with mouse-wheel horizontal scrolling and `‹` / `›` scroll buttons, highlighting the active frame and showing flag badges.

* **Bottom Info Bar & Action Buttons:**

  * **Info Text & Hover Tooltip:** Displays `filename | width x height pixels | size` on the bottom bar; when long filenames are truncated by ellipsis, hovering over the text shows the full path, resolution, and file size in the tooltip.

  * **A/B Mode Button (`A/B: Off / Wipe / Toggle`):** Enabled when both `image_a` and `image_b` are connected.

  * **Flag Button:** Cycles review flags (`none`, `keep`, `rework`, `reject`) for the active frame and updates the thumbnail badge.

  * **Follow / Locked Button:** Defaults to `Follow` (tracks newly arrived frames); switches to `Locked` when browsing manually or toggled so your current inspection position stays fixed.

## 3. Package Specificity, Third-Party Compatibility, and Limitations

### 3.1 Package Specificity

* Listens to `iseq:queue-start`, `iseq:queue-tick`, and `iseq:queue-end` events to reset batches, track sequence files, and manage `New frame ↓` indicators across **ComfyUI-ImageSequencer** runs.

* Uses the plugin's preview/thumbnail endpoints and suppresses duplicate native preview widgets to keep the node UI compact.

### 3.2 Third-Party Compatibility

* Standard `IMAGE` and `STRING` inputs and outputs allow wiring `ImageSeq Viewer` into standard or third-party ComfyUI graphs as an inspector or pass-through node.

* Works with standalone image streams even without `ImageSeq Queuer` connected.

### 3.3 Current Limitations

* **A/B Requires Both Inputs:** A/B comparison modes remain disabled unless both `image_a` and `image_b` have active links.

* **Asynchronous File Size Probing:** If byte size is not initially present in metadata, the viewer probes file size asynchronously after image load/selection; `n/a` may appear briefly before updating.

* **Follow Pause While Locked:** While `Locked` is active, new frames do not automatically replace your current view until you click `New frame ↓` or toggle back to `Follow`.