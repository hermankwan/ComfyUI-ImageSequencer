// web/js/core/node_ui_dombox.js
// Shared DOM box container with independently configurable upperDOM and lowerDOM.

const STYLE_ID = "iseq-node-ui-dombox-style";
const DEFAULT_SIDE_GAP = 10;
const DEFAULT_BOTTOM_GAP = 24;
const BYPASS_POLL_MS = 120;

function ensureDomboxStyles() {
  if (typeof document === "undefined") return;
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }

  style.textContent = `
    .iseq-dombox {
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
      min-width: 0;
      min-height: 0;
      background: #242424;
      border: 1px solid #3c3c3c;
      border-radius: 6px;
      overflow: hidden;
      box-sizing: border-box;
      color: #ddd;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      user-select: none;
      transition: none !important;
    }

    .iseq-dombox *,
    .iseq-dombox *::before,
    .iseq-dombox *::after {
      box-sizing: border-box;
      transition: none !important;
    }

    .iseq-dombox.collapsed {
      height: 0 !important;
      min-height: 0 !important;
      border: none !important;
      background: transparent !important;
      pointer-events: none;
    }

    .iseq-dombox-upper {
      display: flex;
      flex-direction: column;
      min-width: 0;
      padding: 8px;
      gap: 6px;
      background: #2d2d2d;
      overflow: hidden;
    }

    .iseq-dombox-upper.flex-mode {
      flex: 1 1 auto;
      min-height: 0;
    }

    .iseq-dombox-upper.fixed-mode {
      flex: 0 0 auto;
    }

    .iseq-dombox-upper.solo-mode {
      flex: 1 1 auto;
      width: 100%;
      height: 100%;
      min-height: 0;
    }

    .iseq-dombox-upper.flush {
      padding: 0;
      gap: 0;
    }

    .iseq-dombox-upper.hidden {
      display: none;
    }

    .iseq-dombox-lower {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-width: 0;
      min-height: 28px;
      padding: 5px 10px;
      background: #252525;
      font-size: 11.5px;
      line-height: 1.35;
      color: #a8a8a8;
      font-family: monospace;
      overflow: hidden;
    }

    .iseq-dombox-lower.with-divider {
      border-top: 1px solid #383838;
    }

    .iseq-dombox-lower.flex-mode {
      flex: 1 1 auto;
      min-height: 28px;
      align-items: flex-start;
    }

    .iseq-dombox-lower.fixed-mode {
      flex: 0 0 auto;
      min-height: 28px;
    }

    .iseq-dombox-lower.solo-mode {
      flex: 1 1 auto;
      width: 100%;
      height: 100%;
      min-height: 0;
      border-top: none;
      align-items: stretch;
    }

    .iseq-dombox-lower.flush {
      padding: 0;
      gap: 0;
    }

    .iseq-dombox-lower.hidden {
      display: none;
    }
  `;
}

function normalizeSlotConfig(raw, fallback) {
  return {
    visible:
      typeof raw?.visible === "boolean" ? raw.visible : fallback.visible,
    flex: typeof raw?.flex === "boolean" ? raw.flex : fallback.flex,
  };
}

function wrapMethod(target, methodName, wrapper) {
  if (!target || typeof methodName !== "string") return;
  const flagKey = `_iseqDomboxWrapped_${methodName}`;
  if (target[flagKey]) return;
  target[flagKey] = true;
  const orig = target[methodName];
  target[methodName] = function () {
    return wrapper.call(this, orig, arguments);
  };
}

export function isNodeBypassed(node) {
  if (!node) return false;
  const lg = globalThis.LiteGraph;
  const alwaysMode = lg?.ALWAYS ?? 0;
  if (node.mode === undefined || node.mode === null || node.mode === alwaysMode) {
    return false;
  }
  const neverMode = lg?.NEVER ?? 4;
  return node.mode === neverMode || node.mode !== alwaysMode;
}

/**
 * Mounts a shared DOMBox onto a ComfyUI / LiteGraph node.
 *
 * @param {object} node
 * @param {object} options
 * @param {string} options.widgetName
 * @param {number} [options.initialWidth=360]
 * @param {number} [options.initialHeight=420]
 * @param {string} [options.boxBg="#242424"]
 * @param {{ visible?: boolean, flex?: boolean }} [options.upperDOM]
 * @param {{ visible?: boolean, flex?: boolean }} [options.lowerDOM]
 * @param {boolean} [options.flushUpper=false]
 * @param {boolean} [options.flushLower=false]
 * @param {number} [options.sideGap=10]
 * @param {number} [options.bottomGap=24]
 * @param {number} [options.minHeight=120]
 */
