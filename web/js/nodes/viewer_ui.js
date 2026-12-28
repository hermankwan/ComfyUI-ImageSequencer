// © 2026 Herman Kwan | Released under the MIT License
// web/js/nodes/viewer_ui.js
// View and UI layer for ImageSeqViewer (Stage + Filmstrip + A/B Wipe/Toggle + High-Res Zoom/Pan).
// @layer ui
// @version v1.1.0.20261225.1 | @date 2026-12-25 | Stage upper and filmstrip lower container colours

import { createNodeUIDOMBox, VIEWER_INITIAL_NODE_WIDTH } from "../core/dombox.js";
import { hasBothABInputsConnected } from "./viewer_inputs.js";

// --- Constants & Metadata ---

const STYLE_ID = "iseq-viewer-style";
const INITIAL_NODE_W = VIEWER_INITIAL_NODE_WIDTH;
const INITIAL_NODE_H = 520;
const MIN_ZOOM = 1;
const MAX_ZOOM = 12;
const PAN_DRAG_THRESHOLD_PX = 4;

const FLAG_META = {
  none: { label: "Flag", badge: "", title: "Flag: None (click to cycle)" },
  keep: { label: "Keep", badge: "K", badgeColor: "#2e8540", title: "Flag: Keep" },
  rework: { label: "Rework", badge: "RW", badgeColor: "#c27803", title: "Flag: Rework" },
  reject: { label: "Reject", badge: "X", badgeColor: "#c81e1e", title: "Flag: Reject" },
};

// --- Formatting & Connection Helpers ---

