// © 2026 Herman Kwan | Released under the MIT License
// web/js/nodes/timer_ui.js
// View layer for ImageSeqTimer with member and generic clock hints.
// @layer ui
// @version v1.0.3.20261219.1 | @date 2026-12-19 | Initial height covers the passthrough slots

import { createNodeUIDOMBox, TIMER_INITIAL_NODE_WIDTH } from "../core/dombox.js";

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
const INITIAL_NODE_W = TIMER_INITIAL_NODE_WIDTH;
// One extra slot row for passthrough in and PASSTHROUGH out.
const INITIAL_NODE_H = 214;
const SVG_NS = "http://www.w3.org/2000/svg";

let timerUiSeq = 0;

// --- UI Builders & Helpers ---

function createGlowFilter(glowFilterId) {
  const defs = document.createElementNS(SVG_NS, "defs");
  const glowFilter = document.createElementNS(SVG_NS, "filter");
  glowFilter.setAttribute("id", glowFilterId);
  glowFilter.setAttribute("x", "-25%");
  glowFilter.setAttribute("y", "-25%");
  glowFilter.setAttribute("width", "150%");
  glowFilter.setAttribute("height", "150%");

  const feBlur = document.createElementNS(SVG_NS, "feGaussianBlur");
  feBlur.setAttribute("in", "SourceGraphic");
  feBlur.setAttribute("stdDeviation", "1.8");
  feBlur.setAttribute("result", "blur");

  const feMerge = document.createElementNS(SVG_NS, "feMerge");
  const feMergeBlur = document.createElementNS(SVG_NS, "feMergeNode");
  feMergeBlur.setAttribute("in", "blur");
  const feMergeSrc = document.createElementNS(SVG_NS, "feMergeNode");
  feMergeSrc.setAttribute("in", "SourceGraphic");

  feMerge.append(feMergeBlur, feMergeSrc);
  glowFilter.append(feBlur, feMerge);
  defs.appendChild(glowFilter);
  return defs;
}

function drawDigitSvg(group, x, y, w, h, char, activeColor, isFlashing, glowFilterId) {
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

  const nextRects = defsRects.map((d, idx) => {
    const rect = document.createElementNS(SVG_NS, "rect");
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
    return rect;
  });

  group.replaceChildren(...nextRects);
}

function drawColonSvg(group, x, y, w, h, activeColor, isFlashing, glowFilterId) {
  const dotSize = 3.6;
  const cx = x + w / 2 - dotSize / 2;
  const nextDots = [0.31, 0.69].map((ratio) => {
    const rect = document.createElementNS(SVG_NS, "rect");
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
    return rect;
  });

  group.replaceChildren(...nextDots);
}

// --- Node UI Setup ---

