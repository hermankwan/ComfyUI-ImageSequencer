// web/js/nodes/saver_ui.js
// Pure rendering view layer for ImageSeqSaver built on shared node_ui_dombox.

import { createNodeUIDOMBox } from "../core/dombox.js";

const INITIAL_NODE_W = 360;
const INITIAL_NODE_H = 500;
const UPPER_BG_COLOR = "#2d2d2d";

function textOrFallback(val, fallback) {
  if (val === undefined || val === null) return fallback;
  const s = String(val).trim();
  return s !== "" ? s : fallback;
}

export function setupSaverUI(nodeType) {
  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnRemoved = nodeType.prototype.onRemoved;

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;

    if (node._iseqSaverUiInitialized) return ret;
    node._iseqSaverUiInitialized = true;

    const dombox = createNodeUIDOMBox(node, {
      widgetName: "iseq_saver_dombox",
      initialWidth: INITIAL_NODE_W,
      initialHeight: INITIAL_NODE_H,
      boxBg: "#252525",
      upperDOM: { visible: true, flex: false },
      lowerDOM: { visible: true, flex: true },
      flushUpper: true,
      minHeight: 112,
    });

    const { upperDOM, lowerDOM } = dombox;

    upperDOM.style.background = UPPER_BG_COLOR;
    upperDOM.style.padding = "6px 10px 0 10px";
    upperDOM.style.gap = "0px";
    upperDOM.style.overflow = "visible";

    lowerDOM.style.flexDirection = "column";
    lowerDOM.style.alignItems = "stretch";
    lowerDOM.style.justifyContent = "flex-start";
    lowerDOM.style.gap = "6px";
    lowerDOM.style.padding = "8px 10px";
    lowerDOM.style.background = "#252525";
    lowerDOM.style.overflowY = "auto";
    lowerDOM.style.overflowX = "hidden";

    const tabBar = document.createElement("div");
    tabBar.className = "iseq-saver-tabs";
    tabBar.style.cssText = `
      flex: 0 0 auto;
      display: flex;
      align-items: flex-end;
      gap: 2px;
      padding: 0 2px;
      border-bottom: 1px solid #383838;
    `;

    const makeTab = (label, tabKey) => {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.dataset.tab = tabKey;
      tab.textContent = label;
      tab.style.cssText = `
        position: relative;
        flex: 0 0 auto;
        padding: 4px 12px 5px 12px;
        margin-bottom: -1px;
        border-radius: 5px 5px 0 0;
        border: 1px solid transparent;
        border-bottom: 1px solid transparent;
        background: transparent;
        color: #8f8f8f;
        font-family: inherit;
        font-size: 11.5px;
        line-height: 1.2;
        cursor: pointer;
        white-space: nowrap;
      `;
      return tab;
    };

    const imageTab = makeTab("Image", "image");
    const statusTab = makeTab("Status", "status");
    tabBar.append(imageTab, statusTab);
    upperDOM.append(tabBar);

    const makePanel = (className) => {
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
      `;
      return panel;
    };

    const imagePanel = makePanel("iseq-saver-panel-image");
    const statusPanel = makePanel("iseq-saver-panel-status");
    lowerDOM.append(imagePanel, statusPanel);

    const renderRows = (panelEl, items, fallback, primaryColor, secondaryColor) => {
      panelEl.innerHTML = "";
      const list = Array.isArray(items) ? items : [];
      list.forEach((item, idx) => {
        if (!item || typeof item !== "object") return;
        const label = textOrFallback(item.label, textOrFallback(item.key, fallback));
        const val = textOrFallback(item.value, fallback);
        const color = idx === 0 ? primaryColor : secondaryColor;

        const row = document.createElement("div");
        row.className = "iseq-saver-row";
        row.style.cssText = `
          flex: 0 0 auto;
          display: flex;
          align-items: baseline;
          gap: 6px;
          color: ${color};
          font-family: inherit;
          font-size: 11.5px;
          line-height: 1.35;
          min-width: 0;
        `;
        row.title = `${label}: ${val}`;

        const keyEl = document.createElement("span");
        keyEl.style.cssText = `
          flex: 0 0 auto;
          color: #9e9e9e;
          white-space: nowrap;
        `;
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
        panelEl.appendChild(row);
      });
    };

    const styleTabVisual = (tabEl, active) => {
      if (active) {
        tabEl.style.background = "#283848";
        tabEl.style.borderColor = "#4a90d9";
        tabEl.style.borderBottomColor = "#283848";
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
    };

    const applyTabState = (tabKey) => {
      const isImage = tabKey !== "status";

      imagePanel.style.display = isImage ? "flex" : "none";
      statusPanel.style.display = isImage ? "none" : "flex";

      styleTabVisual(imageTab, isImage);
      styleTabVisual(statusTab, !isImage);
    };

    imageTab.addEventListener("click", (e) => {
      e.stopPropagation();
      applyTabState("image");
    });

    statusTab.addEventListener("click", (e) => {
      e.stopPropagation();
      applyTabState("status");
    });

    node.renderSaverUI = function (vm = {}) {
      const fallback = textOrFallback(vm.naText, "n/a");
      renderRows(imagePanel, vm.imageItems, fallback, "#cccccc", "#9e9e9e");
      renderRows(statusPanel, vm.statusItems, fallback, "#cccccc", "#9e9e9e");
    };

    applyTabState("image");
    node.renderSaverUI({});

    return ret;
  };

  nodeType.prototype.onRemoved = function () {
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}