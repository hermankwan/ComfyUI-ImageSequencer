// web/js/nodes/loader_ui.js
// View and UI layer for ImageSeqLoader.

import { createNodeUIDOMBox } from "../core/dombox.js";

const INITIAL_NODE_W = 360;
const INITIAL_NODE_H = 520;
const DEFAULT_BROWSE_DIR = "";
const MONO_FONT =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
const RESOLUTION_MISMATCH_TEXT =
  "Resolution mismatch detected. Use SEQUENCE instead or resize before loading.";

// --- UI Builders & Helpers ---

function createWarningTriangleSVG(size = 10) {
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
  arc.setAttribute(
    "d",
    "M20.2 12.5A8.2 8.2 0 1 1 17.6 6.5",
  );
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

// --- Node UI Setup ---

export function setupLoaderUI(nodeType) {
  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnRemoved = nodeType.prototype.onRemoved;

  nodeType.prototype.onNodeCreated = function () {
    const r = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;

    if (node._iseqLoaderUiInitialized) return r;
    node._iseqLoaderUiInitialized = true;

    const dombox = createNodeUIDOMBox(node, {
      widgetName: "iseq_loader_dombox",
      initialWidth: INITIAL_NODE_W,
      initialHeight: INITIAL_NODE_H,
      upperDOM: { visible: true, flex: false },
      lowerDOM: { visible: true, flex: true },
      flushUpper: false,
      flushLower: false,
      sideGap: 10,
      bottomGap: 24,
      minHeight: 170,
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
    upperDOMDropZone.style.cssText = `
      flex: 1 1 auto;
      padding: 8px 11px;
      text-align: left;
      border: 2px dashed #555;
      border-radius: 4px;
      cursor: default;
      background: #1d1d1d;
      color: #888;
      min-width: 0;
      display: flex;
      align-items: center;
    `;

    const upperDOMStatusLabel = document.createElement("div");
    upperDOMStatusLabel.style.cssText = `
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: #4a90d9;
      font-size: 12px;
      line-height: 1.4;
      width: 100%;
    `;
    upperDOMStatusLabel.textContent = "Drag & Drop Folder or Files Here";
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

    for (const part of [upperDOMBrowseMain, upperDOMBrowseArrow]) {
      part.addEventListener("pointerenter", () => {
        part.style.background = "#4a4a4a";
      });
      part.addEventListener("pointerleave", () => {
        part.style.background =
          part === upperDOMBrowseArrow ? "#3d3d3d" : "transparent";
      });
    }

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

    upperDOMBtnRow.append(
      upperDOMBrowseSplitWrap,
      upperDOMBtnRescan,
      upperDOMBtnClear,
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
      background: #3a3a3a;
      border: 1px solid #666;
      border-radius: 3px;
      flex-direction: column;
      padding: 3px 0;
      z-index: 9999;
      box-shadow: 0 6px 14px rgba(0, 0, 0, 0.55);
      min-width: 185px;
      font-family: inherit;
    `;

    for (const ev of ["pointerdown", "mousedown", "click", "dblclick", "wheel"]) {
      browseMenu.addEventListener(ev, (e) => e.stopPropagation());
    }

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
      btn.addEventListener("pointerenter", () => {
        btn.style.background = "#4d78a8";
        btn.style.color = "#ffffff";
      });
      btn.addEventListener("pointerleave", () => {
        btn.style.background = "transparent";
        btn.style.color = "#e6e6e6";
      });
    };

    const btnSelectFiles = document.createElement("button");
    btnSelectFiles.textContent = "Select Files...";
    styleMenuButton(btnSelectFiles);

    const btnSelectFolder = document.createElement("button");
    btnSelectFolder.textContent = "Select Folder...";
    styleMenuButton(btnSelectFolder);

    const btnNativeServerFolder = document.createElement("button");
    btnNativeServerFolder.textContent = "Native / Server Folder...";
    styleMenuButton(btnNativeServerFolder);

    browseMenu.append(btnSelectFiles, btnSelectFolder, btnNativeServerFolder);
    document.body.appendChild(browseMenu);
    node._iseqLoaderBrowseMenu = browseMenu;

    lowerDOM.style.flexDirection = "column";
    lowerDOM.style.alignItems = "stretch";
    lowerDOM.style.justifyContent = "flex-start";
    lowerDOM.style.padding = "8px 10px";
    lowerDOM.style.fontFamily = "inherit";
    lowerDOM.style.fontSize = "11.5px";
    lowerDOM.style.lineHeight = "1.4";
    lowerDOM.style.color = "#8e8e8e";

    const lowerDOMHintWrap = document.createElement("div");
    lowerDOMHintWrap.style.cssText = `
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 6px;
      flex: 0 0 auto;
      width: 100%;
      min-width: 0;
      color: #8e8e8e;
      pointer-events: none;
    `;

    const makeBold = (text) => {
      const strong = document.createElement("strong");
      strong.textContent = text;
      strong.style.cssText = "font-weight: 700; color: #a6a6a6;";
      return strong;
    };

    const buildBulletRow = (segments) => {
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

      for (const seg of segments) {
        if (typeof seg === "string") {
          const span = document.createElement("span");
          span.textContent = seg;
          textCol.appendChild(span);
        } else if (seg && seg.bold) {
          textCol.appendChild(makeBold(seg.bold));
        }
      }

      row.append(bullet, textCol);
      return row;
    };

    const lowerDOMInfoLine0 = buildBulletRow([
      "Uses ",
      { bold: "SEQUENCE" },
      " and no ",
      { bold: "IMAGE" },
      " output by default. ",
      { bold: "IMAGE" },
      " output must have consistent resolution.",
    ]);

    const lowerDOMInfoLine1 = buildBulletRow([
      { bold: "Select Files / Select Folder / Drag & Drop" },
      " uploads image files to ComfyUI/input/iseq folder. Use ",
      { bold: "Clear" },
      " to remove uploaded files.",
    ]);

    const lowerDOMInfoLine2 = buildBulletRow([
      { bold: "Native / Server Folder" },
      " picks a local folder or browses server directories without uploading.",
    ]);

    lowerDOMHintWrap.append(
      lowerDOMInfoLine0,
      lowerDOMInfoLine1,
      lowerDOMInfoLine2,
    );

    const lowerDOMResolutionMismatchWarning = document.createElement("div");
    lowerDOMResolutionMismatchWarning.className = "iseq-loader-resolution-mismatch-warning";
    lowerDOMResolutionMismatchWarning.style.cssText = `
      display: none;
      flex: 0 0 auto;
      align-items: flex-start;
      gap: 6px;
      width: fit-content;
      max-width: 100%;
      margin-top: 6px;
      padding: 5px 8px;
      background: rgba(245, 190, 24, 0.08);
      border-left: 2px solid #e0b238;
      border-radius: 2px;
      color: #e55365;
      font-family: ${MONO_FONT};
      font-size: 11.5px;
      line-height: 1.4;
      overflow-wrap: break-word;
      word-break: normal;
      box-sizing: border-box;
      pointer-events: none;
    `;
    const mismatchWarnIcon = createWarningTriangleSVG(10);
    mismatchWarnIcon.style.marginRight = "0";
    mismatchWarnIcon.style.marginTop = "2px";
    const mismatchWarnText = document.createElement("span");
    mismatchWarnText.textContent = RESOLUTION_MISMATCH_TEXT;
    lowerDOMResolutionMismatchWarning.append(mismatchWarnIcon, mismatchWarnText);
    lowerDOMResolutionMismatchWarning.title = RESOLUTION_MISMATCH_TEXT;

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

    lowerDOM.append(
      lowerDOMHintWrap,
      lowerDOMResolutionMismatchWarning,
      lowerDOMBrowserDrawer,
    );

    let drawerActive = false;
    let lastBrowseData = null;
    let lastOnPickDir = null;

    const setDrawerActiveState = (active) => {
      drawerActive = !!active;
      lowerDOMHintWrap.style.display = drawerActive ? "none" : "flex";
      if (drawerActive) {
        lowerDOMResolutionMismatchWarning.style.display = "none";
      } else if (typeof node._iseqSyncResolutionMismatchWarning === "function") {
        node._iseqSyncResolutionMismatchWarning();
      }
      lowerDOMBrowserDrawer.style.display = drawerActive ? "flex" : "none";
    };

    setDrawerActiveState(false);

    node.setResolutionMismatchWarning = function (mismatch) {
      lowerDOMResolutionMismatchWarning.style.display =
        !drawerActive && mismatch ? "flex" : "none";
      if (node.graph && typeof node.graph.setDirtyCanvas === "function") {
        node.graph.setDirtyCanvas(true, true);
      }
    };

    node.setBrowserDrawerActive = function (active) {
      setDrawerActiveState(active);
    };

    node.setReloadAvailable = function (available, titleText = "") {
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

    const closeMenu = () => {
      browseMenu.style.display = "none";
    };

    upperDOMBtnReloadSeq.addEventListener("click", (e) => {
      e.stopPropagation();
      closeMenu();
      setDrawerActiveState(false);
      if (upperDOMBtnReloadSeq.disabled) return;
      if (typeof node.onReloadSequenceClicked === "function") {
        node.onReloadSequenceClicked();
      }
    });

    const openMenuAt = (anchorEl) => {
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
      e.stopPropagation();
      if (browseMenu.style.display === "flex") {
        closeMenu();
      } else {
        openMenuAt(anchorEl);
      }
    };

    upperDOMBrowseMain.addEventListener("click", (e) =>
      toggleMenuFrom(e, upperDOMBrowseSplitWrap),
    );
    upperDOMBrowseArrow.addEventListener("click", (e) =>
      toggleMenuFrom(e, upperDOMBrowseSplitWrap),
    );
    document.addEventListener("click", closeMenu);
    node._iseqCloseLoaderMenu = closeMenu;

    btnSelectFiles.addEventListener("click", (e) => {
      e.stopPropagation();
      closeMenu();
      setDrawerActiveState(false);
      upperDOMFileInput.click();
    });

    btnSelectFolder.addEventListener("click", (e) => {
      e.stopPropagation();
      closeMenu();
      setDrawerActiveState(false);
      upperDOMDirInput.click();
    });

    btnNativeServerFolder.addEventListener("click", async (e) => {
      e.stopPropagation();
      closeMenu();
      if (typeof node.onAutoFolderPickClicked === "function") {
        await node.onAutoFolderPickClicked(DEFAULT_BROWSE_DIR);
      } else if (typeof node.onBrowseServerClicked === "function") {
        setDrawerActiveState(true);
        await node.onBrowseServerClicked(DEFAULT_BROWSE_DIR);
      }
    });

    upperDOMBtnRescan.addEventListener("click", (e) => {
      e.stopPropagation();
      closeMenu();
      if (typeof node.onRescanClicked === "function") {
        node.onRescanClicked();
      }
    });

    upperDOMBtnClear.addEventListener("click", (e) => {
      e.stopPropagation();
      closeMenu();
      setDrawerActiveState(false);
      if (typeof node.onClearClicked === "function") {
        node.onClearClicked();
      }
    });

    upperDOMFileInput.addEventListener("change", (e) => {
      const files = Array.from(e.target?.files || []);
      e.target.value = "";
      setDrawerActiveState(false);
      if (files.length > 0 && typeof node.onFilesSelected === "function") {
        node.onFilesSelected(files, { isFolderSelection: false });
      }
    });

    upperDOMDirInput.addEventListener("change", (e) => {
      const files = Array.from(e.target?.files || []);
      e.target.value = "";
      setDrawerActiveState(false);
      if (files.length > 0 && typeof node.onFilesSelected === "function") {
        node.onFilesSelected(files, { isFolderSelection: true });
      }
    });

    upperDOMDropZone.addEventListener("dragover", (e) => {
      e.preventDefault();
      upperDOMDropZone.style.borderColor = "#4a90d9";
    });

    upperDOMDropZone.addEventListener("dragleave", (e) => {
      e.preventDefault();
      upperDOMDropZone.style.borderColor = "#555";
    });

    upperDOMDropZone.addEventListener("drop", async (e) => {
      e.preventDefault();
      upperDOMDropZone.style.borderColor = "#555";
      closeMenu();
      setDrawerActiveState(false);
      if (typeof node.onItemsDropped === "function") {
        await node.onItemsDropped(e.dataTransfer?.items || null);
      }
    });

    node.openServerBrowser = function (browseData, onPickDir) {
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
        if (!drawerActive) return;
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
        if (!drawerActive) return;
        const chosen = String(pathInput.value || lastBrowseData?.dir || "").trim();
        setDrawerActiveState(false);
        if (chosen && lastOnPickDir) {
          await lastOnPickDir(chosen);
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
        gap: 3px;
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        overflow-x: auto;
        padding-right: 2px;
        scrollbar-width: thin;
        scrollbar-color: #555 #181818;
      `;
      listArea.addEventListener("wheel", (ev) => {
        ev.stopPropagation();
      });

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
          if (!drawerActive) return;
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
          if (!drawerActive) return;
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
      countHint.textContent = `Subfolders: ${dirs.length} · Images in current folder: ${lastBrowseData?.total ?? 0}`;
      lowerDOMBrowserDrawer.appendChild(countHint);
    };

    node.updateStatus = function (text, tone = "info", title = "") {
      const displayText = text || "No folder or files selected";
      upperDOMStatusLabel.title = title || "";

      if (tone === "error") {
        upperDOMStatusLabel.style.color = "#e57373";
        const cleanMsg = String(displayText).replace(/^⚠️\s*/, "");
        upperDOMStatusLabel.replaceChildren(
          createWarningTriangleSVG(10),
          document.createTextNode(cleanMsg),
        );
        return;
      }

      upperDOMStatusLabel.textContent = displayText;
      if (tone === "muted") {
        upperDOMStatusLabel.style.color = "#888888";
      } else {
        upperDOMStatusLabel.style.color = "#4a90d9";
      }
    };

    return r;
  };

  nodeType.prototype.onRemoved = function () {
    if (this._iseqCloseLoaderMenu) {
      document.removeEventListener("click", this._iseqCloseLoaderMenu);
      this._iseqCloseLoaderMenu = null;
    }
    if (this._iseqLoaderBrowseMenu && this._iseqLoaderBrowseMenu.parentNode) {
      this._iseqLoaderBrowseMenu.parentNode.removeChild(this._iseqLoaderBrowseMenu);
      this._iseqLoaderBrowseMenu = null;
    }
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}