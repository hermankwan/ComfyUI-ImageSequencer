# ImageSeq Queuer User Guide (English)

## 1. Role and Core Functionality
**ImageSeq Queuer** (node `ImageSeq Queuer`, category `image/sequencer`) is the 3-slot equal-priority sequence scheduler and multi-reference image loader in **ComfyUI-ImageSequencer**. It accepts up to three sequence lists or image inputs, aligns them to the longest connected slot (wrapping shorter slots automatically via modulo indexing), drives sequential ComfyUI prompt execution, and provides progress scrubbing, Hold states, persistent checkpoints, and unified image sizing.

---

## 2. Interface, Slots, and Parameters

### 2.1 Input Slots & Widgets
* **Required Control Widgets:**
  * **index (`INT`, default `0`, range `0 ~ 999999`):** Zero-based active sequence index. Automatically increments as each step completes during `Queue all`.
  * **delay_sec (`FLOAT`, default `0.0`, range `0.0 ~ 60.0`):** Optional server-side delay in seconds before loading/processing each step.
  * **uniform_max_side (`BOOLEAN`, default `false`):** Enables unified max-side resizing across active slots. When `false`, `target_max_side` and `proportional_only` are greyed out and disabled.
  * **target_max_side (`INT`, default `1024`, range `64 ~ 8192`, step `8`):** Target maximum dimension in pixels.
  * **proportional_only (`BOOLEAN`, default `true`):** Sizing behavior toggle (see Section 2.4).
