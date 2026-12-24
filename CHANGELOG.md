# Changelog

## 1.0.5

Member parameters in the snapshot, interface preparation, and restore fixes.

### Added
- Member node parameters are stored in the snapshot and frozen with the checkpoint: reopening an unsaved workflow restores the values you last set (Saver `format` included), loading a checkpoint restores the frozen values, and Reset returns authority to the widget values. Generic (unconnected) nodes keep native ComfyUI behaviour.
- Closing a never-saved workflow tab deletes its snapshot, Viewer cache, and scoped uploads instead of leaving an orphan snapshot behind; refreshing or crash-restoring keeps them, and snapshots of ever-saved workflows are always retained. The host has no public close hook, so close detection polls the host workflow list (removal from the list, after the host unsaved-changes prompt, is the discard signal); when that list is unavailable, a startup sweep is the fallback and removes never-saved snapshots whose workflow is no longer open. Snapshots written before the ever-saved marker existed get a 30-day grace period before the sweep may remove them, so a saved workflow that predates the marker is not mistaken for an orphan.
- When a selected folder has no images in its root but images in subfolders and `include_subfolders` is off, the Loader warns `No images in the folder root. N image(s) found in subfolders.` and shows an **Include subfolders & reload** button; clicking it (explicit user action) turns `include_subfolders` on and reloads the same folder. Unreferenced scoped uploads are cleaned up on reload so `input/iseq` does not accumulate stale copies.
- Confirming a moved or changed sequence at checkpoint load is now persisted in the snapshot (checkpoint identity plus manifest signature), so refreshing or reopening does not ask again for the same sequence; any further change asks again. (In 1.0.4 the confirmation was remembered only for the rest of the session.)

### Changed
- Queuer six fixed inputs become five mixed `sequence / image_1..5` slots (outputs `IMAGE_1..5`): each accepts a Loader `SEQUENCE` output or any `IMAGE` single/batch output, detected automatically; an unsupported connected type warns and disables `Queue all`. Slot summary follows the connected type (`s1=54; i2=1`). The `max_total` input is renamed `total` (still an optional cap; `MAX_TOTAL` output unchanged). Plain JSON arrays of file paths are now accepted as sequences, as documented. **Upgrading:** if you have a saved checkpoint, keep your existing nodes and resume from it as usual — checkpoints carry over. If you have no saved checkpoint, it is strongly recommended to delete old ImageSequencer nodes and add fresh ones instead of relying on old-workflow migration.
- Loader outputs are reordered to `SEQUENCE`, `IMAGE`, `TOTAL`, `DIRECTORY` (mechanism unchanged), and `output_method` is now the first Loader parameter, ahead of `directory`; old workflows keep their values. Loader, Queuer and Saver default to width 370, Loader and Queuer to height 520, and Saver to height 636, the same in Legacy and Nodes 2.0.
- Loader `IMAGE` / `SEQUENCE` outputs are mutually exclusive by `output_method`: the inactive output is greyed and refuses new links. Switching the method never disconnects an existing link; a still-connected inactive output blocks the run with a clear error until disconnected or switched back.
- Queuer `IMAGE_PATH_1..3` outputs and Viewer/Saver `IMAGE_PATH` pass-through outputs are removed. Viewer and Saver `image_path` inputs are renamed `directory` and are normally wired from the Loader `DIRECTORY` output; member nodes resolve the current frame file themselves, so naming and source-size display are unchanged. Old workflows migrate on open: `directory` keeps its link, removed-output links are dropped, and `IMAGE_1..5` / `INDEX` / `MAX_TOTAL` / `REPORT` links are remapped by name.
- Saver focused tab (Image / Status / History) now also survives reopening an unsaved workflow, in both member and generic mode.
- Saver Status **Last** is the most recent saved file name from History, and **Counter** shows the effective next value the next save will use.

### Fixed
- Viewer filmstrip thumbnails no longer stick as broken after one transient load failure; the alternate side is used as a fallback and the original is retried once.
- Loading a checkpoint after `include_subfolders` was accidentally turned off for a subfolder sequence now restores the Loader sequence from the frozen checkpoint manifest as well as the frozen parameter, so the Loader and Queuer agree instead of the Loader reporting no sequence while the Queuer shows the checkpoint ready.
- Wiring the Loader `DIRECTORY` output into Viewer/Saver no longer makes Saver name files after the folder or hides the Viewer source-side file size; the current frame file is resolved from the Queuer slot, Loader sequence, and index.

