// web/js/nodes/saver_ui.js
// View layer for ImageSeqSaver with Image, Status, and History tabs plus a path preview.
// @layer ui
// @version v1.0.2.20261218.15 | @date 2026-12-18 | Example row re-pins itself across Legacy and Nodes 2.0 hot switches

import {
  createNodeUIDOMBox,
  detectRenderer,
  handleWheelScroll,
  INITIAL_NODE_WIDTH,
} from "../core/dombox.js";

const INITIAL_NODE_W = INITIAL_NODE_WIDTH;
const INITIAL_NODE_H = 630;
const INITIAL_NODE_H_LEGACY = 570;
export const EXAMPLE_PREVIEW_H = 26;
const UPPER_BG_COLOR = "#2d2d2d";
// Legacy DOM widget draw insets the element by this margin below its row top.
const LEGACY_EXAMPLE_TOP_INSET = 10;

// Pure Example offset so only the legacy inset is cancelled and Vue stays untouched.
export function examplePreviewMarginTop(renderer) {
  return renderer === "legacy" ? -LEGACY_EXAMPLE_TOP_INSET : 0;
}

// Pure hot-switch decision: a new renderer or a remounted parent row means
// the margin, wrapper cap, and pin must all be re-applied for that renderer.
export function examplePreviewSyncNeeded(prev, next) {
  if (!prev || !next) return true;
  return prev.renderer !== next.renderer || prev.parent !== next.parent;
}

// Pins the Example widget to one fixed row in every renderer.
// Older Vue frontends classify any widget carrying computeLayoutSize as a
// growable grid row and never consult computeSize or getMaxHeight for that
// track, so capping the element or its wrapper cannot stop the track itself
// stretching with spare node height. Shadowing computeLayoutSize with
// undefined removes the growable declaration and leaves the fixed
// computeSize below as the only sizing declaration; newer frontends that
// already prefer computeSize over computeLayoutSize see the same fixed row.
export function pinExamplePreviewWidget(widget) {
  if (!widget || typeof widget !== "object") return false;
  widget.serialize = false;
  widget.computeLayoutSize = undefined;
  widget.computeSize = (width) => [
    Number.isFinite(width) && width > 0 ? width : INITIAL_NODE_W,
    EXAMPLE_PREVIEW_H,
  ];
  return true;
}

// Moves the non-serialized Example widget between filename_template and date_override.
export function placeExamplePreviewWidget(node, previewWidget) {
  const widgets = node?.widgets;
  if (!Array.isArray(widgets) || !previewWidget) return false;
  const from = widgets.indexOf(previewWidget);
  const anchor = widgets.findIndex((w) => w?.name === "filename_template");
  if (from < 0 || anchor < 0) return false;
  widgets.splice(from, 1);
  const insertAt = widgets.findIndex((w) => w?.name === "filename_template") + 1;
  widgets.splice(insertAt, 0, previewWidget);
  return true;
}

export const SAVER_IMAGE_FIELD_OPTIONS = Object.freeze([
  { key: "file_name", label: "Name" },
  { key: "file_type", label: "Type" },
  { key: "location", label: "Location" },
  { key: "full_path", label: "Full Path" },
  { key: "resolution", label: "Resolution" },
  { key: "file_size", label: "Size" },
  { key: "created", label: "Created" },
  { key: "color_mode", label: "Color Mode" },
]);

export const SAVER_STATUS_FIELD_OPTIONS = Object.freeze([
  { key: "status_text", label: "Last" },
  { key: "saved_count", label: "Saved" },
  { key: "skipped_count", label: "Skipped" },
  { key: "completed_count", label: "Completed" },
  { key: "completed_text", label: "Progress" },
  { key: "index", label: "Index" },
  { key: "counter", label: "Counter" },
  { key: "total_text", label: "Total" },
  { key: "overwrite_mode", label: "Mode" },
  { key: "format", label: "Format" },
  { key: "quality", label: "Quality" },
  { key: "save_workflow", label: "Workflow" },
  { key: "extra_info", label: "Extra" },
]);

