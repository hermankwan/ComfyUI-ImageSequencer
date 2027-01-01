// © 2027 Herman Kwan | Released under the MIT License
// web/js/nodes/loader_ui.js
// Pure view layer for ImageSeqLoader: dropzone, browse controls, hints, errors, and server browser drawer.
// @layer ui
// @version v1.1.0.20261227.4 | @date 2026-12-29 | Prompt editor resync on rebuild keeps pending Reload active

import {
  createNodeUIDOMBox,
  INITIAL_NODE_WIDTH,
  LOADER_DROPZONE_EMPTY_TEXT,
  LOADER_INITIAL_HEIGHT,
} from "../core/dombox.js";
import { pinSingleLineWidget } from "./saver_ui.js";
import { createPromptEditor } from "./prompt_editor_ui.js";

const INITIAL_NODE_W = INITIAL_NODE_WIDTH;
// Same initial height as Saver (Herman 2026-12-23), both renderers.
export const LOADER_INITIAL_NODE_H = LOADER_INITIAL_HEIGHT;
const INITIAL_NODE_H = LOADER_INITIAL_NODE_H;

// Browse menu labels in click-handler order: files, folder, native, server.
export const LOADER_BROWSE_MENU_LABELS = Object.freeze([
  "Select files...",
  "Select folder...",
  "Select Native folder...",
  "Select Server folder...",
]);
const DEFAULT_BROWSE_DIR = "";
const MONO_FONT =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
const RESOLUTION_MISMATCH_TEXT = "Resolution mismatch: use SEQUENCE or resize first.";
export const LOADER_SUBFOLDER_RELOAD_LABEL = "Include subfolders & reload";

// Status tones are the single color source for the first frame and later renders.
export const LOADER_STATUS_COLORS = Object.freeze({
  muted: "#888888",
  info: "#4a90d9",
  error: "#e57373",
});
// The resting dropzone is pale blue; drag-over deepens to the info blue.
export const LOADER_DROPZONE_BORDER = "#6fa8dc";
export const LOADER_DROPZONE_ACTIVE_BORDER = "#4a90d9";

// Finalized hints: bold lead-in flows into the body in one paragraph.
export const LOADER_HINT_SEGMENTS = [
  {
    bold: "SEQUENCE / IMAGE:",
    body: "File list only; no images are actually loaded / Batch tensor; requires matching image dimensions.",
  },
  {
    bold: "Select files / folder / Drag & drop:",
    body: "Direct access when available; otherwise, scoped upload to ComfyUI/input.",
  },
  {
    bold: "Select Native / Server folder:",
    body: "Opens the system folder picker / Browses server folders within the node.",
  },
];
export const LOADER_HINT_LINES = LOADER_HINT_SEGMENTS.map(
  (seg) => `${seg.bold} ${seg.body}`,
);
// Help lives on the control it describes, not on the prompt editor.
export const LOADER_TOOLTIPS = Object.freeze({
  SEQUENCE: "Output: File list only; no images are actually loaded.",
  IMAGE: "Output: Batch tensor; requires matching image dimensions.",
  PROMPTS: "Output: Prompt sequence from the prompt editor folder (prompts.json / single-prompt JSON); always active when prompts exist. Connect to the Queuer prompts input.",
  TOTAL: "Output: Image count, or prompt count when no images are loaded.",
  DIRECTORY: "Output: Image folder; in pure txt2img (no images, prompts loaded) the prompt folder instead, empty when that folder is named prompts. Wire to Viewer/Saver directory for %source_folder.",
  output_method: "SEQUENCE: file list only. IMAGE: batch tensor. PROMPTS is always active alongside either.",
  directory: "Image folder. Prompt JSON has its own folder, chosen with the open-folder icon in the prompt editor below.",
  include_subfolders: "Also load images from subfolders.",
  file_types: "Image file types to load.",
  sort_order: "Order of images in the sequence.",
  dropzone: "Select files / folder / Drag & drop: direct access when available; otherwise, scoped upload to ComfyUI/input.",
  browse: "Select Native folder: system folder picker. Select Server folder: browse server folders within the node.",
});
// Hints stay subordinate: muted tones, one step under the panel text.
export const LOADER_HINT_FONT_SIZE = "10px";

// --- SVG & Helper Builders ---

function createWarningTriangleSVG(size = 10.5) {
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.style.cssText = `
    display: inline-block;
    pointer-events: none;
    flex: 0 0 auto;
    vertical-align: -1px;
    margin-right: 5px;
  `;

  const tri = document.createElementNS(svgNS, "polygon");
  tri.setAttribute("points", "8,1.5 15,14 1,14");
  tri.setAttribute("fill", "#f5be18");
  tri.setAttribute("stroke", "#ffe885");
  tri.setAttribute("stroke-width", "0.9");
  tri.setAttribute("stroke-linejoin", "round");

  const stem = document.createElementNS(svgNS, "rect");
  stem.setAttribute("x", "7.2");
  stem.setAttribute("y", "5.3");
  stem.setAttribute("width", "1.6");
  stem.setAttribute("height", "4.5");
  stem.setAttribute("rx", "0.6");
  stem.setAttribute("fill", "#1d1808");

  const dot = document.createElementNS(svgNS, "circle");
  dot.setAttribute("cx", "8");
  dot.setAttribute("cy", "11.6");
  dot.setAttribute("r", "0.95");
  dot.setAttribute("fill", "#1d1808");

  svg.append(tri, stem, dot);
  return svg;
}

