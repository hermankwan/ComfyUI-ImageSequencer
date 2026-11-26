// web/js/nodes/timer_ui.js
// View layer for ImageSeqTimer built on shared node_ui_dombox.

import { createNodeUIDOMBox } from "../core/dombox.js";

const COLOR_PALETTE = ["#FFFFFF", "#00BFFF", "#00FF88", "#FFCC00", "#FF007F"];
const SEGMENT_MAP = {
  "0": [1, 1, 1, 1, 1, 1, 0],
  "1": [0, 1, 1, 0, 0, 0, 0],
  "2": [1, 1, 0, 1, 1, 0, 1],
  "3": [1, 1, 1, 1, 0, 0, 1],
  "4": [0, 1, 1, 0, 0, 1, 1],
  "5": [1, 0, 1, 1, 0, 1, 1],
  "6": [1, 0, 1, 1, 1, 1, 1],
  "7": [1, 1, 1, 0, 0, 0, 0],
  "8": [1, 1, 1, 1, 1, 1, 1],
  "9": [1, 1, 1, 1, 0, 1, 1],
  "-": [0, 0, 0, 0, 0, 0, 1],
};

const COUNTER_FONT_FAMILY = "monospace";
const INITIAL_NODE_W = 260;
const INITIAL_NODE_H = 188;

let timerUiSeq = 0;

