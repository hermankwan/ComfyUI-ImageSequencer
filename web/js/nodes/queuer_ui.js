// web/js/nodes/queuer_ui.js
import { MODE } from "../core/state.js";
import { createNodeUIDOMBox } from "../core/dombox.js";

const STYLE_ID = "iseq-queuer-style";
const INITIAL_NODE_W = 360;
const INITIAL_NODE_H = 500;

function ensureQueuerStyles() {
  if (typeof document === "undefined") return;
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }

  style.textContent = `
    .iseq-q-progress-row {
      display: flex;
      flex: 0 0 auto;
      align-items: stretch;
      gap: 6px;
    }
    .iseq-q-progress {
      position: relative;
      flex: 1 1 auto;
      min-width: 0;
      height: 34px;
      background: #1d1d1d;
      border: 1px solid #3c424a;
      border-radius: 0;
      overflow: visible;
      cursor: default;
      box-sizing: border-box;
    }
    .iseq-q-progress:not(.disabled) {
      cursor: ew-resize;
    }
    .iseq-q-progress.has-checkpoint {
      border-color: #29b6f6;
    }
    .iseq-q-progress.disabled {
      cursor: default;
      opacity: 0.85;
    }
    .iseq-q-progress-fill {
      position: absolute;
      top: 0;
      left: 0;
      height: 100%;
      width: 0%;
      background: linear-gradient(90deg, #1d5e49 0%, #287a5e 100%);
      transition: width 0.08s linear;
      pointer-events: none;
    }
    .iseq-q-progress-text {
      position: relative;
      z-index: 2;
      height: 100%;
      display: flex;
      align-items: center;
      padding: 0 10px;
      font-size: 12px;
      font-family: monospace;
      color: #d4dde4;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      pointer-events: none;
    }
    .iseq-q-ckpt-btn {
      flex: 0 0 34px;
      width: 34px;
      height: 34px;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: #2b3138;
      border: 1px solid #49525e;
      border-radius: 4px;
      color: #d4dde4;
      font-size: 14px;
      line-height: 1;
      cursor: pointer;
      box-sizing: border-box;
    }
    .iseq-q-ckpt-btn:hover:not(:disabled) {
      background: #38414b;
      border-color: #6b88a8;
    }
    .iseq-q-ckpt-btn:disabled {
      opacity: 0.35;
      cursor: not-allowed;
    }
    .iseq-q-ckpt-btn.has-ckpt {
      border-color: #ff3b82;
      background: #3d212c;
      color: #ffd6e6;
    }
    .iseq-q-ckpt-btn.saved {
      border-color: #4caf50;
      background: #223d28;
      color: #a5f3b4;
    }
    .iseq-q-row {
      display: flex;
      flex: 0 0 auto;
      gap: 6px;
    }
    .iseq-q-btn {
      flex: 1 1 0;
      min-width: 0;
      padding: 5px 8px;
      background: #333;
      border: 1px solid #555;
      color: #ccc;
      border-radius: 4px;
      cursor: pointer;
      font-size: 11.5px;
      line-height: 1.25;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .iseq-q-btn.queue-main {
      flex: 1.6 1 0;
      font-weight: 600;
    }
    .iseq-q-btn:hover:not(:disabled) {
      background: #444;
    }
    .iseq-q-btn:disabled {
      opacity: 0.35;
      cursor: not-allowed;
    }
    .iseq-q-btn.primary {
      border-color: #4a90d9;
      color: #9cc7f0;
      background: #283848;
    }
    .iseq-q-btn.stop-active {
      border-color: #d97757;
      color: #ffcab8;
      background: #472b25;
    }
    .iseq-q-btn.hold-active {
      border-color: #67c28a;
      color: #c8f5d8;
      background: #254232;
    }
    .iseq-q-lower-wrap {
      display: flex;
      flex-direction: column;
      gap: 4px;
      width: 100%;
      min-width: 0;
    }
    .iseq-q-info-text {
      width: 100%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .iseq-q-ckpt-note {
      width: 100%;
      color: #f5d77f;
      font-family: inherit;
      font-size: 11px;
      line-height: 1.35;
      overflow-wrap: anywhere;
    }
  `;
}

function createCheckpointTriangleSVG(size = 13) {
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.style.cssText = `
    position: absolute;
    bottom: 0px;
    left: 0%;
    display: none;
    transform: translateX(-50%);
    pointer-events: none;
    z-index: 4;
    filter: drop-shadow(0 0 1px rgba(0, 0, 0, 0.85));
  `;

  const tri = document.createElementNS(svgNS, "polygon");
  tri.setAttribute("points", "2,2 12,2 7,13.4");
  tri.setAttribute("fill", "#ff3b82");
  tri.setAttribute("stroke", "#ffd6e6");
  tri.setAttribute("stroke-width", "0.8");
  tri.setAttribute("stroke-linejoin", "round");

  svg.appendChild(tri);
  return svg;
}

