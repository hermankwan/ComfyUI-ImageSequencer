// © 2027 Herman Kwan | Released under the MIT License
// web/js/core/dombox.js
// Shared DOM box container with independently configurable upperDOM and lowerDOM.
// @layer core
// @version v1.1.2.20261229.1 | @date 2026-12-29 | Dombox row fills spare node height in Vue nodes

const STYLE_ID = "iseq-node-ui-dombox-style";
const DEFAULT_SIDE_GAP = 10;
const DEFAULT_BOTTOM_GAP = DEFAULT_SIDE_GAP;
const VUE_BOTTOM_PAD = 10;
// Legacy widget.y excludes the host title inset, so reserve it on top of bottomGap.
export const LEGACY_BOTTOM_COMPENSATION = 10;
const VUE_NODES_SETTING_ID = "Comfy.VueNodes.Enabled";

// Loader, Queuer and Saver share one initial width; the Viewer keeps a
// wider stage because it displays images, not just controls.
export const INITIAL_NODE_WIDTH = 370;
export const VIEWER_INITIAL_NODE_WIDTH = 500;
// The Timer is a compact clock, so it starts narrower than the other nodes.
export const TIMER_INITIAL_NODE_WIDTH = 280;
// Loader starts at the Saver height for the prompt editor; Queuer stays compact.
export const LOADER_INITIAL_HEIGHT = 636;
export const QUEUER_INITIAL_HEIGHT = 520;
// One empty dropzone line shared by the Loader view and its status engine.
export const LOADER_DROPZONE_EMPTY_TEXT = "Drag & drop folder / files here";

// Inline wrapper properties owned by the Vue fill path.
const WRAPPER_GEOMETRY_PROPS = ["position", "min-height", "min-width", "overflow", "height", "flex"];

// Inline dombox properties owned by the sizing paths.
const DOMBOX_GEOMETRY_PROPS = [
  "position",
  "inset",
  "top",
  "right",
  "bottom",
  "left",
  "width",
  "max-width",
  "min-width",
  "height",
  "max-height",
  "min-height",
  "padding",
  "margin",
  "box-sizing",
  "overflow",
  "transition",
];

function ensureDomboxStyles() {
  if (typeof document === "undefined") return;
  let style = document.getElementById(STYLE_ID);
  if (style && style.dataset.iseqStyleReady === "1") return;
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  style.dataset.iseqStyleReady = "1";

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
      overflow-x: hidden;
      overflow-y: auto;
      overscroll-behavior: contain;
      scrollbar-width: thin;
      scrollbar-color: #4a4a4a transparent;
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
      min-height: 0;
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
      background: #202121;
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
      min-height: 32px;
      align-items: flex-start;
      overflow-y: auto;
      overflow-x: hidden;
      overscroll-behavior: contain;
      scrollbar-width: thin;
      scrollbar-color: #4a4a4a transparent;
    }

    .iseq-dombox ::-webkit-scrollbar {
      width: 6px;
      height: 6px;
    }

    .iseq-dombox ::-webkit-scrollbar-thumb {
      background: #4a4a4a;
      border-radius: 3px;
    }

    .iseq-dombox ::-webkit-scrollbar-track {
      background: transparent;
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
    visible: typeof raw?.visible === "boolean" ? raw.visible : fallback.visible,
    flex: typeof raw?.flex === "boolean" ? raw.flex : fallback.flex,
  };
}

// Reads the Vue nodes setting through every known app shape without assuming one frontend version.
function readVueNodesSetting(app) {
  const getters = [
    () => app?.ui?.settings?.getSettingValue?.(VUE_NODES_SETTING_ID),
    () => app?.extensionManager?.setting?.get?.(VUE_NODES_SETTING_ID),
    () => app?.extensionManager?.settings?.get?.(VUE_NODES_SETTING_ID),
    () => app?.ui?.settings?.get?.(VUE_NODES_SETTING_ID),
  ];
  for (const get of getters) {
    let value;
    try {
      value = get();
    } catch {
      continue;
    }
    if (typeof value === "boolean") return value;
    if (value === "true" || value === "false") return value === "true";
    if (value && typeof value === "object" && typeof value.value === "boolean") {
      return value.value;
    }
  }
  return undefined;
}

