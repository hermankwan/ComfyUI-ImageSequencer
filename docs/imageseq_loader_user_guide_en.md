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
* **output_method (Dropdown):** Selects the output mode (such as `sequence` or `image`), defaulting to `SEQUENCE` without `IMAGE` output.

### 2.3 Custom Controls and Status Area
* **Drop Zone & Status Banner:** Accepts dropped image files or folders; displays messages such as `5 images loaded` or `36 images loaded`, `No folder or files selected`, or `⚠️` error/warning notices.
* **Reload Button (Dark Green Arrow on Right):** Enabled when a previous sequence snapshot was saved during `Clear`; clicking restores that snapshot and consumes the pending-clear marker.
* **Browse... Menu:**
  * **Select Files...:** Uploads selected image files to the ComfyUI input upload directory.
  * **Select Folder...:** Uploads images from a selected local folder to the ComfyUI input upload directory (respecting `include_subfolders`).
  * **Native / Server Folder...:** Attempts a native folder picker on local hosts, or opens the inline server directory browser without uploading when unavailable or running remotely.
* **Rescan:** Re-scans the current `directory` with active filter and sort parameters.
* **Clear:** Clears the current sequence state and records the previous sequence in a two-stage pending-clear snapshot across local storage, node properties, and the backend store.
* **Hint Area / Warning Banner / Server Browser Drawer:** Shows usage notes and warning alerts (styled with a translucent yellow background and `10.5px` red text), or switches to a path bar (`GO`, `✓`, `✕`) and directory list (`..` and subfolders) when browsing server folders.

---

## 3. Package Specificity, Third-Party Compatibility, and Limitations

### 3.1 Package Specificity
* `SEQUENCE` outputs a custom JSON array schema tailored for downstream nodes such as **ImageSeq Queuer**.
* Uploaded files are placed under `ComfyUI/input/iseq_uploads/node_<id>` (when a node ID is present) or the input upload folder and integrate with sequence snapshot persistence and reload behavior.

### 3.2 Third-Party Compatibility
* `IMAGE`, `TOTAL` (`INT`), and `DIRECTORY` (`STRING`) connect with compatible built-in or third-party workflow nodes (`IMAGE` requires uniform resolution).
* `SEQUENCE` is a JSON-formatted `STRING` rather than a raw file-path list, so third-party nodes expecting plain path lists will not consume it directly.

### 3.3 Current Limitations
* **Resolution Consistency for `IMAGE` Output:** `IMAGE` output requires consistent resolution across loaded images; if a resolution mismatch is detected, use `SEQUENCE` instead or resize images before loading.
* **Uploads & Remote Sessions:** `Select Files...`, `Select Folder...`, and drag-and-drop upload files into the server's `input` directory; remote browser sessions cannot directly read arbitrary local client paths, and `Native / Server Folder...` falls back to server directory browsing in remote environments.
* **Two-Stage Clear Behavior:** `Clear` defers deleting previously uploaded files until a subsequent `Clear` removes files that were marked earlier and are not part of the active sequence; check the reload state if you run repeated clear/load cycles.
* **Change Detection Granularity:** `IS_CHANGED` hashes `directory`, `include_subfolders`, `file_types`, `sort_order`, and the target directory's `st_mtime_ns` and top-level entry count; deep subfolder changes may require clicking `Rescan`.