function createGreenReloadArrowSVG(size = 18) {
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.style.cssText = `
    display: block;
    pointer-events: none;
    flex: 0 0 auto;
  `;

  const darkGreen = "#25894a";

  const arc = document.createElementNS(svgNS, "path");
  arc.setAttribute("d", "M20.2 12.5A8.2 8.2 0 1 1 17.6 6.5");
  arc.setAttribute("fill", "none");
  arc.setAttribute("stroke", darkGreen);
  arc.setAttribute("stroke-width", "2.7");
  arc.setAttribute("stroke-linecap", "round");

  const head = document.createElementNS(svgNS, "polygon");
  head.setAttribute("points", "21.5,2.5 21.5,9.5 14.5,9.5");
  head.setAttribute("fill", darkGreen);
  head.setAttribute("stroke", darkGreen);
  head.setAttribute("stroke-width", "1");
  head.setAttribute("stroke-linejoin", "round");

  svg.append(arc, head);
  return svg;
}

function createDropdownCaretSVG(size = 14) {
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.style.cssText = `
    display: block;
    pointer-events: none;
    flex: 0 0 auto;
  `;

  const tri = document.createElementNS(svgNS, "polygon");
  tri.setAttribute("points", "3.2,5.5 12.8,5.5 8,11.5");
  tri.setAttribute("fill", "currentColor");
  tri.setAttribute("stroke", "currentColor");
  tri.setAttribute("stroke-width", "0.8");
  tri.setAttribute("stroke-linejoin", "round");

  svg.appendChild(tri);
  return svg;
}

function getIncludeSubfoldersValue(node) {
  const w = Array.isArray(node?.widgets)
    ? node.widgets.find((item) => item && item.name === "include_subfolders")
    : null;
  return Boolean(w?.value);
}

// --- Node UI Setup ---