export function setupTimerUI(nodeType) {
  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnRemoved = nodeType.prototype.onRemoved;

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;

    if (node._iseqTimerUiInitialized) return ret;
    node._iseqTimerUiInitialized = true;
    node._iseqTimerUiDisposed = false;

    const cleanupFns = [];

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
      minHeight: 110,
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

    const upperDOMSvg = document.createElementNS(SVG_NS, "svg");
    upperDOMSvg.setAttribute("viewBox", "0 0 360 184");
    upperDOMSvg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    upperDOMSvg.setAttribute("width", "100%");
    upperDOMSvg.setAttribute("height", "100%");
    upperDOMSvg.style.cssText =
      "width: 100%; height: 100%; min-width: 0; min-height: 0; flex: 1 1 auto; cursor: crosshair; background: #000000; display: block;";
    upperDOMContainer.appendChild(upperDOMSvg);
    upperDOM.appendChild(upperDOMContainer);

    upperDOMSvg.appendChild(createGlowFilter(glowFilterId));

    const modesGroup = document.createElementNS(SVG_NS, "g");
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
      const activeMode = node.properties.displayMode;
      const nextNodes = [];

      for (const m of modeData) {
        const hit = document.createElementNS(SVG_NS, "rect");
        hit.setAttribute("x", m.x - m.w / 2);
        hit.setAttribute("y", 9);
        hit.setAttribute("width", m.w);
        hit.setAttribute("height", 24);
        hit.setAttribute("fill", "transparent");
        hit.style.cssText = "cursor: pointer; pointer-events: auto;";

        const onModeClick = (e) => {
          e.stopPropagation();
          e.preventDefault();
          if (node._iseqTimerUiDisposed) return;
          node.properties.displayMode = m.name;
          updateModeStyles();
          if (typeof node.onModeChanged === "function") {
            node.onModeChanged(m.name);
          }
        };
        hit.addEventListener("click", onModeClick);
        cleanupFns.push(() => hit.removeEventListener("click", onModeClick));
        nextNodes.push(hit);

        const txt = document.createElementNS(SVG_NS, "text");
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
        nextNodes.push(txt);
        modeTextElements[m.name] = txt;
      }

      for (const sepX of [123, 223]) {
        const sep = document.createElementNS(SVG_NS, "text");
        sep.setAttribute("x", sepX);
        sep.setAttribute("y", 25);
        sep.setAttribute("text-anchor", "middle");
        sep.setAttribute("font-family", "inherit");
        sep.setAttribute("font-size", "13.5");
        sep.setAttribute("font-weight", "600");
        sep.setAttribute("fill", "#383838");
        sep.style.pointerEvents = "none";
        sep.textContent = "|";
        nextNodes.push(sep);
      }

      modesGroup.replaceChildren(...nextNodes);
    }
    renderModes();

    const ledGroup = document.createElementNS(SVG_NS, "g");
    upperDOMSvg.appendChild(ledGroup);

    const digitWidth = 24;
    const digitHeight = 43;
    const digitGap = 7;
    const colonWidth = 12;
    const totalLedW = 6 * digitWidth + 7 * digitGap + 2 * colonWidth;
    const ledStartX = (360 - totalLedW) / 2;
    const ledStartY = 52;

    const ledHitBox = document.createElementNS(SVG_NS, "rect");
    ledHitBox.setAttribute("x", ledStartX - 10);
    ledHitBox.setAttribute("y", ledStartY - 6);
    ledHitBox.setAttribute("width", totalLedW + 20);
    ledHitBox.setAttribute("height", digitHeight + 12);
    ledHitBox.setAttribute("fill", "transparent");
    ledHitBox.style.cssText = "cursor: pointer; pointer-events: auto;";
    upperDOMSvg.appendChild(ledHitBox);

    const digitGroups = [];
    let currX = ledStartX;
    const timeTemplate = "00:00:00";
    for (let i = 0; i < timeTemplate.length; i += 1) {
      const g = document.createElementNS(SVG_NS, "g");
      ledGroup.appendChild(g);
      digitGroups.push({
        type: timeTemplate[i] === ":" ? "colon" : "digit",
        el: g,
        x: currX,
      });
      currX += (timeTemplate[i] === ":" ? colonWidth : digitWidth) + digitGap;
    }

    const swatchesGroup = document.createElementNS(SVG_NS, "g");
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

      const hit = document.createElementNS(SVG_NS, "rect");
      hit.setAttribute("x", sx - 6);
      hit.setAttribute("y", swatchesY - 6);
      hit.setAttribute("width", swatchSize + 12);
      hit.setAttribute("height", swatchSize + 12);
      hit.setAttribute("fill", "transparent");
      hit.style.cssText = "cursor: pointer; pointer-events: auto;";

      const onSwatchEnter = () => {
        upperDOMContainer.style.cursor = "pointer";
      };
      const onSwatchLeave = () => {
        upperDOMContainer.style.cursor = "crosshair";
      };
      const onSwatchClick = (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (node._iseqTimerUiDisposed) return;
        node.properties.activeColor = color;
        updateSwatchesState();
        if (typeof node.onColorChanged === "function") {
          node.onColorChanged(color);
        }
      };

      hit.addEventListener("pointerenter", onSwatchEnter);
      hit.addEventListener("pointerleave", onSwatchLeave);
      hit.addEventListener("click", onSwatchClick);
      cleanupFns.push(() => {
        hit.removeEventListener("pointerenter", onSwatchEnter);
        hit.removeEventListener("pointerleave", onSwatchLeave);
        hit.removeEventListener("click", onSwatchClick);
      });
      swatchesGroup.appendChild(hit);

      const rect = document.createElementNS(SVG_NS, "rect");
      rect.setAttribute("x", sx);
      rect.setAttribute("y", swatchesY);
      rect.setAttribute("width", swatchSize);
      rect.setAttribute("height", swatchSize);
      rect.setAttribute("rx", "2");
      rect.setAttribute("ry", "2");
      rect.setAttribute("fill", color);
      rect.style.pointerEvents = "none";
      swatchesGroup.appendChild(rect);

      const border = document.createElementNS(SVG_NS, "rect");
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

    const counterGroup = document.createElementNS(SVG_NS, "g");
    upperDOMSvg.appendChild(counterGroup);

    const counterY = 156;
    const leftBracket = document.createElementNS(SVG_NS, "text");
    leftBracket.setAttribute("y", counterY);
    leftBracket.setAttribute("text-anchor", "end");
    leftBracket.setAttribute("font-family", COUNTER_FONT_FAMILY);
    leftBracket.setAttribute("font-size", "17.5");
    leftBracket.setAttribute("font-weight", "bold");
    leftBracket.setAttribute("fill", "#666666");
    leftBracket.style.pointerEvents = "none";
    leftBracket.textContent = "[";
    counterGroup.appendChild(leftBracket);

    const counterText = document.createElementNS(SVG_NS, "text");
    counterText.setAttribute("y", counterY);
    counterText.setAttribute("text-anchor", "middle");
    counterText.setAttribute("font-family", COUNTER_FONT_FAMILY);
    counterText.setAttribute("font-size", "17.5");
    counterText.setAttribute("font-weight", "bold");
    counterText.setAttribute("fill", "#B0BEC5");
    counterText.style.pointerEvents = "none";
    counterText.textContent = " READY ";
    counterGroup.appendChild(counterText);

    const rightBracket = document.createElementNS(SVG_NS, "text");
    rightBracket.setAttribute("y", counterY);
    rightBracket.setAttribute("text-anchor", "start");
    rightBracket.setAttribute("font-family", COUNTER_FONT_FAMILY);
    rightBracket.setAttribute("font-size", "17.5");
    rightBracket.setAttribute("font-weight", "bold");
    rightBracket.setAttribute("fill", "#666666");
    rightBracket.style.pointerEvents = "none";
    rightBracket.textContent = "]";
    counterGroup.appendChild(rightBracket);

    const onLedClick = (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (!node._iseqTimerUiDisposed && typeof node.onLedClick === "function") {
        node.onLedClick(Date.now());
      }
    };
    const onLedEnter = () => {
      upperDOMContainer.style.cursor = "pointer";
    };
    const onLedLeave = () => {
      upperDOMContainer.style.cursor = "crosshair";
    };
    ledHitBox.addEventListener("click", onLedClick);
    ledHitBox.addEventListener("pointerenter", onLedEnter);
    ledHitBox.addEventListener("pointerleave", onLedLeave);
    cleanupFns.push(() => {
      ledHitBox.removeEventListener("click", onLedClick);
      ledHitBox.removeEventListener("pointerenter", onLedEnter);
      ledHitBox.removeEventListener("pointerleave", onLedLeave);
    });

    node._iseqTimerUiCleanup = () => {
      node._iseqTimerUiDisposed = true;
      while (cleanupFns.length > 0) {
        const fn = cleanupFns.pop();
        try {
          fn();
        } catch (_) {}
      }
    };

    node.updateUI = function (state = {}) {
      if (node._iseqTimerUiDisposed) return;
      node.properties = node.properties || {};
      if (typeof state.displayMode === "string" && state.displayMode.trim()) {
        node.properties.displayMode = state.displayMode.trim();
      }
      if (typeof state.activeColor === "string" && state.activeColor.trim()) {
        node.properties.activeColor = state.activeColor.trim();
      }

      const activeColor = node.properties.activeColor || "#FFFFFF";
      const timeStr = typeof state.timeStr === "string" && state.timeStr.trim()
        ? state.timeStr.trim()
        : "00:00:00";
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
            glowFilterId,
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
            glowFilterId,
          );
        }
      }

      const rawStatusText =
        typeof state.statusText === "string" && state.statusText.trim()
          ? state.statusText.trim()
          : "READY";
      const textStr = ` ${rawStatusText} `;
      counterText.textContent = textStr;
      counterText.setAttribute(
        "fill",
        typeof state.statusColor === "string" && state.statusColor.trim()
          ? state.statusColor.trim()
          : "#B0BEC5",
      );

      const approxTextWidth = textStr.length * 10.5;
      const centerX = 180;
      const halfWidth = approxTextWidth / 2;

      counterText.setAttribute("x", centerX);
      leftBracket.setAttribute("x", centerX - halfWidth - 2);
      rightBracket.setAttribute("x", centerX + halfWidth + 2);

      // The LED hint reflects whether this Timer is Queuer-managed or generic.
      const memberHint = "Member: Queuer owns clocks | Reset via Queuer";
      const genericHint = "COMPUTE click: pause/resume | double-click: reset clocks, count keeps";
      const hint = state.isMember ? memberHint : genericHint;
      if (ledHitBox.getAttribute("data-iseq-hint") !== hint) {
        ledHitBox.setAttribute("data-iseq-hint", hint);
        let titleEl = ledHitBox.querySelector("title");
        if (!titleEl) {
          titleEl = document.createElementNS(SVG_NS, "title");
          ledHitBox.appendChild(titleEl);
        }
        titleEl.textContent = hint;
        ledHitBox.style.cursor = state.isMember ? "default" : "pointer";
      }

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
    if (typeof this._iseqTimerUiCleanup === "function") {
      this._iseqTimerUiCleanup();
      this._iseqTimerUiCleanup = null;
    }
    this._iseqTimerUiDisposed = true;
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}