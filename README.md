\# 🎞️ ComfyUI ImageSequencer



!\[Version](https://img.shields.io/badge/version-1.0.0--beta-blue)

!\[License](https://img.shields.io/badge/license-MIT-green)

!\[ComfyUI](https://img.shields.io/badge/ComfyUI-custom%20node-orange)

!\[Platform](https://img.shields.io/badge/platform-web%20%2F%20canvas-lightgrey)

!\[Status](https://img.shields.io/badge/status-private%20WIP-red)



<p align="center">

&#x20; <img src="assets/panel\_preview.png" alt="Image Sequencer Panel Preview"><br>

&#x20; <sub><i>Four-row DOM panel: status bar, directory row, navigation row, and dual thumbnails.</i></sub>

</p>



> \*\*Private Project — Currently in Development\*\*

> This repository is private and under active development. APIs, node structures, and file persistence formats may change without notice. Do not use in production until the first stable release.



A lightweight image sequence processing engine for ComfyUI. Scans a folder, sorts images naturally, and loads them one by one. Supports graceful stop with progress persistence, so you can resume from where you left off.



\---



\## 📌 Where to Find It

Right-click the canvas → \*\*image/sequencer\*\*, or search \*\*`Image Sequencer`\*\*.



\---



\## ✨ Features



\* 📂 \*\*Folder Scanning\*\*: Scans a directory, natural sort, loads images one by one.

\* 🖼️ \*\*Dual Thumbnails\*\*: Preview current and next images directly in the node.

\* 💾 \*\*Progress Persistence\*\*: Automatically saves your position in `localStorage`.

\* ⏸️ \*\*Graceful Stop\*\*: Stop waits for the current image to finish before halting. (V2)

\* 📊 \*\*Batch Ready\*\*: `TOTAL` output can connect directly to Batch Image Timer.

\* 🎭 \*\*Alpha Channel Support\*\*: `MASK` output follows ComfyUI's official LoadImage spec.



\---



\## 🚀 Usage \& Interactions



1\. Add \*\*Image Sequencer\*\* to your graph.

2\. Click \*\*Browse\*\* to pick a folder, or type the path into the `directory` widget.

3\. Use \*\*Prev\*\* / \*\*Next\*\* to navigate without queuing.

4\. Click \*\*Queue all\*\* to start. After execution, `index` automatically advances.

5\. \*(V2)\* Click \*\*Stop\*\* to gracefully stop after the current image finishes.



The DOM panel has \*\*four zones\*\*:



| Zone | Interaction |

|---|---|

| \*\*1. Status Bar\*\* | Displays current state (IDLE / STOPPING / COMPLETED). Includes `Queue all`, `Stop`, `Continue`, `Restart` buttons. |

| \*\*2. Directory Row\*\* | Displays current path. \*\*Browse\*\* opens the directory picker; \*\*Rescan\*\* re-scans the current path. |

| \*\*3. Navigation Row\*\* | \*\*Prev\*\* / \*\*Next\*\* modifies the `index` widget without queuing. Displays current index and filename. |

| \*\*4. Thumbnails\*\* | Visual preview of the current and next images. |



\---



\## 📦 Installation



> \*\*Note:\*\* This node relies strictly on ComfyUI's native dependencies (`PIL`, `numpy`, `torch`, `aiohttp`). No external Python dependencies or `requirements.txt` are required.



\### Manual Installation (Git Clone)

1\. Navigate to your ComfyUI `custom\_nodes` directory:

&#x20;  ```bash

&#x20;  cd ComfyUI/custom\_nodes

&#x20;  ```

2\. Clone this repository:

&#x20;  ```bash

&#x20;  git clone https://github.com/hermankwan/ComfyUI-ImageSequencer

&#x20;  ```

3\. Restart your ComfyUI instance.



\---



\## 📋 Node Parameters



| Parameter | Type | Default | Description |

| :--- | :--- | :--- | :--- |

| `directory` | STRING | `""` | Folder path. Can be typed or set via Browse. |

| `index` | INT | `0` | Current index. Modified by Prev/Next. |

| `sort\_order` | COMBO | `natural` | Sorting method: `natural`, `mtime`, `name`, `size`. |

| `file\_types` | COMBO | `all` | Filter: `all`, `png`, `jpg`, `webp`, `bmp`, `gif`, `tiff`. |

| `include\_subdirs` | BOOLEAN | `False` | Whether to recurse into subdirectories. |



\---



\## 🔌 Outputs



| Output | Type | Description |

| :--- | :--- | :--- |

| `IMAGE` | IMAGE | Current image tensor. |

| `MASK` | MASK | Alpha channel (or 64x64 zero tensor if no alpha). |

| `FILENAME` | STRING | Current filename (with extension, no path). |

| `TOTAL` | INT | Total image count in the folder. |



\---



\## 💡 How It Works



\### Architecture \& Persistence

See `docs/ARCHITECTURE.md` for the full technical contract (states, events, persistence schema, route contracts).



\* \*\*Frontend-driven auto-queue\*\*: Python node has no cross-execution state.

\* \*\*localStorage persistence\*\*: `ISeq.lastDir`, `ISeq.progress.<workflowId>.<nodeId>`

\* \*\*Four-state memory machine\*\*: `IDLE` / `AUTO\_RUNNING` / `STOPPING` / `ABORTED`

\* \*\*Three-state persistence\*\*: `IDLE` / `STOPPED` / `COMPLETED`



\### Graceful Stop \& Resume

When you click \*\*Stop\*\* (V2), the node finishes processing the current image before halting. The snapshot is saved with `status: "STOPPED"` and the next index. On next load, the UI displays a recovery banner: `⏸ 上次停在第 N / total 张`.



\---



\## ⚠️ Known Limitations (V1)



\* \*\*Auto-queue is not yet active\*\*: V1 `Queue all` executes the workflow exactly once per click. Continuous execution arrives in V2.

\* \*\*Stop button is hidden in V1\*\*: Since there is no continuous run yet, the `STOPPING` state is structurally present but not triggerable.

\* \*\*localStorage tied to browser\*\*: Progress is lost if you switch browsers or clear cache. This is accepted for V1.



\---



\## 📋 Changelog



\### v1.0.0-beta (Current)

\* \*\*Initial V1 Release\*\*: Folder scan, natural sort, subdirectory recursion, dual thumbnails, navigation, localStorage snapshot, and recovery UI.

\* \*\*Python Backend\*\*: `/iseq/list`, `/iseq/browse`, `/iseq/thumb` routes.

\* \*\*Frontend Modules\*\*: `state.js`, `api.js`, `dom.js`, `timer.js`, `queue.js` (empty shells).



\---



\## 📄 License



This project is licensed under the MIT License - see the \[LICENSE](LICENSE) file for details.