// --- DOM Builders & Row Renderer ---

function textOrFallback(val, fallback) {
  if (val === undefined || val === null) return fallback;
  const s = String(val).trim();
  return s !== "" ? s : fallback;
}

function makeTab(label, tabKey) {
  const tab = document.createElement("button");
  tab.type = "button";
  tab.dataset.tab = tabKey;
  tab.textContent = label;
  tab.style.cssText = `
    position: relative;
    flex: 0 0 auto;
    padding: 4px 12px 5px 12px;
    border-radius: 5px 5px 0 0;
    border: 1px solid transparent;
    background: transparent;
    color: #8f8f8f;
    font-family: inherit;
    font-size: 11px;
    line-height: 1.2;
    cursor: pointer;
    white-space: nowrap;
  `;
  return tab;
}

function makePanel(className) {
  const panel = document.createElement("div");
  panel.className = className;
  panel.style.cssText = `
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding-top: 2px;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    scrollbar-color: #4a4a4a transparent;
  `;
  return panel;
}

function renderRows(panelEl, items, fallback) {
  const list = Array.isArray(items) ? items : [];
  const nextRows = list
    .filter((item) => item && typeof item === "object")
    .map((item, idx) => {
      const label = textOrFallback(item.label, textOrFallback(item.key, fallback));
      const val = textOrFallback(item.value, fallback);
      const color = idx === 0 ? "#cccccc" : "#9e9e9e";

      const row = document.createElement("div");
      row.className = "iseq-saver-row";
      row.style.cssText = `
        flex: 0 0 auto;
        display: flex;
        align-items: baseline;
        gap: 6px;
        color: ${color};
        font-family: inherit;
        font-size: 11px;
        line-height: 1.35;
        min-width: 0;
      `;
      row.title = `${label}: ${val}`;

      const keyEl = document.createElement("span");
      keyEl.style.cssText = "flex: 0 0 auto; color: #9e9e9e; white-space: nowrap;";
      keyEl.textContent = `${label}:`;

      const valEl = document.createElement("span");
      valEl.style.cssText = `
        flex: 1 1 auto;
        min-width: 0;
        color: ${color};
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      `;
      valEl.textContent = val;

      row.append(keyEl, valEl);
      return row;
    });

  panelEl.replaceChildren(...nextRows);
}

function styleTabVisual(tabEl, active) {
  if (active) {
    tabEl.style.background = "#283848";
    tabEl.style.borderColor = "#4a90d9";
    tabEl.style.borderBottomColor = "transparent";
    tabEl.style.color = "#9cc7f0";
    tabEl.style.fontWeight = "600";
    tabEl.style.zIndex = "2";
  } else {
    tabEl.style.background = "transparent";
    tabEl.style.borderColor = "transparent";
    tabEl.style.borderBottomColor = "transparent";
    tabEl.style.color = "#8f8f8f";
    tabEl.style.fontWeight = "400";
    tabEl.style.zIndex = "1";
  }
}