* **Optional Sequence / Image Inputs:**
  * **images_1 (`IMAGE`):** Fallback single/batch image input for Slot 1.
  * **sequence_1 (`STRING`, forceInput):** JSON sequence string for Slot 1 (typically wired from `ImageSeq Loader`'s `SEQUENCE` output).
  * **image_2 (`IMAGE`):** Fallback image input for Slot 2.
  * **sequence_2 (`STRING`, forceInput):** JSON sequence string for Slot 2.
  * **image_3 (`IMAGE`):** Fallback image input for Slot 3.
  * **sequence_3 (`STRING`, forceInput):** JSON sequence string for Slot 3.
  * **max_total (Optional Input/Widget):** Fallback total step count when slot inputs are single images or lack an explicit sequence length.

### 2.2 Output Slots
* **IMAGE_1 (`IMAGE`):** Resolved and sized image tensor for Slot 1 (outputs a `64x64` zero tensor when Slot 1 is unconnected).
* **IMAGE_PATH_1 (`STRING`):** Normalized file path for Slot 1 (empty string when using `images_1`).
* **IMAGE_2 (`IMAGE`):** Resolved and sized image tensor for Slot 2.
* **IMAGE_PATH_2 (`STRING`):** Normalized file path for Slot 2.
* **IMAGE_3 (`IMAGE`):** Resolved and sized image tensor for Slot 3.
* **IMAGE_PATH_3 (`STRING`):** Normalized file path for Slot 3.
* **INDEX (`INT`):** Clamped effective index executed (`0 ~ MAX_TOTAL - 1`).
* **MAX_TOTAL (`INT`):** Maximum sequence length across all three slots.

### 2.3 Custom Controls and Status Area
* **Progress Bar:**
  * Displays `[ current / total ]`, the active filename, and `HELD` / `Saved` status tags.
  * **Live Seek & Scrub:** Unlocked while `Queue all` is running; click anywhere or drag left/right to jump to a target step (tooltip: `Click to jump or drag left/right to scrub`; when locked without a checkpoint: `Available while running`).
  * **Checkpoint Marker (Pink Triangle):** Shows the exact position of a pinned checkpoint along the bottom edge of the progress bar (positioned at `0%` on the far left when saved at `[ 0 / 10 ]` before running).
* **Checkpoint Button (`💾` / `🚩` on the Right):**
  * Shows `💾` (`Save checkpoint`) when idle without a pinned checkpoint; clicking pins the current step and persists it to `localStorage` and backend `config/queuer_checkpoints.json`.
  * Switches to a pink `🚩` when a valid pinned checkpoint exists; clicking restores `index` to the saved checkpoint.
  * Switches to a yellow warning state if the connected sequence no longer matches the stored checkpoint.
* **Primary Action Row:**
  * **Queue all / Stop / Stopping...:** Starts continuous sequential execution from the current step (or pinned checkpoint). Changes to `Stop` while running; clicking cancels pending prompts and stops cleanly after the active prompt finishes.
  * **‹ Prev / Next ›:** Steps `index` backward or forward by one item while idle.
* **Secondary Action Row:**
  * **Hold last / ▶ Resume:** While idle, temporarily steps `index` back by 1 (`cur - 1`) and locks queue controls so you can inspect or re-run the previous item; click `▶ Resume` to restore the original index.
  * **Hold next / ▶ Resume:** While idle, locks queue controls at the current index for single-step parameter tuning; click `▶ Resume` to unlock.
  * **Rescan:** Re-queries connected Loaders and snapshots across `sequence_*` / `file_list_*` and `image_*` to refresh slot counts and file signatures.
  * **Reset:** Stops execution (if active), clears pinned checkpoints locally and on the backend, exits any Hold state, and resets `index` to `0`.
* **Bottom Summary & Notice Area:**
  * Line 1 summarizes slot counts and wrap status, e.g. `Slots: S1=59  S2=1(img,wrap)  S3=0  -> Max Total: 59` (without extra `[max_total=...]` suffixes).
  * Line 2 displays `Checkpoint saved at X / Y, click 🚩 to load or Reset to clear` when a checkpoint is pinned, or a red warning `Sequence mismatch detected. Click Reset or reload on ImageSeq Loader.` when the sequence changes beneath an active checkpoint.

### 2.4 Sizing Policy Details (`SizePolicy`)
When `uniform_max_side = true`, `ImageTransformer.apply_size_policy_tensor` processes each active slot image:
* **proportional_only = true (Default):** Preserves the original aspect ratio using bicubic interpolation so the longest side does not exceed `target_max_side`. With `allow_upscale = false` by default, **images larger than `target_max_side` are downscaled while smaller images are left untouched**.
* **proportional_only = false:** Scales the image to cover a `target_max_side x target_max_side` square and applies a `center_crop`, ensuring identical dimensions across mixed-aspect inputs.

---

## 3. Package Specificity, Third-Party Compatibility, and Limitations

### 3.1 Package Specificity
* Multi-slot alignment, sequential `queuePrompt` orchestration, checkpoint persistence, and lifecycle events (`iseq:queue-start`, `iseq:queue-tick`, `iseq:queue-end`, `iseq:queue-interrupt`) are tailored for **ComfyUI-ImageSequencer** workflows.
* `sequence_1..3` natively consumes `ImageSeq Loader` JSON item arrays and also accepts plain JSON arrays of file path strings.

### 3.2 Third-Party Compatibility
* **High Output Compatibility:** `IMAGE_1..3` are standard ComfyUI `[B, H, W, C]` float tensors, `IMAGE_PATH_1..3` are standard `STRING` values, and `INDEX` / `MAX_TOTAL` are standard `INT` values, making them directly compatible with any sampler, ControlNet, preprocessor, or saver node.
* **Direct Image Input Support:** Standard `IMAGE` outputs from any third-party node can be wired into `images_1`, `image_2`, or `image_3` and will automatically wrap across the full sequence length.

### 3.3 Current Limitations
* **Checkpoint Mismatch Guard:** If files are added, removed, or re-sorted while a checkpoint (`🚩`) is pinned, Queuer blocks `Queue all` with `Sequence mismatch detected. Click Reset or reload on ImageSeq Loader.` until you click `Reset` or restore the original sequence.
* **Single-Driver Queue Loop:** `Queue all` advances one prompt at a time by listening to ComfyUI `executed` / `execution_success` events; avoid manually queuing unrelated prompts concurrently while a sequence run is active.
* **Scrubbing Availability:** Clicking or dragging the progress bar is only enabled while `Queue all` is actively running; use `‹ Prev`, `Next ›`, or the `index` widget when idle.