export function setupQueuerUI(nodeType) {
  const origNodeCreated = nodeType.prototype.onNodeCreated;

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;
    if (node._iseqQueuerUiInitialized) return ret;
    node._iseqQueuerUiInitialized = true;

    ensureQueuerStyles();

    const { upperDOM, lowerDOM } = createNodeUIDOMBox(node, {
      widgetName: "iseq_queuer_dombox",
      initialWidth: INITIAL_NODE_W,
      initialHeight: INITIAL_NODE_H,
      upperDOM: { visible: true, flex: false },
      lowerDOM: { visible: true, flex: true },
      minHeight: 150,
    });

    lowerDOM.style.flexDirection = "column";
    lowerDOM.style.alignItems = "stretch";
    lowerDOM.style.justifyContent = "flex-start";

    const upperDOMProgressRow = document.createElement("div");
    upperDOMProgressRow.className = "iseq-q-progress-row";

    const upperDOMProgressWrap = document.createElement("div");
    upperDOMProgressWrap.className = "iseq-q-progress disabled";
    upperDOMProgressWrap.title = "Available while running";

    const upperDOMProgressFill = document.createElement("div");
    upperDOMProgressFill.className = "iseq-q-progress-fill";

    const upperDOMCheckpointTri = createCheckpointTriangleSVG(13);

    const upperDOMProgressText = document.createElement("div");
    upperDOMProgressText.className = "iseq-q-progress-text";
    upperDOMProgressText.textContent = "[ 0 / 0 ]";
    upperDOMProgressWrap.append(
      upperDOMProgressFill,
      upperDOMCheckpointTri,
      upperDOMProgressText,
    );

    const upperDOMBtnSaveCkpt = document.createElement("button");
    upperDOMBtnSaveCkpt.type = "button";
    upperDOMBtnSaveCkpt.className = "iseq-q-ckpt-btn";
    upperDOMBtnSaveCkpt.textContent = "💾";
    upperDOMBtnSaveCkpt.title = "Save checkpoint";

    upperDOMProgressRow.append(upperDOMProgressWrap, upperDOMBtnSaveCkpt);

    const upperDOMMainRow = document.createElement("div");
    upperDOMMainRow.className = "iseq-q-row";

    const upperDOMBtnQueue = document.createElement("button");
    upperDOMBtnQueue.type = "button";
    upperDOMBtnQueue.className = "iseq-q-btn queue-main primary";
    upperDOMBtnQueue.textContent = "Queue all";

    const upperDOMBtnPrev = document.createElement("button");
    upperDOMBtnPrev.type = "button";
    upperDOMBtnPrev.className = "iseq-q-btn";
    upperDOMBtnPrev.textContent = "‹ Prev";

    const upperDOMBtnNext = document.createElement("button");
    upperDOMBtnNext.type = "button";
    upperDOMBtnNext.className = "iseq-q-btn";
    upperDOMBtnNext.textContent = "Next ›";

    upperDOMMainRow.append(upperDOMBtnQueue, upperDOMBtnPrev, upperDOMBtnNext);

    const upperDOMSubRow = document.createElement("div");
    upperDOMSubRow.className = "iseq-q-row";

    const upperDOMBtnHoldLast = document.createElement("button");
    upperDOMBtnHoldLast.type = "button";
    upperDOMBtnHoldLast.className = "iseq-q-btn";
    upperDOMBtnHoldLast.textContent = "Hold last";

    const upperDOMBtnHoldNext = document.createElement("button");
    upperDOMBtnHoldNext.type = "button";
    upperDOMBtnHoldNext.className = "iseq-q-btn";
    upperDOMBtnHoldNext.textContent = "Hold next";

    const upperDOMBtnRescan = document.createElement("button");
    upperDOMBtnRescan.type = "button";
    upperDOMBtnRescan.className = "iseq-q-btn";
    upperDOMBtnRescan.textContent = "Rescan";

    const upperDOMBtnReset = document.createElement("button");
    upperDOMBtnReset.type = "button";
    upperDOMBtnReset.className = "iseq-q-btn";
    upperDOMBtnReset.textContent = "Reset";

    upperDOMSubRow.append(
      upperDOMBtnHoldLast,
      upperDOMBtnHoldNext,
      upperDOMBtnRescan,
      upperDOMBtnReset,
    );
    upperDOM.append(upperDOMProgressRow, upperDOMMainRow, upperDOMSubRow);

    const lowerDOMWrap = document.createElement("div");
    lowerDOMWrap.className = "iseq-q-lower-wrap";

    const lowerDOMSummaryEl = document.createElement("div");
    lowerDOMSummaryEl.className = "iseq-q-info-text";
    lowerDOMSummaryEl.textContent = "Slots: S1=0  S2=0  S3=0  -> Max Total: 0";

    const lowerDOMCkptNoteEl = document.createElement("div");
    lowerDOMCkptNoteEl.className = "iseq-q-ckpt-note";
    lowerDOMCkptNoteEl.style.display = "none";

    lowerDOMWrap.append(lowerDOMSummaryEl, lowerDOMCkptNoteEl);
    lowerDOM.appendChild(lowerDOMWrap);

    let seekLocked = true;
    const seekFromClientX = (clientX) => {
      if (seekLocked || typeof node.onProgressSeek !== "function") return;
      const rect = upperDOMProgressWrap.getBoundingClientRect();
      if (rect.width <= 0) return;
      node.onProgressSeek((clientX - rect.left) / rect.width);
    };

    upperDOMProgressWrap.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      if (seekLocked) return;
      e.preventDefault();
      upperDOMProgressWrap._scrubbing = true;
      try {
        upperDOMProgressWrap.setPointerCapture(e.pointerId);
      } catch (_) {}
      seekFromClientX(e.clientX);
    });

    upperDOMProgressWrap.addEventListener("pointermove", (e) => {
      if (!upperDOMProgressWrap._scrubbing || seekLocked) return;
      e.stopPropagation();
      e.preventDefault();
      seekFromClientX(e.clientX);
    });

    const stopScrub = (e) => {
      if (!upperDOMProgressWrap._scrubbing) return;
      upperDOMProgressWrap._scrubbing = false;
      try {
        upperDOMProgressWrap.releasePointerCapture(e.pointerId);
      } catch (_) {}
    };

    upperDOMProgressWrap.addEventListener("pointerup", stopScrub);
    upperDOMProgressWrap.addEventListener("pointercancel", stopScrub);

    upperDOMBtnSaveCkpt.addEventListener("click", (e) => {
      e.stopPropagation();
      node.onSaveCheckpointClicked?.();
    });
    upperDOMBtnQueue.addEventListener("click", (e) => {
      e.stopPropagation();
      node.onQueueAllClicked?.();
    });
    upperDOMBtnPrev.addEventListener("click", (e) => {
      e.stopPropagation();
      node.onPrevClicked?.();
    });
    upperDOMBtnNext.addEventListener("click", (e) => {
      e.stopPropagation();
      node.onNextClicked?.();
    });
    upperDOMBtnHoldLast.addEventListener("click", (e) => {
      e.stopPropagation();
      node.onHoldLastClicked?.();
    });
    upperDOMBtnHoldNext.addEventListener("click", (e) => {
      e.stopPropagation();
      node.onHoldNextClicked?.();
    });
    upperDOMBtnRescan.addEventListener("click", (e) => {
      e.stopPropagation();
      node.onRescanClicked?.();
    });
    upperDOMBtnReset.addEventListener("click", (e) => {
      e.stopPropagation();
      node.onResetClicked?.();
    });

    node.renderQueuerUI = function (vm = {}) {
      const pct = typeof vm.progressPct === "number" ? vm.progressPct : 0;
      const clampedPct = Math.max(0, Math.min(100, pct));
      upperDOMProgressFill.style.width = `${clampedPct}%`;
      upperDOMProgressFill.style.borderRight =
        clampedPct > 0 ? "1px solid rgba(255, 255, 255, 0.28)" : "none";
      upperDOMProgressText.textContent = vm.progressLabel || "[ 0 / 0 ]";
      upperDOMProgressText.title = upperDOMProgressText.textContent;

      const hasCkpt = !!vm.hasCheckpoint;
      upperDOMProgressWrap.classList.toggle("has-checkpoint", hasCkpt);
      if (hasCkpt) {
        const triPct =
          typeof vm.checkpointPct === "number"
            ? Math.max(0, Math.min(100, vm.checkpointPct * 100))
            : clampedPct;
        upperDOMCheckpointTri.style.display = "block";
        upperDOMCheckpointTri.style.left = `${triPct}%`;
      } else {
        upperDOMCheckpointTri.style.display = "none";
      }

      upperDOMBtnSaveCkpt.textContent = vm.checkpointButtonIcon || (hasCkpt ? "🚩" : "💾");
      upperDOMBtnSaveCkpt.disabled = !!vm.saveCheckpointDisabled;
      if (vm.saveCheckpointJustSaved) {
        upperDOMBtnSaveCkpt.className = "iseq-q-ckpt-btn saved";
      } else if (hasCkpt) {
        upperDOMBtnSaveCkpt.className = "iseq-q-ckpt-btn has-ckpt";
      } else {
        upperDOMBtnSaveCkpt.className = "iseq-q-ckpt-btn";
      }
      upperDOMBtnSaveCkpt.title =
        vm.checkpointTitle ||
        (hasCkpt
          ? "Click 🚩 to load, Reset to clear."
          : "Save checkpoint");

      const mode = vm.mode || MODE.IDLE;
      const isRunning = mode === MODE.AUTO_RUNNING;
      const isStopping = mode === MODE.STOPPING;
      const holdType = vm.holdType || null;

      upperDOMBtnQueue.textContent = vm.queueBtnLabel || "Queue all";
      upperDOMBtnQueue.disabled = !!vm.queueBtnDisabled;
      if (isRunning || isStopping) {
        upperDOMBtnQueue.className = "iseq-q-btn queue-main stop-active";
      } else if (mode === MODE.IDLE && !vm.queueBtnDisabled && !holdType) {
        upperDOMBtnQueue.className = "iseq-q-btn queue-main primary";
      } else {
        upperDOMBtnQueue.className = "iseq-q-btn queue-main";
      }

      upperDOMBtnHoldLast.textContent = vm.holdLastLabel || "Hold last";
      upperDOMBtnHoldLast.disabled = !!vm.holdLastDisabled;
      upperDOMBtnHoldLast.className =
        holdType === "last" ? "iseq-q-btn hold-active" : "iseq-q-btn";

      upperDOMBtnHoldNext.textContent = vm.holdNextLabel || "Hold next";
      upperDOMBtnHoldNext.disabled = !!vm.holdNextDisabled;
      upperDOMBtnHoldNext.className =
        holdType === "next" ? "iseq-q-btn hold-active" : "iseq-q-btn";

      upperDOMBtnPrev.disabled = !!vm.prevDisabled;
      upperDOMBtnNext.disabled = !!vm.nextDisabled;
      upperDOMBtnRescan.disabled = !!vm.rescanDisabled;
      upperDOMBtnReset.disabled = !!vm.resetDisabled;

      seekLocked = !!vm.seekDisabled;
      if (seekLocked) {
        upperDOMProgressWrap._scrubbing = false;
        upperDOMProgressWrap.classList.add("disabled");
        upperDOMProgressWrap.title = hasCkpt
          ? vm.checkpointTitle || "Checkpoint marked · Available while running"
          : "Available while running";
      } else {
        upperDOMProgressWrap.classList.remove("disabled");
        upperDOMProgressWrap.title = hasCkpt
          ? `${vm.checkpointTitle || "Checkpoint marked"} • Click to jump • drag left/right to scrub`
          : "Click to jump • drag left/right to scrub";
      }

      const summaryText = vm.slotSummary || "Slots: S1=0  S2=0  S3=0  -> Max Total: 0";
      lowerDOMSummaryEl.textContent = summaryText;

      if (hasCkpt && vm.checkpointNotice) {
        lowerDOMCkptNoteEl.style.display = "block";
        lowerDOMCkptNoteEl.textContent = vm.checkpointNotice;
        lowerDOMCkptNoteEl.title = vm.checkpointNotice;
      } else {
        lowerDOMCkptNoteEl.style.display = "none";
        lowerDOMCkptNoteEl.textContent = "";
        lowerDOMCkptNoteEl.title = "";
      }

      lowerDOM.title = hasCkpt && vm.checkpointNotice
        ? `${summaryText}\n${vm.checkpointNotice}`
        : summaryText;
    };

    node.renderQueuerUI({
      mode: MODE.IDLE,
      progressPct: 0,
      progressLabel: "[ 0 / 0 ]",
      hasCheckpoint: false,
      checkpointPct: 0,
      checkpointButtonIcon: "💾",
      checkpointNotice: "",
      saveCheckpointDisabled: true,
      saveCheckpointJustSaved: false,
      queueBtnLabel: "Queue all",
      queueBtnDisabled: false,
      holdLastLabel: "Hold last",
      holdNextLabel: "Hold next",
      holdLastDisabled: true,
      holdNextDisabled: true,
      prevDisabled: true,
      nextDisabled: true,
      rescanDisabled: false,
      resetDisabled: false,
      seekDisabled: true,
      slotSummary: "Slots: S1=0  S2=0  S3=0  -> Max Total: 0",
    });

    return ret;
  };
}