function createFieldPopupMenu(node, getCurrentFields, onToggleField, onBulkAction, onClosePopup) {
  const popup = document.createElement("div");
  popup.className = "iseq-saver-field-popup";
  popup.style.cssText = `
    position: fixed;
    z-index: 99999;
    min-width: 184px;
    max-width: 228px;
    max-height: 360px;
    overflow-y: auto;
    overscroll-behavior: contain;
    background: #23272e;
    border: 1px solid #4a90d9;
    border-radius: 6px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55);
    padding: 5px 0;
    color: #d6dde6;
    font-family: inherit;
    font-size: 10.5px;
    line-height: 1.25;
    display: none;
  `;

  let activeTabKey = "image";
  let dirtySinceOpen = false;

  const hide = (persistIfDirty = true) => {
    const wasVisible = popup.style.display === "block";
    popup.style.display = "none";
    if (wasVisible && persistIfDirty && dirtySinceOpen) {
      dirtySinceOpen = false;
      onClosePopup?.();
    }
  };

  const renderPopupContent = () => {
    const options =
      activeTabKey === "status" ? SAVER_STATUS_FIELD_OPTIONS : SAVER_IMAGE_FIELD_OPTIONS;
    const fieldsMap = getCurrentFields?.() || {};

    const header = document.createElement("div");
    header.style.cssText = `
      padding: 2px 9px 5px 9px;
      margin-bottom: 3px;
      border-bottom: 1px solid #353b45;
      color: #9cc7f0;
      font-weight: 600;
      font-size: 10px;
      letter-spacing: 0.2px;
    `;
    header.textContent =
      activeTabKey === "status" ? "Status Info Fields" : "Image Info Fields";

    const listEl = document.createElement("div");
    listEl.style.cssText = "display: flex; flex-direction: column; gap: 1px;";

    for (const opt of options) {
      const checked = Boolean(fieldsMap[opt.key]);
      const row = document.createElement("label");
      row.style.cssText = `
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 3px 9px;
        cursor: pointer;
        user-select: none;
        font-size: 10.5px;
        background: ${checked ? "rgba(74, 144, 217, 0.14)" : "transparent"};
        color: ${checked ? "#eef3f8" : "#aeb6c2"};
      `;
      row.addEventListener("mouseenter", () => {
        row.style.background = "rgba(74, 144, 217, 0.24)";
      });
      row.addEventListener("mouseleave", () => {
        row.style.background = checked ? "rgba(74, 144, 217, 0.14)" : "transparent";
      });

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = checked;
      cb.style.cssText = "margin: 0; width: 12px; height: 12px; cursor: pointer; accent-color: #4a90d9;";

      cb.addEventListener("change", (ev) => {
        ev.stopPropagation();
        dirtySinceOpen = true;
        onToggleField?.(opt.key, cb.checked, activeTabKey);
        renderPopupContent();
      });

      const txt = document.createElement("span");
      txt.textContent = opt.label;
      txt.style.cssText = "flex: 1; overflow: hidden; text-overflow: ellipsis;";

      row.append(cb, txt);
      listEl.append(row);
    }

    const divider = document.createElement("div");
    divider.style.cssText = "height: 1px; background: #353b45; margin: 4px 0;";

    const makeActionBtn = (label, actionId, closeAfter = false) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = label;
      btn.style.cssText = `
        display: block;
        width: 100%;
        text-align: left;
        padding: 3px 9px;
        border: none;
        background: transparent;
        color: #c2cbd6;
        font-family: inherit;
        font-size: 10px;
        line-height: 1.3;
        cursor: pointer;
      `;
      btn.addEventListener("mouseenter", () => {
        btn.style.background = "rgba(255, 255, 255, 0.07)";
      });
      btn.addEventListener("mouseleave", () => {
        btn.style.background = "transparent";
      });
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        dirtySinceOpen = false;
        onBulkAction?.(actionId, activeTabKey, options);
        renderPopupContent();
        if (closeAfter) hide(false);
      });
      return btn;
    };

    const actionsEl = document.createElement("div");
    actionsEl.append(
      makeActionBtn("Select all in tab", "select_tab", false),
      makeActionBtn("Apply to all in workflow", "apply_workflow", true),
      makeActionBtn("Reset to default", "reset_default", false),
      makeActionBtn("Save as global default", "save_default", true),
    );

    popup.replaceChildren(header, listEl, divider, actionsEl);
  };

  const openAt = (tabKey, clientX, clientY) => {
    if (node._iseqSaverUiDisposed) return;
    activeTabKey = tabKey === "status" ? "status" : "image";
    dirtySinceOpen = false;
    renderPopupContent();
    popup.style.display = "block";

    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    const rect = popup.getBoundingClientRect();
    const x = Math.max(8, Math.min(Number(clientX) || 0, vw - (rect.width || 190) - 8));
    const y = Math.max(8, Math.min(Number(clientY) || 0, vh - (rect.height || 260) - 8));
    popup.style.left = `${x}px`;
    popup.style.top = `${y}px`;
  };

  // The fixed popup lives outside the dombox so it needs the same manual wheel scrolling.
  const onPopupWheel = (e) => handleWheelScroll(e, popup);
  popup.addEventListener("wheel", onPopupWheel, { passive: false, capture: true });
  popup.addEventListener("pointerdown", (e) => e.stopPropagation());
  popup.addEventListener("mousedown", (e) => e.stopPropagation());
  popup.addEventListener("click", (e) => e.stopPropagation());
  popup.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });

  const handleOutsideInteraction = (e) => {
    if (popup.style.display !== "block") return;
    if (!popup.contains(e.target)) {
      hide(true);
    }
  };

  const onDocKeyDown = (e) => {
    if (e.key === "Escape" && popup.style.display === "block") {
      hide(true);
    }
  };

  document.addEventListener("pointerdown", handleOutsideInteraction, true);
  document.addEventListener("mousedown", handleOutsideInteraction, true);
  document.addEventListener("contextmenu", handleOutsideInteraction, true);
  document.addEventListener("keydown", onDocKeyDown, true);
  document.body.append(popup);

  return {
    openAt,
    hide,
    destroy: () => {
      popup.removeEventListener("wheel", onPopupWheel, { capture: true });
      document.removeEventListener("pointerdown", handleOutsideInteraction, true);
      document.removeEventListener("mousedown", handleOutsideInteraction, true);
      document.removeEventListener("contextmenu", handleOutsideInteraction, true);
      document.removeEventListener("keydown", onDocKeyDown, true);
      popup.remove();
    },
  };
}

