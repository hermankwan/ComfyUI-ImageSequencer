# ImageSeq Queuer User Guide (English)

![ImageSeq Queuer node UI](../assets/imgseq_queuer_ui.png)

## 1. Role and Core Functionality
**ImageSeq Queuer** (node `ImageSeq Queuer`, category `image/sequencer`) is the 5-slot equal-priority sequence scheduler and multi-reference image loader in **ComfyUI-ImageSequencer**. It accepts up to five sequence lists or image inputs, aligns them to the longest connected slot (wrapping shorter slots automatically via modulo indexing), drives sequential ComfyUI prompt execution, and provides progress scrubbing, Hold states, persistent checkpoints, and unified image sizing.

---

## 2. Interface, Slots, and Parameters

### 2.1 Input Slots & Widgets
* **Required Control Widgets:**
  * **index (`INT`, default `0`, range `0 ~ 999999`):** 1-based step display: `index = N` means frame N is done, and checkpoint resume continues at `N + 1`; an idle, not-yet-run sequence still shows `[0/N]`, and Reset returns `index` to `0`.
  * **delay_sec (`FLOAT`, default `0.0`, range `0.0 ~ 3600.0`):** Cooling pause between `Queue all` frames only; manual and Hold runs never wait, and it counts toward Timer TOTAL, not COMPUTE.
  * **uniform_max_side (`BOOLEAN`, default `false`):** Enables unified max-side resizing across active slots. When `false`, `target_max_side` and `proportional_only` are greyed out and disabled.
  * **target_max_side (`INT`, default `1024`, range `64 ~ 8192`, step `8`):** Target maximum dimension in pixels.
  * **proportional_only (`BOOLEAN`, default `true`):** Sizing behavior toggle (see Section 2.4).
* **Optional Sequence / Image Inputs:**
  * **sequence / image_1 (mixed, forceInput):** Slot 1 accepts either a Loader `SEQUENCE` output (JSON sequence) or any `IMAGE` single/batch output; the type is detected automatically from the connected source.
  * **sequence / image_2 (mixed, forceInput):** Same mixed input for Slot 2.
  * **sequence / image_3 (mixed, forceInput):** Same mixed input for Slot 3.
  * **sequence / image_4 (mixed, forceInput):** Same mixed input for Slot 4.
  * **sequence / image_5 (mixed, forceInput):** Same mixed input for Slot 5.
  * **Unsupported slot types:** Connecting an unsupported type to any of the five slots (not only Slot 5) shows a warning naming that slot and disables `Queue all` until it is disconnected or replaced.
  * **prompts (Optional Input):** Prompt sequence from a Loader `PROMPTS` output; the prompt count joins the longest-slot total and wraps like an image slot.
  * **total (Optional Input):** Optional maximum. Unconnected, the effective total is the longest slot automatically and the panel shows `(auto)`; connected with a value above `0`, the effective total is `min(longest, total)` and the panel shows `(max)`; a wired `total` of `0` means no cap (unlimited, so the longest slot decides). Wiring the longest Loader `TOTAL` here is equivalent to automatic.

### 2.2 Output Slots
* **IMAGE_1 (`IMAGE`):** Resolved and sized image tensor for Slot 1 (outputs a `64x64` zero tensor when Slot 1 is unconnected).
* **IMAGE_2 (`IMAGE`):** Resolved and sized image tensor for Slot 2.
* **IMAGE_3 (`IMAGE`):** Resolved and sized image tensor for Slot 3.
* **IMAGE_4 (`IMAGE`):** Resolved and sized image tensor for Slot 4.
* **IMAGE_5 (`IMAGE`):** Resolved and sized image tensor for Slot 5.
* **PROMPT (`STRING`):** The current prompt text for this frame (wrapped from the `prompts` sequence); wire it to your text encoder.
* **INDEX (`INT`):** 1-based step being executed; wire it to Saver `index`. Viewer needs no step wiring; its frame position is tracked internally.
* **MAX_TOTAL (`INT`):** The effective total: the longest of the five slots, capped by a wired `total` above `0` (a wired `0` or no wire means no cap). It is not simply the longest slot when a cap truncates the run.

### 2.3 Custom Controls and Status Area
* **Progress Bar:**
  * Displays `[ current / total ]`, the active filename, and `HELD` / `Saved` status tags. Before anything has run it shows `[0/N]` at 0%. After a refresh or reopen, while the workflow state is being restored it shows `Restoring...` and **Queue all** is disabled until restoration settles.
  * **Live Seek & Scrub:** Unlocked while `Queue all` is running; click anywhere or drag left/right to jump to a target step (tooltip: `Click to jump or drag left/right to scrub`; when locked without a checkpoint: `Available while running`).
  * **Checkpoint Marker (Pink Triangle):** Shows the exact position of a pinned checkpoint along the bottom edge of the progress bar (positioned at `0%` on the far left when saved at `[ 0 / 10 ]` before running).
