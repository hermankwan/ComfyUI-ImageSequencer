# ImageSeq Timer User Guide (English)

## 1. Role and Core Functionality

**ImageSeq Timer** (node `ImageSeq Timer`, category `image/sequencer`, `OUTPUT_NODE = True`) is the batch execution timer and progress monitor in **ComfyUI-ImageSequencer** (inspired by [ComfyUI-Batch-Image-Timer](https://github.com/hermankwan/ComfyUI-Batch-Image-Timer)). It renders a 7-segment LED display to track elapsed and estimated time alongside step progress, supporting both queue-driven sequence runs and standalone/general image-to-image workflows.

## 2. Layout and Timing Modes

### 2.1 UI Layout
The dark instrument-style display (initial node width `280`) is organized into four areas from top to bottom:
1. **Mode Tabs (`ETA | COMPUTE | TOTAL`):** Switches the active timing mode; the selected tab is highlighted in cyan-blue (`#00BFFF`).
2. **7-Segment LED Clock (`HH:MM:SS`):** Displays time with a subtle LED glow.
3. **Color Swatches:** Five selectable LED colors (`#FFFFFF`, `#00BFFF`, `#00FF88`, `#FFCC00`, `#FF007F`), with a border indicating the active color.
4. **Status & Step Counter (`[ READY ]` / `[ X / Y ]`):** Displays current progress/status in monospace and color-codes the run state:
   * Light gray (`#B0BEC5`): Idle (`READY`)
   * Blue (`#00BFFF`): Running (`[ X / Y ]`)
   * Green (`#00FF88`): Completed
   * Yellow (`#FFCC00`): Interrupted (`INTERRUPT`)
   * Red (`#FF3333`): Error (`ERROR`)

### 2.2 Purpose of Each Mode
* **COMPUTE:** Counts only real prompt execution time (queueing and `delay_sec` cooling excluded). Generic Timers support manual pause/resume; member Timers cannot be hand-paused or hand-reset so checkpoints stay trustworthy.
* **TOTAL:** Wall-clock elapsed time from start to finish, including queueing and cooling pauses.
* **ETA:** Estimates remaining batch time using a smoothed blend of cumulative per-step average and recent step cost (defaulting to `history_damped` smoothing). Shows `--:--:--` until the first step finishes, counts down inside each frame, and reaches `00:00:00` on completion. Smoothing is 30% historical average + 70% latest frame cost; checkpoint resume seeds from history.

## 3. Interactions and Parameter Guidelines

### 3.1 Interaction Details
* **Mode Tabs:** Click `ETA`, `COMPUTE`, or `TOTAL` to switch the displayed clock (`node.properties.displayMode`).
* **Color Swatches:** Click a swatch to change the 7-segment LED color (`node.properties.activeColor`).
* **7-Segment LED Display:**
  * In `COMPUTE` mode: Single-click toggles pause/resume; double-click resets `COMPUTE` during a run or resets timer/progress state when idle.
  * In `TOTAL` mode: Double-click resets `TOTAL` during a run (or resets timer/progress when idle); single-click during an active run triggers a brief flash feedback.
  * In `ETA` mode: Single-click during an active run triggers a brief flash feedback.
* **Counter Area:** Read-only progress and status indicator.

### 3.2 `total_images` Guidelines
`ImageSeq Timer` has a single input, `total_images` (`INT`, default `1`, range `1 ~ 999999`):
* **Sequential Loops / Queued Image Sets:** Set or wire `total_images` to the total item count $N$ (for example, `36`) so the counter advances step-by-step and `ETA` has multi-step samples to estimate remaining time.
* **Single Image or Native Batch Tensor:** Keep `total_images = 1` for a single image or a single execution pass containing a tensor batch (`batch_size > 1`). Use `COMPUTE` or `TOTAL` for single-pass runs, as `ETA` stays at `--:--:--` when there is no prior step history.
* **Checkpoint Resumes:** When triggered via `ImageSeq Queuer` starting at a later step, the timer adjusts remaining steps and `ETA` sampling accordingly.

## 4. Package Specificity and General Img2Img Compatibility

### 4.1 Package Specificity (`ComfyUI-ImageSequencer`)
* Member mode (wired from Queuer `MAX_TOTAL`): COMPUTE counts only real prompt execution time, TOTAL is wall clock including queueing and `delay_sec` cooling; manual pause/double-click reset are disabled so checkpoints stay trustworthy. Generic mode times only prompts containing itself, shows `[1/1]`, and keeps double-click reset. Multiple member Timers keep independent state.
* Enters a `FINALIZING` state when the queue finishes emitting items while downstream nodes (such as `ImageSeq Viewer`, `ImageSeq Saver`, or upscalers) are still completing their final step, stopping cleanly once execution finishes.

### 4.2 Generality and Compatibility with Standard Img2Img Workflows
* **Works Without `ImageSeq Queuer`:** In standard image-to-image, text-to-image, or third-party workflows, it automatically hooks ComfyUI's `executing`, `execution_success`, `execution_error`, and `execution_interrupted` events along with `/prompt` polling.
* **Non-Invasive Placement:** Because it does not require an `IMAGE` wire connection, you can drop it into an existing img2img graph without altering your sampling or image wiring.
* **Practical Note:** Multiple Timers can coexist with independent state (member Timers are snapshot-keyed per node). A fresh Timer idles at `[0/0]`; once a sequence is loaded it shows `[0/N]`, and a generic run shows `[1/1]`.