// --- History Virtual List ---

const HISTORY_ROW_H = 22;

function historyTimeText(entry) {
  const ms = Number(entry?.savedAt ?? entry?.saved_at) || 0;
  if (ms > 0) {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  return String(entry?.created || "").trim();
}

// Only the visible window of history rows exists in the DOM.
function createHistoryView(node) {
  const panel = document.createElement("div");
  panel.className = "iseq-saver-panel-history";
  panel.style.cssText = `
    flex: 1 1 auto;
    min-height: 0;
    display: none;
    flex-direction: column;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain;
    position: relative;
    scrollbar-width: thin;
    scrollbar-color: #4a4a4a transparent;
  `;
  const spacer = document.createElement("div");
  spacer.style.cssText = "position: relative; flex: 0 0 auto; width: 100%;";
  const empty = document.createElement("div");
  empty.textContent = "No saved files yet.";
  empty.style.cssText = "padding: 6px 2px; color: #8f8f8f; font-size: 11px;";
  panel.append(spacer, empty);

  let entries = [];
  let signature = "";

  const renderWindow = () => {
    const scrollTop = panel.scrollTop || 0;
    const viewH = panel.clientHeight || 220;
    const start = Math.max(0, Math.floor(scrollTop / HISTORY_ROW_H) - 4);
    const end = Math.min(entries.length, Math.ceil((scrollTop + viewH) / HISTORY_ROW_H) + 4);
    spacer.style.height = `${entries.length * HISTORY_ROW_H}px`;
    empty.style.display = entries.length ? "none" : "block";
    const rows = [];
    for (let i = start; i < end; i += 1) {
      const entry = entries[i];
      const missing = entry.missing === true;
      const skipped = entry.status === "skipped";
      const row = document.createElement("div");
      row.className = "iseq-saver-history-row";
      row.title = `${entry.fullPath || entry.path || entry.fileName || ""}${missing ? " (missing)" : ""}\nClick: view details. Right-click: open folder.`;
      row.style.cssText = `
        position: absolute;
        left: 0; right: 0;
        top: ${i * HISTORY_ROW_H}px;
        height: ${HISTORY_ROW_H}px;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 0 2px;
        font-size: 11px;
        line-height: 1.2;
        color: ${missing ? "#666666" : "#c8c8c8"};
        opacity: ${missing ? "0.55" : "1"};
        cursor: pointer;
        white-space: nowrap;
        overflow: hidden;
      `;
      const step = document.createElement("span");
      step.style.cssText = "flex: 0 0 auto; color: #8fb8dd; min-width: 34px;";
      step.textContent = entry.sub > 0 ? `#${entry.step}.${entry.sub}` : `#${entry.step}`;
      const name = document.createElement("span");
      name.style.cssText = `flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; ${missing ? "text-decoration: line-through;" : ""}`;
      name.textContent = entry.fileName || entry.filename || "";
      const badge = document.createElement("span");
      badge.style.cssText = `flex: 0 0 auto; font-size: 9.5px; padding: 1px 5px; border-radius: 7px; color: ${missing ? "#999999" : skipped ? "#e8c476" : "#8fd49a"}; border: 1px solid ${missing ? "#555555" : skipped ? "#8a6d2f" : "#3f6b47"};`;
      badge.textContent = missing ? "missing" : skipped ? "skipped" : "saved";
      const time = document.createElement("span");
      time.style.cssText = "flex: 0 0 auto; color: #8f8f8f; font-size: 10px;";
      time.textContent = historyTimeText(entry);
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.textContent = "Open";
      openBtn.title = "Open containing folder";
      openBtn.style.cssText = "flex: 0 0 auto; padding: 1px 6px; font-size: 9.5px; color: #9cc7f0; background: transparent; border: 1px solid #3a4a5c; border-radius: 4px; cursor: pointer;";
      openBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        node.onSaverHistoryOpenFolder?.(entry);
      });
      row.addEventListener("click", (e) => {
        e.stopPropagation();
        node.onSaverHistorySelect?.(entry);
      });
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        node.onSaverHistoryOpenFolder?.(entry);
      });
      row.append(step, name, badge, time, openBtn);
      rows.push(row);
    }
    spacer.replaceChildren(...rows);
  };

  panel.addEventListener("scroll", () => renderWindow());
  return {
    panel,
    render(history) {
      const list = Array.isArray(history) ? [...history].reverse() : [];
      const nextSignature = `${list.length}|${list[0]?.step || 0}:${list[0]?.sub || 0}:${list[0]?.savedAt || 0}|${list.filter((e) => e.missing).length}|${list[list.length - 1]?.savedAt || 0}`;
      entries = list;
      if (nextSignature !== signature) {
        signature = nextSignature;
        renderWindow();
      }
    },
    refresh: renderWindow,
  };
}