function formatFileSize(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatImageSpec(width, height, sizeBytes) {
  const w = Number(width || 0);
  const h = Number(height || 0);
  const hasRes = Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0;
  const resText = hasRes ? `${Math.round(w)} x ${Math.round(h)} px` : "";
  const sizeText = formatFileSize(sizeBytes);
  if (resText && sizeText) return `${resText} | ${sizeText}`;
  if (resText) return resText;
  if (sizeText) return sizeText;
  return "";
}

// Stage corner label, for example "A: 1234 x 4567 px | 150 KB".
export function formatStageSpecLabel(side, width, height, sizeBytes) {
  const spec = formatImageSpec(width, height, sizeBytes);
  return spec ? `${side}: ${spec}` : "";
}

// Filmstrip thumbnail candidates in fallback order: A first, then B.
export function thumbCandidates(img) {
  const out = [];
  for (const raw of [img?.thumbUrl, img?.compareThumbUrl]) {
    const src = String(raw || "").trim();
    if (src && !out.includes(src)) out.push(src);
  }
  return out;
}

// The first candidate that has not failed; "" means show the placeholder.
export function resolveThumbSrc(candidates, failedSrcs) {
  const failed = failedSrcs instanceof Set ? failedSrcs : new Set(failedSrcs || []);
  return (candidates || []).find((src) => src && !failed.has(src)) || "";
}

export function cacheBustThumbSrc(src, token) {
  const clean = String(src || "");
  if (!clean) return "";
  return `${clean}${clean.includes("?") ? "&" : "?"}iseq_retry=${encodeURIComponent(String(token))}`;
}

// --- Stylesheet Injection ---

function ensureViewerStyles() {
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
    .iseq-v-stage {
      position: relative;
      flex: 1 1 auto;
      min-width: 0;
      min-height: 60px;
      background: #2d2d2d;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      overscroll-behavior: contain;
    }
    .iseq-v-stage-inner {
      position: relative;
      width: 100%;
      height: 100%;
      min-width: 0;
      min-height: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      overscroll-behavior: contain;
      cursor: grab;
      user-select: none;
    }
    .iseq-v-stage-inner.panning {
      cursor: grabbing;
    }
    .iseq-v-stage-inner.divider-hover,
    .iseq-v-stage-inner.divider-dragging {
      cursor: ew-resize;
    }
    .iseq-v-stage-box {
      position: relative;
      width: 100%;
      height: 100%;
      min-width: 0;
      min-height: 0;
      flex: 1 1 auto;
      overflow: hidden;
    }
    .iseq-v-img-layer {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      min-width: 0;
      min-height: 0;
      pointer-events: none;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .iseq-v-img {
      width: 100%;
      height: 100%;
      min-width: 0;
      min-height: 0;
      object-fit: contain;
      display: block;
      -webkit-user-drag: none;
      image-rendering: auto;
      transform-origin: center center;
      will-change: auto;
    }
    .iseq-v-img.zoomed {
      will-change: transform;
    }
    .iseq-v-wipe-overlay {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      min-width: 0;
      min-height: 0;
      pointer-events: none;
      clip-path: inset(0 0 0 50%);
    }
    .iseq-v-wipe-divider {
      position: absolute;
      top: 0;
      bottom: 0;
      left: 50%;
      width: 14px;
      margin-left: -7px;
      background: transparent;
      cursor: ew-resize;
      z-index: 6;
      pointer-events: auto;
      user-select: none;
      touch-action: none;
    }
    .iseq-v-wipe-divider::before {
      content: "";
      position: absolute;
      top: 0;
      bottom: 0;
      left: 50%;
      width: 2px;
      transform: translateX(-50%);
      background: rgba(255, 255, 255, 0.92);
      box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.75);
      transition: background 0.12s ease;
    }
    .iseq-v-wipe-divider:hover::before,
    .iseq-v-wipe-divider.dragging::before {
      width: 3px;
      background: #4ea1ff;
      box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.9);
    }
    .iseq-v-wipe-handle {
      position: absolute;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      padding: 2px 6px;
      border-radius: 10px;
      background: rgba(18, 18, 18, 0.92);
      border: 1px solid rgba(255, 255, 255, 0.35);
      color: #f0f0f0;
      font-size: 10px;
      font-family: monospace;
      pointer-events: none;
      white-space: nowrap;
      flex: none;
    }
    .iseq-v-wipe-divider:hover .iseq-v-wipe-handle,
    .iseq-v-wipe-divider.dragging .iseq-v-wipe-handle {
      border-color: #4ea1ff;
      color: #ffffff;
    }
    .iseq-v-spec-label {
      position: absolute;
      bottom: 6px;
      z-index: 7;
      max-width: 48%;
      padding: 2px 6px;
      border-radius: 3px;
      background: rgba(0, 0, 0, 0.35);
      color: rgba(255, 255, 255, 0.72);
      font-size: 11px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      line-height: 1.25;
      letter-spacing: 0.01em;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      pointer-events: none;
      user-select: none;
      transform: none !important;
    }
    .iseq-v-spec-label.left {
      left: 8px;
      text-align: left;
    }
    .iseq-v-spec-label.right {
      right: 8px;
      text-align: right;
    }
    .iseq-v-zoom-pill {
      position: absolute;
      top: 8px;
      right: 8px;
      z-index: 8;
      display: none;
      align-items: center;
      gap: 4px;
      padding: 3px 9px;
      border-radius: 11px;
      border: 1px solid rgba(17, 17, 17, 0.24);
      background: rgba(255, 255, 255, 0.62);
      box-shadow: none;
      color: #111111;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 11px;
      font-weight: 700;
      line-height: 1.2;
      font-variant-numeric: tabular-nums;
      cursor: pointer;
      user-select: none;
      pointer-events: auto;
      transition: background 0.12s ease, border-color 0.12s ease;
    }
    .iseq-v-zoom-pill.with-new-pill {
      right: 92px;
    }
    .iseq-v-zoom-pill:hover {
      background: rgba(255, 255, 255, 0.82);
      border-color: rgba(17, 17, 17, 0.36);
      color: #000000;
    }
    .iseq-v-zoom-pill:active {
      background: rgba(240, 240, 240, 0.82);
    }
    .iseq-v-stage-nav {
      position: absolute;
      top: 50%;
      transform: translateY(-50%);
      z-index: 7;
      width: 30px;
      height: 44px;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.22);
      background: rgba(20, 20, 20, 0.72);
      color: #eee;
      font-size: 18px;
      line-height: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      opacity: 0;
      transition: opacity 0.14s ease, background 0.14s ease;
    }
    .iseq-v-stage-nav.prev { left: 8px; }
    .iseq-v-stage-nav.next { right: 8px; }
    .iseq-v-stage:hover .iseq-v-stage-nav:not(:disabled) { opacity: 0.92; }
    .iseq-v-stage-nav:hover:not(:disabled) {
      opacity: 1 !important;
      background: rgba(45, 45, 45, 0.9);
    }
    .iseq-v-stage-nav:disabled {
      opacity: 0 !important;
      pointer-events: none;
    }
    .iseq-v-empty {
      color: #888;
      font-size: 12px;
      padding: 12px;
      text-align: center;
    }
    .iseq-v-new-pill {
      position: absolute;
      top: 8px;
      right: 8px;
      z-index: 7;
      background: #2b6cb0;
      color: #fff;
      border: 1px solid #63b3ed;
      border-radius: 12px;
      padding: 3px 9px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .iseq-v-filmstrip-wrap {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 4px 6px;
      background: #202121;
      border-top: 1px solid #303030;
      flex: 0 0 auto;
      overscroll-behavior: contain;
    }
    .iseq-v-nav-btn {
      flex: 0 0 22px;
      height: 40px;
      background: #2c2c2c;
      border: 1px solid #444;
      border-radius: 4px;
      color: #ccc;
      font-size: 14px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0;
    }
    .iseq-v-nav-btn:disabled {
      opacity: 0.35;
      cursor: not-allowed;
    }
    .iseq-v-filmstrip {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      flex-direction: row;
      align-items: center;
      gap: 5px;
      overflow-x: auto;
      overflow-y: hidden;
      padding: 2px 0;
      scrollbar-width: thin;
      overscroll-behavior: contain;
    }
    .iseq-v-thumb {
      position: relative;
      flex: 0 0 42px;
      width: 42px;
      height: 42px;
      border-radius: 4px;
      overflow: hidden;
      border: 2px solid transparent;
      background: #141414;
      cursor: pointer;
      padding: 0;
      box-sizing: border-box;
    }
    .iseq-v-thumb.active { border-color: #4ea1ff; }
    .iseq-v-thumb img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
      pointer-events: none;
    }
    .iseq-v-thumb-placeholder {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 2px;
      color: #999;
      font-size: 8px;
      line-height: 1.2;
      text-align: center;
      pointer-events: none;
    }
    .iseq-v-thumb-flag {
      position: absolute;
      top: 2px;
      right: 2px;
      padding: 0 3px;
      border-radius: 3px;
      font-size: 9px;
      font-weight: 700;
      line-height: 13px;
      color: #fff;
      background: rgba(0, 0, 0, 0.75);
    }
    .iseq-v-info-text {
      flex: 1 1 auto;
      min-width: 24px;
      color: #bbb;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      transition: color 0.14s ease;
    }
    .iseq-v-info-text:hover {
      color: #e6e6e6;
    }
    .iseq-v-actions {
      display: flex;
      align-items: center;
      gap: 4px;
      flex: 0 0 auto;
    }
    .iseq-v-action-btn {
      background: #2f2f2f;
      border: 1px solid #4a4a4a;
      border-radius: 4px;
      color: #ddd;
      font-size: 11px;
      padding: 2px 6px;
      line-height: 1.25;
      cursor: pointer;
      white-space: nowrap;
    }
    .iseq-v-action-btn:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }
    .iseq-v-action-btn.active {
      border-color: #4a90d9;
      color: #9cc7f0;
      background: #283848;
    }
    .iseq-v-action-btn.locked {
      border-color: #eab308;
      color: #facc15;
      background: #3b3112;
      font-weight: 600;
    }
  `;
}

// --- Node UI Setup & Lifecycle ---

export function setupViewerUI(nodeType) {
  const origNodeCreated = nodeType.prototype.onNodeCreated;

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;
    if (node._iseqViewerUiInitialized) return ret;
    node._iseqViewerUiInitialized = true;
    node._iseqViewerUiDisposed = false;

    ensureViewerStyles();

    // --- DOM Container & Stage Construction ---

    const { upperDOM, lowerDOM } = createNodeUIDOMBox(node, {
      widgetName: "iseq_viewer_dombox",
      initialWidth: INITIAL_NODE_W,
      initialHeight: INITIAL_NODE_H,
      upperDOM: { visible: true, flex: true },
      lowerDOM: { visible: true, flex: false },
      flushUpper: true,
      // A small stage plus filmstrip plus status bar need this floor.
      minHeight: 160,
    });

    const cleanupFns = [];

    const upperDOMStage = document.createElement("div");
    upperDOMStage.className = "iseq-v-stage";
    // Stage zoom owns wheel here so dombox panel scrolling never claims it.
    upperDOMStage.dataset.iseqWheelOwner = "1";

    const upperDOMStageInner = document.createElement("div");
    upperDOMStageInner.className = "iseq-v-stage-inner";

    const upperDOMStageBox = document.createElement("div");
    upperDOMStageBox.className = "iseq-v-stage-box";
    upperDOMStageBox.style.display = "none";

    const upperDOMBaseLayer = document.createElement("div");
    upperDOMBaseLayer.className = "iseq-v-img-layer";
    const upperDOMBaseImg = document.createElement("img");
    upperDOMBaseImg.className = "iseq-v-img";
    upperDOMBaseImg.decoding = "async";
    upperDOMBaseImg.alt = "Image A";
    upperDOMBaseLayer.appendChild(upperDOMBaseImg);

    const upperDOMWipeOverlay = document.createElement("div");
    upperDOMWipeOverlay.className = "iseq-v-wipe-overlay";
    upperDOMWipeOverlay.style.display = "none";
    const upperDOMWipeImg = document.createElement("img");
    upperDOMWipeImg.className = "iseq-v-img";
    upperDOMWipeImg.decoding = "async";
    upperDOMWipeImg.alt = "Image B";
    upperDOMWipeOverlay.appendChild(upperDOMWipeImg);

    upperDOMStageBox.append(upperDOMBaseLayer, upperDOMWipeOverlay);

    const upperDOMWipeDivider = document.createElement("div");
    upperDOMWipeDivider.className = "iseq-v-wipe-divider";
    upperDOMWipeDivider.style.display = "none";
    const upperDOMWipeHandle = document.createElement("div");
    upperDOMWipeHandle.className = "iseq-v-wipe-handle";
    upperDOMWipeHandle.textContent = "50%";
    upperDOMWipeDivider.appendChild(upperDOMWipeHandle);

    const upperDOMLeftSpecLabel = document.createElement("div");
    upperDOMLeftSpecLabel.className = "iseq-v-spec-label left";
    upperDOMLeftSpecLabel.style.display = "none";

    const upperDOMRightSpecLabel = document.createElement("div");
    upperDOMRightSpecLabel.className = "iseq-v-spec-label right";
    upperDOMRightSpecLabel.style.display = "none";

    const upperDOMZoomPill = document.createElement("button");
    upperDOMZoomPill.type = "button";
    upperDOMZoomPill.className = "iseq-v-zoom-pill";
    upperDOMZoomPill.title = "Click to reset zoom to 100%";

    const upperDOMStagePrevBtn = document.createElement("button");
    upperDOMStagePrevBtn.type = "button";
    upperDOMStagePrevBtn.className = "iseq-v-stage-nav prev";
    upperDOMStagePrevBtn.textContent = "‹";

    const upperDOMStageNextBtn = document.createElement("button");
    upperDOMStageNextBtn.type = "button";
    upperDOMStageNextBtn.className = "iseq-v-stage-nav next";
    upperDOMStageNextBtn.textContent = "›";

    const upperDOMEmptyLabel = document.createElement("div");
    upperDOMEmptyLabel.className = "iseq-v-empty";
    upperDOMEmptyLabel.textContent = "Waiting for images...";

    const upperDOMNewFrameBtn = document.createElement("button");
    upperDOMNewFrameBtn.type = "button";
    upperDOMNewFrameBtn.className = "iseq-v-new-pill";
    upperDOMNewFrameBtn.textContent = "New frame ↓";
    upperDOMNewFrameBtn.style.display = "none";

    upperDOMStageInner.append(upperDOMStageBox, upperDOMWipeDivider, upperDOMEmptyLabel);
    upperDOMStage.append(
      upperDOMStageInner,
      upperDOMLeftSpecLabel,
      upperDOMRightSpecLabel,
      upperDOMZoomPill,
      upperDOMStagePrevBtn,
      upperDOMStageNextBtn,
      upperDOMNewFrameBtn,
    );

    // --- Filmstrip & Footer Controls Construction ---

    const upperDOMFilmstripWrap = document.createElement("div");
    upperDOMFilmstripWrap.className = "iseq-v-filmstrip-wrap";
    // Filmstrip horizontal wheel owns its area for the same reason as the stage.
    upperDOMFilmstripWrap.dataset.iseqWheelOwner = "1";

    const upperDOMPrevBtn = document.createElement("button");
    upperDOMPrevBtn.type = "button";
    upperDOMPrevBtn.className = "iseq-v-nav-btn";
    upperDOMPrevBtn.textContent = "‹";

    const upperDOMFilmstrip = document.createElement("div");
    upperDOMFilmstrip.className = "iseq-v-filmstrip";

    const scrollFilmstripByWheel = (e) => {
      if (node._iseqViewerUiDisposed) return false;
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation?.();
      if (upperDOMFilmstrip.scrollWidth > upperDOMFilmstrip.clientWidth) {
        const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
        upperDOMFilmstrip.scrollLeft += delta;
      }
      return true;
    };

    const onFilmstripWheel = (e) => {
      scrollFilmstripByWheel(e);
    };

    const isPointInFilmstripArea = (clientX, clientY) => {
      const rect = upperDOMFilmstripWrap.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return false;
      return (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      );
    };

    upperDOMFilmstripWrap.addEventListener("wheel", onFilmstripWheel, {
      passive: false,
      capture: true,
    });
    upperDOMFilmstrip.addEventListener("wheel", onFilmstripWheel, {
      passive: false,
      capture: true,
    });
    cleanupFns.push(() => {
      upperDOMFilmstripWrap.removeEventListener("wheel", onFilmstripWheel, { capture: true });
      upperDOMFilmstrip.removeEventListener("wheel", onFilmstripWheel, { capture: true });
    });

    const upperDOMNextBtn = document.createElement("button");
    upperDOMNextBtn.type = "button";
    upperDOMNextBtn.className = "iseq-v-nav-btn";
    upperDOMNextBtn.textContent = "›";

    upperDOMFilmstripWrap.append(upperDOMPrevBtn, upperDOMFilmstrip, upperDOMNextBtn);
    upperDOM.append(upperDOMStage, upperDOMFilmstripWrap);

    const lowerDOMInfoText = document.createElement("div");
    lowerDOMInfoText.className = "iseq-v-info-text";
    lowerDOMInfoText.textContent = "No image";

    const lowerDOMActionsWrap = document.createElement("div");
    lowerDOMActionsWrap.className = "iseq-v-actions";

    const lowerDOMCompareBtn = document.createElement("button");
    lowerDOMCompareBtn.type = "button";
    lowerDOMCompareBtn.className = "iseq-v-action-btn";
    lowerDOMCompareBtn.textContent = "A/B: Off";
    lowerDOMCompareBtn.disabled = true;

    const lowerDOMFlagBtn = document.createElement("button");
    lowerDOMFlagBtn.type = "button";
    lowerDOMFlagBtn.className = "iseq-v-action-btn";
    lowerDOMFlagBtn.textContent = "Flag";

    const lowerDOMFollowBtn = document.createElement("button");
    lowerDOMFollowBtn.type = "button";
    lowerDOMFollowBtn.className = "iseq-v-action-btn active";
    lowerDOMFollowBtn.textContent = "Follow";

    lowerDOMActionsWrap.append(lowerDOMCompareBtn, lowerDOMFlagBtn, lowerDOMFollowBtn);
    lowerDOM.append(lowerDOMInfoText, lowerDOMActionsWrap);

    // --- Internal View State & Transform Helpers ---

    let currentState = {
      images: [],
      currentIndex: 0,
      userLocked: false,
      hasUnseenNewFrame: false,
      compareMode: "off",
      splitRatio: 0.5,
      toggleShowCompareB: false,
      isCheckpointResume: false,
      checkpointResumed: false,
      checkpointId: "",
      resumeStep: null,
      isCleared: false,
      emptyText: "",
      zoom: 1,
      panX: 0,
      panY: 0,
    };

    let draggingWipe = false;
    let draggingPan = false;
    let panMoved = false;
    let suppressNextClick = false;
    let panStartClientX = 0;
    let panStartClientY = 0;
    let panOriginX = 0;
    let panOriginY = 0;
    let rafId = null;
    const thumbCards = [];

    const clampZoom = (z) => {
      const n = Number(z);
      if (!Number.isFinite(n) || n <= 1) return MIN_ZOOM;
      return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, n));
    };

    const getZoomPercent = () => Math.round(clampZoom(currentState.zoom) * 100);

    const isZoomedIn = () => getZoomPercent() > 100;

    const syncZoomPillVisual = () => {
      const hasImages = Array.isArray(currentState.images) && currentState.images.length > 0;
      const showPill = hasImages && !currentState.isCleared && isZoomedIn();
      if (!showPill) {
        upperDOMZoomPill.style.display = "none";
        upperDOMZoomPill.classList.remove("with-new-pill");
        return;
      }
      const hasNewPill = Boolean(currentState.userLocked && currentState.hasUnseenNewFrame);
      upperDOMZoomPill.classList.toggle("with-new-pill", hasNewPill);
      upperDOMZoomPill.textContent = `${getZoomPercent()}%`;
      upperDOMZoomPill.style.display = "inline-flex";
    };

    const setDividerHoverVisual = (hovered) => {
      const h = Boolean(hovered);
      upperDOMStageInner.classList.toggle("divider-hover", h && !draggingWipe);
      node.onDividerHoverChange?.(h);
    };

    const applyTransformVisual = () => {
      const z = clampZoom(currentState.zoom);
      const zoomed = z > 1.0001;
      const px = zoomed ? Number(currentState.panX) || 0 : 0;
      const py = zoomed ? Number(currentState.panY) || 0 : 0;
      currentState.zoom = z;
      currentState.panX = px;
      currentState.panY = py;
      const transformStr = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px) scale(${z.toFixed(3)})`;
      upperDOMBaseImg.classList.toggle("zoomed", zoomed);
      upperDOMWipeImg.classList.toggle("zoomed", zoomed);
      upperDOMBaseImg.style.setProperty("transform", transformStr, "important");
      upperDOMWipeImg.style.setProperty("transform", transformStr, "important");
      syncZoomPillVisual();
    };

    const resetViewTransform = () => {
      currentState.zoom = 1;
      currentState.panX = 0;
      currentState.panY = 0;
      if (node._viewerState) {
        node._viewerState.zoom = 1;
        node._viewerState.panX = 0;
        node._viewerState.panY = 0;
      }
      applyTransformVisual();
    };

    const cancelPendingFrame = () => {
      if (rafId == null) return;
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      } else {
        clearTimeout(rafId);
      }
      rafId = null;
    };

    node._iseqCancelViewerRaf = () => {
      draggingWipe = false;
      draggingPan = false;
      panMoved = false;
      upperDOMStageInner.classList.remove("panning", "divider-hover", "divider-dragging");
      upperDOMWipeDivider.classList.remove("dragging");
      cancelPendingFrame();
    };

    const updateSplitVisual = (ratio) => {
      const num = Number(ratio);
      const clamped = Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : 0.5;
      const pct = (clamped * 100).toFixed(1);
      upperDOMWipeOverlay.style.clipPath = `inset(0 0 0 ${pct}%)`;
      upperDOMWipeDivider.style.left = `${pct}%`;
      upperDOMWipeHandle.textContent = `${Math.round(clamped * 100)}%`;
    };

    // --- Pointer, Wheel & Action Event Bindings ---

    const getRatioFromEvent = (e) => {
      const rect = upperDOMStageInner.getBoundingClientRect();
      if (!rect || rect.width <= 0) return 0.5;
      return Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    };

    const onWipePointerEnter = () => {
      if (node._iseqViewerUiDisposed) return;
      setDividerHoverVisual(true);
    };

    const onWipePointerLeave = () => {
      if (node._iseqViewerUiDisposed || draggingWipe) return;
      setDividerHoverVisual(false);
    };

    const onWipePointerDown = (e) => {
      if (node._iseqViewerUiDisposed) return;
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      draggingWipe = true;
      setDividerHoverVisual(true);
      upperDOMWipeDivider.classList.add("dragging");
      upperDOMStageInner.classList.add("divider-dragging");
      const ratio = getRatioFromEvent(e);
      currentState.splitRatio = ratio;
      updateSplitVisual(ratio);
      node.onDividerDragStart?.(ratio, e.button);
      node.onSplitRatioChange?.(ratio);
      upperDOMWipeDivider.setPointerCapture?.(e.pointerId);
    };

    const onStagePointerDown = (e) => {
      if (node._iseqViewerUiDisposed || draggingWipe) return;
      if (e.button !== 0) return;
      if (!(currentState.images && currentState.images.length > 0)) return;
      e.stopPropagation();
      draggingPan = true;
      panMoved = false;
      panStartClientX = e.clientX;
      panStartClientY = e.clientY;
      panOriginX = Number(currentState.panX) || 0;
      panOriginY = Number(currentState.panY) || 0;
      upperDOMStageInner.classList.add("panning");
      upperDOMStageInner.setPointerCapture?.(e.pointerId);
    };

    const onStagePointerMove = (e) => {
      if (node._iseqViewerUiDisposed) return;
      if (draggingWipe) {
        if ((e.buttons & 1) === 0) {
          endPointerInteractions(e);
          return;
        }
        e.stopPropagation();
        const ratio = getRatioFromEvent(e);
        currentState.splitRatio = ratio;
        updateSplitVisual(ratio);
        node.onDividerDragMove?.(ratio, e.buttons);
        node.onSplitRatioChange?.(ratio);
        return;
      }
      if (draggingPan) {
        e.stopPropagation();
        const dx = e.clientX - panStartClientX;
        const dy = e.clientY - panStartClientY;
        if (!panMoved && Math.hypot(dx, dy) >= PAN_DRAG_THRESHOLD_PX) {
          panMoved = true;
        }
        if (panMoved) {
          const z = clampZoom(currentState.zoom);
          if (z > 1.0001) {
            currentState.panX = panOriginX + dx;
            currentState.panY = panOriginY + dy;
            if (node._viewerState) {
              node._viewerState.zoom = z;
              node._viewerState.panX = currentState.panX;
              node._viewerState.panY = currentState.panY;
            }
            applyTransformVisual();
          }
        }
      }
    };

    const endPointerInteractions = (e) => {
      if (draggingWipe) {
        const ratio =
          e && typeof e.clientX === "number" ? getRatioFromEvent(e) : currentState.splitRatio;
        draggingWipe = false;
        upperDOMWipeDivider.classList.remove("dragging");
        upperDOMStageInner.classList.remove("divider-dragging");
        suppressNextClick = true;
        node.onDividerDragEnd?.(ratio);
        try {
          if (e?.pointerId != null) upperDOMWipeDivider.releasePointerCapture?.(e.pointerId);
        } catch (_) {}
      }
      if (draggingPan) {
        draggingPan = false;
        upperDOMStageInner.classList.remove("panning");
        if (panMoved) {
          suppressNextClick = true;
        }
        panMoved = false;
        try {
          if (e?.pointerId != null) upperDOMStageInner.releasePointerCapture?.(e.pointerId);
        } catch (_) {}
      }
    };

    upperDOMWipeDivider.addEventListener("pointerenter", onWipePointerEnter);
    upperDOMWipeDivider.addEventListener("pointerleave", onWipePointerLeave);
    upperDOMWipeDivider.addEventListener("pointerdown", onWipePointerDown);
    upperDOMStageInner.addEventListener("pointerdown", onStagePointerDown);
    upperDOMStageInner.addEventListener("pointermove", onStagePointerMove);
    upperDOMWipeDivider.addEventListener("pointerup", endPointerInteractions);
    upperDOMWipeDivider.addEventListener("pointercancel", endPointerInteractions);
    upperDOMStageInner.addEventListener("pointerup", endPointerInteractions);
    upperDOMStageInner.addEventListener("pointercancel", endPointerInteractions);
    cleanupFns.push(() => {
      upperDOMWipeDivider.removeEventListener("pointerenter", onWipePointerEnter);
      upperDOMWipeDivider.removeEventListener("pointerleave", onWipePointerLeave);
      upperDOMWipeDivider.removeEventListener("pointerdown", onWipePointerDown);
      upperDOMStageInner.removeEventListener("pointerdown", onStagePointerDown);
      upperDOMStageInner.removeEventListener("pointermove", onStagePointerMove);
      upperDOMWipeDivider.removeEventListener("pointerup", endPointerInteractions);
      upperDOMWipeDivider.removeEventListener("pointercancel", endPointerInteractions);
      upperDOMStageInner.removeEventListener("pointerup", endPointerInteractions);
      upperDOMStageInner.removeEventListener("pointercancel", endPointerInteractions);
    });

    const onStageWheel = (e) => {
      if (node._iseqViewerUiDisposed) return;
      if (isPointInFilmstripArea(e.clientX, e.clientY)) {
        scrollFilmstripByWheel(e);
        return;
      }
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation?.();

      if (!(currentState.images && currentState.images.length > 0)) return;
      if (draggingWipe) return;

      const prevZoom = clampZoom(currentState.zoom);
      let nextZoom = prevZoom;
      if (e.deltaY < 0) {
        nextZoom = clampZoom(prevZoom * 1.15);
      } else if (e.deltaY > 0) {
        nextZoom = prevZoom <= 1.001 ? MIN_ZOOM : clampZoom(prevZoom / 1.15);
        if (Math.round(nextZoom * 100) <= 100) {
          nextZoom = MIN_ZOOM;
        }
      }
      if (Math.abs(nextZoom - prevZoom) < 0.0005 && nextZoom === prevZoom) return;

      const rect = upperDOMStageInner.getBoundingClientRect();
      const cx = rect && rect.width > 0 ? rect.left + rect.width / 2 : e.clientX;
      const cy = rect && rect.height > 0 ? rect.top + rect.height / 2 : e.clientY;
      const ox = e.clientX - cx;
      const oy = e.clientY - cy;

      const prevPanX = Number(currentState.panX) || 0;
      const prevPanY = Number(currentState.panY) || 0;
      const ratio = nextZoom / prevZoom;

      currentState.zoom = nextZoom;
      if (nextZoom <= MIN_ZOOM + 0.0001) {
        currentState.zoom = MIN_ZOOM;
        currentState.panX = 0;
        currentState.panY = 0;
      } else {
        currentState.panX = ox - (ox - prevPanX) * ratio;
        currentState.panY = oy - (oy - prevPanY) * ratio;
      }
      if (node._viewerState) {
        node._viewerState.zoom = currentState.zoom;
        node._viewerState.panX = currentState.panX;
        node._viewerState.panY = currentState.panY;
      }
      applyTransformVisual();
    };

    const onWindowWheelGuard = (e) => {
      if (node._iseqViewerUiDisposed) return;
      if (isPointInFilmstripArea(e.clientX, e.clientY)) {
        scrollFilmstripByWheel(e);
        return;
      }
      if (!(currentState.images && currentState.images.length > 0)) return;
      const rect = upperDOMStage.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const inside =
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
      if (!inside) return;
      onStageWheel(e);
    };

    upperDOMStage.addEventListener("wheel", onStageWheel, { passive: false, capture: true });
    upperDOMStageInner.addEventListener("wheel", onStageWheel, { passive: false, capture: true });
    if (typeof window !== "undefined") {
      window.addEventListener("wheel", onWindowWheelGuard, { passive: false, capture: true });
    }
    cleanupFns.push(() => {
      upperDOMStage.removeEventListener("wheel", onStageWheel, { capture: true });
      upperDOMStageInner.removeEventListener("wheel", onStageWheel, { capture: true });
      if (typeof window !== "undefined") {
        window.removeEventListener("wheel", onWindowWheelGuard, { capture: true });
      }
    });

    const onZoomPillClick = (e) => {
      if (node._iseqViewerUiDisposed) return;
      e.stopPropagation();
      e.preventDefault();
      resetViewTransform();
      node._persistViewerSnapshot?.();
    };

    const onStageDblClick = (e) => {
      if (node._iseqViewerUiDisposed) return;
      e.stopPropagation();
      resetViewTransform();
    };

    const onStageClick = (e) => {
      if (node._iseqViewerUiDisposed) return;
      e.stopPropagation();
      if (suppressNextClick) {
        suppressNextClick = false;
        return;
      }
      if (!draggingWipe && currentState.compareMode === "toggle") {
        node.onToggleCompareSide?.();
      }
    };

    const onNewFrameClick = (e) => {
      if (node._iseqViewerUiDisposed) return;
      e.stopPropagation();
      node.onJumpToLatest?.();
    };

    upperDOMZoomPill.addEventListener("click", onZoomPillClick);
    upperDOMStageInner.addEventListener("dblclick", onStageDblClick);
    upperDOMStageInner.addEventListener("click", onStageClick);
    upperDOMNewFrameBtn.addEventListener("click", onNewFrameClick);
    cleanupFns.push(() => {
      upperDOMZoomPill.removeEventListener("click", onZoomPillClick);
      upperDOMStageInner.removeEventListener("dblclick", onStageDblClick);
      upperDOMStageInner.removeEventListener("click", onStageClick);
      upperDOMNewFrameBtn.removeEventListener("click", onNewFrameClick);
    });

    const triggerPrev = (e) => {
      if (node._iseqViewerUiDisposed) return;
      e.stopPropagation();
      node.onPrevImage?.();
    };
    const triggerNext = (e) => {
      if (node._iseqViewerUiDisposed) return;
      e.stopPropagation();
      node.onNextImage?.();
    };

    upperDOMStagePrevBtn.addEventListener("click", triggerPrev);
    upperDOMStageNextBtn.addEventListener("click", triggerNext);
    upperDOMPrevBtn.addEventListener("click", triggerPrev);
    upperDOMNextBtn.addEventListener("click", triggerNext);
    cleanupFns.push(() => {
      upperDOMStagePrevBtn.removeEventListener("click", triggerPrev);
      upperDOMStageNextBtn.removeEventListener("click", triggerNext);
      upperDOMPrevBtn.removeEventListener("click", triggerPrev);
      upperDOMNextBtn.removeEventListener("click", triggerNext);
    });

    const onCompareClick = (e) => {
      if (node._iseqViewerUiDisposed || lowerDOMCompareBtn.disabled) return;
      e.stopPropagation();
      node.onCycleCompareMode?.();
    };
    const onFlagClick = (e) => {
      if (node._iseqViewerUiDisposed) return;
      e.stopPropagation();
      node.onCycleFlag?.(currentState.currentIndex);
    };
    const onFollowClick = (e) => {
      if (node._iseqViewerUiDisposed) return;
      e.stopPropagation();
      node.onToggleFollowLock?.();
    };

    lowerDOMCompareBtn.addEventListener("click", onCompareClick);
    lowerDOMFlagBtn.addEventListener("click", onFlagClick);
    lowerDOMFollowBtn.addEventListener("click", onFollowClick);
    cleanupFns.push(() => {
      lowerDOMCompareBtn.removeEventListener("click", onCompareClick);
      lowerDOMFlagBtn.removeEventListener("click", onFlagClick);
      lowerDOMFollowBtn.removeEventListener("click", onFollowClick);
    });

    // --- Image Loading & Fallback Handling ---

    const syncFallbackMessage = () => {
      const images = currentState.images || [];
      const idx = currentState.currentIndex || 0;
      const item = images[idx];
      if (!item) return;
      const baseHidden = upperDOMBaseImg.style.display === "none";
      const wipeHidden =
        upperDOMWipeOverlay.style.display === "none" || upperDOMWipeImg.style.display === "none";
      if (baseHidden && wipeHidden) {
        const current = images[idx];
        upperDOMEmptyLabel.textContent = current?.cacheError
          ? current.cacheError
          : current?.evicted
            ? "Cache evicted — rerun to restore"
            : "Preview unavailable — source or cache file could not be read";
        upperDOMEmptyLabel.style.display = "block";
      }
    };

    const bindHighResFallback = (imgEl, getItemFn, side = "A") => {
      const onLoad = () => {
        if (node._iseqViewerUiDisposed) return;
        imgEl.style.display = "block";
        upperDOMEmptyLabel.style.display = "none";
        const idx = currentState.currentIndex;
        const item = getItemFn();
        const prevW = side === "B" ? Number(item?.compareWidth || 0) : Number(item?.width || 0);
        const prevH = side === "B" ? Number(item?.compareHeight || 0) : Number(item?.height || 0);
        if (
          imgEl.naturalWidth > 0 &&
          imgEl.naturalHeight > 0 &&
          (imgEl.naturalWidth !== prevW || imgEl.naturalHeight !== prevH)
        ) {
          node.onImageDimensionsLoaded?.(idx, imgEl.naturalWidth, imgEl.naturalHeight, side);
        }
        renderSpecLabels();
        renderInfoBox();
      };
      const onError = () => {
        if (node._iseqViewerUiDisposed) return;
        const item = getItemFn();
        if (!item) return;
        const step = Number(imgEl.dataset.iseqFallbackStep || "0");
        if (step === 0) {
          const highFallback =
            side === "B" ? item.compareFallbackUrl || "" : item.fallbackUrl || "";
          if (highFallback && imgEl.src !== highFallback) {
            imgEl.dataset.iseqFallbackStep = "1";
            imgEl.src = highFallback;
            return;
          }
        }
        if (step <= 1) {
          const thumbFallback =
            side === "B" ? item.compareThumbUrl || "" : item.thumbUrl || "";
          if (thumbFallback && imgEl.src !== thumbFallback) {
            imgEl.dataset.iseqFallbackStep = "2";
            imgEl.src = thumbFallback;
            return;
          }
        }
        imgEl.style.display = "none";
        node.onImageLoadFailed?.(currentState.currentIndex, side);
        syncFallbackMessage();
      };
      imgEl.addEventListener("load", onLoad);
      imgEl.addEventListener("error", onError);
      cleanupFns.push(() => {
        imgEl.removeEventListener("load", onLoad);
        imgEl.removeEventListener("error", onError);
      });
    };

    bindHighResFallback(
      upperDOMBaseImg,
      () => currentState.images?.[currentState.currentIndex] || null,
      "A",
    );
    bindHighResFallback(
      upperDOMWipeImg,
      () => currentState.images?.[currentState.currentIndex] || null,
      "B",
    );

    node._iseqViewerUiCleanup = () => {
      node._iseqViewerUiDisposed = true;
      node._iseqCancelViewerRaf?.();
      while (cleanupFns.length > 0) {
        const fn = cleanupFns.pop();
        try {
          fn();
        } catch (_) {}
      }
    };

    // --- Filmstrip (Thumbnail-Only), Stage Spec Labels & Filename Info Bar Rendering ---

    const getThumbnailOnlySrc = (img) => thumbCandidates(img)[0] || "";

    const syncThumbBadge = (cardObj, flag) => {
      const fMeta = FLAG_META[flag] || FLAG_META.none;
      if (fMeta.badge) {
        if (!cardObj.badgeEl) {
          const badgeEl = document.createElement("span");
          badgeEl.className = "iseq-v-thumb-flag";
          cardObj.btn.appendChild(badgeEl);
          cardObj.badgeEl = badgeEl;
        }
        cardObj.badgeEl.textContent = fMeta.badge;
        cardObj.badgeEl.style.background = fMeta.badgeColor || "rgba(0,0,0,0.75)";
      } else if (cardObj.badgeEl) {
        cardObj.badgeEl.remove();
        cardObj.badgeEl = null;
      }
    };

    const syncFilmstrip = (images, activeIdx) => {
      while (thumbCards.length > images.length) {
        const removed = thumbCards.pop();
        removed?.cleanup?.();
        if (removed?.imgEl) removed.imgEl.removeAttribute("src");
        removed?.btn?.remove();
      }
      for (let i = 0; i < images.length; i += 1) {
        const img = images[i];
        const step = Math.max(1, Math.floor(Number(img.step) || i + 1));
        const sub = Math.max(0, Math.floor(Number(img.sub) || 0));
        const key = `${step}:${sub}`;
        const candidates = thumbCandidates(img);
        const thumbSrc = candidates[0] || "";
        let cardObj = thumbCards[i];
        if (!cardObj || cardObj.key !== key) {
          cardObj?.cleanup?.();
          cardObj?.btn?.remove();
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "iseq-v-thumb";
          const tImg = document.createElement("img");
          tImg.loading = "lazy";
          tImg.decoding = "async";
          tImg.alt = img.sourceName || img.filename || `Frame ${step}.${sub}`;
          const placeholderEl = document.createElement("span");
          placeholderEl.className = "iseq-v-thumb-placeholder";
          placeholderEl.textContent = "Preview unavailable";
          btn.append(tImg, placeholderEl);
          const idxCopy = i;
          const onThumbClick = (e) => {
            if (node._iseqViewerUiDisposed) return;
            e.stopPropagation();
            node.onThumbnailSelected?.(idxCopy);
          };
          btn.addEventListener("click", onThumbClick);
          cardObj = {
            key,
            btn,
            imgEl: tImg,
            placeholderEl,
            candidates,
            currentSrc: "",
            // A transient thumb failure is remembered per source so later
            // syncs keep the fallback or placeholder instead of reviving
            // the broken image element.
            failedSrcs: new Set(),
            retriedSrcs: new Set(),
            retryTimer: null,
            badgeEl: null,
            lastFlag: null,
            cleanup: () => {
              btn.removeEventListener("click", onThumbClick);
              if (cardObj.retryTimer) clearTimeout(cardObj.retryTimer);
              cardObj.retryTimer = null;
            },
          };
          const showThumb = (src) => {
            cardObj.currentSrc = src;
            if (src) {
              if (tImg.getAttribute("src") !== src) tImg.src = src;
              tImg.style.display = "block";
              placeholderEl.style.display = "none";
            } else {
              tImg.style.display = "none";
              placeholderEl.style.display = "flex";
            }
          };
          cardObj.showThumb = showThumb;
          tImg.addEventListener("load", () => {
            // A cache-busted retry that loads heals the original source.
            for (const src of [...cardObj.failedSrcs]) {
              if (cardObj.currentSrc.startsWith(src)) cardObj.failedSrcs.delete(src);
            }
            showThumb(cardObj.currentSrc);
          });
          tImg.addEventListener("error", () => {
            const failed = cardObj.currentSrc;
            if (!failed) {
              showThumb("");
              return;
            }
            const original = cardObj.candidates.find((src) => failed.startsWith(src)) || failed;
            cardObj.failedSrcs.add(original);
            const fallback = resolveThumbSrc(cardObj.candidates, cardObj.failedSrcs);
            if (fallback) {
              showThumb(fallback);
              return;
            }
            showThumb("");
            // One delayed cache-busted retry of the original A thumb: the
            // failure window (owner check, cancelled request) is transient
            // and the cached file itself is usually fine.
            const primary = cardObj.candidates[0] || "";
            if (primary && !cardObj.retriedSrcs.has(primary) && !node._iseqViewerUiDisposed) {
              cardObj.retriedSrcs.add(primary);
              cardObj.retryTimer = setTimeout(() => {
                cardObj.retryTimer = null;
                if (node._iseqViewerUiDisposed || !cardObj.btn.isConnected) return;
                if (resolveThumbSrc(cardObj.candidates, cardObj.failedSrcs)) return;
                showThumb(cacheBustThumbSrc(primary, Date.now()));
              }, 1500);
            }
          });
          thumbCards[i] = cardObj;
          if (upperDOMFilmstrip.children[i]) {
            upperDOMFilmstrip.insertBefore(btn, upperDOMFilmstrip.children[i]);
          } else {
            upperDOMFilmstrip.appendChild(btn);
          }
        }
        cardObj.candidates = candidates;
        if (cardObj.placeholderEl) {
          cardObj.placeholderEl.textContent = img.cacheError
            ? "Cache failed"
            : img.evicted
              ? "Cache evicted"
              : "Preview unavailable";
        }
        // Respect recorded failures across syncs: never reset display back
        // to a failed source or hide the placeholder behind a broken img.
        const desiredSrc = resolveThumbSrc(candidates, cardObj.failedSrcs);
        const retryInFlight = cardObj.currentSrc &&
          candidates.some((src) => cardObj.currentSrc.startsWith(src) && cardObj.currentSrc !== src);
        if (desiredSrc) {
          if (cardObj.currentSrc !== desiredSrc) cardObj.showThumb(desiredSrc);
          else {
            cardObj.imgEl.style.display = "block";
            cardObj.placeholderEl.style.display = "none";
          }
        } else if (!retryInFlight) {
          cardObj.showThumb("");
        }
        const flag = img.flag || "none";
        if (cardObj.lastFlag !== flag) {
          cardObj.lastFlag = flag;
          syncThumbBadge(cardObj, flag);
        }
        cardObj.btn.classList.toggle("active", i === activeIdx);
        cardObj.btn.title =
          `Step ${step}${sub ? `.${sub}` : ""}: ` +
          `${img.sourceName || img.source_name || img.filename || img.fullPath || ""}` +
          (thumbSrc ? "" : img.evicted ? " (cache evicted, rerun to restore)" : " (preview unavailable)");
      }
      thumbCards[activeIdx]?.btn?.scrollIntoView?.({
        behavior: "auto",
        block: "nearest",
        inline: "nearest",
      });
    };

    const isBareOrCorruptedName = (val) => {
      const s = String(val || "").trim();
      if (!s) return true;
      if (/^[0-9_]+_?$/i.test(s) && !/\.[a-z0-9]{2,5}$/i.test(s)) return true;
      if (/^[0-9a-zA-Z_-]{4,24}_[ab]_\d+x\d+_[0-9a-fA-F]{6,64}_*\.png$/i.test(s)) {
        return true;
      }
      return false;
    };

    const extractFromPathLike = (rawPath) => {
      let s = String(rawPath || "").trim();
      if (!s) return "";
      if (s.startsWith("/iseq/image") || s.startsWith("/iseq/thumb")) {
        try {
          const u = new URL(s, "http://localhost");
          s = u.searchParams.get("path") || s;
        } catch (_) {}
      } else if (s.startsWith("/view?")) {
        try {
          const u = new URL(s, "http://localhost");
          s = u.searchParams.get("filename") || s;
        } catch (_) {}
      }
      const base = (s.split("?")[0].replace(/\\/g, "/").split("/").pop() || "").trim();
      if (!base) return "";
      const compactLabeled = base.match(
        /^[0-9a-zA-Z_-]{4,24}_[ab]_\d+x\d+_[0-9a-fA-F]{6,64}_(.+?)(?:\.png)?$/i,
      );
      if (compactLabeled && compactLabeled[1]) {
        return String(compactLabeled[1]).replace(/_+$/g, "").trim();
      }
      return base.replace(/_+$/g, "").trim() || base;
    };

    const cleanPreviewLabel = (val, item = null) => {
      const s = String(val || "").trim();
      const match = s.match(/^Preview\((.+)\)$/i);
      const unwrapped = match && match[1] ? match[1].trim() : s;
      if (unwrapped && !isBareOrCorruptedName(unwrapped)) {
        const compactLabeled = unwrapped.match(
          /^[0-9a-zA-Z_-]{4,24}_[ab]_\d+x\d+_[0-9a-fA-F]{6,64}_(.+?)(?:\.png)?$/i,
        );
        if (compactLabeled && compactLabeled[1]) {
          return String(compactLabeled[1]).replace(/_+$/g, "").trim();
        }
        return unwrapped.replace(/_+$/g, "").trim() || unwrapped;
      }

      if (item) {
        const fromFull = extractFromPathLike(item.fullPath || item.url || item.thumbUrl || "");
        if (fromFull && !isBareOrCorruptedName(fromFull)) {
          return fromFull;
        }
      }
      return unwrapped.replace(/_+$/g, "").trim() || unwrapped;
    };

    const getNameA = (item) => {
      if (!item) return "";
      return cleanPreviewLabel(item.filename || "", item);
    };

    const renderSpecLabels = () => {
      if (node._iseqViewerUiDisposed) return;
      const images = currentState.images || [];
      const idx = currentState.currentIndex || 0;
      const item = images[idx];

      if (!item || currentState.isCleared) {
        upperDOMLeftSpecLabel.style.display = "none";
        upperDOMRightSpecLabel.style.display = "none";
        upperDOMLeftSpecLabel.textContent = "";
        upperDOMRightSpecLabel.textContent = "";
        return;
      }

      const hasA = Boolean(
        item.fullPath ||
          item.url ||
          item.fallbackUrl ||
          item.thumbUrl ||
          upperDOMBaseImg.getAttribute("src"),
      );
      const hasB = Boolean(
        item.comparePath ||
          item.compareUrl ||
          item.compareFallbackUrl ||
          item.compareThumbUrl ||
          upperDOMWipeImg.getAttribute("src"),
      );

      const wA = hasA ? Number(item.width || upperDOMBaseImg.naturalWidth || 0) : 0;
      const hA = hasA ? Number(item.height || upperDOMBaseImg.naturalHeight || 0) : 0;
      const sizeA = hasA ? item.sizeBytes : null;
      const specA = formatImageSpec(wA, hA, sizeA);

      const wB = hasB ? Number(item.compareWidth || upperDOMWipeImg.naturalWidth || 0) : 0;
      const hB = hasB ? Number(item.compareHeight || upperDOMWipeImg.naturalHeight || 0) : 0;
      const sizeB = hasB ? (item.compareSizeBytes ?? null) : null;
      const specB = formatImageSpec(wB, hB, sizeB);

      const canCompare = hasBothABInputsConnected(node) || Boolean(item.compareUrl);
      const cMode = canCompare ? currentState.compareMode || "off" : "off";
      if (cMode === "wipe") {
        upperDOMLeftSpecLabel.textContent = formatStageSpecLabel("A", wA, hA, sizeA);
        upperDOMLeftSpecLabel.style.display = specA ? "block" : "none";
        upperDOMRightSpecLabel.textContent = formatStageSpecLabel("B", wB, hB, sizeB);
        upperDOMRightSpecLabel.style.display = specB ? "block" : "none";
      } else if (cMode === "toggle") {
        const showB = Boolean(currentState.toggleShowCompareB && specB);
        const spec = showB ? specB : specA;
        upperDOMLeftSpecLabel.textContent = showB
          ? formatStageSpecLabel("B", wB, hB, sizeB)
          : formatStageSpecLabel("A", wA, hA, sizeA);
        upperDOMLeftSpecLabel.style.display = spec ? "block" : "none";
        upperDOMRightSpecLabel.textContent = "";
        upperDOMRightSpecLabel.style.display = "none";
      } else {
        upperDOMLeftSpecLabel.textContent = formatStageSpecLabel("A", wA, hA, sizeA);
        upperDOMLeftSpecLabel.style.display = specA ? "block" : "none";
        upperDOMRightSpecLabel.textContent = "";
        upperDOMRightSpecLabel.style.display = "none";
      }
    };

    const renderInfoBox = () => {
      if (node._iseqViewerUiDisposed) return;
      const images = currentState.images || [];
      const idx = currentState.currentIndex || 0;
      const item = images[idx];

      const canPrev = images.length > 1 && idx > 0;
      const canNext = images.length > 1 && idx < images.length - 1;
      upperDOMPrevBtn.disabled = !canPrev;
      upperDOMNextBtn.disabled = !canNext;
      upperDOMStagePrevBtn.disabled = !canPrev;
      upperDOMStageNextBtn.disabled = !canNext;

      const canCompare = hasBothABInputsConnected(node) || Boolean(item?.compareUrl);
      const cMode = canCompare ? currentState.compareMode || "off" : "off";
      lowerDOMCompareBtn.disabled = !canCompare;
      lowerDOMCompareBtn.textContent = `A/B: ${cMode.charAt(0).toUpperCase() + cMode.slice(1)}`;
      lowerDOMCompareBtn.title = canCompare
        ? "A/B: Wipe = A left, B right | Toggle = A first, click for B"
        : "Connect image_a + image_b for A/B";
      lowerDOMCompareBtn.classList.toggle("active", canCompare && cMode !== "off");

      const currentFlag = item?.flag || "none";
      const fMeta = FLAG_META[currentFlag] || FLAG_META.none;
      lowerDOMFlagBtn.textContent = fMeta.label;
      lowerDOMFlagBtn.title = fMeta.title;
      lowerDOMFlagBtn.disabled = !item;
      lowerDOMFlagBtn.classList.toggle("active", currentFlag !== "none");

      const locked = !!currentState.userLocked;
      lowerDOMFollowBtn.textContent = locked ? "Locked" : "Follow";
      lowerDOMFollowBtn.classList.toggle("locked", locked);
      lowerDOMFollowBtn.classList.toggle("active", !locked);

      if (!item || currentState.isCleared) {
        lowerDOMInfoText.textContent = currentState.isCleared ? "Cleared" : "No image";
        lowerDOMInfoText.title = currentState.isCleared ? "State cleared" : "";
        return;
      }

      const nameA = item.sourceName || item.source_name || getNameA(item);
      const step = Math.max(1, Math.floor(Number(item.step) || idx + 1));
      const sub = Math.max(0, Math.floor(Number(item.sub) || 0));
      const completed = Math.max(0, Math.floor(Number(currentState.completed) || 0));
      const total = Math.max(0, Math.floor(Number(currentState.total) || 0));
      const countText = total > 0 ? ` [${completed}/${total}]` : "";
      lowerDOMInfoText.textContent =
        `#${step}${sub ? `.${sub}` : ""}${countText} ${nameA || "n/a"}`;
      lowerDOMInfoText.title = item.fullPath || nameA || "";
    };

    // --- Stage Render & Public UI Update Hook ---

    const setImgSrcWithReset = (imgEl, nextSrc) => {
      if (!nextSrc) {
        if (imgEl.hasAttribute("src")) {
          imgEl.removeAttribute("src");
        }
        imgEl.style.display = "none";
        delete imgEl.dataset.iseqFallbackStep;
        return;
      }
      if (imgEl.getAttribute("src") !== nextSrc) {
        imgEl.style.display = "block";
        delete imgEl.dataset.iseqFallbackStep;
        imgEl.src = nextSrc;
      }
    };

    const renderAll = () => {
      rafId = null;
      if (node._iseqViewerUiDisposed) return;

      const images = currentState.images || [];
      const hasImages = images.length > 0;
      const safeIdx = hasImages
        ? Math.max(0, Math.min(currentState.currentIndex || 0, images.length - 1))
        : 0;
      currentState.currentIndex = safeIdx;

      if (!hasImages || currentState.isCleared) {
        currentState.hasUnseenNewFrame = false;
        currentState.toggleShowCompareB = false;
      }

      upperDOMEmptyLabel.textContent =
        currentState.emptyText ||
        (currentState.isCleared ? "Viewer cleared" : "Waiting for images...");
      upperDOMEmptyLabel.style.display = hasImages ? "none" : "block";
      upperDOMStageInner.style.display = hasImages ? "flex" : "none";
      upperDOMStageBox.style.display = hasImages ? "block" : "none";

      if (hasImages) {
        const item = images[safeIdx];
        const canCompare = hasBothABInputsConnected(node) || Boolean(item.compareUrl);
        const cMode = canCompare ? currentState.compareMode || "off" : "off";

        const urlA = item.loadFailed
          ? ""
          : item.url || item.fallbackUrl || item.thumbUrl || "";
        const urlB = item.compareLoadFailed
          ? ""
          : item.compareUrl || item.compareFallbackUrl || item.compareThumbUrl || "";

        if (cMode === "toggle") {
          const showB = Boolean(currentState.toggleShowCompareB && urlB);
          setImgSrcWithReset(upperDOMBaseImg, showB ? urlB : urlA);
          setImgSrcWithReset(upperDOMWipeImg, "");
          upperDOMWipeOverlay.style.display = "none";
          upperDOMWipeDivider.style.display = "none";
        } else if (cMode === "wipe" && urlB) {
          setImgSrcWithReset(upperDOMBaseImg, urlA);
          setImgSrcWithReset(upperDOMWipeImg, urlB);
          upperDOMWipeOverlay.style.display = urlB ? "block" : "none";
          upperDOMWipeDivider.style.display = urlB ? "block" : "none";
          updateSplitVisual(currentState.splitRatio ?? 0.5);
        } else {
          setImgSrcWithReset(upperDOMBaseImg, urlA || urlB);
          setImgSrcWithReset(upperDOMWipeImg, "");
          upperDOMWipeOverlay.style.display = "none";
          upperDOMWipeDivider.style.display = "none";
        }
        if (!urlA && !urlB) {
          upperDOMEmptyLabel.textContent = item.cacheError
            ? item.cacheError
            : item.evicted
              ? "Cache evicted — rerun to restore"
              : "Preview unavailable — source or cache file could not be read";
          upperDOMEmptyLabel.style.display = "block";
        }
        syncFallbackMessage();
        applyTransformVisual();
      } else {
        setImgSrcWithReset(upperDOMBaseImg, "");
        setImgSrcWithReset(upperDOMWipeImg, "");
        upperDOMWipeOverlay.style.display = "none";
        upperDOMWipeDivider.style.display = "none";
        resetViewTransform();
      }

      upperDOMNewFrameBtn.style.display =
        hasImages && currentState.userLocked && currentState.hasUnseenNewFrame
          ? "inline-block"
          : "none";
      syncZoomPillVisual();

      syncFilmstrip(images, safeIdx);
      renderSpecLabels();
      renderInfoBox();
    };

    node.updateUI = (nextState = {}) => {
      if (node._iseqViewerUiDisposed) return;
      const nextRatio =
        nextState.splitRatio !== undefined
          ? Math.max(0, Math.min(1, Number(nextState.splitRatio) || 0.5))
          : currentState.splitRatio;
      const nextZoom =
        nextState.zoom !== undefined ? clampZoom(nextState.zoom) : currentState.zoom;
      const nextPanX =
        nextState.panX !== undefined
          ? Number(nextState.panX) || 0
          : nextZoom <= 1.0001
            ? 0
            : currentState.panX;
      const nextPanY =
        nextState.panY !== undefined
          ? Number(nextState.panY) || 0
          : nextZoom <= 1.0001
            ? 0
            : currentState.panY;

      currentState = {
        ...currentState,
        ...nextState,
        splitRatio: nextRatio,
        zoom: nextZoom,
        panX: nextPanX,
        panY: nextPanY,
      };
      if (rafId == null) {
        const schedule =
          typeof requestAnimationFrame === "function"
            ? requestAnimationFrame
            : (fn) => setTimeout(fn, 16);
        rafId = schedule(renderAll);
      }
    };

    renderAll();
    return ret;
  };
}