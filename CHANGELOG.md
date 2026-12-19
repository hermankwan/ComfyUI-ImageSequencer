# Changelog

## 1.0.2

Identity, membership, snapshot, cache, and Nodes 2.0 overhaul (stages 1–7).

### Added
- Checkpoint resume as the headline workflow: continuous snapshot persistence, Interrupt-then-save (💾), repeatable load (🚩) until Reset, resume at `index + 1`, F5/reopen/tab-switch recovery, pending-sequence auto-reload, and tiered sequence-match verification for 50–100+ image batches.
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
- Saver `Example:` row now re-pins itself when switching between the legacy canvas and Nodes 2.0 in either direction, so no page refresh is needed after a renderer hot switch.
- Release packaging excludes runtime state (`config/`, `snapshots/`, `.iseq_cache/`, `tmp/`) from both the Registry package and the release zip; `tests/` and internal architecture notes stay local and are excluded from both GitHub and the Registry package.

## 1.0.0-rc

- Checkpoint start alignment, Viewer combined metadata tooltip, Loader output-mode documentation, modular architecture refactor, three-slot Queuer with Hold last/next, Viewer A/B flags, Timer ETA smoothing, Saver template engine with info tabs.

## 0.2.5-beta

- Saver live sync and field config, unified node panels.

## 0.2.2-beta

- End-to-end Loader/Queuer/Saver/Viewer pipeline, LED Timer, subfolder-aware saving.

## 0.1.0-beta

- Initial sequence loading, natural sorting, previewing, core scaffolding.