// --- Node UI Setup ---

export function setupSaverUI(nodeType) {
  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnRemoved = nodeType.prototype.onRemoved;

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;

    if (node._iseqSaverUiInitialized) return ret;
    node._iseqSaverUiInitialized = true;
    node._iseqSaverUiDisposed = false;

    // One quiet Example line under filename_template, above date_override.
    const previewLine = document.createElement("div");
    previewLine.className = "iseq-saver-preview";
    previewLine.style.cssText = `
      display: flex;
      gap: 5px;
      align-items: flex-start;
      width: 100%;
      min-width: 0;
      height: ${EXAMPLE_PREVIEW_H}px;
      max-height: ${EXAMPLE_PREVIEW_H}px;
      flex: 0 0 auto;
      margin: 0;
      padding: 1px 10px 9px 10px;
      box-sizing: border-box;
      color: #8a8a8a;
      font-size: 9px;
      line-height: 1.3;
      white-space: nowrap;
      overflow: hidden;
    `;
    const previewLabel = document.createElement("span");
    previewLabel.textContent = "Example:";
    previewLabel.style.cssText = "flex: 0 0 auto; color: #7d7d7d;";
    const previewPath = document.createElement("span");
    previewPath.style.cssText =
      "flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;";
    previewLine.append(previewLabel, previewPath);
    let appliedPreviewMarginTop = null;
    let cappedPreviewWrapper = null;
    let lastPreviewSync = null;
    let previewSetupDone = false;
    let previewResyncTimers = [];
    // A hot switch remounts the line asynchronously, so re-apply a few times
    // until the new renderer row exists and any reattached pin is removed.
    const schedulePreviewResync = () => {
      for (const id of previewResyncTimers) clearTimeout(id);
      previewResyncTimers = [80, 300].map((ms) =>
        setTimeout(() => {
          if (!node._iseqSaverUiDisposed) applyPreviewOffset();
        }, ms),
      );
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (!node._iseqSaverUiDisposed) applyPreviewOffset();
        });
      }
    };
    // Re-checked on draw, render, remount, and renderer change so a hot
    // switch in either direction re-hugs the line without a page refresh.
    const applyPreviewOffset = () => {
      const renderer = detectRenderer({
        liteGraph: globalThis.LiteGraph,
        app: globalThis.app ?? globalThis.window?.app,
        hostEl: previewLine,
      });
      const parent = previewLine.parentElement || null;
      const syncState = { renderer, parent };
      const switched = previewSetupDone && examplePreviewSyncNeeded(lastPreviewSync, syncState);
      lastPreviewSync = syncState;
      const marginTop = `${examplePreviewMarginTop(renderer)}px`;
      if (appliedPreviewMarginTop !== marginTop) {
        appliedPreviewMarginTop = marginTop;
        previewLine.style.marginTop = marginTop;
      }
      // Re-pin if the frontend reattached a growable sizing declaration.
      if (
        previewWidget &&
        (typeof previewWidget.computeLayoutSize === "function" ||
          typeof previewWidget.computeSize !== "function")
      ) {
        pinExamplePreviewWidget(previewWidget);
      }
      // A remount may also drift the widget order away from its anchor.
      if (previewWidget && Array.isArray(node.widgets)) {
        const at = node.widgets.indexOf(previewWidget);
        const anchor = node.widgets.findIndex((w) => w?.name === "filename_template");
        if (at >= 0 && anchor >= 0 && at !== anchor + 1) {
          placeExamplePreviewWidget(node, previewWidget);
        }
      }
      // Belt and braces: also cap the per-widget row wrapper itself.
      // The track classification above is what actually stops the blank.
      const wrapper = renderer === "vue" ? parent : null;
      const nodeEl = wrapper?.closest?.(".lg-node, [data-node-id]");
      const rowWrapper = wrapper && nodeEl && wrapper !== nodeEl ? wrapper : null;
      if (cappedPreviewWrapper && cappedPreviewWrapper !== rowWrapper) {
        for (const prop of ["flex", "min-height", "max-height", "overflow"]) {
          cappedPreviewWrapper.style.removeProperty(prop);
        }
        cappedPreviewWrapper = null;
      }
      if (rowWrapper) {
        cappedPreviewWrapper = rowWrapper;
        const caps = [
          ["flex", "0 0 auto"],
          ["min-height", "0px"],
          ["max-height", `${EXAMPLE_PREVIEW_H}px`],
          ["overflow", "hidden"],
        ];
        for (const [prop, value] of caps) {
          if (rowWrapper.style.getPropertyValue(prop) !== value) {
            rowWrapper.style.setProperty(prop, value);
          }
        }
      }
      if (switched) {
        node.graph?.setDirtyCanvas?.(true, true);
        schedulePreviewResync();
      }
    };
    let previewWidget = null;
    if (typeof node.addDOMWidget === "function") {
      previewWidget = node.addDOMWidget("iseq_saver_preview", "iseq_saver_preview", previewLine, {
        serialize: false,
        hideOnZoom: false,
        getValue() {
          return "";
        },
        setValue() {},
        getMinHeight: () => EXAMPLE_PREVIEW_H,
        // The max cap stops older Vue frontends treating the row as growable.
        getMaxHeight: () => EXAMPLE_PREVIEW_H,
        getHeight: () => EXAMPLE_PREVIEW_H,
        onDraw() {
          applyPreviewOffset();
        },
      });
      if (previewWidget) {
        // Pin before the node joins the graph so the first Vue widget
        // mapping already sees a fixed row, never a growable one.
        pinExamplePreviewWidget(previewWidget);
        placeExamplePreviewWidget(node, previewWidget);
      }
    }
    applyPreviewOffset();

    const dombox = createNodeUIDOMBox(node, {
      widgetName: "iseq_saver_dombox",
      initialWidth: INITIAL_NODE_W,
      initialHeight: INITIAL_NODE_H,
      initialHeightVue: INITIAL_NODE_H,
      initialHeightLegacy: INITIAL_NODE_H_LEGACY,
      boxBg: "#252525",
      upperDOM: { visible: true, flex: false },
      lowerDOM: { visible: true, flex: true },
      flushUpper: true,
      // Tab bar stays visible while each panel scrolls below this floor.
      minHeight: 130,
      // The Example line lives outside the dombox, so it re-pins on switch.
      onRendererChange: () => {
        applyPreviewOffset();
        schedulePreviewResync();
      },
    });

    const { upperDOM, lowerDOM } = dombox;
    upperDOM.style.background = UPPER_BG_COLOR;
    upperDOM.style.padding = "6px 10px 0 10px";
    upperDOM.style.gap = "0px";
    upperDOM.style.overflow = "hidden";

    lowerDOM.style.flexDirection = "column";
    lowerDOM.style.alignItems = "stretch";
    lowerDOM.style.justifyContent = "flex-start";
    lowerDOM.style.gap = "6px";
    lowerDOM.style.padding = "8px 10px";
    lowerDOM.style.background = "#252525";
    // Panels scroll internally so record count never grows the node.
    lowerDOM.style.overflowY = "hidden";
    lowerDOM.style.overflowX = "hidden";

    const tabBar = document.createElement("div");
    tabBar.className = "iseq-saver-tabs";
    tabBar.style.cssText = `
      flex: 0 0 auto;
      display: flex;
      align-items: flex-end;
      gap: 2px;
      padding: 0 2px;
      border-bottom: none;
    `;

    const imageTab = makeTab("Image", "image");
    const statusTab = makeTab("Status", "status");
    const historyTab = makeTab("History", "history");
    tabBar.append(imageTab, statusTab, historyTab);
    upperDOM.append(tabBar);

    const workflowNote = document.createElement("div");
    workflowNote.style.cssText =
      "flex: 0 0 auto; color: #c9a959; font-size: 10.5px; line-height: 1.3; display: none;";

    const imagePanel = makePanel("iseq-saver-panel-image");
    const statusPanel = makePanel("iseq-saver-panel-status");
    const historyView = createHistoryView(node);
    lowerDOM.append(workflowNote, imagePanel, statusPanel, historyView.panel);

    let activeTab = "image";
    const applyTabState = (tabKey) => {
      if (node._iseqSaverUiDisposed) return;
      activeTab = tabKey === "status" || tabKey === "history" ? tabKey : "image";
      imagePanel.style.display = activeTab === "image" ? "flex" : "none";
      statusPanel.style.display = activeTab === "status" ? "flex" : "none";
      historyView.panel.style.display = activeTab === "history" ? "flex" : "none";
      styleTabVisual(imageTab, activeTab === "image");
      styleTabVisual(statusTab, activeTab === "status");
      styleTabVisual(historyTab, activeTab === "history");
      if (activeTab === "history") historyView.refresh();
    };

    const popup = createFieldPopupMenu(
      node,
      () => node._iseqSaverFieldCfg?.fields || {},
      (fieldKey, checked, tabKey) => {
        applyTabState(tabKey);
        node.onSaverFieldToggle?.(fieldKey, checked);
      },
      (actionId, tabKey, options) => {
        applyTabState(tabKey);
        node.onSaverFieldsBulkAction?.(actionId, options);
      },
      () => {
        node.onSaverFieldsPopupClose?.();
      },
    );

    const bindContextMenu = (el, tabKey) => {
      const handler = (e) => {
        if (node._iseqSaverUiDisposed) return;
        e.preventDefault();
        e.stopPropagation();
        applyTabState(tabKey);
        popup.openAt(tabKey, e.clientX, e.clientY);
      };
      el.addEventListener("contextmenu", handler);
      return () => el.removeEventListener("contextmenu", handler);
    };

    const onImageTabClick = (e) => {
      e.stopPropagation();
      applyTabState("image");
    };
    const onStatusTabClick = (e) => {
      e.stopPropagation();
      applyTabState("status");
    };
    const onHistoryTabClick = (e) => {
      e.stopPropagation();
      applyTabState("history");
      node.onSaverHistoryOpen?.();
    };

    imageTab.addEventListener("click", onImageTabClick);
    statusTab.addEventListener("click", onStatusTabClick);
    historyTab.addEventListener("click", onHistoryTabClick);

    const unbindImgTabCtx = bindContextMenu(imageTab, "image");
    const unbindStatusTabCtx = bindContextMenu(statusTab, "status");
    const unbindImgPanelCtx = bindContextMenu(imagePanel, "image");
    const unbindStatusPanelCtx = bindContextMenu(statusPanel, "status");

    // Remounting reparents the line; that parent change is the hot-switch
    // signal Vue gives us, since widget onDraw only fires on the legacy canvas.
    let previewMutationObserver = null;
    let previewResizeObserver = null;
    if (typeof MutationObserver !== "undefined" && document.body) {
      previewMutationObserver = new MutationObserver(() => {
        if (node._iseqSaverUiDisposed) return;
        if ((previewLine.parentElement || null) !== lastPreviewSync?.parent) {
          applyPreviewOffset();
        }
      });
      previewMutationObserver.observe(document.body, { childList: true, subtree: true });
    }
    if (typeof ResizeObserver !== "undefined") {
      previewResizeObserver = new ResizeObserver(() => {
        if (!node._iseqSaverUiDisposed) applyPreviewOffset();
      });
      previewResizeObserver.observe(previewLine);
    }

    node._iseqSaverUiCleanup = () => {
      previewMutationObserver?.disconnect();
      previewResizeObserver?.disconnect();
      for (const id of previewResyncTimers) clearTimeout(id);
      previewResyncTimers = [];
      node._iseqSaverUiDisposed = true;
      if (previewWidget && Array.isArray(node.widgets)) {
        const idx = node.widgets.indexOf(previewWidget);
        if (idx >= 0) node.widgets.splice(idx, 1);
      }
      previewLine.remove();
      imageTab.removeEventListener("click", onImageTabClick);
      statusTab.removeEventListener("click", onStatusTabClick);
      historyTab.removeEventListener("click", onHistoryTabClick);
      unbindImgTabCtx();
      unbindStatusTabCtx();
      unbindImgPanelCtx();
      unbindStatusPanelCtx();
      popup.destroy();
    };

    node.renderSaverUI = function (vm = {}) {
      if (node._iseqSaverUiDisposed) return;
      applyPreviewOffset();
      if (vm.activeTab === "image" || vm.activeTab === "status" || vm.activeTab === "history") {
        applyTabState(vm.activeTab);
      }
      const fallback = textOrFallback(vm.naText, "n/a");
      renderRows(imagePanel, vm.imageItems, fallback);
      renderRows(statusPanel, vm.statusItems, fallback);
      historyView.render(vm.history);
      previewPath.textContent = textOrFallback(vm.previewPath, fallback);
      previewLine.title = `${previewPath.textContent}\n${vm.previewTooltip || ""}`;
      const note = String(vm.workflowNote || "").trim();
      workflowNote.textContent = note;
      workflowNote.style.display = note ? "block" : "none";
      void activeTab;
    };

    applyTabState("image");
    node.renderSaverUI({});
    previewSetupDone = true;
    applyPreviewOffset();
    return ret;
  };

  nodeType.prototype.onRemoved = function () {
    if (typeof this._iseqSaverUiCleanup === "function") {
      this._iseqSaverUiCleanup();
      this._iseqSaverUiCleanup = null;
    }
    this._iseqSaverUiDisposed = true;
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}