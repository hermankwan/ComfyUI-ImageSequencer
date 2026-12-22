# ImageSeq Queuer User Guide (English)

![ImageSeq Queuer node UI](../assets/imgseq_queuer_ui.png)

## 1. Role and Core Functionality
**ImageSeq Queuer** (node `ImageSeq Queuer`, category `image/sequencer`) is the 3-slot equal-priority sequence scheduler and multi-reference image loader in **ComfyUI-ImageSequencer**. It accepts up to three sequence lists or image inputs, aligns them to the longest connected slot (wrapping shorter slots automatically via modulo indexing), drives sequential ComfyUI prompt execution, and provides progress scrubbing, Hold states, persistent checkpoints, and unified image sizing.

---

## 2. Interface, Slots, and Parameters

### 2.1 Input Slots & Widgets
* **Required Control Widgets:**
  * **index (`INT`, default `0`, range `0 ~ 999999`):** 1-based step display: `index = N` means frame N is done, and checkpoint resume continues at `N + 1`.
  * **delay_sec (`FLOAT`, default `0.0`, range `0.0 ~ 60.0`):** Cooling pause between `Queue all` frames only; manual and Hold runs never wait, and it counts toward Timer TOTAL, not COMPUTE.
  * **uniform_max_side (`BOOLEAN`, default `false`):** Enables unified max-side resizing across active slots. When `false`, `target_max_side` and `proportional_only` are greyed out and disabled.
  * **target_max_side (`INT`, default `1024`, range `64 ~ 8192`, step `8`):** Target maximum dimension in pixels.
  * **proportional_only (`BOOLEAN`, default `true`):** Sizing behavior toggle (see Section 2.4).