## 1.0.4

Snapshot and checkpoint-restore fixes from same-day real-machine testing of 1.0.3.

### Fixed
- Loading a sequence (drag & drop, file/folder pickers, native/server folder) or saving a checkpoint could delete the live snapshot file it had just written when the workflow title hash flipped, producing a spurious "snapshot conflict" warning and, in the worst case, losing a saved checkpoint on reopen. The rename-migration deletion is removed, the actual file path returned by the server is now stored, and the backend refuses to delete a snapshot whose filename does not exactly match the requested one. If a snapshot file is ever missing mid-session, the page rebuilds it from its in-memory sections and checkpoint instead of failing with a conflict.
- Clearing a drag-&-dropped sequence once and then loading the checkpoint (🚩) could falsely report that the sequence files had changed and show progress as [0/N]: rescanning the scoped upload folder prefixed item paths with the source folder name twice (`ThemeC/ThemeC/...`). The rescan no longer double-prefixes paths (Loader Rescan had the same bug), and confirming a genuine sequence change is now remembered for the rest of the session (in memory only; refreshing or reopening asked again — persisting the confirmation in the snapshot came in 1.0.5), so the follow-up recheck no longer re-raises the warning or zeroes the displayed progress.
- Clearing any member Loader sequence once — the longest slot, a shorter slot, or several at once — now shows the same neutral amber hint (`Sequence pending (cleared). Click 🚩 to reload and resume checkpoint [x/N].`) and keeps the checkpoint progress, because the cleared sequence is intact in pending and 🚩 reloads it automatically. Previously this depended on whether the cleared Loader decided the total: clearing the longest sequence falsely warned that the image count had changed and the checkpoint could not resume, while clearing a shorter one showed nothing. The hint/warning is now decided per Loader from its sequence state, independent of slot size; the red warning remains for a genuine count change or a second Clear. Execution-time validation is unchanged.
- Chinese user guides brought back in line with the English guides (Queuer and Loader wording in particular).

## 1.0.3

Loader/Timer/Saver/Viewer/Queuer refinements from real-machine batch testing.

### Added
- Timer `passthrough` (ANY) input and `PASSTHROUGH` output: slot the Timer into any chain; it passes the value through unchanged and does not affect member detection or snapshots.
- Timer third-party total compatibility: wiring `total_images` to any node that reports an image count (for example a SequentialImageLoader-style total output, a reroute, or a math node) now counts per prompt as `[x/N]` against the wired value in generic mode. Idle shows `[0/N]` when the value can be inferred from an upstream widget or known output; otherwise it idles at `[0/0]` and the first prompt's executed return corrects the counter to `[1/N]`, after which the value is remembered for that link. The parameter is never rewritten by a wired value, disconnecting falls back to the manual value, and a wired `0` counts as a single item.
- Timer batch counting from a Loader: wiring `total_images` directly to an ImageSeq Loader `TOTAL` follows that Loader's image count (`[0/N]` idle). For an `image` batch the counter shows full `[N/N]` in running colour while running (a batch has no per-image progress to report), green on completion, and keeps `[N/N]` in yellow/red on interrupt/error; `sequence` mode counts per prompt as before. This works without a Queuer and does not enter the snapshot.
- Saver `embed_text`: optional multi-line text written to each saved file's Description only (PNG iTXt, JPEG EXIF + XMP, WebP EXIF + XMP), expanded per image. Variables include `%copyright` (expands to the © symbol itself), `%year`, `%user` (the operating-system display name of the user running ComfyUI, falling back to the account name—on a remote deployment that is the server user, and it is only expanded when you write it yourself), plus `%date`, `%time`, `%counter`, `%filename`, `%index`, and `%source_folder`. Independent of `save_workflow`; empty text writes nothing.
- Saver `REPORT` (STRING) output: a plain-text summary of **all** Image / Status / History items (not limited by the Status display-field choices), for third-party multi-text display or archive nodes.
- Queuer `Restoring...` state after refresh/reopen, with **Queue all** disabled until restoration settles, so a restoring workflow is never mistaken for a lost one.

