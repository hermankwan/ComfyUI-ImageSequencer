# ImageSeq Loader User Guide (English)

## 1. Role and Core Functionality
**ImageSeq Loader** (node `ImageSeqLoader`, category `image/sequencer`) is the sequence entry and file-list generator node in **ComfyUI-ImageSequencer**. It scans a target directory or accepts uploaded/dropped images, filters and sorts them, and outputs a structured sequence JSON string, image count, normalized directory path, and—when enabled via `output_method`—an `IMAGE` output.

---

## 2. Interface, Slots, and Parameters

### 2.1 Output Slots
* **IMAGE (`IMAGE`):** Outputs image tensors when `output_method` is set to image mode; requires consistent image resolution across loaded items (a red warning is shown if a resolution mismatch is detected, recommending `SEQUENCE` or resizing before loading).
* **SEQUENCE (`STRING`):** JSON-encoded list of sequence item objects containing `index`, `path`, `source_dir`, `filename`, `source_type`, and `size_bytes` (used by default with no `IMAGE` output unless configured otherwise).
* **TOTAL (`INT`):** Total number of matched images in the current sequence.
* **DIRECTORY (`STRING`):** Normalized target directory path using forward slashes (`/`).

### 2.2 Parameters (Widgets)
* **directory (`STRING`):** Target directory path; can be typed directly, populated via folder selection/browsing, set after uploading files/folders, or combined using `@` path syntax.
* **include_subfolders (`BOOLEAN`):** Controls whether subfolders are scanned recursively; defaults to `false`.
* **file_types (Dropdown):** Filters image files by extension: `all`, `png`, `jpg`, `webp`, `bmp`, `gif`, `tiff` (default: `all`).
* **sort_order (Dropdown):** Controls image ordering: `natural`, `name`, `type`, `size`, `modified_time` (default: `natural`).
* **output_method (Dropdown):** `sequence` (default) or `image`. Wiring the wrong output for the mode blocks the run with an explicit error instead of producing a black placeholder.

### 2.3 Custom Controls and Status Area
* **Drop Zone & Status Banner:** Accepts dropped image files or folders; displays messages such as `5 images loaded` or `36 images loaded`, `Drag & drop folder / files here`, or `⚠️` error/warning notices.
* **Reload Button (Dark Green Arrow on Right):** Enabled when a previous sequence snapshot was saved during `Clear`; clicking restores that snapshot and consumes the pending-clear marker.
* **Browse... Menu:**
  * **Select files...:** Reads selected files in place when their real path is available; otherwise uploads them to this workflow's scoped upload folder.
  * **Select folder...:** Same in-place-first rule for a selected folder (respecting `include_subfolders`).
  * **Select native folder...:** Opens the system folder picker on the server machine. Cancelling shows a status message and loads nothing; when the picker is unavailable, fails, or the browser is remote, the inline server directory browser opens instead with the reason shown.
  * **Select server folder...:** Opens the inline server directory browser directly, without uploading.
* **Rescan:** Re-scans the current `directory` with active filter and sort parameters.
* **Clear:** Two-stage clear. The first click marks the sequence **pending** (full file list kept in the workflow snapshot, Reload lights up); the second click removes it for good and deletes that Loader's whole scoped upload folder. Referenced source folders are never deleted, and a pending sequence is kept until then. Queuer Reset never clears the Loader sequence or pending list; when Reset deletes a proven-empty snapshot it also cleans residual scoped uploads as a fallback.
* **Hint Lines (fixed wording):**
  * `SEQUENCE: file list | IMAGE: batch tensor, must be same W & H size`
  * `Select files / folder / Drag & drop: read in place if the path is accessible, else scoped upload`
  * `Select native: use system picker | Select server: browse folders in-node`
* **Warning Banner / Server Browser Drawer:** Shows warning alerts (styled with a translucent yellow background and `10.5px` red text), or switches to a path bar (`GO`, `✓`, `✕`) and directory list (`..` and subfolders) when browsing server folders.

---

## 3. Package Specificity, Third-Party Compatibility, and Limitations

### 3.1 Package Specificity
* `SEQUENCE` outputs a custom JSON array schema tailored for downstream nodes such as **ImageSeq Queuer**.
* Files with a real local path are read in place, never uploaded. Only when the browser cannot expose a path are files uploaded, into the scoped folder `ComfyUI/input/iseq/<workflowUid>/<nodeUid>/<source folder>/`, so workflows never share or clear each other's uploads. Legacy `input/iseq/n<id>` sequences still load with a migration warning; nothing is moved or deleted automatically.

### 3.2 Third-Party Compatibility
* `IMAGE`, `TOTAL` (`INT`), and `DIRECTORY` (`STRING`) connect with compatible built-in or third-party workflow nodes (`IMAGE` requires uniform resolution).
* `SEQUENCE` is a JSON-formatted `STRING` rather than a raw file-path list, so third-party nodes expecting plain path lists will not consume it directly.

### 3.3 Current Limitations
* **Resolution Consistency for `IMAGE` Output:** `IMAGE` output requires consistent resolution across loaded images; if a resolution mismatch is detected, use `SEQUENCE` instead or resize images before loading.
* **Uploads & Remote Sessions:** `Select files...`, `Select folder...`, and drag-and-drop read in place when a real path is accessible and only upload (into the scoped `input/iseq/...` folder) when it is not; remote browser sessions cannot directly read arbitrary local client paths, and `Select native folder...` falls back to server directory browsing (with the reason shown) in remote environments, while `Select server folder...` opens that browser directly.
* **Member vs generic:** A Loader wired into a Queuer slot is a member node and its list/pending state lives in the snapshot. An unconnected Loader is generic: it rescans its `directory` widget after reload and stores no file list in the workflow file, so shared workflows carry no paths.
* **Change Detection Granularity:** `IS_CHANGED` hashes `directory`, `include_subfolders`, `file_types`, `sort_order`, and the target directory's `st_mtime_ns` and top-level entry count; deep subfolder changes may require clicking `Rescan`.