export function setupLoaderUI(nodeType) {
  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnRemoved = nodeType.prototype.onRemoved;

  nodeType.prototype.onNodeCreated = function () {
    const r = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;

    if (node._iseqLoaderUiInitialized) return r;
    node._iseqLoaderUiInitialized = true;
    node._iseqLoaderUiDisposed = false;

    pinSingleLineWidget((node.widgets || []).find((w) => w?.name === "directory"));
    const dombox = createNodeUIDOMBox(node, {
      widgetName: "iseq_loader_dombox",
      initialWidth: INITIAL_NODE_W,
      initialHeight: INITIAL_NODE_H,
      initialHeightVue: INITIAL_NODE_H,
      initialHeightLegacy: INITIAL_NODE_H,
      upperDOM: { visible: true, flex: false },
      lowerDOM: { visible: true, flex: true },
      flushUpper: false,
      flushLower: false,
      sideGap: 10,
      bottomGap: 10,
      // Drop zone and buttons stay visible while hints and warnings scroll below this floor.
      minHeight: 150,
      // Renderer switch rebuilds host slot rows and drops the inactive
      // output grey/pointer lock; re-apply it for the new renderer.
      onRendererChange: () => node._iseqSyncLoaderOutputGrey?.(),
    });

    const { upperDOM, lowerDOM } = dombox;
    node._iseqUIDOMBox = dombox;

    const upperDOMDropRow = document.createElement("div");
    upperDOMDropRow.style.cssText = `
      display: flex;
      flex: 0 0 auto;
      align-items: stretch;
      gap: 6px;
      min-width: 0;
    `;

    const upperDOMDropZone = document.createElement("div");
    upperDOMDropZone.className = "iseq-loader-dropzone";
    upperDOMDropZone.title = LOADER_TOOLTIPS.dropzone;
    upperDOMDropZone.style.cssText = `
      flex: 1 1 auto;
      padding: 8px 11px;
      text-align: left;
      border: 2px dashed ${LOADER_DROPZONE_BORDER};
      border-radius: 4px;
      cursor: default;
      background: #1d1d1d;
      color: #888;
      font-family: ${MONO_FONT};
      min-width: 0;
      display: flex;
      align-items: center;
      transition: border-color 0.14s ease, background 0.14s ease;
    `;

    const upperDOMStatusLabel = document.createElement("div");
    upperDOMStatusLabel.style.cssText = `
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: ${LOADER_STATUS_COLORS.muted};
      font-family: ${MONO_FONT};
      font-size: 12px;
      line-height: 1.4;
      width: 100%;
    `;
    upperDOMStatusLabel.textContent = LOADER_DROPZONE_EMPTY_TEXT;
    upperDOMDropZone.appendChild(upperDOMStatusLabel);

    const upperDOMBtnReloadSeq = document.createElement("button");
    upperDOMBtnReloadSeq.type = "button";
    upperDOMBtnReloadSeq.className = "iseq-loader-reload-btn";
    upperDOMBtnReloadSeq.title = "Reload previous cleared sequence";
    upperDOMBtnReloadSeq.style.cssText = `
      flex: 0 0 36px;
      width: 36px;
      height: 36px;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: #1b2920;
      border: 1px solid #25894a;
      border-radius: 4px;
      font-size: 14px;
      line-height: 1;
      cursor: pointer;
      box-sizing: border-box;
    `;
    upperDOMBtnReloadSeq.appendChild(createGreenReloadArrowSVG(18));

    upperDOMDropRow.append(upperDOMDropZone, upperDOMBtnReloadSeq);

    const upperDOMBtnRow = document.createElement("div");
    upperDOMBtnRow.style.cssText =
      "display: flex; flex: 0 0 auto; gap: 6px; justify-content: stretch; position: relative; min-width: 0;";

    const upperDOMBrowseSplitWrap = document.createElement("div");
    upperDOMBrowseSplitWrap.style.cssText = `
      display: flex;
      flex: 2.2;
      min-width: 0;
      height: 28px;
      border: 1px solid #5a5a5a;
      border-radius: 3px;
      overflow: hidden;
      background: #353535;
    `;

    const upperDOMBrowseMain = document.createElement("button");
    upperDOMBrowseMain.type = "button";
    upperDOMBrowseMain.textContent = "Browse...";
    upperDOMBrowseMain.title = LOADER_TOOLTIPS.browse;
    upperDOMBrowseMain.style.cssText = `
      flex: 1;
      min-width: 0;
      padding: 0 8px;
      font-size: 12px;
      font-family: inherit;
      cursor: pointer;
      background: transparent;
      border: none;
      color: #e0e0e0;
      text-align: left;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    `;

    const upperDOMBrowseArrow = document.createElement("button");
    upperDOMBrowseArrow.type = "button";
    upperDOMBrowseArrow.setAttribute("aria-label", "Open browse options");
    upperDOMBrowseArrow.style.cssText = `
      width: 28px;
      flex-shrink: 0;
      padding: 0;
      font-size: 14px;
      font-family: inherit;
      cursor: pointer;
      background: #3d3d3d;
      border: none;
      border-left: 1px solid #555;
      color: #f0f0f0;
      display: flex;
      align-items: center;
      justify-content: center;
    `;
    upperDOMBrowseArrow.appendChild(createDropdownCaretSVG(14));

    const onBrowsePartEnter = (part) => () => {
      if (!node._iseqLoaderUiDisposed && !part.disabled) part.style.background = "#4a4a4a";
    };
    const onBrowsePartLeave = (part, defaultBg) => () => {
      if (!node._iseqLoaderUiDisposed) part.style.background = defaultBg;
    };

    const browseMainEnter = onBrowsePartEnter(upperDOMBrowseMain);
    const browseMainLeave = onBrowsePartLeave(upperDOMBrowseMain, "transparent");
    const browseArrowEnter = onBrowsePartEnter(upperDOMBrowseArrow);
    const browseArrowLeave = onBrowsePartLeave(upperDOMBrowseArrow, "#3d3d3d");

    upperDOMBrowseMain.addEventListener("pointerenter", browseMainEnter);
    upperDOMBrowseMain.addEventListener("pointerleave", browseMainLeave);
    upperDOMBrowseArrow.addEventListener("pointerenter", browseArrowEnter);
    upperDOMBrowseArrow.addEventListener("pointerleave", browseArrowLeave);

    upperDOMBrowseSplitWrap.append(upperDOMBrowseMain, upperDOMBrowseArrow);

    const actionRowBtnCss = `
      padding: 5px 8px;
      font-size: 12px;
      font-family: inherit;
      cursor: pointer;
      flex: 1;
      min-width: 0;
      background: #333;
      border: 1px solid #555;
      color: #ccc;
      border-radius: 3px;
      white-space: nowrap;
    `;

    const upperDOMBtnRescan = document.createElement("button");
    upperDOMBtnRescan.type = "button";
    upperDOMBtnRescan.textContent = "Rescan";
    upperDOMBtnRescan.className = "iseq-btn";
    upperDOMBtnRescan.style.cssText = actionRowBtnCss;

    const upperDOMBtnClear = document.createElement("button");
    upperDOMBtnClear.type = "button";
    upperDOMBtnClear.textContent = "Clear";
    upperDOMBtnClear.className = "iseq-btn";
    upperDOMBtnClear.style.cssText = actionRowBtnCss;

    const upperDOMBtnAddRoot = document.createElement("button");
    upperDOMBtnAddRoot.type = "button";
    upperDOMBtnAddRoot.textContent = "Add root";
    upperDOMBtnAddRoot.className = "iseq-btn";
    upperDOMBtnAddRoot.style.cssText = `${actionRowBtnCss} display: none;`;
    upperDOMBtnRow.append(
      upperDOMBrowseSplitWrap,
      upperDOMBtnRescan,
      upperDOMBtnClear,
      upperDOMBtnAddRoot,
    );

    const upperDOMFileInput = document.createElement("input");
    upperDOMFileInput.type = "file";
    upperDOMFileInput.multiple = true;
    upperDOMFileInput.accept = "image/*";
    upperDOMFileInput.style.display = "none";

    const upperDOMDirInput = document.createElement("input");
    upperDOMDirInput.type = "file";
    upperDOMDirInput.webkitdirectory = true;
    upperDOMDirInput.accept = "image/*";
    upperDOMDirInput.style.display = "none";

    upperDOM.append(
      upperDOMDropRow,
      upperDOMBtnRow,
      upperDOMFileInput,
      upperDOMDirInput,
    );

    const browseMenu = document.createElement("div");
    browseMenu.className = "iseq-loader-browse-menu";
    browseMenu.style.cssText = `
      display: none;
      position: fixed;
      background: #000000;
      border: 1px solid #444;
      border-radius: 6px;
      flex-direction: column;
      padding: 3px 0;
      z-index: 9999;
      box-shadow: 0 6px 14px rgba(0, 0, 0, 0.55);
      min-width: 185px;
      font-family: inherit;
    `;

    const stopMenuPropagation = (e) => e.stopPropagation();
    for (const ev of ["pointerdown", "mousedown", "click", "dblclick", "wheel"]) {
      browseMenu.addEventListener(ev, stopMenuPropagation);
    }

    const menuItemListeners = [];
    const styleMenuButton = (btn) => {
      btn.type = "button";
      btn.style.cssText = `
        padding: 6px 10px;
        background: transparent;
        border: none;
        color: #e6e6e6;
        text-align: left;
        cursor: pointer;
        font-size: 12px;
        font-family: inherit;
        white-space: nowrap;
      `;
      const onEnter = () => {
        btn.style.background = "#2a2a2a";
        btn.style.color = "#ffffff";
      };
      const onLeave = () => {
        btn.style.background = "transparent";
        btn.style.color = "#e6e6e6";
      };
      btn.addEventListener("pointerenter", onEnter);
      btn.addEventListener("pointerleave", onLeave);
      menuItemListeners.push({ btn, onEnter, onLeave });
    };

    const btnSelectFiles = document.createElement("button");
    btnSelectFiles.textContent = LOADER_BROWSE_MENU_LABELS[0];
    styleMenuButton(btnSelectFiles);

    const btnSelectFolder = document.createElement("button");
    btnSelectFolder.textContent = LOADER_BROWSE_MENU_LABELS[1];
    styleMenuButton(btnSelectFolder);

    const btnNativeFolder = document.createElement("button");
    btnNativeFolder.textContent = LOADER_BROWSE_MENU_LABELS[2];
    btnNativeFolder.title = "System folder picker on the server machine.";
    styleMenuButton(btnNativeFolder);

    const btnServerFolder = document.createElement("button");
    btnServerFolder.textContent = LOADER_BROWSE_MENU_LABELS[3];
    btnServerFolder.title = "Browse server folders inside this node.";
    styleMenuButton(btnServerFolder);

    browseMenu.append(btnSelectFiles, btnSelectFolder, btnNativeFolder, btnServerFolder);
    document.body.appendChild(browseMenu);
    node._iseqLoaderBrowseMenu = browseMenu;

    lowerDOM.style.flexDirection = "column";
    lowerDOM.style.alignItems = "stretch";
    lowerDOM.style.justifyContent = "flex-start";
    lowerDOM.style.padding = "8px 10px 10px";
    lowerDOM.style.fontFamily = "inherit";
    lowerDOM.style.fontSize = "11.5px";
    lowerDOM.style.lineHeight = "1.4";
    lowerDOM.style.color = "#8e8e8e";

    const lowerDOMHintWrap = document.createElement("div");
    lowerDOMHintWrap.style.cssText = `
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 7px;
      flex: 0 0 auto;
      width: 100%;
      min-width: 0;
      font-size: ${LOADER_HINT_FONT_SIZE};
      line-height: 1.45;
      color: #7a7a7a;
      pointer-events: none;
    `;

    const makeBold = (text) => {
      const strong = document.createElement("strong");
      strong.textContent = text;
      strong.style.cssText = "font-weight: 600; color: #8f8f8f;";
      return strong;
    };

    const buildBulletRow = (segment) => {
      const row = document.createElement("div");
      row.style.cssText = `
        display: flex;
        align-items: flex-start;
        gap: 6px;
        width: 100%;
        min-width: 0;
      `;

      const bullet = document.createElement("span");
      bullet.textContent = "•";
      bullet.style.cssText = "flex: 0 0 auto; line-height: 1.4;";

      const textCol = document.createElement("div");
      textCol.style.cssText = `
        flex: 1 1 auto;
        min-width: 0;
        overflow-wrap: break-word;
        word-break: normal;
      `;

      textCol.append(
        makeBold(segment.bold),
        document.createTextNode(` ${segment.body}`),
      );

      row.append(bullet, textCol);
      return row;
    };

    lowerDOMHintWrap.append(...LOADER_HINT_SEGMENTS.map(buildBulletRow));
    // Hints moved to tooltips; the lower container now hosts the prompt editor.
    lowerDOMHintWrap.style.display = "none";
    const promptEditor = createPromptEditor({
      onAction: (action, payload) => node.onPromptEditorAction?.(action, payload),
    });
    node._iseqPromptEditor = promptEditor;
    node.setPromptEditorState = (state) => promptEditor.setState(state);
    // A rebuilt editor (renderer remount) starts blank; resync it from
    // logic state so a pending prompt Clear keeps Reload active.
    void node._iseqRefreshPrompts?.();
    node.followPromptEditor = (frameIndex) => promptEditor.followPrompt(frameIndex);

    // No reserved blank: the prompt field fills this space until a warning shows.
    const lowerDOMWarnZone = document.createElement("div");
    lowerDOMWarnZone.className = "iseq-loader-warn-zone";
    lowerDOMWarnZone.style.cssText = `
      flex: 0 0 auto;
      min-height: 0;
      width: 100%;
      min-width: 0;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 5px;
      box-sizing: border-box;
    `;

    const lowerDOMErrorBox = document.createElement("div");
    lowerDOMErrorBox.className = "iseq-loader-error-box";
    lowerDOMErrorBox.style.cssText = `
      display: none;
      flex: 0 1 auto;
      align-items: flex-start;
      gap: 6px;
      width: 100%;
      min-height: 22px;
      max-height: 100%;
      overflow-y: auto;
      scrollbar-width: thin;
      padding: 4px 7px;
      background: rgba(245, 190, 24, 0.08);
      border-left: 2px solid #e0b238;
      color: #e55365;
      font-family: ${MONO_FONT};
      font-size: 10.5px;
      line-height: 1.32;
      white-space: pre-line;
      overflow-wrap: anywhere;
      box-sizing: border-box;
      pointer-events: none;
    `;
    const errorIcon = document.createElement("span");
    errorIcon.textContent = "⚠";
    errorIcon.style.cssText = `
      flex: 0 0 auto;
      font-size: 10.5px;
      line-height: 1.32;
      color: #f5b921;
      transform: translateY(0.5px);
    `;
    const errorText = document.createElement("span");
    errorText.style.cssText = `
      flex: 1 1 auto;
      min-width: 0;
    `;
    lowerDOMErrorBox.append(errorIcon, errorText);

    const lowerDOMBrowserDrawer = document.createElement("div");
    lowerDOMBrowserDrawer.style.cssText = `
      display: none;
      flex-direction: column;
      gap: 5px;
      flex: 1 1 auto;
      min-height: 0;
      width: 100%;
      overflow: hidden;
      color: #ddd;
      font-size: 12px;
      line-height: 1.35;
    `;

    const lowerDOMBtnSubfolderReload = document.createElement("button");
    lowerDOMBtnSubfolderReload.type = "button";
    lowerDOMBtnSubfolderReload.textContent = LOADER_SUBFOLDER_RELOAD_LABEL;
    lowerDOMBtnSubfolderReload.className = "iseq-btn iseq-loader-subfolder-reload-btn";
    lowerDOMBtnSubfolderReload.style.cssText = `
      display: none;
      flex: 0 0 auto;
      padding: 4px 8px;
      font-size: 11px;
      font-family: inherit;
      cursor: pointer;
      background: #333;
      border: 1px solid #555;
      color: #ccc;
      border-radius: 3px;
      white-space: nowrap;
    `;
    lowerDOMWarnZone.append(lowerDOMErrorBox, lowerDOMBtnSubfolderReload);
    lowerDOM.append(
      lowerDOMHintWrap,
      promptEditor.element,
      lowerDOMWarnZone,
      lowerDOMBrowserDrawer,
    );

    let drawerActive = false;
    // Empty warn zone takes no space/gap: prompt field fills to the bottom.
    const syncWarnZone = () => {
      const show = !drawerActive && (
        lowerDOMErrorBox.style.display === "flex" ||
        lowerDOMBtnSubfolderReload.style.display !== "none"
      );
      lowerDOMWarnZone.style.display = show ? "flex" : "none";
    };
    let lastBrowseData = null;
    let lastOnPickDir = null;

    const setDrawerActiveState = (active) => {
      if (node._iseqLoaderUiDisposed) return;
      const wasActive = drawerActive;
      drawerActive = !!active;
      lowerDOMHintWrap.style.display = "none";
      promptEditor.element.style.display = drawerActive ? "none" : "flex";
      if (drawerActive) {
        lowerDOMErrorBox.style.display = "none";
      } else if (typeof node._iseqSyncDiagnostics === "function") {
        node._iseqSyncDiagnostics();
      }
      lowerDOMBrowserDrawer.style.display = drawerActive ? "flex" : "none";
      syncWarnZone();
      // Every close path restores the loaded count instead of browsing text.
      if (wasActive && !drawerActive) node._iseqRestoreLoaderStatus?.();
    };

    setDrawerActiveState(false);

    node.setErrorMessage = function (message = "") {
      if (node._iseqLoaderUiDisposed) return;
      const cleanMsg = String(message || "").trim();
      if (!drawerActive && cleanMsg) {
        lowerDOMErrorBox.style.display = "flex";
        errorText.textContent = cleanMsg;
        lowerDOMErrorBox.title = cleanMsg;
      } else {
        lowerDOMErrorBox.style.display = "none";
        errorText.textContent = "";
        lowerDOMErrorBox.title = "";
      }
      syncWarnZone();
      if (node.graph && typeof node.graph.setDirtyCanvas === "function") {
        node.graph.setDirtyCanvas(true, true);
      }
    };

    node.setResolutionMismatchWarning = function (mismatch) {
      node.setErrorMessage(mismatch ? RESOLUTION_MISMATCH_TEXT : "");
    };

    node.setBrowserDrawerActive = function (active) {
      setDrawerActiveState(active);
    };

    // Busy state while the system dialog is open; blocks repeat Browse clicks.
    node.setNativePickBusy = function (busy) {
      if (node._iseqLoaderUiDisposed) return;
      const active = !!busy;
      upperDOMBrowseMain.disabled = active;
      upperDOMBrowseArrow.disabled = active;
      upperDOMBrowseMain.textContent = active ? "Picking folder..." : "Browse...";
      upperDOMBrowseMain.title = active
        ? "Native folder picker is open on the server machine"
        : LOADER_TOOLTIPS.browse;
      upperDOMBrowseSplitWrap.style.opacity = active ? "0.55" : "1";
      upperDOMBrowseSplitWrap.style.cursor = active ? "wait" : "";
      if (active) closeMenu();
    };

    node.setReloadAvailable = function (available, titleText = "") {
      if (node._iseqLoaderUiDisposed) return;
      const enabled = !!available;
      upperDOMBtnReloadSeq.disabled = !enabled;
      upperDOMBtnReloadSeq.style.pointerEvents = enabled ? "auto" : "none";
      upperDOMBtnReloadSeq.style.opacity = enabled ? "1" : "0.38";
      upperDOMBtnReloadSeq.style.cursor = enabled ? "pointer" : "not-allowed";
      upperDOMBtnReloadSeq.style.background = enabled ? "#1b2920" : "#262626";
      upperDOMBtnReloadSeq.style.borderColor = enabled ? "#25894a" : "#444";
      upperDOMBtnReloadSeq.title =
        titleText ||
        (enabled
          ? "Reload previous cleared sequence"
          : "No previous cleared sequence to reload");
    };

    node.setReloadAvailable(false);

    // Immediate feedback while Clear's upload/snapshot cleanup finishes in
    // the background; the sequence itself is already gone from the node.
    node.setClearBusy = function (busy) {
      if (node._iseqLoaderUiDisposed) return;
      const active = !!busy;
      upperDOMBtnClear.disabled = active;
      upperDOMBtnClear.textContent = active ? "Clearing..." : "Clear";
      upperDOMBtnClear.style.opacity = active ? "0.55" : "1";
      upperDOMBtnClear.style.cursor = active ? "wait" : "";
      upperDOMBtnRescan.disabled = active;
    };

    // The Add root button only renders the logic offer and forwards the click.
    node.setAddRootAvailable = function (dir = "") {
      if (node._iseqLoaderUiDisposed) return;
      const cleanDir = String(dir || "");
      upperDOMBtnAddRoot.style.display = cleanDir ? "" : "none";
      upperDOMBtnAddRoot.title = cleanDir
        ? `Add as material root and retry: ${cleanDir}`
        : "";
    };
    // Shown only when the folder root is empty but subfolders hold images.
    node.setSubfolderReloadAvailable = function (count = 0) {
      if (node._iseqLoaderUiDisposed) return;
      const n = Math.max(0, Math.floor(Number(count) || 0));
      lowerDOMBtnSubfolderReload.style.display = n > 0 ? "" : "none";
      lowerDOMBtnSubfolderReload.title = n > 0
        ? `${n} image(s) in subfolders; turn on include_subfolders and reload this folder`
        : "";
      syncWarnZone();
    };
    const onSubfolderReloadClick = (e) => {
      e.stopPropagation();
      node.onIncludeSubfoldersReloadClicked?.();
    };
    lowerDOMBtnSubfolderReload.addEventListener("click", onSubfolderReloadClick);

    const onAddRootClick = (e) => {
      e.stopPropagation();
      node.onAddMaterialRootClicked?.();
    };
    upperDOMBtnAddRoot.addEventListener("click", onAddRootClick);

    const closeMenu = () => {
      browseMenu.style.display = "none";
    };

    const onWindowScrollCloseMenu = (e) => {
      if (browseMenu.style.display !== "flex") return;
      if (e?.target && browseMenu.contains(e.target)) return;
      closeMenu();
    };

    const onReloadClick = (e) => {
      if (node._iseqLoaderUiDisposed) return;
      e.stopPropagation();
      closeMenu();
      setDrawerActiveState(false);
      if (upperDOMBtnReloadSeq.disabled) return;
      if (typeof node.onReloadSequenceClicked === "function") {
        node.onReloadSequenceClicked();
      }
    };
    upperDOMBtnReloadSeq.addEventListener("click", onReloadClick);

    const openMenuAt = (anchorEl) => {
      if (node._iseqLoaderUiDisposed) return;
      const targetRect = anchorEl
        ? anchorEl.getBoundingClientRect()
        : upperDOMBrowseSplitWrap.getBoundingClientRect();
      if (!targetRect) return;

      const menuWidth = Math.max(185, targetRect.width);
      browseMenu.style.minWidth = `${menuWidth}px`;

      const maxLeft = Math.max(8, window.innerWidth - menuWidth - 8);
      const leftPx = Math.max(8, Math.min(targetRect.left, maxLeft));
      const topPx = Math.round(targetRect.bottom + 3);

      browseMenu.style.left = `${Math.round(leftPx)}px`;
      browseMenu.style.top = `${topPx}px`;
      browseMenu.style.display = "flex";
    };

    const toggleMenuFrom = (e, anchorEl) => {
      if (node._iseqLoaderUiDisposed) return;
      e.stopPropagation();
      if (browseMenu.style.display === "flex") {
        closeMenu();
      } else {
        openMenuAt(anchorEl);
      }
    };

    const onBrowseMainClick = (e) => toggleMenuFrom(e, upperDOMBrowseSplitWrap);
    const onBrowseArrowClick = (e) => toggleMenuFrom(e, upperDOMBrowseSplitWrap);

    upperDOMBrowseMain.addEventListener("click", onBrowseMainClick);
    upperDOMBrowseArrow.addEventListener("click", onBrowseArrowClick);
    document.addEventListener("click", closeMenu);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("scroll", onWindowScrollCloseMenu, true);
    node._iseqCloseLoaderMenu = closeMenu;

    const onSelectFilesClick = (e) => {
      if (node._iseqLoaderUiDisposed) return;
      e.stopPropagation();
      closeMenu();
      setDrawerActiveState(false);
      upperDOMFileInput.click();
    };

    const onSelectFolderClick = (e) => {
      if (node._iseqLoaderUiDisposed) return;
      e.stopPropagation();
      closeMenu();
      setDrawerActiveState(false);
      upperDOMDirInput.click();
    };

    const onNativeFolderClick = async (e) => {
      if (node._iseqLoaderUiDisposed || upperDOMBrowseMain.disabled) return;
      e.stopPropagation();
      closeMenu();
      if (typeof node.onNativeFolderPickClicked === "function") {
        await node.onNativeFolderPickClicked(DEFAULT_BROWSE_DIR);
      } else if (typeof node.onBrowseServerClicked === "function") {
        // Logic layer missing: still never leave the click without feedback.
        setDrawerActiveState(true);
        await node.onBrowseServerClicked(DEFAULT_BROWSE_DIR);
      }
    };

    const onServerFolderClick = async (e) => {
      if (node._iseqLoaderUiDisposed) return;
      e.stopPropagation();
      closeMenu();
      setDrawerActiveState(true);
      if (typeof node.onBrowseServerClicked === "function") {
        await node.onBrowseServerClicked(DEFAULT_BROWSE_DIR);
      }
    };

    btnSelectFiles.addEventListener("click", onSelectFilesClick);
    btnSelectFolder.addEventListener("click", onSelectFolderClick);
    btnNativeFolder.addEventListener("click", onNativeFolderClick);
    btnServerFolder.addEventListener("click", onServerFolderClick);

    const onRescanClick = (e) => {
      if (node._iseqLoaderUiDisposed) return;
      e.stopPropagation();
      closeMenu();
      if (typeof node.onRescanClicked === "function") {
        node.onRescanClicked();
      }
    };

    const onClearClick = (e) => {
      if (node._iseqLoaderUiDisposed) return;
      e.stopPropagation();
      closeMenu();
      setDrawerActiveState(false);
      if (typeof node.onClearClicked === "function") {
        node.onClearClicked();
      }
    };

    upperDOMBtnRescan.addEventListener("click", onRescanClick);
    upperDOMBtnClear.addEventListener("click", onClearClick);

    const onFileInputChange = (e) => {
      if (node._iseqLoaderUiDisposed) return;
      const files = Array.from(e.target?.files || []);
      e.target.value = "";
      setDrawerActiveState(false);
      if (files.length > 0 && typeof node.onFilesSelected === "function") {
        node.onFilesSelected(files, { isFolderSelection: false });
      }
    };

    const onDirInputChange = (e) => {
      if (node._iseqLoaderUiDisposed) return;
      const rawFiles = Array.from(e.target?.files || []);
      e.target.value = "";
      setDrawerActiveState(false);
      if (rawFiles.length === 0 || typeof node.onFilesSelected !== "function") return;
      node.onFilesSelected(rawFiles, { isFolderSelection: true });
    };

    upperDOMFileInput.addEventListener("change", onFileInputChange);
    upperDOMDirInput.addEventListener("change", onDirInputChange);

    const onDragOver = (e) => {
      if (node._iseqLoaderUiDisposed) return;
      e.preventDefault();
      e.stopPropagation();
      upperDOMDropZone.style.borderColor = LOADER_DROPZONE_ACTIVE_BORDER;
      upperDOMDropZone.style.background = "#222933";
    };

    const onDragLeave = (e) => {
      if (node._iseqLoaderUiDisposed) return;
      e.preventDefault();
      e.stopPropagation();
      upperDOMDropZone.style.borderColor = LOADER_DROPZONE_BORDER;
      upperDOMDropZone.style.background = "#1d1d1d";
    };

    const onDrop = async (e) => {
      if (node._iseqLoaderUiDisposed) return;
      e.preventDefault();
      e.stopPropagation();
      upperDOMDropZone.style.borderColor = LOADER_DROPZONE_BORDER;
      upperDOMDropZone.style.background = "#1d1d1d";
      closeMenu();
      setDrawerActiveState(false);
      if (typeof node.onItemsDropped === "function") {
        await node.onItemsDropped(e.dataTransfer || null);
      }
    };

    upperDOMDropZone.addEventListener("dragover", onDragOver);
    upperDOMDropZone.addEventListener("dragleave", onDragLeave);
    upperDOMDropZone.addEventListener("drop", onDrop);

    node.openServerBrowser = function (browseData, onPickDir) {
      if (node._iseqLoaderUiDisposed) return;
      lastBrowseData = browseData || null;
      lastOnPickDir = typeof onPickDir === "function" ? onPickDir : null;

      setDrawerActiveState(true);
      lowerDOMBrowserDrawer.replaceChildren();

      const jumpRow = document.createElement("div");
      jumpRow.style.cssText =
        "display: flex; flex: 0 0 auto; gap: 4px; align-items: center; width: 100%; min-width: 0;";

      const pathInput = document.createElement("input");
      pathInput.type = "text";
      pathInput.value = lastBrowseData?.dir || DEFAULT_BROWSE_DIR;
      pathInput.placeholder = "ComfyUI input folder or path...";
      pathInput.style.cssText = `
        flex: 1 1 auto;
        min-width: 0;
        padding: 3px 6px;
        font-size: 12px;
        font-family: inherit;
        background: #141414;
        color: #f0f0f0;
        border: 1px solid #4c4c4c;
        border-radius: 2px;
        outline: none;
      `;

      const triggerJump = async () => {
        if (!drawerActive || node._iseqLoaderUiDisposed) return;
        const target = String(pathInput.value || "").trim();
        if (typeof node.onBrowseServerClicked === "function") {
          await node.onBrowseServerClicked(target);
        }
      };

      pathInput.addEventListener("keydown", async (ev) => {
        ev.stopPropagation();
        if (ev.key === "Enter") {
          ev.preventDefault();
          await triggerJump();
        }
      });

      const actionBtnCss = `
        flex-shrink: 0;
        white-space: nowrap;
        padding: 3px 7px;
        font-size: 11px;
        font-family: inherit;
        border-radius: 2px;
        cursor: pointer;
      `;

      const btnGo = document.createElement("button");
      btnGo.type = "button";
      btnGo.textContent = "GO";
      btnGo.style.cssText = `${actionBtnCss} background: #3a3a3a; color: #eee; border: 1px solid #5a5a5a;`;
      btnGo.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        await triggerJump();
      });

      const btnUseHere = document.createElement("button");
      btnUseHere.type = "button";
      btnUseHere.textContent = "✓";
      btnUseHere.title = "Use current folder";
      btnUseHere.style.cssText = `${actionBtnCss} background: #2d5a88; color: #fff; border: none;`;
      btnUseHere.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        if (!drawerActive || node._iseqLoaderUiDisposed) return;
        const chosen = String(pathInput.value || lastBrowseData?.dir || "").trim();
        const pickCb = lastOnPickDir;
        setDrawerActiveState(false);
        if (chosen && pickCb) {
          await pickCb(chosen);
        }
      });

      const btnCloseDrawer = document.createElement("button");
      btnCloseDrawer.type = "button";
      btnCloseDrawer.textContent = "✕";
      btnCloseDrawer.title = "Close directory drawer";
      btnCloseDrawer.style.cssText = `${actionBtnCss} background: #333; color: #ccc; border: 1px solid #555;`;
      btnCloseDrawer.addEventListener("click", (ev) => {
        ev.stopPropagation();
        setDrawerActiveState(false);
      });

      jumpRow.append(pathInput, btnGo, btnUseHere, btnCloseDrawer);
      lowerDOMBrowserDrawer.appendChild(jumpRow);

      const listArea = document.createElement("div");
      listArea.style.cssText = `
        display: flex;
        flex-direction: column;
        gap: 7px;
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        overflow-x: auto;
        padding-right: 2px;
        scrollbar-width: thin;
        scrollbar-color: #555 #181818;
      `;
      // No local wheel stopper here so dombox boundary release can resume canvas zoom.

      const dirRowCss = `
        flex: 0 0 auto;
        padding: 4px 7px;
        text-align: left;
        border-radius: 2px;
        cursor: pointer;
        font-size: 12px;
        font-family: inherit;
        white-space: nowrap;
      `;

      if (lastBrowseData?.parent) {
        const upBtn = document.createElement("button");
        upBtn.type = "button";
        upBtn.textContent = `.. (${lastBrowseData.parent})`;
        upBtn.title = lastBrowseData.parent;
        upBtn.style.cssText = `${dirRowCss} background: #262626; color: #bbb; border: 1px solid #3c3c3c;`;
        upBtn.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          if (!drawerActive || node._iseqLoaderUiDisposed) return;
          if (typeof node.onBrowseServerClicked === "function") {
            await node.onBrowseServerClicked(lastBrowseData.parent);
          }
        });
        listArea.appendChild(upBtn);
      }

      const dirs = Array.isArray(lastBrowseData?.dirs) ? lastBrowseData.dirs : [];
      for (const d of dirs) {
        const rowBtn = document.createElement("button");
        rowBtn.type = "button";
        rowBtn.textContent = `📁 ${d.name}`;
        rowBtn.title = d.path || d.name;
        rowBtn.style.cssText = `${dirRowCss} background: #252525; color: #e0e0e0; border: 1px solid #383838;`;
        rowBtn.addEventListener("pointerenter", () => {
          rowBtn.style.background = "#323a44";
          rowBtn.style.borderColor = "#4a90d9";
        });
        rowBtn.addEventListener("pointerleave", () => {
          rowBtn.style.background = "#252525";
          rowBtn.style.borderColor = "#383838";
        });
        rowBtn.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          if (!drawerActive || node._iseqLoaderUiDisposed) return;
          if (typeof node.onBrowseServerClicked === "function") {
            await node.onBrowseServerClicked(d.path);
          }
        });
        listArea.appendChild(rowBtn);
      }

      lowerDOMBrowserDrawer.appendChild(listArea);

      const countHint = document.createElement("div");
      countHint.style.cssText = `
        flex: 0 0 auto;
        color: #888;
        font-size: 11px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      `;
      const subFlagText = getIncludeSubfoldersValue(node) ? "ON" : "OFF";
      countHint.textContent = `Images: ${lastBrowseData?.total ?? 0} | Subfolders: ${dirs.length} | include_subfolders: ${subFlagText}`;
      lowerDOMBrowserDrawer.appendChild(countHint);
    };

    node.updateStatus = function (text, tone = "info", title = "") {
      if (node._iseqLoaderUiDisposed) return;
      // An explicit empty string stays blank while a folder picker is open.
      const displayText = text == null ? LOADER_DROPZONE_EMPTY_TEXT : String(text);
      upperDOMStatusLabel.title = title || "";

      if (tone === "error") {
        upperDOMStatusLabel.style.color = LOADER_STATUS_COLORS.error;
        const cleanMsg = String(displayText).replace(/^⚠️\s*/, "");
        upperDOMStatusLabel.replaceChildren(
          createWarningTriangleSVG(10.5),
          document.createTextNode(cleanMsg),
        );
        return;
      }

      upperDOMStatusLabel.textContent = displayText;
      upperDOMStatusLabel.style.color =
        LOADER_STATUS_COLORS[tone] || LOADER_STATUS_COLORS.info;
    };

    node._iseqLoaderUiCleanup = () => {
      node._iseqLoaderUiDisposed = true;
      drawerActive = false;
      lastBrowseData = null;
      lastOnPickDir = null;
      closeMenu();
      upperDOMBtnReloadSeq.removeEventListener("click", onReloadClick);
      upperDOMBrowseMain.removeEventListener("pointerenter", browseMainEnter);
      upperDOMBrowseMain.removeEventListener("pointerleave", browseMainLeave);
      upperDOMBrowseArrow.removeEventListener("pointerenter", browseArrowEnter);
      upperDOMBrowseArrow.removeEventListener("pointerleave", browseArrowLeave);
      upperDOMBrowseMain.removeEventListener("click", onBrowseMainClick);
      upperDOMBrowseArrow.removeEventListener("click", onBrowseArrowClick);
      btnSelectFiles.removeEventListener("click", onSelectFilesClick);
      btnSelectFolder.removeEventListener("click", onSelectFolderClick);
      btnNativeFolder.removeEventListener("click", onNativeFolderClick);
      btnServerFolder.removeEventListener("click", onServerFolderClick);
      upperDOMBtnRescan.removeEventListener("click", onRescanClick);
      upperDOMBtnClear.removeEventListener("click", onClearClick);
      upperDOMBtnAddRoot.removeEventListener("click", onAddRootClick);
      lowerDOMBtnSubfolderReload.removeEventListener("click", onSubfolderReloadClick);
      upperDOMFileInput.removeEventListener("change", onFileInputChange);
      upperDOMDirInput.removeEventListener("change", onDirInputChange);
      upperDOMDropZone.removeEventListener("dragover", onDragOver);
      upperDOMDropZone.removeEventListener("dragleave", onDragLeave);
      upperDOMDropZone.removeEventListener("drop", onDrop);
      document.removeEventListener("click", closeMenu);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("scroll", onWindowScrollCloseMenu, true);
      for (const ev of ["pointerdown", "mousedown", "click", "dblclick", "wheel"]) {
        browseMenu.removeEventListener(ev, stopMenuPropagation);
      }
      for (const item of menuItemListeners) {
        item.btn.removeEventListener("pointerenter", item.onEnter);
        item.btn.removeEventListener("pointerleave", item.onLeave);
      }
      menuItemListeners.length = 0;
    };

    return r;
  };

  nodeType.prototype.onRemoved = function () {
    this._iseqLoaderUiDisposed = true;
    if (typeof this._iseqLoaderUiCleanup === "function") {
      this._iseqLoaderUiCleanup();
      this._iseqLoaderUiCleanup = null;
    }
    this._iseqCloseLoaderMenu = null;
    if (this._iseqLoaderBrowseMenu && this._iseqLoaderBrowseMenu.parentNode) {
      this._iseqLoaderBrowseMenu.parentNode.removeChild(this._iseqLoaderBrowseMenu);
      this._iseqLoaderBrowseMenu = null;
    }
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}