### Changed
- Timer `total_images` now defaults to `0` and the counter starts at `[0/0]`. Whenever it is `0` and unwired, a direct run jumps the value itself to `1` and keeps it as a manual `1` (counter `[1/1]`, idle `[0/1]` after a reset, disconnecting a wire falls back to `1`) — this applies alike to the default `0`, a `0` set back by hand, and a `0` restored from an old saved workflow. Wired to a third-party total, the wired value becomes the per-prompt denominator (see Added above) and the parameter is not rewritten; member (Queuer) and direct Loader `TOTAL` wires likewise never rewrite it. Setting `N > 0` by hand keeps multi-prompt batch counting (`[0/N]`, advancing per prompt, a new round past `N`); setting it back to `0` returns the counter to `[0/0]`, and the next unlinked direct run jumps it to `1` again. A wired value falls back to the manual value (or `0` if it never auto-jumped) when disconnected, and manually connecting `total_images` while interrupted or completed re-initialises the Timer to `[0/N]` (or `[0/0]` for a third-party total that cannot be inferred yet, corrected to `[1/N]` on the first frame) with all three clocks at zero (links restored with the workflow do not trigger this, so checkpoints are preserved).
- Timer counting is decoupled from the clocks in generic mode: pausing or double-click resetting never changes `[x/N]`; a running double-click clears all three clocks and keeps counting, a stopped/completed/interrupted double-click clears clocks and count together. ETA samples only complete items inside the current clock window.
- Saver `counter` is now a starting seed only: the program never rewrites the parameter (or any other parameter widget, including `overwrite_mode` during Hold; the sole exception is the Timer zero-total jump above). The internal next value advances per saved image, is shown as Counter in Status, follows checkpoint resume, and resets when you edit the seed; `0` still disables, and a wired counter input still wins.
- Saver History uses global sequence numbers (`#1`…`#8`, next run `#9`…`#16`) and each row shows only number, filename, and time. Clicking a filename opens the image in the system viewer; right-click opens its folder; missing files stay greyed with strikethrough.
- Saver Status on **new** nodes defaults to five fields only—Last, Saved, Skipped, Progress, Counter. Existing nodes keep their saved field choices; the rest remain available in the menu.
- Loader on-node introduction rewritten, empty-state text is muted grey from creation, and the drop-zone dashed border is light blue.
- Loader status stays quiet while the native/server folder picker is open; once a source is chosen it shows `Images loading...` while loading and `N images loaded` when done, for every source (native, server, drag & drop, select files/folder). Failures still report errors.
- Queuer slot summary format is now `Slot: i1/s1=54; i2/s2=0; i3/s3=0 | Total: 54 (max)` (semicolons between slots, `|` before Total; `(auto)` / `(max)` unchanged). An idle, not-yet-run Queuer shows `[0/N]` at 0%.
- Viewer info line shows the **original** image dimensions on both A and B sides; file size is shown only when a real source file exists, never the display copy's size. Display copies themselves are unchanged.
- Registered source paths (`config/source_registry.json`) are timestamped and periodically cleaned: missing or long-unused entries are dropped (and a registered directory no longer registers every file inside it). Snapshot restore re-registers what it needs, so checkpoint resume is unaffected.

### Fixed
- Generic Viewer at the end of a chain could miss finished frames (e.g. an 8-image batch showed no image and an empty filmstrip); batch frames now arrive reliably, with workflow isolation unchanged. Same-class audit applied to generic Saver/Timer.
- Save As now forks the workflow identity reliably before any destructive action: clearing Loaders or resetting the Queuer in the new copy can no longer delete the original workflow's snapshot or scoped uploads. Destructive actions wait for identity to settle and abort if it cannot be verified.
- Switching workflows and back no longer loses a Loader's scoped-upload sequence or reports a false `output_method` warning, and the Queuer no longer shows a phantom `[1/5]` progress before anything has run.
- Refreshing after interrupting a large sequence restores much faster (image sizes are read from file headers instead of full decoding, and restore work no longer blocks the server), with the new `Restoring...` indicator covering the wait.
- Saver `counter` no longer climbs in the parameter itself across runs (two 8-image batches used to leave it at 17); see the seed change above.
- Switching to another workflow and back mid-run no longer stalls Queue All: the live run, its in-flight prompt, and the member Timer clocks/count survive node recreation, a frame that finishes while switched away is committed on return, and dispatch continues to completion (the next frame is never queued into the other workflow).

## 1.0.2

Identity, membership, snapshot, cache, and Nodes 2.0 overhaul (stages 1–7).