export function createNodeUIDOMBox(node, options = {}) {
  const {
    widgetName,
    initialWidth = 360,
    initialHeight = 420,
    boxBg = "#242424",
    upperDOM: upperOpt,
    lowerDOM: lowerOpt,
    flushUpper = false,
    flushLower = false,
    sideGap = DEFAULT_SIDE_GAP,
    bottomGap = DEFAULT_BOTTOM_GAP,
    minHeight = 120,
  } = options;

  ensureDomboxStyles();

  let upperConfig = normalizeSlotConfig(upperOpt, { visible: true, flex: false });
  let lowerConfig = normalizeSlotConfig(lowerOpt, { visible: true, flex: true });

  const domboxEl = document.createElement("div");
  domboxEl.className = "iseq-dombox";
  if (boxBg) {
    domboxEl.style.background = boxBg;
  }

  const upperDOM = document.createElement("div");
  upperDOM.className = flushUpper ? "iseq-dombox-upper flush" : "iseq-dombox-upper";

  const lowerDOM = document.createElement("div");
  lowerDOM.className = flushLower ? "iseq-dombox-lower flush" : "iseq-dombox-lower";

  domboxEl.append(upperDOM, lowerDOM);

  for (const ev of ["pointerdown", "mousedown", "click", "dblclick", "wheel"]) {
    domboxEl.addEventListener(ev, (e) => e.stopPropagation());
  }

  let widget = null;
  let userResized = false;
  let restoredFromWorkflow = false;
  let applyingInitialSize = false;
  let lastAppliedKey = "";
  let lastBypassed = null;
  let initTimer = null;
  let lateTimer = null;
  let rafId = null;

  const isBothHidden = () => !upperConfig.visible && !lowerConfig.visible;
  const isSoloUpper = () => upperConfig.visible && !lowerConfig.visible;
  const isSoloLower = () => !upperConfig.visible && lowerConfig.visible;

  const syncBypassState = () => {
    const bypassed = isNodeBypassed(node);
    if (bypassed === lastBypassed) return bypassed;
    lastBypassed = bypassed;

    domboxEl.style.pointerEvents = bypassed ? "none" : "auto";
    domboxEl.style.opacity = bypassed ? "0.45" : "1";
    domboxEl.style.filter = bypassed ? "grayscale(0.7)" : "none";
    domboxEl.dataset.iseqBypassed = bypassed ? "1" : "0";
    return bypassed;
  };

  const syncSlotClasses = () => {
    const bothHidden = isBothHidden();
    const soloUpper = isSoloUpper();
    const soloLower = isSoloLower();
    const bothVisible = upperConfig.visible && lowerConfig.visible;

    domboxEl.classList.toggle("collapsed", bothHidden);

    upperDOM.classList.toggle("hidden", !upperConfig.visible);
    upperDOM.classList.toggle("solo-mode", soloUpper);
    upperDOM.classList.toggle("flex-mode", !soloUpper && upperConfig.flex);
    upperDOM.classList.toggle("fixed-mode", !soloUpper && !upperConfig.flex);

    lowerDOM.classList.toggle("hidden", !lowerConfig.visible);
    lowerDOM.classList.toggle("solo-mode", soloLower);
    lowerDOM.classList.toggle("with-divider", bothVisible);
    lowerDOM.classList.toggle("flex-mode", !soloLower && lowerConfig.flex);
    lowerDOM.classList.toggle("fixed-mode", !soloLower && !lowerConfig.flex);
  };

  const getHostEl = () => widget?.element || domboxEl.parentElement || null;

  const getTop = (hostEl) => {
    if (typeof widget?.y === "number" && widget.y > 0) return widget.y;
    const parsedTop = hostEl ? parseFloat(hostEl.style?.top || "") : 0;
    if (Number.isFinite(parsedTop) && parsedTop > 0) return parsedTop;
    if (hostEl && hostEl.offsetTop > 0) return hostEl.offsetTop;
    return 0;
  };

  const getNodeWidth = (sz) => {
    if (Array.isArray(sz) && Number.isFinite(sz[0]) && sz[0] > 0) {
      return sz[0];
    }
    if (node.size && Number.isFinite(node.size[0]) && node.size[0] > 0) {
      return node.size[0];
    }
    return initialWidth;
  };

  const getNodeHeight = (sz) => {
    if (Array.isArray(sz) && Number.isFinite(sz[1]) && sz[1] > 0) {
      return sz[1];
    }
    if (node.size && Number.isFinite(node.size[1]) && node.size[1] > 0) {
      return node.size[1];
    }
    return initialHeight;
  };

  const getEffectiveMinHeight = () => {
    const upperVisible = upperConfig.visible;
    const lowerVisible = lowerConfig.visible;
    const upperMin = upperVisible && !upperConfig.flex ? 112 : 0;
    const lowerMin = lowerVisible ? 30 : 0;
    return Math.max(minHeight, upperMin + lowerMin);
  };

  const applyHeightToEl = (el, h) => {
    if (!el) return;
    el.style.setProperty("min-height", "0px", "important");
    el.style.setProperty("height", `${h}px`, "important");
  };

  const syncSize = (sz) => {
    syncBypassState();
    const hostEl = getHostEl();
    if (!hostEl) return;

    const nodeW = getNodeWidth(sz);
    const nodeH = getNodeHeight(sz);
    const effectiveSideGap = Math.max(0, sideGap);
    const effectiveBottomGap = Math.max(0, bottomGap);
    const innerW = Math.max(0, Math.round(nodeW - effectiveSideGap * 2));

    if (isBothHidden()) {
      const key = `${innerW}:0:hidden`;
      if (key === lastAppliedKey) return;
      lastAppliedKey = key;

      hostEl.style.left = `${effectiveSideGap}px`;
      hostEl.style.right = "auto";
      hostEl.style.width = `${innerW}px`;
      hostEl.style.maxWidth = "none";
      hostEl.style.minWidth = "0px";
      hostEl.style.padding = "0px";
      hostEl.style.margin = "0px";
      hostEl.style.boxSizing = "border-box";
      hostEl.style.overflow = "hidden";
      hostEl.style.transition = "none";

      domboxEl.style.width = "100%";
      domboxEl.style.maxWidth = "100%";
      domboxEl.style.minWidth = "0px";

      applyHeightToEl(hostEl, 0);
      applyHeightToEl(domboxEl, 0);
      return;
    }

    const top = getTop(hostEl);
    const usableTop = top > 0 ? top : Math.min(nodeH * 0.25, 120);
    // Always preserve exact bottom margin relative to node height regardless of shrink
    const availH = Math.max(0, Math.round(nodeH - usableTop - effectiveBottomGap));

    const key = `${innerW}:${availH}:${Math.round(usableTop)}:shown`;
    if (key === lastAppliedKey) return;
    lastAppliedKey = key;

    hostEl.style.left = `${effectiveSideGap}px`;
    hostEl.style.right = "auto";
    hostEl.style.width = `${innerW}px`;
    hostEl.style.maxWidth = "none";
    hostEl.style.minWidth = "0px";
    hostEl.style.padding = "0px";
    hostEl.style.margin = "0px";
    hostEl.style.boxSizing = "border-box";
    hostEl.style.overflow = "hidden";
    hostEl.style.transition = "none";

    domboxEl.style.width = "100%";
    domboxEl.style.maxWidth = "100%";
    domboxEl.style.minWidth = "0px";

    applyHeightToEl(hostEl, availH);
    applyHeightToEl(domboxEl, availH);
  };

  syncSlotClasses();
  syncBypassState();

  if (typeof node.addDOMWidget === "function") {
    widget = node.addDOMWidget(widgetName, widgetName, domboxEl, {
      serialize: false,
      hideOnZoom: false,
      getValue() {
        return "";
      },
      setValue() {},
      getMinHeight: () => (isBothHidden() ? 0 : getEffectiveMinHeight()),
    });

    if (widget) {
      widget.computeSize = function (width) {
        const w =
          Number.isFinite(width) && width > 0
            ? width
            : node.size && node.size[0] > 0
              ? node.size[0]
              : initialWidth;
        if (isBothHidden()) {
          return [w, 0];
        }
        return [w, getEffectiveMinHeight()];
      };

      if (widget.element) {
        widget.element.addEventListener("wheel", (e) => e.stopPropagation(), {
          passive: false,
        });
      }
    }
  }

  const applyInitialSize = () => {
    if (userResized || restoredFromWorkflow) {
      lastAppliedKey = "";
      syncSize(node.size);
      return;
    }
    applyingInitialSize = true;
    try {
      const targetW =
        typeof initialWidth === "number" && initialWidth > 0
          ? initialWidth
          : Number(node.size?.[0]) || 360;
      const targetH =
        typeof initialHeight === "number" && initialHeight > 0
          ? initialHeight
          : Number(node.size?.[1]) || 420;
      if (node.size) {
        node.size[0] = targetW;
        node.size[1] = targetH;
      }
      if (typeof node.setSize === "function") {
        node.setSize([targetW, targetH]);
      }
      lastAppliedKey = "";
      syncSize([targetW, targetH]);
      node.graph?.setDirtyCanvas?.(true, true);
    } finally {
      applyingInitialSize = false;
    }
  };

  applyInitialSize();
  rafId = requestAnimationFrame(() => {
    rafId = null;
    applyInitialSize();
    syncSize(node.size);
  });
  initTimer = setTimeout(() => {
    initTimer = null;
    applyInitialSize();
    syncSize(node.size);
  }, 80);
  lateTimer = setTimeout(() => {
    lateTimer = null;
    applyInitialSize();
    syncSize(node.size);
  }, 200);

  const bypassPollTimer = setInterval(() => {
    syncBypassState();
  }, BYPASS_POLL_MS);

  const installHooksOnTarget = (target) => {
    if (!target) return;

    wrapMethod(target, "onConfigure", function (orig, args) {
      const info = args?.[0];
      const savedSize =
        Array.isArray(info?.size) && info.size.length >= 2 ? [...info.size] : null;
      if (savedSize) {
        this._iseqDomboxRestored = true;
      }
      const res = orig ? orig.apply(this, args) : undefined;
      if (savedSize && this.size) {
        this.size[0] = savedSize[0];
        this.size[1] = savedSize[1];
        if (typeof this.setSize === "function") {
          this.setSize([savedSize[0], savedSize[1]]);
        }
      }
      this._iseqUIDOMBox?.syncSize?.(this.size);
      return res;
    });

    wrapMethod(target, "onResize", function (orig, args) {
      if (!this._iseqDomboxApplyingInitial) {
        this._iseqDomboxUserResized = true;
      }
      const res = orig ? orig.apply(this, args) : undefined;
      this._iseqUIDOMBox?.syncSize?.(args?.[0] || this.size);
      return res;
    });

    wrapMethod(target, "onDrawBackground", function (orig, args) {
      const res = orig ? orig.apply(this, args) : undefined;
      this._iseqUIDOMBox?.syncIfSizeChanged?.();
      return res;
    });

    wrapMethod(target, "onRemoved", function (orig, args) {
      this._iseqUIDOMBox?.destroy?.();
      if (orig) return orig.apply(this, args);
    });
  };

  installHooksOnTarget(node.constructor?.prototype);
  installHooksOnTarget(node);

  const refreshLayout = () => {
    lastAppliedKey = "";
    syncSlotClasses();
    syncSize(node.size);
    node.graph?.setDirtyCanvas?.(true, true);
  };

  const controller = {
    domboxEl,
    upperDOM,
    lowerDOM,
    widget,
    setBoxBg(color) {
      if (color) {
        domboxEl.style.background = color;
      }
    },
    setUpperDOMConfig(next = {}) {
      upperConfig = normalizeSlotConfig(next, upperConfig);
      refreshLayout();
    },
    setLowerDOMConfig(next = {}) {
      lowerConfig = normalizeSlotConfig(next, lowerConfig);
      refreshLayout();
    },
    setUpperDOMVisible(visible) {
      upperConfig.visible = !!visible;
      refreshLayout();
    },
    setLowerDOMVisible(visible) {
      lowerConfig.visible = !!visible;
      refreshLayout();
    },
    syncBypassState,
    syncSize,
    syncIfSizeChanged() {
      syncSize(node.size);
    },
    destroy() {
      clearInterval(bypassPollTimer);
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (initTimer != null) {
        clearTimeout(initTimer);
        initTimer = null;
      }
      if (lateTimer != null) {
        clearTimeout(lateTimer);
        lateTimer = null;
      }
    },
  };

  Object.defineProperty(node, "_iseqDomboxApplyingInitial", {
    get: () => applyingInitialSize,
    configurable: true,
  });
  Object.defineProperty(node, "_iseqDomboxUserResized", {
    set: (v) => {
      userResized = !!v;
    },
    get: () => userResized,
    configurable: true,
  });
  Object.defineProperty(node, "_iseqDomboxRestored", {
    set: (v) => {
      restoredFromWorkflow = !!v;
    },
    get: () => restoredFromWorkflow,
    configurable: true,
  });
  node._iseqUIDOMBox = controller;

  return controller;
}