// Pure renderer detection so every signal and the legacy fallback stay unit testable.
export function detectRenderer(env = {}) {
  const { liteGraph, app, hostEl } = env ?? {};
  if (typeof liteGraph?.vueNodesMode === "boolean") {
    return liteGraph.vueNodesMode ? "vue" : "legacy";
  }
  const setting = readVueNodesSetting(app);
  if (typeof setting === "boolean") {
    return setting ? "vue" : "legacy";
  }
  // The DOM probe is a positive-only heuristic because Vue node container markup is not a stable public contract.
  try {
    if (hostEl?.closest?.(".lg-node, [data-node-id]")) return "vue";
  } catch {
    // A detached or foreign host element simply falls through to the legacy default.
  }
  return "legacy";
}

// Pure effective minimum height: the declared usable floor, not the full content height.
export function effectiveMinHeight({
  minHeight = 120,
  upperVisible = true,
  lowerVisible = true,
} = {}) {
  if (!upperVisible && !lowerVisible) return 0;
  return Number.isFinite(minHeight) && minHeight > 0 ? minHeight : 0;
}

// Pure dombox height from node height minus the top offset and bottom gap.
export function computeDomHeight({
  nodeHeight,
  top,
  bottomGap = DEFAULT_BOTTOM_GAP,
  minHeight = 0,
  hidden = false,
} = {}) {
  if (hidden) return 0;
  const min = Number.isFinite(minHeight) && minHeight > 0 ? minHeight : 0;
  if (!Number.isFinite(nodeHeight) || nodeHeight <= 0) return min;
  const gap = Number.isFinite(bottomGap) && bottomGap > 0 ? bottomGap : 0;
  // An unknown top offset reuses the legacy estimate so early layout calls still return a usable height.
  const usableTop = Number.isFinite(top) && top > 0 ? top : Math.min(nodeHeight * 0.25, 120);
  // Never let the minimum push the box past the bottom gap; short boxes scroll internally.
  return Math.max(0, Math.round(nodeHeight - usableTop - gap));
}

// Pure Vue height cap so an over-allocated row never crosses the node bottom edge.
export function computeVueHeightCap({
  nodeBottom,
  wrapperTop,
  scale = 1,
  wrapperHeight,
  bottomPad = VUE_BOTTOM_PAD,
} = {}) {
  if (!Number.isFinite(nodeBottom) || !Number.isFinite(wrapperTop)) return null;
  if (!Number.isFinite(wrapperHeight) || wrapperHeight <= 0) return null;
  const usableScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const pad = Number.isFinite(bottomPad) && bottomPad > 0 ? bottomPad : 0;
  const available = Math.floor((nodeBottom - wrapperTop) / usableScale - pad);
  if (available <= 0) return 0;
  return available < wrapperHeight - 1 ? available : null;
}

// Pure Vue fill height: the dombox row owns every pixel from its top to the
// node bottom pad, so stretching the node stretches the flex container
// instead of leaving dead space under a content-sized (or saved-height) row.
export function computeVueFillHeight({
  nodeBottom,
  wrapperTop,
  scale = 1,
  bottomPad = VUE_BOTTOM_PAD,
  minHeight = 0,
} = {}) {
  if (!Number.isFinite(nodeBottom) || !Number.isFinite(wrapperTop)) return null;
  const usableScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const pad = Number.isFinite(bottomPad) && bottomPad > 0 ? bottomPad : 0;
  const floor = Number.isFinite(minHeight) && minHeight > 0 ? minHeight : 0;
  const available = Math.floor((nodeBottom - wrapperTop) / usableScale - pad);
  return Math.max(floor, available);
}

const WHEEL_LINE_PX = 16;

// Pure wheel delta normalization across pixel, line, and page delta modes.
export function normalizeWheelDelta(delta, deltaMode = 0, pageSize = 0) {
  const value = Number(delta) || 0;
  if (deltaMode === 1) return value * WHEEL_LINE_PX;
  if (deltaMode === 2) {
    return value * (Number.isFinite(pageSize) && pageSize > 0 ? pageSize : 800);
  }
  return value;
}

// Pure one-axis wheel decision so boundary release to canvas zoom stays unit testable.
export function wheelScrollDecision({
  scrollPos = 0,
  scrollSize = 0,
  clientSize = 0,
  delta = 0,
} = {}) {
  const max = scrollSize - clientSize;
  if (!Number.isFinite(max) || max <= 1 || !delta) {
    return { consume: false, nextPos: scrollPos };
  }
  const pos = Math.min(Math.max(scrollPos || 0, 0), max);
  const canMove = delta > 0 ? pos < max - 0.5 : pos > 0.5;
  if (!canMove) return { consume: false, nextPos: pos };
  return { consume: true, nextPos: Math.min(Math.max(pos + delta, 0), max) };
}