### Added
- Member mechanism: wiring decides management. Member nodes live in the workflow snapshot and follow checkpoints; unconnected nodes are generic and untouched by Queuer Reset.
- Five-layer identity (workflow / node / session / run / prompt) with fork detection: unsaved workflows are isolated, copies and Save As do not inherit checkpoints, renames keep identity, directory-external workflows are supported.
- Snapshot schema v2: nodeUid-keyed sections, Loader pending file list and signature, frozen member list and source-folder labels, per-node timers, version-locked writes, tiered sequence matching on checkpoint load.
- Viewer scoped cache `.iseq_cache/v2/<workflowUid>/<viewerUid>/`: only source-less images cached as bounded display copies, owner-checked exact deletion, quota eviction with placeholders, three-tier manual clearing.
- Material roots for server browsing (explicit add-root flow, one-click disable) and registered-source gating for image/thumb serving.
- Saver History tab, live `Example:` path preview line, per-node display-field configuration, `%source_folder` template variable.
- Nodes 2.0 (Vue) dombox support: panels stretch with node height in both renderers.
- Legacy migration: v1 snapshots migrate read-only, old Loader property lists are captured once then removed from the workflow file, legacy browser keys are purged, legacy `input/iseq/n<id>` sequences load with a warning and are never auto-moved or deleted.

### Changed
- Checkpoint resume continues at `index + 1`; saving is allowed only after Interrupt or natural completion; Rescan only recalibrates; Hold is a single frame-lock switch for manual re-runs.
- Queuer total is automatic (longest slot) with `max_total` as an optional cap; short slots wrap; `delay_sec` is Queue-all frame cooling only.
- Timer COMPUTE counts real execution time only; ETA shows `--:--:--` before the first frame and counts down inside frames; member Timers cannot be hand-reset. Idle Timers count `0 / 0` until a sequence is loaded (`0 / N`) or a generic run starts (`1 / 1`).
- Loader Browse menu splits `Select native folder...` (system picker; cancel is reported, unavailable/failed/remote falls back to the Server drawer with the reason, Browse shows a busy state while the dialog is open) from `Select server folder...` (in-node browser directly).
- Saver prefix has no forced suffix (default `images/%date/%source_folder`, old workflows migrated once); counter auto-increments (0 disables); saved/skipped/completed counted separately; skip counts as completed; Hold re-runs overwrite by default.
- Viewer inputs are `image_a` / `image_b` / `image_path` only: both sides direct-read against `image_path`, frame step is assigned internally (Queuer run state for members, internal counter for generic), and legacy `image_a_path` / `image_b_path` / `step` slots migrate away after configure.
- Viewer batch input expands into the filmstrip; re-running a frame replaces it in place keeping its flag; Wipe shows A left / B right, Toggle starts on A.
- Loader reads real paths in place; uploads go to a workflow/node-scoped folder with validate-then-swap; wrong `output_method` wiring blocks the run.
- All frontend HTTP goes through one wrapper; API errors carry standard HTTP status plus the `ok`/`code` body fields.
- One node failing to register no longer blocks the others; HTTP route registration retries until PromptServer is ready and reports clearly on failure.
- Packaging: `pyproject.toml` includes `routes.py` and every runtime file; dependencies declare `aiohttp` and `Pillow`; version aligned at 1.0.2.

### Fixed
- Cross-workflow contamination (Timer singleton, unconnected-node snapshot writes, single-slot unsaved identity, numeric-id upload folders, flat shared Viewer cache).
- Stop deleting every pending prompt in the ComfyUI queue; execution events now claim by prompt id.
- Natural-sort crash on mixed numeric/alpha filenames; connection-change ReferenceError; Viewer A/B helper and Loader init crashes.
- Saver user guides were copies of the Viewer guides; rewritten in English and Chinese.
- Example workflows carried personal paths and pending state; cleaned.

## 1.0.0-rc

- Checkpoint start alignment, Viewer combined metadata tooltip, Loader output-mode documentation, modular architecture refactor, three-slot Queuer with Hold last/next, Viewer A/B flags, Timer ETA smoothing, Saver template engine with info tabs.

## 0.2.5-beta

- Saver live sync and field config, unified node panels.

## 0.2.2-beta

- End-to-end Loader/Queuer/Saver/Viewer pipeline, LED Timer, subfolder-aware saving.

## 0.1.0-beta

- Initial sequence loading, natural sorting, previewing, core scaffolding.