* **Checkpoint Button (`💾` / `🚩` on the Right):**
  * Shows `💾` (`Save checkpoint`) after an Interrupt or natural completion; saving is refused while running, in Hold, or after manual Prev/Next stepping, with the reason shown. The checkpoint freezes member state into the workflow snapshot (`snapshots/ss_<workflowUid>_<queuerUid>_<nameCode>.json`).
  * Switches to a pink `🚩` when a checkpoint exists; clicking loads it (frozen values win) and the next `Queue all` resumes at `index + 1`. Loading is repeatable until Reset.
  * Switches to a yellow warning state if the connected sequence no longer matches the stored checkpoint.
  * If a member Loader was cleared once, clicking 🚩 reloads its matching pending sequence automatically, then waits for `Queue all`. After a second Clear the matching sequence is gone: 🚩 reports it not found, and the checkpoint stays until you reload a matching sequence or Reset. Prompts follow the same rule: pending prompts (first prompt Clear) restore via 🚩 or an armed **Queue all**, but after a second prompt Clear a checkpoint saved with prompts refuses to resume — 🚩 and **Queue all** report `Prompts cleared permanently; checkpoint cannot resume. Reset or reload the matching prompts.` until the prompts are reloaded or the checkpoint is Reset. A checkpoint saved without prompts is unaffected.
* **Primary Action Row:**
  * **Queue all / Stop / Stopping...:** Runs the whole sequence, or resumes after a loaded checkpoint. Without a loaded checkpoint it always starts at frame 1. Stop lets the current frame finish, then interrupts; only this run's own pending prompts are removed, never the whole ComfyUI queue.
  * **‹ Prev / Next ›:** Steps `index` backward or forward by one item while idle.
* **Secondary Action Row:**
  * **Hold:** Single switch locking the current frame for manual parameter tuning: press ComfyUI Queue to re-run the same frame without advancing progress (Viewer replaces in place, Saver overwrites, Timer does not count it). Prev/Next move the locked target; `Queue all` is disabled while held.
  * **Rescan:** Recalibrates slot counts, total, and index bounds from every connected slot source—member Loaders and third-party `IMAGE`/sequence inputs alike (a third-party count that cannot be read while idle is corrected by the first executed frame). It never loads a checkpoint; only the 🚩 button does.
  * **Reset:** Clears the checkpoint and member Viewer/Saver/Timer state plus member Viewer cache. It never clears the Loader sequence/pending, generic (unconnected) nodes, other workflows, or Saver output images.
* **Bottom Summary & Notice Area:**
  * Line 1 summarizes slot counts and prompts, e.g. `Slot: s1= 54; i2= 1; s3= 0; s4= 0; s5= 0 | Prompts: 6`—semicolons between slots. Line 2 reads `Index: N | Total: N (auto)`, with `(max)` instead when `total` is wired, since the total includes the prompt count. Each slot prefix follows its connected type in real time: `s` for sequence, `i` for image tensor.
  * Line 2 displays `Checkpoint saved at X / Y, click 🚩 to load or Reset to clear` when a checkpoint is pinned, or a red warning `Sequence mismatch detected. Click Rescan after reloading the matched one, or Reset to clear.` when the sequence changes beneath an active checkpoint. If any member Loader was only cleared once, whatever its slot size, an amber hint `Sequence pending (cleared). Click 🚩 to reload and resume checkpoint [X/Y].` shows instead and progress stays at the checkpoint; a sequence that changed since the checkpoint hints `Sequence pending, changed since checkpoint. Click 🚩 to review.` (or `Sequence changed since checkpoint. Click 🚩 to review.` when it is still loaded), pending prompts hint `Prompts pending (cleared). Click 🚩 to reload and resume checkpoint [X/Y].` (`Sequence and prompts pending (cleared). ...` when both are pending), while a changed image count, a second image Clear, or a second prompt Clear on a checkpoint saved with prompts keeps the red warning.

### 2.4 Sizing Policy Details (`SizePolicy`)
When `uniform_max_side = true`, `ImageTransformer.apply_size_policy_tensor` processes each active slot image:
* **proportional_only = true (Default):** Preserves the original aspect ratio using bicubic interpolation so the longest side does not exceed `target_max_side`. With `allow_upscale = false` by default, **images larger than `target_max_side` are downscaled while smaller images are left untouched**.
* **proportional_only = false:** Scales the image to cover a `target_max_side x target_max_side` square and applies a `center_crop`, ensuring identical dimensions across mixed-aspect inputs.

---

## 3. Package Specificity, Third-Party Compatibility, and Limitations