* **Optional Sequence / Image Inputs:**
  * **image_1 (`IMAGE`):** Fallback single/batch image input for Slot 1.
  * **sequence_1 (`STRING`, forceInput):** JSON sequence string for Slot 1 (typically wired from `ImageSeq Loader`'s `SEQUENCE` output).
  * **image_2 (`IMAGE`):** Fallback image input for Slot 2.
  * **sequence_2 (`STRING`, forceInput):** JSON sequence string for Slot 2.
  * **image_3 (`IMAGE`):** Fallback image input for Slot 3.
  * **sequence_3 (`STRING`, forceInput):** JSON sequence string for Slot 3.
  * **max_total (Optional Input):** Optional maximum. Unconnected, total is the longest slot automatically; connected, total is `min(longest, max_total)` and the panel shows `(max)`; unconnected it shows `(auto)`. Wiring the longest Loader `TOTAL` here is equivalent to automatic.

### 2.2 Output Slots
* **IMAGE_1 (`IMAGE`):** Resolved and sized image tensor for Slot 1 (outputs a `64x64` zero tensor when Slot 1 is unconnected).
* **IMAGE_PATH_1 (`STRING`):** Normalized file path for Slot 1 (empty string when using `image_1`).
* **IMAGE_2 (`IMAGE`):** Resolved and sized image tensor for Slot 2.
* **IMAGE_PATH_2 (`STRING`):** Normalized file path for Slot 2.
* **IMAGE_3 (`IMAGE`):** Resolved and sized image tensor for Slot 3.
* **IMAGE_PATH_3 (`STRING`):** Normalized file path for Slot 3.
* **INDEX (`INT`):** 1-based step being executed; wire it to Saver `index`. Viewer needs no step wiring; its frame position is tracked internally.
* **MAX_TOTAL (`INT`):** Maximum sequence length across all three slots.

### 2.3 Custom Controls and Status Area
* **Progress Bar:**
  * Displays `[ current / total ]`, the active filename, and `HELD` / `Saved` status tags. Before anything has run it shows `[0/N]` at 0%. After a refresh or reopen, while the workflow state is being restored it shows `Restoring...` and **Queue all** is disabled until restoration settles.
  * **Live Seek & Scrub:** Unlocked while `Queue all` is running; click anywhere or drag left/right to jump to a target step (tooltip: `Click to jump or drag left/right to scrub`; when locked without a checkpoint: `Available while running`).
  * **Checkpoint Marker (Pink Triangle):** Shows the exact position of a pinned checkpoint along the bottom edge of the progress bar (positioned at `0%` on the far left when saved at `[ 0 / 10 ]` before running).
* **Checkpoint Button (`💾` / `🚩` on the Right):**
  * Shows `💾` (`Save checkpoint`) after an Interrupt or natural completion; saving is refused while running, in Hold, or after manual Prev/Next stepping, with the reason shown. The checkpoint freezes member state into the workflow snapshot (`snapshots/ss_<workflowUid>_<queuerUid>_<nameCode>.json`).
  * Switches to a pink `🚩` when a checkpoint exists; clicking loads it (frozen values win) and the next `Queue all` resumes at `index + 1`. Loading is repeatable until Reset.
  * Switches to a yellow warning state if the connected sequence no longer matches the stored checkpoint.
  * If a member Loader was cleared once, clicking 🚩 reloads its matching pending sequence automatically, then waits for `Queue all`. After a second Clear the matching sequence is gone: 🚩 reports it not found, and the checkpoint stays until you reload a matching sequence or Reset.
* **Primary Action Row:**
  * **Queue all / Stop / Stopping...:** Runs the whole sequence, or resumes after a loaded checkpoint. Without a loaded checkpoint it always starts at frame 1. Stop lets the current frame finish, then interrupts; only this run's own pending prompts are removed, never the whole ComfyUI queue.
  * **‹ Prev / Next ›:** Steps `index` backward or forward by one item while idle.
* **Secondary Action Row:**
  * **Hold:** Single switch locking the current frame for manual parameter tuning: press ComfyUI Queue to re-run the same frame without advancing progress (Viewer replaces in place, Saver overwrites, Timer does not count it). Prev/Next move the locked target; `Queue all` is disabled while held.
  * **Rescan:** Recalibrates slot counts, total, and index bounds from connected Loaders. It never loads a checkpoint; only the 🚩 button does.
  * **Reset:** Clears the checkpoint and member Viewer/Saver/Timer state plus member Viewer cache. It never clears the Loader sequence/pending, generic (unconnected) nodes, other workflows, or Saver output images.
* **Bottom Summary & Notice Area:**
  * Line 1 summarizes slot counts, e.g. `Slot: i1/s1=54; i2/s2=0; i3/s3=0 | Total: 54 (max)`—semicolons between slots, `|` before Total, `(auto)` when `max_total` is unconnected and `(max)` when wired. The unconnected pair of a connected `image_N`/`sequence_N` slot is greyed and refuses links; disconnect first to swap sides.
  * Line 2 displays `Checkpoint saved at X / Y, click 🚩 to load or Reset to clear` when a checkpoint is pinned, or a red warning `Sequence mismatch detected. Click Rescan after reloading the matched one, or Reset to clear.` when the sequence changes beneath an active checkpoint. If any member Loader was only cleared once, whatever its slot size, an amber hint `Sequence pending (cleared). Click 🚩 to reload and resume checkpoint [X/Y].` shows instead and progress stays at the checkpoint; a sequence that changed since the checkpoint hints `Sequence pending, changed since checkpoint. Click 🚩 to review.` (or `Sequence changed since checkpoint. Click 🚩 to review.` when it is still loaded), while a changed image count or a second Clear keeps the red warning.

### 2.4 Sizing Policy Details (`SizePolicy`)
When `uniform_max_side = true`, `ImageTransformer.apply_size_policy_tensor` processes each active slot image:
* **proportional_only = true (Default):** Preserves the original aspect ratio using bicubic interpolation so the longest side does not exceed `target_max_side`. With `allow_upscale = false` by default, **images larger than `target_max_side` are downscaled while smaller images are left untouched**.
* **proportional_only = false:** Scales the image to cover a `target_max_side x target_max_side` square and applies a `center_crop`, ensuring identical dimensions across mixed-aspect inputs.

---

## 3. Package Specificity, Third-Party Compatibility, and Limitations

### 3.1 Package Specificity
* Multi-slot alignment, sequential `queuePrompt` orchestration with prompt-id claiming, checkpoint persistence, and identity-envelope member events are tailored for **ComfyUI-ImageSequencer** workflows. Only wired nodes are members; unconnected nodes stay generic and untouched.
* `sequence_1..3` natively consumes `ImageSeq Loader` JSON item arrays and also accepts plain JSON arrays of file path strings.

### 3.2 Third-Party Compatibility
* **High Output Compatibility:** `IMAGE_1..3` are standard ComfyUI `[B, H, W, C]` float tensors, `IMAGE_PATH_1..3` are standard `STRING` values, and `INDEX` / `MAX_TOTAL` are standard `INT` values, making them directly compatible with any sampler, ControlNet, preprocessor, or saver node.
* **Direct Image Input Support:** Standard `IMAGE` outputs from any third-party node can be wired into `image_1`, `image_2`, or `image_3` and will automatically wrap across the full sequence length.

### 3.3 Current Limitations
* **Tiered sequence matching:** Loading a checkpoint compares the frozen file list: identical resumes directly; a moved folder with the same relative list asks, then resumes keeping the original source-folder label; a changed list with the same count warns for confirmation; a different count is refused.
* **Prompt claiming:** `Queue all` advances only on its own claimed prompt ids; manual prompts and other workflows' runs never advance or interrupt it.
* **Workflow switch:** Switching to another workflow and back mid-run keeps Queue all going: a frame that finishes while switched away is committed on return and dispatch continues to completion. The next frame is never queued into the other workflow, so while you stay switched away the in-flight frame finishes and the following dispatch waits for your return.
* **Scrubbing Availability:** Clicking or dragging the progress bar is only enabled while `Queue all` is actively running; use `‹ Prev`, `Next ›`, or the `index` widget when idle.
* **Save As forks identity:** Saving the workflow under a new name starts a fresh identity without the checkpoint, so Clear/Reset in the copy never affects the original workflow's snapshot or uploads.