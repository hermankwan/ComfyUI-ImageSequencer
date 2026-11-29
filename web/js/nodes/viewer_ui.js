// web/js/nodes/viewer_ui.js
// View and UI layer for ImageSeqViewer.

import { createNodeUIDOMBox } from "../core/dombox.js";

const STYLE_ID = "iseq-viewer-style";
const INITIAL_NODE_W = 500;
const INITIAL_NODE_H = 520;

const FLAG_META = {
  none: { label: "Flag", badge: "", title: "Flag: None (click to cycle)" },
  keep: { label: "Keep", badge: "K", badgeColor: "#2e8540", title: "Flag: Keep" },
  rework: { label: "Rework", badge: "RW", badgeColor: "#c27803", title: "Flag: Rework" },
  reject: { label: "Reject", badge: "X", badgeColor: "#c81e1e", title: "Flag: Reject" },
};

// --- UI Builders & Helpers ---

function formatFileSize(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function hasBothABInputsConnected(node) {
  if (!node || !Array.isArray(node.inputs)) return false;
  const inputA = node.inputs.find((inp) => inp && inp.name === "image_a");
  const inputB = node.inputs.find((inp) => inp && inp.name === "image_b");
  return Boolean(inputA && inputA.link != null && inputB && inputB.link != null);
}

function ensureViewerStyles() {
  if (typeof document === "undefined") return;
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }

  style.textContent = `
    .iseq-v-stage {
      position: relative;
      flex: 1 1 auto;
      min-width: 0;
      min-height: 60px;
      background: #1d1d1d;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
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
    }
    .iseq-v-img {
      width: 100%;
      height: 100%;
      min-width: 0;
      min-height: 0;
      object-fit: contain;
      display: block;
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
      width: 1px;
      background: #000000;
      cursor: ew-resize;
      z-index: 4;
      transform: translateX(-50%);
    }
    .iseq-v-wipe-handle {
      position: absolute;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      padding: 2px 6px;
      border-radius: 10px;
      background: rgba(18, 18, 18, 0.92);
      border: 1px solid #000000;
      color: #e6e6e6;
      font-size: 10px;
      font-family: monospace;
      pointer-events: none;
      white-space: nowrap;
    }
    .iseq-v-stage-nav {
      position: absolute;
      top: 50%;
      transform: translateY(-50%);
      z-index: 5;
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
      color: #777;
      font-size: 12px;
      padding: 12px;
      text-align: center;
    }
    .iseq-v-new-pill {
      position: absolute;
      top: 8px;
      right: 8px;
      z-index: 6;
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
      background: #252525;
      border-top: 1px solid #303030;
      flex: 0 0 auto;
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

// --- Node UI Setup ---

export function setupViewerUI(nodeType) {
  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnRemoved = nodeType.prototype.onRemoved;

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;
    if (node._iseqViewerUiInitialized) return ret;
    node._iseqViewerUiInitialized = true;
    node._iseqViewerUiDisposed = false;

    ensureViewerStyles();

    const { upperDOM, lowerDOM } = createNodeUIDOMBox(node, {
      widgetName: "iseq_viewer_dombox",
      initialWidth: INITIAL_NODE_W,
      initialHeight: INITIAL_NODE_H,
      upperDOM: { visible: true, flex: true },
      lowerDOM: { visible: true, flex: false },
      flushUpper: true,
      minHeight: 160,
    });

    const upperDOMStage = document.createElement("div");
    upperDOMStage.className = "iseq-v-stage";

    const upperDOMStageInner = document.createElement("div");
    upperDOMStageInner.className = "iseq-v-stage-inner";

    const upperDOMStageBox = document.createElement("div");
    upperDOMStageBox.className = "iseq-v-stage-box";
    upperDOMStageBox.style.display = "none";

    const upperDOMBaseLayer = document.createElement("div");
    upperDOMBaseLayer.className = "iseq-v-img-layer";
    const upperDOMBaseImg = document.createElement("img");
    upperDOMBaseImg.className = "iseq-v-img";
    upperDOMBaseImg.alt = "Preview";
    upperDOMBaseLayer.appendChild(upperDOMBaseImg);

    const upperDOMWipeOverlay = document.createElement("div");
    upperDOMWipeOverlay.className = "iseq-v-wipe-overlay";
    upperDOMWipeOverlay.style.display = "none";
    const upperDOMWipeImg = document.createElement("img");
    upperDOMWipeImg.className = "iseq-v-img";
    upperDOMWipeImg.alt = "Compare";
    upperDOMWipeOverlay.appendChild(upperDOMWipeImg);

    const upperDOMWipeDivider = document.createElement("div");
    upperDOMWipeDivider.className = "iseq-v-wipe-divider";
    upperDOMWipeDivider.style.display = "none";
    const upperDOMWipeHandle = document.createElement("div");
    upperDOMWipeHandle.className = "iseq-v-wipe-handle";
    upperDOMWipeHandle.textContent = "50%";
    upperDOMWipeDivider.appendChild(upperDOMWipeHandle);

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

    upperDOMStageBox.append(
      upperDOMBaseLayer,
      upperDOMWipeOverlay,
      upperDOMWipeDivider,
    );

    upperDOMStageInner.append(
      upperDOMStageBox,
      upperDOMEmptyLabel,
    );
    upperDOMStage.append(
      upperDOMStageInner,
      upperDOMStagePrevBtn,
      upperDOMStageNextBtn,
      upperDOMNewFrameBtn,
    );

    const upperDOMFilmstripWrap = document.createElement("div");
    upperDOMFilmstripWrap.className = "iseq-v-filmstrip-wrap";

    const upperDOMPrevBtn = document.createElement("button");
    upperDOMPrevBtn.type = "button";
    upperDOMPrevBtn.className = "iseq-v-nav-btn";
    upperDOMPrevBtn.textContent = "‹";

    const upperDOMFilmstrip = document.createElement("div");
    upperDOMFilmstrip.className = "iseq-v-filmstrip";
    upperDOMFilmstrip.addEventListener(
      "wheel",
      (e) => {
        if (node._iseqViewerUiDisposed) return;
        e.preventDefault();
        e.stopPropagation();
        const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
        upperDOMFilmstrip.scrollLeft += delta;
      },
      { passive: false },
    );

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

    let currentState = {
      images: [],
      currentIndex: 0,
      userLocked: false,
      hasUnseenNewFrame: false,
      compareMode: "off",
      splitRatio: 0.5,
      toggleShowCompareB: false,
    };

    let draggingWipe = false;
    let rafId = null;
    const thumbCards = [];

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

    const getRatioFromEvent = (e) => {
      const rect = upperDOMStageBox.getBoundingClientRect();
      if (!rect || rect.width <= 0) return 0.5;
      return Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    };

    upperDOMWipeDivider.addEventListener("pointerdown", (e) => {
      if (node._iseqViewerUiDisposed) return;
      e.stopPropagation();
      e.preventDefault();
      draggingWipe = true;
      upperDOMWipeDivider.setPointerCapture?.(e.pointerId);
    });

    upperDOMStageInner.addEventListener("pointermove", (e) => {
      if (node._iseqViewerUiDisposed || !draggingWipe) return;
      e.stopPropagation();
      const ratio = getRatioFromEvent(e);
      currentState.splitRatio = ratio;
      updateSplitVisual(ratio);
      node.onSplitRatioChange?.(ratio);
    });

    const endWipeDrag = (e) => {
      if (!draggingWipe) return;
      draggingWipe = false;
      try {
        upperDOMWipeDivider.releasePointerCapture?.(e.pointerId);
      } catch (_) {}
    };

    upperDOMWipeDivider.addEventListener("pointerup", endWipeDrag);
    upperDOMWipeDivider.addEventListener("pointercancel", endWipeDrag);

    upperDOMStageInner.addEventListener("click", (e) => {
      if (node._iseqViewerUiDisposed) return;
      e.stopPropagation();
      if (!draggingWipe && currentState.compareMode === "toggle") {
        node.onToggleCompareSide?.();
      }
    });

    upperDOMNewFrameBtn.addEventListener("click", (e) => {
      if (node._iseqViewerUiDisposed) return;
      e.stopPropagation();
      node.onJumpToLatest?.();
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

    lowerDOMCompareBtn.addEventListener("click", (e) => {
      if (node._iseqViewerUiDisposed || lowerDOMCompareBtn.disabled) return;
      e.stopPropagation();
      node.onCycleCompareMode?.();
    });
    lowerDOMFlagBtn.addEventListener("click", (e) => {
      if (node._iseqViewerUiDisposed) return;
      e.stopPropagation();
      node.onCycleFlag?.(currentState.currentIndex);
    });
    lowerDOMFollowBtn.addEventListener("click", (e) => {
      if (node._iseqViewerUiDisposed) return;
      e.stopPropagation();
      node.onToggleFollowLock?.();
    });

    upperDOMBaseImg.addEventListener("load", () => {
      if (node._iseqViewerUiDisposed) return;
      const idx = currentState.currentIndex;
      if (upperDOMBaseImg.naturalWidth > 0 && upperDOMBaseImg.naturalHeight > 0) {
        node.onImageDimensionsLoaded?.(
          idx,
          upperDOMBaseImg.naturalWidth,
          upperDOMBaseImg.naturalHeight,
        );
      }
      renderInfoBox();
    });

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
        thumbCards.pop().btn.remove();
      }
      for (let i = 0; i < images.length; i += 1) {
        const img = images[i];
        const key = img.fullPath || img.url || String(i);
        let cardObj = thumbCards[i];
        if (!cardObj || cardObj.key !== key) {
          cardObj?.btn?.remove();
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "iseq-v-thumb";
          const tImg = document.createElement("img");
          tImg.loading = "lazy";
          tImg.decoding = "async";
          tImg.src = img.url || "";
          tImg.alt = img.filename || `Frame ${i + 1}`;
          btn.appendChild(tImg);
          const idxCopy = i;
          btn.addEventListener("click", (e) => {
            if (node._iseqViewerUiDisposed) return;
            e.stopPropagation();
            node.onThumbnailSelected?.(idxCopy);
          });
          cardObj = { key, btn, imgEl: tImg, badgeEl: null, lastFlag: null };
          thumbCards[i] = cardObj;
          if (upperDOMFilmstrip.children[i]) {
            upperDOMFilmstrip.insertBefore(btn, upperDOMFilmstrip.children[i]);
          } else {
            upperDOMFilmstrip.appendChild(btn);
          }
        }
        const flag = img.flag || "none";
        if (cardObj.lastFlag !== flag) {
          cardObj.lastFlag = flag;
          syncThumbBadge(cardObj, flag);
        }
        cardObj.btn.classList.toggle("active", i === activeIdx);
        cardObj.btn.title = `${i + 1}/${images.length}: ${img.filename || img.fullPath || ""}`;
      }
      thumbCards[activeIdx]?.btn?.scrollIntoView?.({
        behavior: "auto",
        block: "nearest",
        inline: "nearest",
      });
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

      const canCompare = hasBothABInputsConnected(node);
      const cMode = canCompare ? currentState.compareMode || "off" : "off";
      lowerDOMCompareBtn.disabled = !canCompare;
      lowerDOMCompareBtn.textContent = `A/B: ${cMode.charAt(0).toUpperCase() + cMode.slice(1)}`;
      lowerDOMCompareBtn.title = canCompare
        ? "Switch A/B comparison mode (Off / Wipe / Toggle)"
        : "Connect both image_a and image_b to enable A/B comparison";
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

      if (!item) {
        lowerDOMInfoText.textContent = "No image";
        lowerDOMInfoText.title = "";
        return;
      }

      const cleanDir = String(item.path || "").replace(/\\/g, "/").replace(/\/+$/, "");
      const rawName = String(item.filename || "").trim();
      const nameSpec = rawName && !rawName.startsWith("Preview (") ? rawName : "n/a";

      const w = Number(item.width || upperDOMBaseImg.naturalWidth || 0);
      const h = Number(item.height || upperDOMBaseImg.naturalHeight || 0);
      const resSpec =
        Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0
          ? `${Math.round(w)} x ${Math.round(h)} pixels`
          : "n/a";

      const sizeSpec = formatFileSize(item.sizeBytes) || "n/a";

      const rawFullPath = String(item.fullPath || "").trim();
      const isTempViewUrl = rawFullPath.startsWith("/view?");
      const safeFullPath = !isTempViewUrl && rawFullPath ? rawFullPath.replace(/\\/g, "/") : "";
      const fallbackFullPath = cleanDir
        ? `${cleanDir}/${nameSpec !== "n/a" ? nameSpec : "image"}`
        : nameSpec !== "n/a"
          ? nameSpec
          : `${resSpec} | ${sizeSpec}`;
      const fullPathTitle = safeFullPath || fallbackFullPath || "n/a";

      const metaParts = [fullPathTitle];
      if (resSpec && resSpec !== "n/a") metaParts.push(resSpec);
      if (sizeSpec && sizeSpec !== "n/a") metaParts.push(sizeSpec);

      lowerDOMInfoText.textContent = `${nameSpec} | ${resSpec} | ${sizeSpec}`;
      lowerDOMInfoText.title = metaParts.join("  |  ");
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

      upperDOMEmptyLabel.style.display = hasImages ? "none" : "block";
      upperDOMStageInner.style.display = hasImages ? "flex" : "none";
      upperDOMStageBox.style.display = hasImages ? "block" : "none";

      if (hasImages) {
        const item = images[safeIdx];
        const canCompare = hasBothABInputsConnected(node);
        const cMode = canCompare ? currentState.compareMode || "off" : "off";
        const cmpUrl = item.compareUrl || "";

        if (cMode === "toggle" && currentState.toggleShowCompareB && cmpUrl) {
          if (upperDOMBaseImg.src !== cmpUrl) upperDOMBaseImg.src = cmpUrl;
          upperDOMWipeOverlay.style.display = "none";
          upperDOMWipeDivider.style.display = "none";
        } else {
          if (item.url && upperDOMBaseImg.src !== item.url) upperDOMBaseImg.src = item.url;
          if (cMode === "wipe" && cmpUrl) {
            if (upperDOMWipeImg.src !== cmpUrl) upperDOMWipeImg.src = cmpUrl;
            upperDOMWipeOverlay.style.display = "block";
            upperDOMWipeDivider.style.display = "block";
            updateSplitVisual(currentState.splitRatio ?? 0.5);
          } else {
            upperDOMWipeOverlay.style.display = "none";
            upperDOMWipeDivider.style.display = "none";
          }
        }
      } else {
        upperDOMBaseImg.removeAttribute("src");
        upperDOMWipeImg.removeAttribute("src");
        upperDOMWipeOverlay.style.display = "none";
        upperDOMWipeDivider.style.display = "none";
      }

      upperDOMNewFrameBtn.style.display =
        hasImages && currentState.userLocked && currentState.hasUnseenNewFrame
          ? "inline-block"
          : "none";

      syncFilmstrip(images, safeIdx);
      renderInfoBox();
    };

    node.updateUI = (nextState = {}) => {
      if (node._iseqViewerUiDisposed) return;
      const nextRatio =
        nextState.splitRatio !== undefined
          ? Math.max(0, Math.min(1, Number(nextState.splitRatio) || 0.5))
          : currentState.splitRatio;
      currentState = { ...currentState, ...nextState, splitRatio: nextRatio };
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

  nodeType.prototype.onRemoved = function () {
    this._iseqViewerUiDisposed = true;
    this._iseqCancelViewerRaf?.();
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}