### 3.1 Package Specificity
* Five-slot alignment, sequential `queuePrompt` orchestration with prompt-id claiming, checkpoint persistence, and identity-envelope member events are tailored for **ComfyUI-ImageSequencer** workflows. Only wired nodes are members; unconnected nodes stay generic and untouched.
* The mixed slots natively consume `ImageSeq Loader` JSON item arrays and also accept plain JSON arrays of file path strings.

### 3.2 Third-Party Compatibility
* **High Output Compatibility:** `IMAGE_1..5` are standard ComfyUI `[B, H, W, C]` float tensors and `INDEX` / `MAX_TOTAL` are standard `INT` values, making them directly compatible with any sampler, ControlNet, preprocessor, or saver node.
* **Direct Image Input Support:** Standard `IMAGE` outputs (single image or batch) from any third-party node can be wired into any `sequence / image_N` slot; a batch counts by its frame count, and shorter slots wrap across the full sequence length.

### 3.3 Current Limitations
* **Upgrading:** if you have a saved checkpoint, keep your existing nodes and resume from it as usual — checkpoints carry over. If you have no saved checkpoint, it is strongly recommended to delete the old ImageSequencer nodes and add fresh ones instead of relying on old-workflow migration.
* **Tiered sequence matching:** Loading a checkpoint compares the frozen file list: identical resumes directly; a moved folder with the same relative list asks, then resumes keeping the original source-folder label; a changed list with the same count warns for confirmation; a different count is refused. A confirmation is stored in the snapshot with the checkpoint and manifest signature, so refreshing or reopening does not ask again for the same sequence; any further change asks again.
* **Prompt claiming:** `Queue all` advances only on its own claimed prompt ids; manual prompts and other workflows' runs never advance or interrupt it.
* **Workflow switch:** Switching to another workflow and back mid-run keeps Queue all going: a frame that finishes while switched away is committed on return and dispatch continues to completion. The next frame is never queued into the other workflow, so while you stay switched away the in-flight frame finishes and the following dispatch waits for your return.
* **Scrubbing Availability:** Clicking or dragging the progress bar is only enabled while `Queue all` is actively running; use `‹ Prev`, `Next ›`, or the `index` widget when idle.
* **Unsaved workflow cleanup:** Closing a never-saved workflow tab (after the host unsaved-changes prompt) deletes its snapshot, Viewer cache, and scoped uploads; refreshing or crash-restoring keeps them. Snapshots of workflows that were ever saved are always retained, even while closed. The host has no public close hook, so close detection polls the host workflow list; when that list is unavailable, a startup sweep is the fallback and removes never-saved snapshots whose workflow is no longer open, with a 30-day grace period for snapshots written before the ever-saved marker existed.
* **Save As forks identity:** Saving the workflow under a new name starts a fresh identity without the checkpoint, so Clear/Reset in the copy never affects the original workflow's snapshot or uploads.
* **Member parameters in the snapshot:** The Queuer is the control centre rather than a member or generic node, and its `delay_sec`, `uniform_max_side`, `target_max_side`, and `proportional_only` values are stored in its snapshot section, with the snapshot authoritative (`index` is progress and `total` is a linked input, so neither is stored). Editing one writes the live snapshot, so reopening an unsaved workflow restores your last values instead of the widget values saved in the workflow file. Saving a checkpoint (💾) freezes a copy; editing afterwards changes only the live values, and loading the checkpoint (🚩) restores the frozen ones. Reset clears the stored parameters with the snapshot and returns authority to the current widget values.

## Prompt slot (txt2img)

Connect a Loader `PROMPTS` output to the `prompts` input. The prompt count joins the longest-slot total (the info area first line ends `| Prompts: N`, and Total on the second line includes them), prompts wrap like image slots, and the single `PROMPT` output carries the current prompt text to your text encoder. Pure txt2img (no image slot), reference image plus prompt sequence, and image sequence plus prompt sequence all follow the same wrap rule. There is no seed or negative-prompt output: seed stays with your seed node, a fixed negative prompt with a third-party node, and a negative sequence can use a second Loader and Queuer prompt path of your own wiring. Checkpoint resume covers prompt batches the same way as image batches. `Prompts: N` is the merged total of every prompt JSON directly inside the Loader's selected prompt folder; selecting one file as the editor's current file does not narrow the sequence to that file, so keep unrelated projects in separate prompt folders or subfolders and select the project folder to run.

## All-purpose batch scenarios

Image slots plus the `prompts` slot cover pure txt2img (no image slot), single/multiple references with a single prompt or a prompt sequence, and single/multiple reference sequences with a single prompt or a prompt sequence — nine combinations, one wrap rule, one checkpoint. Total is the longest of the image slots and the prompt count.