// Manual wheel scrolling because frontend capture handlers can cancel native scrolling before it starts.
export function handleWheelScroll(e, boundaryEl) {
  if (!e || e.ctrlKey || !boundaryEl) return false;
  if (typeof boundaryEl.contains === "function" && !boundaryEl.contains(e.target)) {
    return false;
  }
  // Custom stage areas own their wheel handling and are never scrolled here.
  if (e.target?.closest?.("[data-iseq-wheel-owner]")) return false;
  const horizontal = Math.abs(e.deltaX || 0) > Math.abs(e.deltaY || 0);
  let el = e.target;
  while (el && el.nodeType === 1) {
    let overflow = "";
    try {
      const style = typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
      overflow = style?.[horizontal ? "overflowX" : "overflowY"] || "";
    } catch {
      overflow = "";
    }
    if (overflow === "auto" || overflow === "scroll") {
      const clientSize = horizontal ? el.clientWidth : el.clientHeight;
      const decision = wheelScrollDecision({
        scrollPos: horizontal ? el.scrollLeft : el.scrollTop,
        scrollSize: horizontal ? el.scrollWidth : el.scrollHeight,
        clientSize,
        delta: normalizeWheelDelta(
          horizontal ? e.deltaX : e.deltaY,
          e.deltaMode,
          clientSize,
        ),
      });
      // An inner panel at its boundary falls through to a scrollable ancestor before canvas zoom.
      if (decision.consume) {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        if (horizontal) {
          el.scrollLeft = decision.nextPos;
        } else {
          el.scrollTop = decision.nextPos;
        }
        return true;
      }
    }
    if (el === boundaryEl) break;
    el = el.parentElement;
  }
  return false;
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

// Wraps one method on one target and returns the record needed to restore it on destroy.
function wrapMethod(target, methodName, wrapper) {
  if (!target || typeof methodName !== "string") return null;
  const flagKey = `_iseqDomboxWrapped_${methodName}`;
  if (target[flagKey]) return null;
  const hadOwn = Object.prototype.hasOwnProperty.call(target, methodName);
  const orig = target[methodName];
  const wrapped = function () {
    return wrapper.call(this, orig, arguments);
  };
  target[flagKey] = true;
  target[methodName] = wrapped;
  return { target, methodName, flagKey, hadOwn, orig, wrapped };
}

export function createNodeUIDOMBox(node, options = {}) {
  const {
    widgetName,
    initialWidth = INITIAL_NODE_WIDTH,
    initialHeight = 420,
    initialHeightVue = null,
    initialHeightLegacy = null,
    boxBg = "#242424",
    upperDOM: upperOpt,
    lowerDOM: lowerOpt,
    flushUpper = false,
    flushLower = false,
    sideGap = DEFAULT_SIDE_GAP,
    bottomGap = DEFAULT_BOTTOM_GAP,
    minHeight = 120,
    onRendererChange = null,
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

  let widget = null;
  let boundHostEl = null;
  let resizeObserver = null;
  let mutationObserver = null;
  let mutationTarget = null;
  let restoredFromWorkflow = Boolean(node._iseqDomboxRestored);
  // Reset pre-init resize flags on fresh node creation so construction-time widget sizing does not block initial node dimensions.
  let userResized = restoredFromWorkflow ? Boolean(node._iseqDomboxUserResized) : false;
  let applyingInitialSize = false;
  let initialSetupDone = false;
  let destroyed = false;
  let lastAppliedKey = "";
  let lastBypassed = null;
  let loggedRenderer = null;
  let initTimer = null;
  let lateTimer = null;
  let rafId = null;
  const wrappedHooks = [];

  // The app object is read defensively because this module must stay importable outside the frontend.
  const currentEnv = (hostEl) => ({
    liteGraph: globalThis.LiteGraph,
    app: globalThis.app ?? globalThis.window?.app,
    hostEl,
  });

  let renderer = detectRenderer(currentEnv(null));

  // Vue widget rows are taller, so a fresh node may need a different starting height per renderer.
  const resolveInitialHeight = () => {
    const preferred = renderer === "vue" ? initialHeightVue : initialHeightLegacy;
    return Number.isFinite(preferred) && preferred > 0 ? preferred : initialHeight;
  };

  Object.defineProperty(node, "_iseqDomboxApplyingInitial", {
    get: () => applyingInitialSize,
    configurable: true,
  });
  Object.defineProperty(node, "_iseqDomboxInitialSetupDone", {
    get: () => initialSetupDone,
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

  const isBothHidden = () => !upperConfig.visible && !lowerConfig.visible;
  const isSoloUpper = () => upperConfig.visible && !lowerConfig.visible;
  const isSoloLower = () => !upperConfig.visible && lowerConfig.visible;

  const syncBypassState = () => {
    if (destroyed) return false;
    const bypassed = isNodeBypassed(node);
    if (bypassed === lastBypassed) return bypassed;
    lastBypassed = bypassed;

    // Inert plus aria-hidden keeps keyboard focus and assistive tech out of a bypassed box.
    if ("inert" in domboxEl) domboxEl.inert = bypassed;
    if (bypassed) {
      domboxEl.setAttribute("aria-hidden", "true");
    } else {
      domboxEl.removeAttribute("aria-hidden");
    }
    domboxEl.style.pointerEvents = bypassed ? "none" : "auto";
    domboxEl.style.opacity = bypassed ? "0.45" : "1";
    domboxEl.style.filter = bypassed ? "grayscale(0.7)" : "none";
    domboxEl.dataset.iseqBypassed = bypassed ? "1" : "0";
    return bypassed;
  };

  const syncSlotClasses = () => {
    if (destroyed) return;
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

  // The widget element is the dombox itself; the Vue row wrapper is its parent.
  const getHostEl = () => widget?.element || domboxEl;
  const getWrapperEl = () => domboxEl.parentElement || null;
  let boundWrapperEl = null;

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
    return resolveInitialHeight();
  };

  const getEffectiveMinHeight = () =>
    effectiveMinHeight({
      minHeight,
      upperVisible: upperConfig.visible,
      lowerVisible: lowerConfig.visible,
    });

  const desiredHeight = (sz) =>
    computeDomHeight({
      nodeHeight: getNodeHeight(sz),
      top: getTop(getHostEl()),
      bottomGap,
      minHeight: getEffectiveMinHeight(),
      hidden: isBothHidden(),
    });

  const clearWrapperGeometry = (wrapperEl) => {
    if (!wrapperEl?.style) return;
    for (const prop of WRAPPER_GEOMETRY_PROPS) {
      wrapperEl.style.removeProperty(prop);
    }
    if (boundWrapperEl === wrapperEl) boundWrapperEl = null;
  };

  // Guarded writes keep our own style mutations from retriggering the observers.
  const setStyleIfChanged = (el, prop, value) => {
    if (el?.style && el.style.getPropertyValue(prop) !== value) {
      el.style.setProperty(prop, value);
    }
  };

  const clearDomboxGeometry = () => {
    for (const prop of DOMBOX_GEOMETRY_PROPS) {
      domboxEl.style.removeProperty(prop);
    }
  };

  // Wheel is consumed only while a panel can still move so canvas zoom and stage handlers keep the rest.
  const wheelHandler = (e) => {
    if (!destroyed) handleWheelScroll(e, domboxEl);
  };

  // Pointer and click events stop here so the canvas never drags or selects the node under the box.
  const stopPropHandler = (e) => {
    e.stopPropagation();
  };

  const boxEvents = ["pointerdown", "mousedown", "click", "dblclick"];
  for (const ev of boxEvents) {
    domboxEl.addEventListener(ev, stopPropHandler);
  }
  domboxEl.addEventListener("wheel", wheelHandler, { passive: false, capture: true });
  // Window capture runs ahead of frontend container zoom handlers that can swallow panel wheel events.
  const windowWheelHandler = (e) => {
    if (!destroyed && domboxEl.contains(e.target)) handleWheelScroll(e, domboxEl);
  };
  if (typeof window !== "undefined") {
    window.addEventListener("wheel", windowWheelHandler, { passive: false, capture: true });
  }

  const ensureObservers = () => {
    if (typeof ResizeObserver !== "undefined") {
      if (!resizeObserver) {
        // Host and parent resizes re-enter sync so remounts, hot switches, and bypass changes are rechecked without polling.
        resizeObserver = new ResizeObserver(() => {
          if (!destroyed) syncSize(node.size);
        });
      }
      resizeObserver.observe(domboxEl);
      const wrapperEl = getWrapperEl();
      if (wrapperEl) resizeObserver.observe(wrapperEl);
      // Node box resizes re-enter sync so the Vue height cap tracks the bottom edge.
      const nodeEl = wrapperEl?.closest?.(".lg-node, [data-node-id]");
      if (nodeEl) resizeObserver.observe(nodeEl);
    }
    const parent = getWrapperEl();
    if (typeof MutationObserver !== "undefined" && parent !== mutationTarget) {
      mutationObserver?.disconnect();
      mutationTarget = parent;
      if (parent) {
        if (!mutationObserver) {
          // Node container class or style changes are the bypass and renderer switch signal available without polling.
          mutationObserver = new MutationObserver(() => {
            if (destroyed) return;
            syncBypassState();
          syncSize(node.size);
          });
        }
        mutationObserver.observe(parent, { attributes: true, attributeFilter: ["class", "style"] });
      }
    }
  };

  const unbindHost = () => {
    if (boundHostEl) {
      boundHostEl.removeEventListener("wheel", wheelHandler, { capture: true });
      boundHostEl = null;
    }
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    mutationTarget = null;
  };

  // A remounted host gets fresh wheel and observer bindings while the stale host is released.
  const bindHost = (hostEl) => {
    if (hostEl !== boundHostEl) {
      unbindHost();
      boundHostEl = hostEl;
      if (hostEl) {
        hostEl.addEventListener("wheel", wheelHandler, { passive: false, capture: true });
      }
    }
    // The dombox itself stays observed even without a host so a later remount can trigger rebinding.
    ensureObservers();
  };

  const switchRenderer = (next) => {
    renderer = next;
    lastAppliedKey = "";
    // Stale geometry from the other renderer never survives a hot switch.
    clearWrapperGeometry(boundWrapperEl);
    clearDomboxGeometry();
    node.graph?.setDirtyCanvas?.(true, true);
    // Sibling DOM widgets (Example line, embed editor) relayout for the
    // new renderer instead of waiting for a page refresh.
    try {
      onRendererChange?.(next);
    } catch {
      // A relayout failure must never break the dombox switch itself.
    }
  };

  const applyVueLayout = () => {
    const wrapperEl = getWrapperEl();
    if (boundWrapperEl && boundWrapperEl !== wrapperEl) {
      clearWrapperGeometry(boundWrapperEl);
    }
    if (wrapperEl) {
      boundWrapperEl = wrapperEl;
      // The wrapper is the containing block so the dombox fills the row exactly.
      setStyleIfChanged(wrapperEl, "position", "relative");
      // A zero floor lets the row shrink below content height instead of spilling.
      setStyleIfChanged(wrapperEl, "min-height", "0px");
      // Content min-width must never widen the node past its initial width.
      setStyleIfChanged(wrapperEl, "min-width", "0px");
      setStyleIfChanged(wrapperEl, "overflow", "hidden");
      // The dombox is the last widget row on every node, so it takes all
      // spare height: flex-grow for the frontend column layout, plus an
      // explicit fill height below once the node box is measurable. A
      // content-sized or saved widget height must not strand dead space
      // under the flex container when the node is stretched taller.
      setStyleIfChanged(wrapperEl, "flex", "1 1 auto");
    }
    // Absolute fill removes content height from row sizing, unlike percentage heights on an auto row.
    setStyleIfChanged(domboxEl, "position", "absolute");
    setStyleIfChanged(domboxEl, "inset", "0px");
    setStyleIfChanged(domboxEl, "width", "auto");
    setStyleIfChanged(domboxEl, "height", "auto");
    setStyleIfChanged(domboxEl, "max-width", "100%");
    setStyleIfChanged(domboxEl, "min-width", "0px");
    setStyleIfChanged(domboxEl, "min-height", "0px");
    // An over-allocated row is capped at the node bottom edge as a final guard.
    let cap = null;
    const nodeEl = wrapperEl?.closest?.(".lg-node, [data-node-id]");
    if (wrapperEl && nodeEl && wrapperEl !== nodeEl) {
      const wrapperRect = wrapperEl.getBoundingClientRect();
      const nodeRect = nodeEl.getBoundingClientRect();
      const scale =
        wrapperEl.clientWidth > 0 ? wrapperRect.width / wrapperEl.clientWidth : 1;
      cap = computeVueHeightCap({
        nodeBottom: nodeRect.bottom,
        wrapperTop: wrapperRect.top,
        scale,
        wrapperHeight: wrapperEl.clientHeight,
      });
      // Fill to the node bottom pad so node resize stretches the dombox
      // (and its flex container) in both directions; the floor keeps
      // a too-short node scrolling internally instead of collapsing.
      const fill = computeVueFillHeight({
        nodeBottom: nodeRect.bottom,
        wrapperTop: wrapperRect.top,
        scale,
        minHeight: getEffectiveMinHeight(),
      });
      if (fill !== null && Math.abs(fill - wrapperEl.clientHeight) > 1) {
        setStyleIfChanged(wrapperEl, "height", `${fill}px`);
      }
    }
    if (cap === null) {
      if (domboxEl.style.getPropertyValue("max-height")) {
        domboxEl.style.removeProperty("max-height");
      }
    } else {
      setStyleIfChanged(domboxEl, "max-height", `${cap}px`);
    }
  };

  const applyLegacyLayout = (hostEl, sz) => {
    // The legacy container is shared, so only the dombox itself is ever styled.
    clearWrapperGeometry(boundWrapperEl);
    const nodeW = getNodeWidth(sz);
    const effectiveSideGap = Math.max(0, sideGap);
    const innerW = Math.max(0, Math.round(nodeW - effectiveSideGap * 2));
    const availH = Math.max(0, desiredHeight(sz) - LEGACY_BOTTOM_COMPENSATION);

    const key = `${innerW}:${availH}:${isBothHidden() ? "hidden" : "shown"}`;
    if (key === lastAppliedKey) return;
    lastAppliedKey = key;

    // Vue absolute fill is removed so legacy manual geometry owns the box again.
    for (const prop of ["position", "inset", "top", "bottom", "max-height"]) {
      domboxEl.style.removeProperty(prop);
    }
    hostEl.style.left = `${effectiveSideGap}px`;
    hostEl.style.right = "auto";
    hostEl.style.width = `${innerW}px`;
    hostEl.style.maxWidth = "none";
    hostEl.style.minWidth = "0px";
    hostEl.style.padding = "0px";
    hostEl.style.margin = "0px";
    hostEl.style.boxSizing = "border-box";
    hostEl.style.overflowX = "hidden";
    hostEl.style.overflowY = "auto";
    hostEl.style.transition = "none";
    hostEl.style.setProperty("min-height", "0px", "important");
    hostEl.style.setProperty("height", `${availH}px`, "important");
  };

  // The shortest node still reserves the dombox floor plus the bottom gap in both renderers.
  const clampNodeHeight = (sz) => {
    if (!Array.isArray(sz) || !Number.isFinite(sz[1]) || isBothHidden()) return sz;
    const top = getTop(getHostEl());
    if (!Number.isFinite(top) || top <= 0) return sz;
    const floor = Math.round(top + getEffectiveMinHeight() + bottomGap);
    if (sz[1] < floor) {
      sz[1] = floor;
      if (node.size && node.size !== sz) node.size[1] = floor;
    }
    return sz;
  };

  const syncSize = (sz) => {
    if (destroyed) return;
    syncBypassState();
    const hostEl = getHostEl();
    bindHost(hostEl);
    const next = detectRenderer(currentEnv(hostEl));
    if (next !== renderer) switchRenderer(next);
    if (loggedRenderer !== renderer) {
      loggedRenderer = renderer;
      // One line per renderer change lets real-machine logs confirm the active layout path.
      console.info(`[ImageSequencer] dombox renderer=${renderer} widget=${widgetName}`);
    }
    if (!hostEl) return;
    if (renderer === "vue") {
      applyVueLayout();
    } else {
      applyLegacyLayout(hostEl, sz);
    }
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
      // Only a minimum height is declared so the frontend layout treats this row as growable.
      // A computeSize override would reclassify the row as fixed height in Vue nodes.
      getMinHeight: () => getEffectiveMinHeight(),
      // No cap: spare node height belongs to this row (flex container).
      getMaxHeight: () => undefined,
    });
    // Some frontend builds only treat a row as growable when the widget
    // itself carries computeLayoutSize; declare it if the host did not.
    if (widget && typeof widget.computeLayoutSize !== "function") {
      widget.computeLayoutSize = () => ({
        minHeight: getEffectiveMinHeight(),
        maxHeight: undefined,
      });
    }
  }

  const applyInitialSize = () => {
    if (destroyed) return;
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
          : Number(node.size?.[0]) || INITIAL_NODE_WIDTH;
      const resolvedInitialHeight = resolveInitialHeight();
      const targetH =
        typeof resolvedInitialHeight === "number" && resolvedInitialHeight > 0
          ? resolvedInitialHeight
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
  // Older Vue frontends auto-fit node width after mount; one late reapply
  // restores the shared initial width unless the user already resized.
  lateTimer = setTimeout(() => {
    lateTimer = null;
    applyInitialSize();
    syncSize(node.size);
    initialSetupDone = true;
  }, 500);

  // Hooks wrap the instance only so prototype methods stay shared and destroy can restore them exactly.
  const installHooks = () => {
    const records = [
      wrapMethod(node, "onConfigure", function (orig, args) {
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
      }),
      wrapMethod(node, "onResize", function (orig, args) {
        if (!this._iseqDomboxApplyingInitial && this._iseqDomboxInitialSetupDone) {
          this._iseqDomboxUserResized = true;
          clampNodeHeight(args?.[0] || this.size);
        }
        const res = orig ? orig.apply(this, args) : undefined;
        this._iseqUIDOMBox?.syncSize?.(args?.[0] || this.size);
        return res;
      }),
      wrapMethod(node, "onDrawBackground", function (orig, args) {
        const res = orig ? orig.apply(this, args) : undefined;
        this._iseqUIDOMBox?.syncIfSizeChanged?.();
        return res;
      }),
      wrapMethod(node, "onRemoved", function (orig, args) {
        this._iseqUIDOMBox?.destroy?.();
        if (orig) return orig.apply(this, args);
      }),
    ];
    for (const record of records) {
      if (record) wrappedHooks.push(record);
    }
  };

  installHooks();

  const refreshLayout = () => {
    if (destroyed) return;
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
    getRenderer: () => renderer,
    setBoxBg(color) {
      if (destroyed) return;
      if (color) {
        domboxEl.style.background = color;
      }
    },
    setUpperDOMConfig(next = {}) {
      if (destroyed) return;
      upperConfig = normalizeSlotConfig(next, upperConfig);
      refreshLayout();
    },
    setLowerDOMConfig(next = {}) {
      if (destroyed) return;
      lowerConfig = normalizeSlotConfig(next, lowerConfig);
      refreshLayout();
    },
    setUpperDOMVisible(visible) {
      if (destroyed) return;
      upperConfig.visible = !!visible;
      refreshLayout();
    },
    setLowerDOMVisible(visible) {
      if (destroyed) return;
      lowerConfig.visible = !!visible;
      refreshLayout();
    },
    syncBypassState,
    syncSize,
    syncIfSizeChanged() {
      syncSize(node.size);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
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
      unbindHost();
      resizeObserver = null;
      mutationObserver = null;
      clearWrapperGeometry(boundWrapperEl);
      clearDomboxGeometry();
      for (const ev of boxEvents) {
        domboxEl.removeEventListener(ev, stopPropHandler);
      }
      domboxEl.removeEventListener("wheel", wheelHandler, { capture: true });
      if (typeof window !== "undefined") {
        window.removeEventListener("wheel", windowWheelHandler, { capture: true });
      }
      if (widget) {
        if (typeof node.removeWidget === "function") {
          try {
            node.removeWidget(widget);
          } catch {
            // A renderer that already dropped the widget must not block the rest of destroy.
          }
        } else if (Array.isArray(node.widgets)) {
          const index = node.widgets.indexOf(widget);
          if (index >= 0) node.widgets.splice(index, 1);
        }
        widget = null;
        controller.widget = null;
      }
      if (node._iseqUIDOMBox === controller) {
        node._iseqUIDOMBox = null;
      }
      // Hooks are restored only while they still point at our wrappers so later owners are never clobbered.
      for (const record of wrappedHooks.splice(0).reverse()) {
        record.target[record.flagKey] = null;
        if (record.target[record.methodName] !== record.wrapped) continue;
        if (record.hadOwn) {
          record.target[record.methodName] = record.orig;
        } else {
          delete record.target[record.methodName];
        }
      }
      domboxEl.remove();
    },
  };

  node._iseqUIDOMBox = controller;

  return controller;
}