export function setupTimerUI(nodeType) {
  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnRemoved = nodeType.prototype.onRemoved;

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;

    if (node._iseqTimerUiInitialized) return ret;
    node._iseqTimerUiInitialized = true;

    timerUiSeq += 1;
    const glowFilterId = `iseq-led-subtle-glow-${node.id ?? "n"}-${timerUiSeq}`;

    node.properties = node.properties || {};
    node.properties.activeColor = node.properties.activeColor || "#FFFFFF";
    node.properties.displayMode = node.properties.displayMode || "COMPUTE";

    const dombox = createNodeUIDOMBox(node, {
      widgetName: "iseq_timer_dombox",
      initialWidth: INITIAL_NODE_W,
      initialHeight: INITIAL_NODE_H,
      boxBg: "#000000",
      upperDOM: { visible: true, flex: true },
      lowerDOM: { visible: false, flex: false },
      flushUpper: true,
      minHeight: 130,
    });

    const { upperDOM } = dombox;
    upperDOM.style.background = "#000000";

    const upperDOMContainer = document.createElement("div");
    upperDOMContainer.className = "iseq-timer-container";
    upperDOMContainer.style.cssText = `
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      height: 100%;
      min-width: 0;
      min-height: 0;
      flex: 1 1 auto;
      background: #000000;
      overflow: hidden;
      cursor: crosshair;
    `;

    const svgNS = "http://www.w3.org/2000/svg";
    const upperDOMSvg = document.createElementNS(svgNS, "svg");
    upperDOMSvg.setAttribute("viewBox", "0 0 360 184");
    upperDOMSvg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    upperDOMSvg.setAttribute("width", "100%");
    upperDOMSvg.setAttribute("height", "100%");
    upperDOMSvg.style.cssText =
      "width: 100%; height: 100%; min-width: 0; min-height: 0; flex: 1 1 auto; cursor: crosshair; background: #000000; display: block;";
    upperDOMContainer.appendChild(upperDOMSvg);
    upperDOM.appendChild(upperDOMContainer);

    // Subtle LED glow filter definition (per-instance unique ID)
    const defs = document.createElementNS(svgNS, "defs");
    const glowFilter = document.createElementNS(svgNS, "filter");
    glowFilter.setAttribute("id", glowFilterId);
    glowFilter.setAttribute("x", "-25%");
    glowFilter.setAttribute("y", "-25%");
    glowFilter.setAttribute("width", "150%");
    glowFilter.setAttribute("height", "150%");

    const feBlur = document.createElementNS(svgNS, "feGaussianBlur");
    feBlur.setAttribute("in", "SourceGraphic");
    feBlur.setAttribute("stdDeviation", "1.8");
    feBlur.setAttribute("result", "blur");

    const feMerge = document.createElementNS(svgNS, "feMerge");
    const feMergeBlur = document.createElementNS(svgNS, "feMergeNode");
    feMergeBlur.setAttribute("in", "blur");
    const feMergeSrc = document.createElementNS(svgNS, "feMergeNode");
    feMergeSrc.setAttribute("in", "SourceGraphic");

    feMerge.appendChild(feMergeBlur);
    feMerge.appendChild(feMergeSrc);
    glowFilter.appendChild(feBlur);
    glowFilter.appendChild(feMerge);
    defs.appendChild(glowFilter);
    upperDOMSvg.appendChild(defs);

    // 1. Mode tabs: ETA | COMPUTE | TOTAL
    const modesGroup = document.createElementNS(svgNS, "g");
    upperDOMSvg.appendChild(modesGroup);

    const modeData = [
      { name: "ETA", x: 95, w: 35 },
      { name: "COMPUTE", x: 173, w: 80 },
      { name: "TOTAL", x: 258, w: 55 },
    ];
    const modeTextElements = {};

    function updateModeStyles() {
      const active = node.properties.displayMode;
      for (const m of modeData) {
        if (modeTextElements[m.name]) {
          modeTextElements[m.name].setAttribute(
            "fill",
            active === m.name ? "#00BFFF" : "#5A5A5A",
          );
        }
      }
    }

    function renderModes() {
      modesGroup.innerHTML = "";
      const activeMode = node.properties.displayMode;

      for (const m of modeData) {
        const hit = document.createElementNS(svgNS, "rect");
        hit.setAttribute("x", m.x - m.w / 2);
        hit.setAttribute("y", 9);
        hit.setAttribute("width", m.w);
        hit.setAttribute("height", 24);
        hit.setAttribute("fill", "transparent");
        hit.style.cssText = "cursor: pointer; pointer-events: auto;";

        hit.addEventListener("click", (e) => {
          e.stopPropagation();
          e.preventDefault();
          node.properties.displayMode = m.name;
          updateModeStyles();
          if (typeof node.onModeChanged === "function") {
            node.onModeChanged(m.name);
          }
        });
        modesGroup.appendChild(hit);

        const txt = document.createElementNS(svgNS, "text");
        txt.setAttribute("x", m.x);
        txt.setAttribute("y", 25);
        txt.setAttribute("text-anchor", "middle");
        txt.setAttribute("font-family", "inherit");
        txt.setAttribute("font-size", "13.5");
        txt.setAttribute("font-weight", "700");
        txt.setAttribute("letter-spacing", "0.8");
        txt.setAttribute("fill", activeMode === m.name ? "#00BFFF" : "#5A5A5A");
        txt.style.pointerEvents = "none";
        txt.textContent = m.name;
        modesGroup.appendChild(txt);
        modeTextElements[m.name] = txt;
      }

      for (const sepX of [123, 223]) {
        const sep = document.createElementNS(svgNS, "text");
        sep.setAttribute("x", sepX);
        sep.setAttribute("y", 25);
        sep.setAttribute("text-anchor", "middle");
        sep.setAttribute("font-family", "inherit");
        sep.setAttribute("font-size", "13.5");
        sep.setAttribute("font-weight", "600");
        sep.setAttribute("fill", "#383838");
        sep.style.pointerEvents = "none";
        sep.textContent = "|";
        modesGroup.appendChild(sep);
      }
    }
    renderModes();

    // 2. 7-segment LED display
    const ledGroup = document.createElementNS(svgNS, "g");
    upperDOMSvg.appendChild(ledGroup);

    const digitWidth = 24;
    const digitHeight = 43;
    const digitGap = 7;
    const colonWidth = 12;
    const totalLedW = 6 * digitWidth + 7 * digitGap + 2 * colonWidth;
    const ledStartX = (360 - totalLedW) / 2;
    const ledStartY = 52;

    const ledHitBox = document.createElementNS(svgNS, "rect");
    ledHitBox.setAttribute("x", ledStartX - 10);
    ledHitBox.setAttribute("y", ledStartY - 6);
    ledHitBox.setAttribute("width", totalLedW + 20);
    ledHitBox.setAttribute("height", digitHeight + 12);
    ledHitBox.setAttribute("fill", "transparent");
    ledHitBox.style.cssText = "cursor: pointer; pointer-events: auto;";
    upperDOMSvg.appendChild(ledHitBox);

    function drawDigitSvg(group, x, y, w, h, char, activeColor, isFlashing) {
      group.innerHTML = "";
      const segments = SEGMENT_MAP[char] || SEGMENT_MAP["0"];
      const t = 3.4;
      const g = 1.6;
      const midY = y + h / 2;
      const vertH = Math.max(4, h / 2 - t - t / 2 - 2 * g + 0.6);
      const topY = y + t + g;
      const bottomY = midY + t / 2 + g - 0.3;
      const hWidth = Math.max(4, w - 2 * t - 2.2);
      const hStartX = x + t + 1.1;

      const defsRects = [
        [hStartX, y, hWidth, t],
        [x + w - t, topY, t, vertH],
        [x + w - t, bottomY, t, vertH],
        [hStartX, y + h - t, hWidth, t],
        [x, bottomY, t, vertH],
        [x, topY, t, vertH],
        [hStartX, midY - t / 2, hWidth, t],
      ];

      defsRects.forEach((d, idx) => {
        const rect = document.createElementNS(svgNS, "rect");
        rect.setAttribute("x", d[0]);
        rect.setAttribute("y", d[1]);
        rect.setAttribute("width", d[2]);
        rect.setAttribute("height", d[3]);
        rect.setAttribute("rx", "1.5");
        rect.setAttribute("ry", "1.5");
        rect.style.pointerEvents = "none";
        const lit = segments[idx] === 1;
        rect.setAttribute("fill", activeColor);
        if (lit) {
          rect.setAttribute("opacity", isFlashing ? "0.22" : "0.96");
          if (!isFlashing) {
            rect.setAttribute("filter", `url(#${glowFilterId})`);
          }
        } else {
          rect.setAttribute("opacity", "0.14");
        }
        group.appendChild(rect);
      });
    }

    function drawColonSvg(group, x, y, w, h, activeColor, isFlashing) {
      group.innerHTML = "";
      const dotSize = 3.6;
      const cx = x + w / 2 - dotSize / 2;
      for (const ratio of [0.31, 0.69]) {
        const rect = document.createElementNS(svgNS, "rect");
        rect.setAttribute("x", cx);
        rect.setAttribute("y", y + h * ratio - dotSize / 2);
        rect.setAttribute("width", dotSize);
        rect.setAttribute("height", dotSize);
        rect.setAttribute("rx", "1.2");
        rect.setAttribute("fill", activeColor);
        rect.setAttribute("opacity", isFlashing ? "0.22" : "0.96");
        rect.style.pointerEvents = "none";
        if (!isFlashing) {
          rect.setAttribute("filter", `url(#${glowFilterId})`);
        }
        group.appendChild(rect);
      }
    }

    const digitGroups = [];
    let currX = ledStartX;
    const timeTemplate = "00:00:00";
    for (let i = 0; i < timeTemplate.length; i += 1) {
      const g = document.createElementNS(svgNS, "g");
      ledGroup.appendChild(g);
      digitGroups.push({
        type: timeTemplate[i] === ":" ? "colon" : "digit",
        el: g,
        x: currX,
      });
      currX += (timeTemplate[i] === ":" ? colonWidth : digitWidth) + digitGap;
    }

    // 3. Color swatches with subtle rounded corners
    const swatchesGroup = document.createElementNS(svgNS, "g");
    upperDOMSvg.appendChild(swatchesGroup);

    const swatchSize = 9;
    const swatchGap = 10;
    const totalSwatchesW =
      COLOR_PALETTE.length * swatchSize + (COLOR_PALETTE.length - 1) * swatchGap;
    const swatchesStartX = (360 - totalSwatchesW) / 2;
    const swatchesY = 118;
    const swatchRects = [];

    function updateSwatchesState() {
      const currentColor = (node.properties.activeColor || "#FFFFFF").toUpperCase();
      for (const s of swatchRects) {
        s.border.style.display = s.color.toUpperCase() === currentColor ? "block" : "none";
      }
    }

    COLOR_PALETTE.forEach((color, index) => {
      const sx = swatchesStartX + index * (swatchSize + swatchGap);

      const hit = document.createElementNS(svgNS, "rect");
      hit.setAttribute("x", sx - 6);
      hit.setAttribute("y", swatchesY - 6);
      hit.setAttribute("width", swatchSize + 12);
      hit.setAttribute("height", swatchSize + 12);
      hit.setAttribute("fill", "transparent");
      hit.style.cssText = "cursor: pointer; pointer-events: auto;";

      hit.addEventListener("pointerenter", () => {
        upperDOMContainer.style.cursor = "pointer";
      });
      hit.addEventListener("pointerleave", () => {
        upperDOMContainer.style.cursor = "crosshair";
      });
      hit.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        node.properties.activeColor = color;
        updateSwatchesState();
        if (typeof node.onColorChanged === "function") {
          node.onColorChanged(color);
        }
      });
      swatchesGroup.appendChild(hit);

      const rect = document.createElementNS(svgNS, "rect");
      rect.setAttribute("x", sx);
      rect.setAttribute("y", swatchesY);
      rect.setAttribute("width", swatchSize);
      rect.setAttribute("height", swatchSize);
      rect.setAttribute("rx", "2");
      rect.setAttribute("ry", "2");
      rect.setAttribute("fill", color);
      rect.style.pointerEvents = "none";
      swatchesGroup.appendChild(rect);

      const border = document.createElementNS(svgNS, "rect");
      border.setAttribute("x", sx - 1.6);
      border.setAttribute("y", swatchesY - 1.6);
      border.setAttribute("width", swatchSize + 3.2);
      border.setAttribute("height", swatchSize + 3.2);
      border.setAttribute("rx", "2.6");
      border.setAttribute("ry", "2.6");
      border.setAttribute("fill", "none");
      border.setAttribute("stroke", "rgba(255,255,255,0.85)");
      border.setAttribute("stroke-width", "1.1");
      border.style.cssText = "pointer-events: none;";
      swatchesGroup.appendChild(border);

      swatchRects.push({ color, border });
    });
    updateSwatchesState();

    // 4. Status counter: [ READY ] in monospace
    const counterGroup = document.createElementNS(svgNS, "g");
    upperDOMSvg.appendChild(counterGroup);

    const counterY = 156;
    const leftBracket = document.createElementNS(svgNS, "text");
    leftBracket.setAttribute("y", counterY);
    leftBracket.setAttribute("text-anchor", "end");
    leftBracket.setAttribute("font-family", COUNTER_FONT_FAMILY);
    leftBracket.setAttribute("font-size", "17.5");
    leftBracket.setAttribute("font-weight", "bold");
    leftBracket.setAttribute("fill", "#666666");
    leftBracket.style.pointerEvents = "none";
    leftBracket.textContent = "[";
    counterGroup.appendChild(leftBracket);

    const counterText = document.createElementNS(svgNS, "text");
    counterText.setAttribute("y", counterY);
    counterText.setAttribute("text-anchor", "middle");
    counterText.setAttribute("font-family", COUNTER_FONT_FAMILY);
    counterText.setAttribute("font-size", "17.5");
    counterText.setAttribute("font-weight", "bold");
    counterText.setAttribute("fill", "#B0BEC5");
    counterText.style.pointerEvents = "none";
    counterText.textContent = " READY ";
    counterGroup.appendChild(counterText);

    const rightBracket = document.createElementNS(svgNS, "text");
    rightBracket.setAttribute("y", counterY);
    rightBracket.setAttribute("text-anchor", "start");
    rightBracket.setAttribute("font-family", COUNTER_FONT_FAMILY);
    rightBracket.setAttribute("font-size", "17.5");
    rightBracket.setAttribute("font-weight", "bold");
    rightBracket.setAttribute("fill", "#666666");
    rightBracket.style.pointerEvents = "none";
    rightBracket.textContent = "]";
    counterGroup.appendChild(rightBracket);

    // LED click delegate to controller/logic layer
    ledHitBox.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (typeof node.onLedClick === "function") {
        node.onLedClick(Date.now());
      }
    });
    ledHitBox.addEventListener("pointerenter", () => {
      upperDOMContainer.style.cursor = "pointer";
    });
    ledHitBox.addEventListener("pointerleave", () => {
      upperDOMContainer.style.cursor = "crosshair";
    });

    node.updateUI = function (state = {}) {
      const activeColor = node.properties.activeColor || "#FFFFFF";
      const timeStr = state.timeStr || "00:00:00";
      const isFlashing = !!state.isFlashing;

      for (let i = 0; i < timeStr.length; i += 1) {
        const item = digitGroups[i];
        if (!item) continue;
        if (item.type === "colon") {
          drawColonSvg(
            item.el,
            item.x,
            ledStartY,
            colonWidth,
            digitHeight,
            activeColor,
            isFlashing,
          );
        } else {
          drawDigitSvg(
            item.el,
            item.x,
            ledStartY,
            digitWidth,
            digitHeight,
            timeStr[i],
            activeColor,
            isFlashing,
          );
        }
      }

      const textStr = ` ${state.statusText || "READY"} `;
      counterText.textContent = textStr;
      counterText.setAttribute("fill", state.statusColor || "#B0BEC5");

      const approxTextWidth = textStr.length * 10.5;
      const centerX = 180;
      const halfWidth = approxTextWidth / 2;

      counterText.setAttribute("x", centerX);
      leftBracket.setAttribute("x", centerX - halfWidth - 2);
      rightBracket.setAttribute("x", centerX + halfWidth + 2);

      updateSwatchesState();
      updateModeStyles();
    };

    node.updateUI({
      timeStr: "00:00:00",
      statusText: "READY",
      statusColor: "#B0BEC5",
    });

    return ret;
  };

  nodeType.prototype.onRemoved = function () {
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}