# ImageSeq Loader User Guide (English)

![ImageSeq Loader node UI](../assets/imgseq_loader_ui.png)

## 1. Role and Core Functionality
**ImageSeq Loader** (node `ImageSeqLoader`, category `image/sequencer`) is the sequence entry and file-list generator node in **ComfyUI-ImageSequencer**. It scans a target directory or accepts uploaded/dropped images, filters and sorts them, and outputs a structured sequence JSON string, image count, normalized directory path, and—when enabled via `output_method`—an `IMAGE` output.

---

## 2. Interface, Slots, and Parameters

### 2.1 Output Slots
* **SEQUENCE (`STRING`):** JSON-encoded list of sequence item objects containing `index`, `path`, `source_dir`, `filename`, `source_type`, and `size_bytes` (used by default with no `IMAGE` output unless configured otherwise).
* **IMAGE (`IMAGE`):** Outputs image tensors when `output_method` is set to image mode; requires consistent image resolution across loaded items (a red warning is shown if a resolution mismatch is detected, recommending `SEQUENCE` or resizing before loading).
* **TOTAL (`INT`):** Total number of matched images in the current sequence. Wiring it directly to an ImageSeq Timer `total_images` makes the Timer follow this count (see the Timer guide).
* **DIRECTORY (`STRING`):** Normalized target directory path using forward slashes (`/`).

### 2.2 Parameters (Widgets)
* **output_method (Dropdown):** `sequence` (default) or `image`. The inactive `IMAGE`/`SEQUENCE` output is greyed and refuses new links, so the wrong output cannot be wired for the mode; switching the method never disconnects an existing link, and a still-connected inactive output blocks the run with an explicit error until disconnected or the method is switched back.
* **directory (`STRING`):** Target directory path; can be typed directly, populated via folder selection/browsing, set after uploading files/folders, or combined using `@` path syntax.
* **include_subfolders (`BOOLEAN`):** Controls whether subfolders are scanned recursively; defaults to `false`.
  * If the folder root has no images but subfolders do and `include_subfolders` is off, the Loader warns `No images in the folder root. N image(s) found in subfolders.` and shows an **Include subfolders & reload** button; clicking it turns `include_subfolders` on and reloads the same folder. Unreferenced scoped uploads are cleaned up on reload so `input/iseq` does not accumulate stale copies.
* **file_types (Dropdown):** Filters image files by extension: `all`, `png`, `jpg`, `webp`, `bmp`, `gif`, `tiff` (default: `all`).
* **sort_order (Dropdown):** Controls image ordering: `natural`, `name`, `type`, `size`, `modified_time` (default: `natural`).

### 2.3 Custom Controls and Status Area
* **On-node introduction:**
- **SEQUENCE / IMAGE:** File list only; no images are actually loaded / Batch tensor; requires matching image dimensions.
- **Select files / folder / Drag & drop:** Direct access when available; otherwise, scoped upload to ComfyUI/input.
- **Select Native / Server folder:** Opens the system folder picker / Browses server folders within the node.
* **Drop Zone & Status Banner:** Accepts dropped image files or folders (light-blue dashed border; empty-state text is muted grey). While images load it shows `Images loading...`, then `N images loaded` (e.g. `5 images loaded`); empty shows `Drag & drop folder / files here`, and problems show `⚠️` error/warning notices.
* **Reload Button (Dark Green Arrow on Right):** Enabled when a previous sequence snapshot was saved during `Clear`; clicking restores that snapshot and consumes the pending-clear marker.
* **Browse... Menu:**
  * **Select files...:** Reads selected files in place when their real path is available; otherwise uploads them to this workflow's scoped upload folder.
  * **Select folder...:** Same in-place-first rule for a selected folder (respecting `include_subfolders`).
  * **Select Native folder...:** Opens the system folder picker on the server machine. The status area stays quiet while you pick; cancelling loads nothing, and when the picker is unavailable, fails, or the browser is remote, the inline server directory browser opens instead with the reason shown.
  * **Select Server folder...:** Opens the inline server directory browser directly, without uploading. Whichever source you choose, loading then shows `Images loading...` until `N images loaded`.
* **Rescan:** Re-scans the current `directory` with active filter and sort parameters.
* **Clear:** Two-stage clear. The first click marks the sequence **pending** (full file list kept in the workflow snapshot, Reload lights up); the second click removes it for good and cleans up that pending sequence's scoped uploads (files still used by the current sequence are kept). Queuer Reset never clears the Loader sequence or pending list.
* **Hint Area / Warning Banner / Server Browser Drawer:** Shows usage notes and warning alerts (styled with a translucent yellow background and `10.5px` red text), or switches to a path bar (`GO`, `✓`, `✕`) and directory list (`..` and subfolders) when browsing server folders.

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
* **Uploads & Remote Sessions:** `Select files...`, `Select folder...`, and drag-and-drop upload files into the server's `input` directory; remote browser sessions cannot directly read arbitrary local client paths, and `Select Native folder...` falls back to server directory browsing (with the reason shown) in remote environments, while `Select Server folder...` opens that browser directly.
* **Member vs generic:** A Loader wired into a Queuer slot is a member node and its list/pending state lives in the snapshot. An unconnected Loader is generic: it rescans its `directory` widget after reload and stores no file list in the workflow file, so shared workflows carry no paths.
* **Member parameters in the snapshot:** When this node is a member, `directory`, `include_subfolders`, `file_types`, `sort_order`, and `output_method` are stored in its snapshot section and the snapshot is authoritative. Editing one writes the live snapshot (text edits are coalesced), so reopening an unsaved workflow restores your last values instead of the widget values saved in the workflow file. Saving a checkpoint (💾) freezes a copy; editing afterwards changes only the live values, and loading the checkpoint (🚩) restores the frozen ones. Reset clears the snapshot and returns authority to the current widget values. A generic (unconnected) node never reads or writes these snapshot parameters and keeps native ComfyUI widget behaviour. Disconnecting stops snapshot writes and keeps the last value; reconnecting as a member makes the snapshot authoritative again. Linked inputs always win and are never stored.
* **Checkpoint sequence restore:** Loading a checkpoint (🚩) restores the frozen parameters and, if the live sequence was emptied (for example by accidentally turning `include_subfolders` off for a subfolder sequence), rebuilds the sequence from the frozen checkpoint manifest and revalidates it against the folder, so the Loader shows the sequence again instead of reporting none while the Queuer shows the checkpoint ready.
* **Change Detection Granularity:** `IS_CHANGED` hashes `directory`, `include_subfolders`, `file_types`, `sort_order`, and the target directory's `st_mtime_ns` and top-level entry count; deep subfolder changes may require clicking `Rescan`.