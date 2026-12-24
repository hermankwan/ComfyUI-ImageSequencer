# ImageSeq Timer User Guide (English)

![ImageSeq Timer node UI](../assets/imgseq_timer_ui.png)

## 1. Role and Core Functionality

**ImageSeq Timer** (node `ImageSeq Timer`, category `image/sequencer`, `OUTPUT_NODE = True`) is the batch execution timer and progress monitor in **ComfyUI-ImageSequencer** (inspired by [ComfyUI-Batch-Image-Timer](https://github.com/hermankwan/ComfyUI-Batch-Image-Timer)). It renders a 7-segment LED display to track elapsed and estimated time alongside step progress, supporting both queue-driven sequence runs and standalone single runs / general image-to-image workflows.

## 2. Layout and Timing Modes

### 2.1 UI Layout
The dark instrument-style display (`260 x 188` by default) is organized into four areas from top to bottom:
1. **Mode Tabs (`ETA | COMPUTE | TOTAL`):** At the top; switches the active timing mode, with the selected tab highlighted in cyan-blue (`#00BFFF`).
2. **7-Segment LED Clock (`HH:MM:SS`):** In the centre; displays time with a subtle LED glow and a selectable LED color, and ETA shows `--:--:--` before the first frame completes.
3. **Color Swatches:** Below the clock; five selectable LED colors (white `#FFFFFF`, blue `#00BFFF`, green `#00FF88`, yellow `#FFCC00`, magenta `#FF007F`), with a border indicating the active color.
4. **Status & Step Counter (`[ READY ]` / `[ X / Y ]`):** At the bottom; displays current progress/status in monospace and color-codes the run state:
   * Light gray (`#B0BEC5`): Idle (`READY`)
   * Blue (`#00BFFF`): Running (`[ X / Y ]`)
   * Green (`#00FF88`): Completed
   * Yellow (`#FFCC00`): Interrupted (`INTERRUPT`)
   * Red (`#FF3333`): Error (`ERROR`)

### 2.2 Purpose of Each Mode
* **COMPUTE:** Tracks active execution time and supports manual pause/resume so away-time or manual pauses are excluded when measuring compute duration.
* **TOTAL:** Tracks absolute wall-clock elapsed time from start to finish, continuing even while `COMPUTE` is paused; use it to see the whole job's total time cost.
* **ETA:** Estimates remaining batch time using a smoothed blend of cumulative per-step average and recent step cost (defaulting to `history_damped` smoothing). Shows `--:--:--` until the first step finishes, counts down inside each frame, and reaches `00:00:00` on completion. Smoothing is 30% historical average + 70% latest frame cost; checkpoint resume seeds from history.

## 3. Interactions and Parameter Guidelines

### 3.1 Interaction Details
* **Mode Tabs:** Click `ETA`, `COMPUTE`, or `TOTAL` to switch the displayed clock (`node.properties.displayMode`).
* **Color Swatches:** Click a swatch to change the 7-segment LED color (`node.properties.activeColor`).
* **7-Segment LED Display (generic mode):**
  * In `COMPUTE` mode, single-click toggles pause/resume; pausing never blocks the counter, and `TOTAL` keeps running.
  * Double-click resets all three clocks (`ETA` / `COMPUTE` / `TOTAL`) together. While running, only the clocks restart from zero and the `[x / N]` count keeps advancing; when stopped, completed, or interrupted, clocks and count clear together and the Timer stays stopped. After a running reset, `ETA` shows `--:--:--` until a full item completes inside the new clock window.
  * In `TOTAL` / `ETA` mode, single-click during an active run triggers a brief flash feedback.
* **Counter Area:** Read-only progress and status indicator.

### 3.2 `total_images` and `passthrough`
`ImageSeq Timer` inputs: `total_images` (`INT`, default `0`) and the optional ANY `passthrough`, which is passed through unchanged to the `PASSTHROUGH` output so the Timer can sit inside any chain. The passthrough never affects member detection or snapshots.
* **`0` / counter `[0/0]`:** A new Timer starts with `total_images` at `0` and the counter at `[0/0]`. Whenever `total_images` is `0` with no wire at all (not a member, not wired directly to a Loader `TOTAL`, not wired to a third-party node), a direct run jumps the parameter value itself to `1` and keeps it there; from then on it counts as a manual `1` (idle `[0/1]` after a reset, and disconnecting a wire falls back to `1`), with the counter at `[1/1]`. This applies alike to the default `0`, a `0` set back by hand, and a `0` restored from an old saved workflow. Wiring `total_images` to a third-party total adopts the wired value as the per-prompt denominator (see below) without rewriting the parameter; member (Queuer) and direct Loader `TOTAL` wires likewise never rewrite it.
* **Manual `N > 0`:** Multi-prompt batch counting: idle `[0/N]`, advancing per completed prompt, and a new round starts past `N`; your value is kept as set. Setting it back to `0` returns the counter to `[0/0]`, and the next unlinked direct run jumps it to `1` again, just like the default `0`, counting `[1/1]`.
* **Directly wired to a Loader `TOTAL`:** Only a direct wire from an ImageSeq Loader `TOTAL` gives batch counting: the counter follows the Loader's image count (`[0/N]` idle, updating as the sequence changes). With `output_method = image` the whole batch runs in one prompt with no per-image progress, so while running the counter shows full `[N/N]` in running colour, green on completion, and keeps `[N/N]` in yellow/red on interrupt/error; ETA stays `--:--:--` for such a batch. With `sequence`, counting advances per prompt. This works with no Queuer (non-member) and is not stored in any snapshot.
* **Wired to a third-party total:** Wire any node that can report an image count (for example a SequentialImageLoader-style total `INT` output), a reroute, or a math node into `total_images` and generic mode counts per prompt against the wired value, `[x/N]`; the parameter is never rewritten and your manual value is kept for disconnect fallback. While idle, `N` is inferred from an upstream widget named like the wired slot, a total-like widget, or a known upstream output when possible, showing `[0/N]` and following widget changes. When it cannot be inferred (for example a total that only exists after scanning a folder), idle shows `[0/0]` and the first prompt's executed return corrects the counter to `[1/N]`; that value is then remembered for the same link, so a reset or reconnecting the same upstream idles at `[0/N]` (corrected again on the next run if the upstream count changed). A wired `0` or invalid value counts as a single item, `[1/1]`. A Loader `TOTAL` relayed through a reroute or math node likewise counts per prompt as a third-party total, not as an `image` batch shown full; batch-full counting recognises only the direct wire.
* **Connecting / disconnecting:** Disconnecting a wired total falls back to your manual value, or `0` if it never auto-jumped (the next unlinked direct run jumps it to `1`; once jumped, it falls back to `1`). Manually connecting `total_images` while interrupted or completed re-initialises the Timer with all three clocks at zero, ready for a new run—`[0/N]` when the wired value can be inferred or is remembered, otherwise `[0/0]` until the first frame corrects it to `[1/N]`; links restored together with the workflow do not trigger this, so a checkpoint is never cleared by reopening. Connecting or disconnecting during a run does not disturb the in-flight timing or count; disconnect fallback takes effect from the next prompt / round.
* **Checkpoint Resumes:** When triggered via `ImageSeq Queuer` starting at a later step, the timer adjusts remaining steps and `ETA` sampling accordingly.
* **Counting is decoupled from the clocks:** In generic mode, pausing COMPUTE or double-click resetting the clocks never changes `[x/N]`—the count is a fact of the workflow, the clocks are your measuring window. After a running double-click, ETA samples only complete items inside the new clock window.

## 4. Package Specificity and General Img2Img Compatibility

### 4.1 Package Specificity (`ComfyUI-ImageSequencer`)
* Member mode (wired from Queuer `MAX_TOTAL`): COMPUTE counts only real prompt execution time, TOTAL is wall clock including queueing and `delay_sec` cooling; manual pause/double-click reset are disabled so checkpoints stay trustworthy. Generic mode times only prompts containing itself—`[1/1]` unconnected, `[0/N]`→`[N/N]` when directly wired to a Loader `TOTAL`, `[x/N]` per prompt when wired to a third-party total, or manual multi-prompt counting—and keeps manual pause plus the decoupled double-click reset described above. Multiple Timers keep independent state.
* Enters a `FINALIZING` state when the queue finishes emitting items while downstream nodes (such as `ImageSeq Viewer`, `ImageSeq Saver`, or upscalers) are still completing their final step, stopping cleanly once execution finishes.

### 4.2 Generality and Compatibility with Standard Img2Img Workflows
* **Works Without `ImageSeq Queuer`:** In standard image-to-image, text-to-image, or third-party workflows, it automatically hooks ComfyUI's `executing`, `execution_success`, `execution_error`, and `execution_interrupted` events along with `/prompt` polling.
* **Non-Invasive Placement:** Because it does not require an `IMAGE` wire connection, you can drop it into an existing img2img graph without altering your sampling or image wiring; or wire anything through `passthrough` → `PASSTHROUGH` to place it mid-chain.
* **Member parameters in the snapshot:** A member Timer is by definition wired from Queuer `MAX_TOTAL` into `total_images`, and a linked total is never stored in the snapshot, so no Timer parameter is snapshot-authoritative while it is a member; the denominator follows the Queuer's effective total. Your manual `total_images` value stays in the widget as the disconnect fallback and keeps native ComfyUI behaviour in generic mode. The zero-total jump to `1` on an unlinked direct run is unchanged.
