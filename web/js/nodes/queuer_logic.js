// web/js/nodes/queuer_logic.js
// Engine and controller layer for ImageSeqQueuer (3-slot equal-priority scheduler + Hold/Resume + Checkpoint).

import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";
import { listImages } from "../core/api.js";
import { MODE } from "../core/state.js";
import { setupQueuerUI } from "./queuer_ui.js";

const STEP_DELAY_MS = 150;
const SLOT_COUNT = 3;
const DEFAULT_TARGET_MAX_SIDE = 1024;
const SAVE_FLASH_MS = 850;
const STOPPING_WATCHDOG_MS = 120000;
const CKPT_STORAGE_PREFIX = "iseq_queuer_ckpt_v1";

// ────────────────────────────────────────────────────────────────
// Queue Engine (Pure State, Multi-Slot Alignment & ViewModel)
// ────────────────────────────────────────────────────────────────

class QueueSequenceEngine {
  clampIndex(index, maxTotal) {
    const safeTotal = Math.max(0, Number(maxTotal) || 0);
    if (safeTotal <= 0) return 0;
    const safeIdx = Number.isFinite(Number(index)) ? Math.floor(Number(index)) : 0;
    return Math.max(0, Math.min(safeIdx, safeTotal - 1));
  }

  seekIndexFromRatio(pct, maxTotal) {
    const safeTotal = Math.max(0, Number(maxTotal) || 0);
    if (safeTotal <= 0) return 0;
    const clampedPct = Math.max(0, Math.min(0.999999, Number(pct) || 0));
    return this.clampIndex(Math.floor(clampedPct * safeTotal), safeTotal);
  }

  computeMaxTotal(slotInfos = []) {
    let maxLen = 0;
    for (const info of slotInfos) {
      const len = Math.max(0, Number(info?.count) || 0);
      if (len > maxLen) maxLen = len;
    }
    return maxLen;
  }

  formatSlotSummary(slotInfos = [], stepIndex = 0, maxTotal = 0) {
    const safeMax = Math.max(0, Number(maxTotal) || 0);
    const safeStep = Math.max(0, Number(stepIndex) || 0);
    const parts = [];

    for (let i = 0; i < SLOT_COUNT; i += 1) {
      const info = slotInfos[i] || { count: 0, kind: "empty" };
      const cnt = Math.max(0, Number(info.count) || 0);
      if (cnt <= 0) {
        parts.push(`S${i + 1}=0`);
        continue;
      }
      if (info.kind === "image" && !info.hasList) {
        parts.push(`S${i + 1}=1(img${safeStep > 0 ? ",wrap" : ""})`);
        continue;
      }
      const wrapped = safeMax > 1 && cnt < safeMax && safeStep >= cnt;
      parts.push(`S${i + 1}=${cnt}${wrapped ? "(wrap)" : ""}`);
    }

    return `Slots: ${parts.join("  ")}  -> Max Total: ${safeMax}`;
  }

  parseExecutedPayload(message) {
    if (!message || typeof message !== "object") {
      return {
        hasTotal: false,
        total: 0,
        hasFiles: false,
        files: [],
        filename: "",
        slots: null,
        sizePolicy: null,
      };
    }

    let hasTotal = false;
    let total = 0;
    if (message.total_images !== undefined && message.total_images !== null) {
      const rawTotal = Array.isArray(message.total_images)
        ? message.total_images[0]
        : message.total_images;
      const parsed = Number(rawTotal);
      if (Number.isFinite(parsed) && parsed >= 0) {
        hasTotal = true;
        total = Math.floor(parsed);
      }
    }

    let hasFiles = false;
    let files = [];
    if (Array.isArray(message.files) && message.files.length > 0) {
      hasFiles = true;
      files = Array.isArray(message.files[0]) ? message.files[0] : message.files;
      if (!hasTotal) {
        hasTotal = true;
        total = files.length;
      }
    }

    let filename = "";
    if (message.image_path !== undefined && message.image_path !== null) {
      const rawPath = Array.isArray(message.image_path)
        ? message.image_path[0]
        : message.image_path;
      if (typeof rawPath === "string" && rawPath) {
        const parts = rawPath.split(/[/\\]/);
        filename = parts.pop() || "";
      }
    }

    let slots = null;
    if (Array.isArray(message.slots) && message.slots.length > 0) {
      slots = Array.isArray(message.slots[0]) ? message.slots[0] : message.slots;
    }

    let sizePolicy = null;
    if (Array.isArray(message.size_policy) && message.size_policy.length >= 3) {
      const [u, t, p] = message.size_policy;
      sizePolicy = {
        uniform_max_side: Boolean(u),
        target_max_side: Math.max(64, Number(t) || DEFAULT_TARGET_MAX_SIDE),
        proportional_only: Boolean(p),
      };
    }

    return { hasTotal, total, hasFiles, files, filename, slots, sizePolicy };
  }

  planNextStep({ mode, executedIndex, maxTotal }) {
    const safeTotal = Math.max(0, Number(maxTotal) || 0);
    const safeExecuted = Math.max(0, Number(executedIndex) || 0);

    if (mode !== MODE.AUTO_RUNNING || safeTotal <= 0) {
      return { action: "noop" };
    }

    if (safeExecuted + 1 >= safeTotal) {
      return {
        action: "done",
        completedCount: safeTotal,
        tickCurrent: safeTotal,
        tickTotal: safeTotal,
      };
    }

    const nextIndex = safeExecuted + 1;
    return {
      action: "advance",
      nextIndex,
      tickCurrent: nextIndex + 1,
      tickTotal: safeTotal,
    };
  }

  buildViewModel({
    mode,
    maxTotal,
    rawIndex,
    completedCount = 0,
    filename,
    holdType = null,
    slotInfos = [],
    isCompleted = false,
    checkpoint = null,
    saveCheckpointJustSaved = false,
  }) {
    const activeMode = mode || MODE.IDLE;
    const safeTotal = Math.max(0, Number(maxTotal) || 0);
    const safeRawIndex = Math.max(0, Number(rawIndex) || 0);
    const isHeld = !!holdType;

    let displayCurrent = safeRawIndex;
    if (completedCount > 0 && safeTotal > 0) {
      displayCurrent = Math.min(safeTotal, completedCount);
    } else if (
      activeMode === MODE.IDLE &&
      !isHeld &&
      safeTotal > 0 &&
      safeRawIndex >= safeTotal - 1 &&
      isCompleted
    ) {
      displayCurrent = safeTotal;
    }

    const progressPct =
      safeTotal > 0 ? Math.min(100, (displayCurrent / safeTotal) * 100) : 0;

    const hasCheckpoint =
      !!checkpoint &&
      checkpoint.pinned === true &&
      safeTotal > 0 &&
      typeof checkpoint.index === "number" &&
      checkpoint.index >= 0 &&
      checkpoint.index < safeTotal;

    const savedStep = hasCheckpoint
      ? Math.max(
          1,
          Math.min(
            safeTotal,
            Number(checkpoint.completedCount) > 0
              ? Number(checkpoint.completedCount)
              : checkpoint.index + 1,
          ),
        )
      : 0;

    const checkpointPct = hasCheckpoint
      ? Math.max(0, Math.min(1, savedStep / safeTotal))
      : 0;

    const parts = [`[ ${displayCurrent} / ${safeTotal} ]`];
    if (isHeld) {
      parts.push(`HELD (${holdType === "last" ? "last" : "next"})`);
    }
    if (saveCheckpointJustSaved) {
      parts.push("Saved");
    }
    if (filename) {
      parts.push(filename);
    }
    const progressLabel = parts.join("  ");

    const isRunning = activeMode === MODE.AUTO_RUNNING;
    const isStopping = activeMode === MODE.STOPPING;
    const isBusy = isRunning || isStopping || isHeld;

    let queueBtnLabel = "Queue all";
    let queueBtnDisabled = false;
    if (isRunning) {
      queueBtnLabel = "Stop";
    } else if (isStopping) {
      queueBtnLabel = "Stopping...";
      queueBtnDisabled = true;
    } else if (isHeld) {
      queueBtnDisabled = true;
    }

    const canHold = !isRunning && !isStopping && safeTotal > 0;
    const holdLastLabel = holdType === "last" ? "▶ Resume" : "Hold last";
    const holdNextLabel = holdType === "next" ? "▶ Resume" : "Hold next";

    const holdLastDisabled = !canHold || (isHeld && holdType !== "last");
    const holdNextDisabled = !canHold || (isHeld && holdType !== "next");

    const checkpointNotice = hasCheckpoint
      ? `Saved at ${savedStep} / ${safeTotal}, click 🚩 to load, Reset to clear.`
      : "";

    return {
      mode: activeMode,
      holdType,
      progressPct,
      progressLabel,
      hasCheckpoint,
      checkpointPct,
      checkpointButtonIcon: hasCheckpoint ? "🚩" : "💾",
      checkpointNotice,
      checkpointTitle: hasCheckpoint
        ? `Saved at ${savedStep} / ${safeTotal}, click 🚩 to load, Reset to clear.`
        : "Save checkpoint",
      saveCheckpointDisabled: isBusy || safeTotal <= 0,
      saveCheckpointJustSaved: !!saveCheckpointJustSaved,
      queueBtnLabel,
      queueBtnDisabled,
      holdLastLabel,
      holdNextLabel,
      holdLastDisabled,
      holdNextDisabled,
      prevDisabled: isBusy || safeTotal <= 0 || safeRawIndex <= 0,
      nextDisabled: isBusy || safeTotal <= 0 || safeRawIndex >= safeTotal - 1,
      resetDisabled: false,
      rescanDisabled: isBusy,
      seekDisabled: !isRunning || safeTotal <= 0,
      slotSummary: this.formatSlotSummary(slotInfos, displayCurrent, safeTotal),
    };
  }
}

const queueEngine = new QueueSequenceEngine();

function findWidget(node, name) {
  if (!node || !Array.isArray(node.widgets)) return null;
  return node.widgets.find((w) => w && w.name === name) || null;
}

function setWidgetDisabledState(widget, disabled) {
  if (!widget) return;
  const isDisabled = !!disabled;
  widget.hidden = false;
  widget.disabled = isDisabled;
  widget._iseqGreyedOut = isDisabled;

  if (!widget._iseqMouseWrapped) {
    widget._iseqMouseWrapped = true;
    const origMouse = typeof widget.mouse === "function" ? widget.mouse : null;
    widget.mouse = function (event, pos, targetNode) {
      if (this._iseqGreyedOut || this.disabled) {
        return true;
      }
      return origMouse ? origMouse.call(this, event, pos, targetNode) : false;
    };
  }

  if (!widget._iseqDrawWrapped && typeof widget.draw === "function") {
    widget._iseqDrawWrapped = true;
    const origDraw = widget.draw;
    widget.draw = function (ctx, targetNode, widgetWidth, y, widgetHeight) {
      origDraw.call(this, ctx, targetNode, widgetWidth, y, widgetHeight);
      if ((this._iseqGreyedOut || this.disabled) && ctx && typeof ctx.fillRect === "function") {
        const h = widgetHeight || LiteGraph?.NODE_WIDGET_HEIGHT || 20;
        const margin = 15;
        ctx.save();
        ctx.fillStyle = "rgba(24, 24, 24, 0.68)";
        ctx.fillRect(margin, y, Math.max(0, widgetWidth - margin * 2), h);
        ctx.restore();
      }
    };
  }

  const domTargets = [widget.element, widget.inputEl, widget.parentEl].filter(Boolean);
  for (const el of domTargets) {
    if ("disabled" in el) {
      el.disabled = isDisabled;
    }
    el.style.opacity = isDisabled ? "0.4" : "1";
    el.style.filter = isDisabled ? "grayscale(0.75)" : "none";
    el.style.pointerEvents = isDisabled ? "none" : "auto";
  }
}

function getLinkById(linkId) {
  if (linkId == null || !app?.graph?.links) return null;
  if (typeof app.graph.links.get === "function") {
    return app.graph.links.get(linkId) || null;
  }
  return app.graph.links[linkId] || null;
}

function getNodeById(nodeId) {
  if (nodeId == null || !app?.graph) return null;
  if (typeof app.graph.getNodeById === "function") {
    return app.graph.getNodeById(nodeId) || null;
  }
  const nodes = app.graph._nodes || [];
  return nodes.find((n) => n && n.id === nodeId) || null;
}

function getEventBus() {
  return app?.api || api || null;
}

function dispatchQueueEvent(eventName, detail = {}) {
  const bus = getEventBus();
  if (bus?.dispatchEvent) {
    bus.dispatchEvent(new CustomEvent(eventName, { detail }));
  }
}

function createRunId(nodeId) {
  return `iseq-${nodeId ?? "node"}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function getInputSlot(node, slotName) {
  if (!node || !Array.isArray(node.inputs)) return null;
  return node.inputs.find((inp) => inp && inp.name === slotName) || null;
}

function findConnectedLoaderForInput(inputSlot) {
  if (!inputSlot || inputSlot.link == null) return null;
  const link = getLinkById(inputSlot.link);
  if (!link || link.origin_id == null) return null;
  const originNode = getNodeById(link.origin_id);
  if (originNode && String(originNode.type || originNode.comfyClass || "").includes("Loader")) {
    return originNode;
  }
  return null;
}

async function resolveSlotSourceInfo(node, slotIndex) {
  const num = slotIndex + 1;
  const filesInput = getInputSlot(node, `sequence_${num}`) || getInputSlot(node, `file_list_${num}`);
  const imageInput =
    getInputSlot(node, num === 1 ? "images_1" : `image_${num}`) || getInputSlot(node, `image_${num}`);

  const loaderNode = findConnectedLoaderForInput(filesInput);
  if (loaderNode) {
    if (typeof loaderNode.getSequenceSnapshot === "function") {
      const snap = loaderNode.getSequenceSnapshot();
      if (snap && Array.isArray(snap.items) && snap.items.length > 0) {
        return {
          slot: num,
          count: snap.items.length,
          kind: "list",
          hasList: true,
          files: snap.items.map((it) => it.path),
          loaderNode,
        };
      }
    }

    const dirW = findWidget(loaderNode, "directory");
    const subW = findWidget(loaderNode, "include_subfolders");
    const typeW = findWidget(loaderNode, "file_types");
    const sortW = findWidget(loaderNode, "sort_order");
    const dirVal = dirW && dirW.value != null ? String(dirW.value).trim() : "";

    if (dirVal) {
      try {
        const res = await listImages({
          dir: dirVal,
          types: typeW?.value || "all",
          subdirs: subW ? !!subW.value : false,
          sort: sortW?.value || "natural",
        });
        const total =
          typeof res?.total === "number" && res.total >= 0
            ? res.total
            : Array.isArray(res?.files)
              ? res.files.length
              : 0;
        return {
          slot: num,
          count: total,
          kind: "list",
          hasList: true,
          files: Array.isArray(res?.files) ? res.files : [],
          loaderNode,
        };
      } catch (_) {
        return { slot: num, count: 0, kind: "list", hasList: true, files: [], loaderNode };
      }
    }

    return { slot: num, count: 0, kind: "list", hasList: true, files: [], loaderNode };
  }

  if (filesInput && filesInput.link != null) {
    return { slot: num, count: 1, kind: "list", hasList: true, files: [], loaderNode: null };
  }

  if (imageInput && imageInput.link != null) {
    return { slot: num, count: 1, kind: "image", hasList: false, files: [], loaderNode: null };
  }

  return { slot: num, count: 0, kind: "empty", hasList: false, files: [], loaderNode: null };
}

async function clearPendingComfyQueue() {
  try {
    const res = await fetch("/queue");
    if (!res.ok) return;
    const data = await res.json();
    const pending = Array.isArray(data?.queue_pending) ? data.queue_pending : [];
    const idsToDelete = pending
      .map((item) => (Array.isArray(item) ? item[1] : item?.prompt_id))
      .filter(Boolean);

    if (idsToDelete.length > 0) {
      await fetch("/queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delete: idsToDelete }),
      });
    }
  } catch (_) {}
}

async function killActiveComfyTasks() {
  await clearPendingComfyQueue();
  try {
    await fetch("/interrupt", { method: "POST" });
  } catch (_) {}
}

async function triggerComfyQueueStep() {
  if (typeof app?.queuePrompt === "function") {
    return app.queuePrompt(0, 1);
  }
  if (typeof api?.queuePrompt === "function") {
    const graphToPrompt =
      typeof app?.graphToPrompt === "function" ? await app.graphToPrompt() : null;
    if (graphToPrompt) {
      return api.queuePrompt(0, graphToPrompt);
    }
  }
  return null;
}

// ────────────────────────────────────────────────────────────────
// Node Controller
// ────────────────────────────────────────────────────────────────

export function registerQueuerLogic(nodeType) {
  if (!nodeType || !nodeType.prototype) return;
  if (!nodeType.prototype._iseqQueuerUiHooked) {
    nodeType.prototype._iseqQueuerUiHooked = true;
    setupQueuerUI(nodeType);
  }

  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnConfigure = nodeType.prototype.onConfigure;
  const origOnExecuted = nodeType.prototype.onExecuted;
  const origOnConnectionsChange = nodeType.prototype.onConnectionsChange;
  const origOnRemoved = nodeType.prototype.onRemoved;

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;

    if (node._iseqQueuerLogicInitialized) return ret;
    node._iseqQueuerLogicInitialized = true;

    node.properties = node.properties || {};
    node._iseqDisposed = false;
    node._iseqMode = MODE.IDLE;
    node._iseqTotal = 0;
    node._iseqCompletedCount = 0;
    node._iseqExecutedStepIndex = -1;
    node._iseqFiles = [];
    node._iseqSlotInfos = [
      { slot: 1, count: 0, kind: "empty", hasList: false },
      { slot: 2, count: 0, kind: "empty", hasList: false },
      { slot: 3, count: 0, kind: "empty", hasList: false },
    ];
    node._currentFilename = "";
    node._iseqRunId = null;
    node._iseqPromptInFlight = false;
    node._iseqStepFinished = false;
    node._iseqHoldType = null;
    node._iseqResumeIndex = null;
    node._iseqSyncSeq = 0;
    node._iseqLastSizePolicy = null;
    node._iseqSavedFlashUntil = 0;
    node._iseqSavedFlashTimer = null;
    node._iseqBackendCheckpoint = null;
    node._iseqLastCheckpointTs = 0;

    const getIndexWidget = () => findWidget(node, "index");
    const uniformW = findWidget(node, "uniform_max_side");
    const targetMaxW = findWidget(node, "target_max_side");
    const propOnlyW = findWidget(node, "proportional_only");

    if (uniformW && uniformW.value === undefined) {
      uniformW.value = false;
    }
    if (
      targetMaxW &&
      (targetMaxW.value === undefined || targetMaxW.value === null || targetMaxW.value === "")
    ) {
      targetMaxW.value = DEFAULT_TARGET_MAX_SIDE;
    }
    if (propOnlyW && propOnlyW.value === undefined) {
      propOnlyW.value = true;
    }

    const syncMaxSideSubWidgets = () => {
      const enabled = !!uniformW?.value;
      setWidgetDisabledState(targetMaxW, !enabled);
      setWidgetDisabledState(propOnlyW, !enabled);
      if (node.graph && typeof node.graph.setDirtyCanvas === "function") {
        node.graph.setDirtyCanvas(true, true);
      }
    };

    node._syncMaxSideSubWidgets = syncMaxSideSubWidgets;

    node._getSizePolicy = () => ({
      uniform_max_side: !!uniformW?.value,
      target_max_side: Math.max(
        64,
        Number(targetMaxW?.value) || DEFAULT_TARGET_MAX_SIDE,
      ),
      proportional_only: propOnlyW ? !!propOnlyW.value : true,
    });

    if (uniformW) {
      const origUniformCb = uniformW.callback;
      uniformW.callback = (v, ...rest) => {
        try {
          origUniformCb?.call(uniformW, v, ...rest);
        } catch (_) {}
        syncMaxSideSubWidgets();
      };
    }

    syncMaxSideSubWidgets();
    node._iseqWidgetSyncTimer = setTimeout(syncMaxSideSubWidgets, 150);

    node._getIndex = () => {
      const idxW = getIndexWidget();
      const num = idxW ? Number(idxW.value) : 0;
      return Number.isFinite(num) ? Math.max(0, Math.floor(num)) : 0;
    };

    node._setIndex = (nextIdx) => {
      const idxW = getIndexWidget();
      if (!idxW) return;
      idxW.value = nextIdx;
      if (typeof idxW.callback === "function") {
        idxW.callback(idxW.value);
      }
    };

    const getSlotSignature = (infos = node._iseqSlotInfos) =>
      (Array.isArray(infos) ? infos : [])
        .map((it) => `${Math.max(0, Number(it?.count) || 0)}:${it?.kind || "empty"}`)
        .join("|");

    const getCheckpointKey = () => {
      const wfName =
        app?.graph?.extra?.ds?.filename ||
        app?.ui?.lastGraphName ||
        "default";
      return `${String(wfName)}:${String(node.id ?? "0")}`;
    };

    const getLocalStorageKey = () => `${CKPT_STORAGE_PREFIX}:${getCheckpointKey()}`;

    const normalizeCheckpoint = (raw) => {
      if (!raw || typeof raw !== "object") return null;
      const idx = Number(raw.index);
      const total = Number(raw.maxTotal);
      if (!Number.isFinite(idx) || idx < 0 || !Number.isFinite(total) || total <= 0) {
        return null;
      }
      return {
        index: Math.floor(idx),
        completedCount: Math.max(0, Math.floor(Number(raw.completedCount) || 0)),
        executedStepIndex: Math.max(-1, Math.floor(Number(raw.executedStepIndex) ?? -1)),
        maxTotal: Math.floor(total),
        slotSignature: String(raw.slotSignature || ""),
        filename: String(raw.filename || ""),
        pinned: Boolean(raw.pinned),
        updatedAt: Number(raw.updatedAt) || 0,
      };
    };

    const readLocalCheckpoint = () => {
      if (typeof localStorage === "undefined") return null;
      try {
        const rawStr = localStorage.getItem(getLocalStorageKey());
        if (!rawStr) return null;
        return normalizeCheckpoint(JSON.parse(rawStr));
      } catch (_) {
        return null;
      }
    };

    const writeLocalCheckpoint = (snapshot) => {
      if (typeof localStorage === "undefined") return;
      try {
        const key = getLocalStorageKey();
        if (!snapshot) {
          localStorage.removeItem(key);
        } else {
          localStorage.setItem(key, JSON.stringify(snapshot));
        }
      } catch (_) {}
    };

    const syncBackendCheckpoint = async (action, snapshot = null) => {
      try {
        const res = await fetch("/iseq/queuer_checkpoint", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            key: getCheckpointKey(),
            checkpoint: action === "save" ? snapshot : null,
          }),
        });
        if (!res.ok) return null;
        const data = await res.json();
        return normalizeCheckpoint(data?.checkpoint || null);
      } catch (_) {
        return null;
      }
    };

    const isCheckpointValid = (ckpt) => {
      if (!ckpt || node._iseqTotal <= 0) return false;
      if (ckpt.maxTotal !== node._iseqTotal) return false;
      if (ckpt.slotSignature && ckpt.slotSignature !== getSlotSignature()) return false;
      return ckpt.index >= 0 && ckpt.index < node._iseqTotal;
    };

    const applyCheckpointToNode = (ckpt) => {
      if (!ckpt) return;
      node._setIndex(ckpt.index);
      node._iseqCompletedCount = Math.min(
        node._iseqTotal || ckpt.maxTotal,
        Math.max(0, ckpt.completedCount),
      );
      node._iseqExecutedStepIndex = Math.min(
        ckpt.index - 1,
        Math.max(-1, ckpt.executedStepIndex),
      );
      if (ckpt.filename) {
        node._currentFilename = ckpt.filename;
      }
    };

    const applyCheckpointToNodeIfIdle = (ckpt) => {
      if (!ckpt || node._iseqMode !== MODE.IDLE || node._iseqHoldType) return;
      applyCheckpointToNode(ckpt);
    };

    const pickLatestCheckpoint = () => {
      const candidates = [
        normalizeCheckpoint(node.properties?.iseq_checkpoint),
        readLocalCheckpoint(),
        normalizeCheckpoint(node._iseqBackendCheckpoint),
      ].filter((c) => c && isCheckpointValid(c));

      if (candidates.length === 0) return null;
      candidates.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      const latest = candidates[0];
      node._iseqLastCheckpointTs = Math.max(node._iseqLastCheckpointTs || 0, latest.updatedAt || 0);
      node.properties.iseq_checkpoint = latest;
      writeLocalCheckpoint(latest);
      return latest;
    };

    const saveCheckpointSnapshot = ({ persistBackend = true, pinned = null } = {}) => {
      node.properties = node.properties || {};
      const total = Math.max(0, Number(node._iseqTotal) || 0);
      if (total <= 0) return null;

      const prevCkpt =
        normalizeCheckpoint(node.properties?.iseq_checkpoint) ||
        readLocalCheckpoint() ||
        normalizeCheckpoint(node._iseqBackendCheckpoint);

      const nextPinned =
        typeof pinned === "boolean" ? pinned : Boolean(prevCkpt?.pinned);

      node._iseqLastCheckpointTs = Math.max(
        Date.now(),
        (node._iseqLastCheckpointTs || 0) + 1,
      );
      const idx = queueEngine.clampIndex(node._getIndex(), total);
      const currentCompleted =
        Number(node._iseqCompletedCount) > 0
          ? Math.max(0, Math.min(total, Number(node._iseqCompletedCount)))
          : Math.max(0, Math.min(total, idx));

      const snapshot = {
        index: idx,
        completedCount: currentCompleted,
        executedStepIndex: Math.max(
          -1,
          Math.min(total - 1, Number(node._iseqExecutedStepIndex) ?? -1),
        ),
        maxTotal: total,
        slotSignature: getSlotSignature(),
        filename: node._currentFilename || "",
        pinned: nextPinned,
        updatedAt: node._iseqLastCheckpointTs,
      };

      node.properties.iseq_checkpoint = snapshot;
      writeLocalCheckpoint(snapshot);
      node._iseqBackendCheckpoint = snapshot;

      if (persistBackend) {
        syncBackendCheckpoint("save", snapshot).then((serverCkpt) => {
          if (node._iseqDisposed || !serverCkpt) return;
          if ((serverCkpt.updatedAt || 0) >= (node._iseqBackendCheckpoint?.updatedAt || 0)) {
            node._iseqBackendCheckpoint = serverCkpt;
          }
        });
      }

      return snapshot;
    };

    const clearCheckpointSnapshot = ({ persistBackend = true } = {}) => {
      node.properties = node.properties || {};
      node.properties.iseq_checkpoint = null;
      node._iseqBackendCheckpoint = null;
      node._iseqSavedFlashUntil = 0;
      if (node._iseqSavedFlashTimer) {
        clearTimeout(node._iseqSavedFlashTimer);
        node._iseqSavedFlashTimer = null;
      }
      writeLocalCheckpoint(null);
      if (persistBackend) {
        syncBackendCheckpoint("clear", null);
      }
    };

    const reconcileCheckpoint = () => {
      const ckpt = pickLatestCheckpoint();
      if (!ckpt) {
        const rawProp = normalizeCheckpoint(node.properties?.iseq_checkpoint);
        const rawLocal = readLocalCheckpoint();
        if (
          node._iseqTotal > 0 &&
          ((rawProp && !isCheckpointValid(rawProp)) || (rawLocal && !isCheckpointValid(rawLocal)))
        ) {
          clearCheckpointSnapshot({ persistBackend: true });
        }
        return null;
      }
      applyCheckpointToNodeIfIdle(ckpt);
      return ckpt;
    };

    const hydrateCheckpointFromBackend = async () => {
      const serverCkpt = await syncBackendCheckpoint("get", null);
      if (node._iseqDisposed || !serverCkpt) return;
      node._iseqBackendCheckpoint = serverCkpt;
      if (node._iseqTotal > 0) {
        reconcileCheckpoint();
        pushState();
      }
    };

    const pushState = () => {
      const isCompleted =
        node._iseqMode === MODE.IDLE &&
        !node._iseqHoldType &&
        node._iseqTotal > 0 &&
        node._iseqCompletedCount >= node._iseqTotal;

      const saveJustSaved =
        !!node._iseqSavedFlashUntil && Date.now() < node._iseqSavedFlashUntil;

      const activeCkpt = pickLatestCheckpoint();

      if (typeof node.renderQueuerUI === "function") {
        node.renderQueuerUI(
          queueEngine.buildViewModel({
            mode: node._iseqMode,
            maxTotal: node._iseqTotal,
            rawIndex: node._getIndex(),
            completedCount: node._iseqCompletedCount,
            filename: node._currentFilename,
            holdType: node._iseqHoldType,
            slotInfos: node._iseqSlotInfos,
            isCompleted,
            checkpoint: activeCkpt,
            saveCheckpointJustSaved: saveJustSaved,
          }),
        );
      }
    };

    node._pushView = pushState;

    const clearStoppingTimer = () => {
      if (node._iseqStoppingTimer) {
        clearTimeout(node._iseqStoppingTimer);
        node._iseqStoppingTimer = null;
      }
    };

    const clearAllTimers = () => {
      clearStoppingTimer();
      if (node._iseqStepTimer) {
        clearTimeout(node._iseqStepTimer);
        node._iseqStepTimer = null;
      }
      if (node._iseqCacheFallbackTimer) {
        clearTimeout(node._iseqCacheFallbackTimer);
        node._iseqCacheFallbackTimer = null;
      }
    };

    const armStoppingWatchdog = () => {
      clearStoppingTimer();
      node._iseqStoppingTimer = setTimeout(() => {
        node._iseqStoppingTimer = null;
        if (node._iseqMode === MODE.STOPPING) {
          node._interruptRun("queuer_stop_watchdog");
        }
      }, STOPPING_WATCHDOG_MS);
    };

    const syncFromConnectedSlots = async () => {
      const seq = (node._iseqSyncSeq = (node._iseqSyncSeq || 0) + 1);
      const infos = await Promise.all(
        [0, 1, 2].map((slotIdx) => resolveSlotSourceInfo(node, slotIdx)),
      );
      if (seq !== node._iseqSyncSeq || node._iseqDisposed) return;

      node._iseqSlotInfos = infos;
      const computedMax = queueEngine.computeMaxTotal(infos);
      node._iseqTotal = computedMax;

      const longestSlot = infos.find(
        (it) => it.count === computedMax && it.files?.length > 0,
      );
      if (longestSlot) {
        node._iseqFiles = longestSlot.files;
      }

      if (computedMax > 0 && node._getIndex() >= computedMax && !node._iseqHoldType) {
        node._setIndex(computedMax - 1);
      }

      reconcileCheckpoint();
      pushState();
    };

    const consumeRunId = () => {
      const rid = node._iseqRunId;
      node._iseqRunId = null;
      return rid;
    };

    const enterHold = (holdKind) => {
      if (node._iseqHoldType) return;
      if (node._iseqMode === MODE.AUTO_RUNNING || node._iseqMode === MODE.STOPPING) return;
      if (node._iseqTotal <= 0) return;

      const cur = node._getIndex();
      node._iseqResumeIndex = cur;
      node._iseqHoldType = holdKind;

      if (holdKind === "last") {
        const prevIdx = Math.max(0, Math.min(cur - 1, node._iseqTotal - 1));
        node._setIndex(prevIdx);
      }
      saveCheckpointSnapshot({ persistBackend: false });
      pushState();
    };

    const resumeHold = () => {
      if (!node._iseqHoldType) return;
      const resumeIdx =
        typeof node._iseqResumeIndex === "number"
          ? node._iseqResumeIndex
          : node._getIndex();
      node._iseqHoldType = null;
      node._iseqResumeIndex = null;
      node._setIndex(queueEngine.clampIndex(resumeIdx, node._iseqTotal));
      pushState();
    };

    node._interruptRun = (reason = "queuer_stop") => {
      clearAllTimers();
      const wasBusy =
        node._iseqMode === MODE.AUTO_RUNNING || node._iseqMode === MODE.STOPPING;
      const rid = consumeRunId();
      node._iseqMode = MODE.IDLE;
      node._iseqPromptInFlight = false;
      node._iseqStepFinished = false;
      if (wasBusy && node._iseqTotal > 0) {
        saveCheckpointSnapshot({ persistBackend: true });
      }
      pushState();
      if (wasBusy) {
        dispatchQueueEvent("iseq:queue-interrupt", {
          runId: rid,
          nodeId: node.id,
          reason,
        });
      }
    };

    node._forceIdle = (emitInterrupt = true) => {
      clearAllTimers();
      const wasBusy =
        node._iseqMode === MODE.AUTO_RUNNING || node._iseqMode === MODE.STOPPING;
      const rid = consumeRunId();
      node._iseqMode = MODE.IDLE;
      node._iseqPromptInFlight = false;
      node._iseqStepFinished = false;
      if (wasBusy && node._iseqTotal > 0) {
        saveCheckpointSnapshot({ persistBackend: true });
      }
      pushState();
      if (wasBusy && emitInterrupt) {
        dispatchQueueEvent("iseq:queue-interrupt", {
          runId: rid,
          nodeId: node.id,
          reason: "execution_abort",
        });
      }
    };

    node._completeRun = () => {
      clearAllTimers();
      const rid = consumeRunId();
      node._iseqCompletedCount = node._iseqTotal;
      node._iseqMode = MODE.IDLE;
      node._iseqPromptInFlight = false;
      node._iseqStepFinished = false;
      clearCheckpointSnapshot({ persistBackend: true });
      pushState();
      dispatchQueueEvent("iseq:queue-end", {
        runId: rid,
        nodeId: node.id,
      });
    };

    node._invokeQueuePrompt = () => {
      if (node._iseqMode !== MODE.AUTO_RUNNING) {
        return;
      }
      node._iseqPromptInFlight = true;
      node._iseqStepFinished = false;
      try {
        const maybePromise = triggerComfyQueueStep();
        if (maybePromise && typeof maybePromise.then === "function") {
          maybePromise.then(
            () => {
              node._iseqPromptInFlight = false;
            },
            () => {
              node._iseqPromptInFlight = false;
            },
          );
        } else {
          setTimeout(() => {
            node._iseqPromptInFlight = false;
          }, 200);
        }
      } catch (_) {
        node._iseqPromptInFlight = false;
      }
    };

    node._scheduleNextPrompt = () => {
      if (node._iseqStepTimer) {
        clearTimeout(node._iseqStepTimer);
        node._iseqStepTimer = null;
      }
      node._iseqStepTimer = setTimeout(() => {
        node._iseqStepTimer = null;
        if (node._iseqMode !== MODE.AUTO_RUNNING) return;
        node._invokeQueuePrompt();
      }, STEP_DELAY_MS);
    };

    node._commitCompletedStep = (executedIdx) => {
      if (node._iseqMode !== MODE.AUTO_RUNNING) return;
      if (executedIdx <= node._iseqExecutedStepIndex) return;
      node._iseqExecutedStepIndex = executedIdx;
      node._iseqCompletedCount = Math.min(node._iseqTotal, executedIdx + 1);

      const step = queueEngine.planNextStep({
        mode: node._iseqMode,
        executedIndex: executedIdx,
        maxTotal: node._iseqTotal,
      });

      if (step.action === "noop") return;

      const sizePolicy = node._getSizePolicy();
      node._iseqLastSizePolicy = sizePolicy;

      if (step.action === "done") {
        node._completeRun();
        return;
      }

      if (step.action === "advance") {
        node._setIndex(step.nextIndex);
        saveCheckpointSnapshot({ persistBackend: false });
        pushState();
        dispatchQueueEvent("iseq:queue-tick", {
          runId: node._iseqRunId,
          current: step.nextIndex + 1,
          completed: node._iseqCompletedCount,
          total: step.tickTotal,
          files: node._iseqFiles,
          sizePolicy,
        });
        node._scheduleNextPrompt();
      }
    };

    node._iseqHandleExecutedPayload = (message) => {
      if (!message || typeof message !== "object") return;
      node._iseqPromptInFlight = false;
      node._iseqStepFinished = true;

      const parsed = queueEngine.parseExecutedPayload(message);
      if (parsed.hasTotal && parsed.total > 0) {
        node._iseqTotal = parsed.total;
      }
      if (parsed.filename) {
        node._currentFilename = parsed.filename;
      }
      if (parsed.hasFiles && parsed.files.length > 0) {
        node._iseqFiles = parsed.files;
      }
      if (Array.isArray(parsed.slots) && parsed.slots.length > 0) {
        node._iseqSlotInfos = parsed.slots;
      }
      if (parsed.sizePolicy) {
        node._iseqLastSizePolicy = parsed.sizePolicy;
      }

      if (node._iseqHoldType) {
        pushState();
        return;
      }

      if (node._iseqMode === MODE.STOPPING) {
        clearPendingComfyQueue();
        node._interruptRun("queuer_stop");
        return;
      }

      const rawExecIdx = Array.isArray(message.current_index)
        ? message.current_index[0]
        : message.current_index;
      const executedIdx = Number.isFinite(Number(rawExecIdx))
        ? Math.max(0, Math.floor(Number(rawExecIdx)))
        : node._getIndex();

      if (node._iseqMode === MODE.AUTO_RUNNING) {
        node._commitCompletedStep(executedIdx);
      } else {
        pushState();
      }
    };

    node.onSaveCheckpointClicked = () => {
      if (
        node._iseqHoldType ||
        node._iseqMode === MODE.AUTO_RUNNING ||
        node._iseqMode === MODE.STOPPING
      ) {
        return;
      }

      const existing = pickLatestCheckpoint();
      if (existing && existing.pinned === true && isCheckpointValid(existing)) {
        applyCheckpointToNode(existing);
        pushState();
        return;
      }

      const saved = saveCheckpointSnapshot({ persistBackend: true, pinned: true });
      if (!saved) return;

      node._iseqSavedFlashUntil = Date.now() + SAVE_FLASH_MS;
      if (node._iseqSavedFlashTimer) {
        clearTimeout(node._iseqSavedFlashTimer);
        node._iseqSavedFlashTimer = null;
      }
      pushState();

      node._iseqSavedFlashTimer = setTimeout(() => {
        node._iseqSavedFlashTimer = null;
        if (!node._iseqDisposed && Date.now() >= (node._iseqSavedFlashUntil || 0)) {
          pushState();
        }
      }, SAVE_FLASH_MS + 50);
    };

    node.onQueueAllClicked = () => {
      if (node._iseqHoldType) return;

      if (node._iseqMode === MODE.AUTO_RUNNING) {
        if (node._iseqStepTimer) {
          clearTimeout(node._iseqStepTimer);
          node._iseqStepTimer = null;
        }
        if (node._iseqCacheFallbackTimer) {
          clearTimeout(node._iseqCacheFallbackTimer);
          node._iseqCacheFallbackTimer = null;
        }
        node._iseqMode = MODE.STOPPING;
        pushState();
        clearPendingComfyQueue();
        armStoppingWatchdog();
        return;
      }

      if (node._iseqMode === MODE.STOPPING) {
        return;
      }

      clearAllTimers();
      const ckpt = pickLatestCheckpoint();
      const resumedStep = ckpt
        ? Math.max(
            1,
            Math.min(
              node._iseqTotal,
              Number(ckpt.completedCount) > 0 ? Number(ckpt.completedCount) : ckpt.index + 1,
            ),
          )
        : 0;
      const startIndex = ckpt
        ? Math.min(Math.max(0, node._iseqTotal - 1), resumedStep)
        : 0;
      const startCompleted = ckpt ? resumedStep : 0;
      const startExecutedIdx = startIndex > 0 ? startIndex - 1 : -1;

      const sizePolicy = node._getSizePolicy();
      node._iseqLastSizePolicy = sizePolicy;

      node._iseqRunId = createRunId(node.id);
      node._iseqCompletedCount = startCompleted;
      node._iseqExecutedStepIndex = startExecutedIdx;
      node._iseqPromptInFlight = false;
      node._iseqStepFinished = false;
      node._currentFilename = "";
      node._setIndex(startIndex);
      node._iseqMode = MODE.AUTO_RUNNING;
      pushState();

      dispatchQueueEvent("iseq:queue-start", {
        runId: node._iseqRunId,
        current: startIndex + 1,
        completed: startCompleted,
        total: node._iseqTotal,
        startIndex,
        resumed: !!ckpt,
        nodeId: node.id,
        files: node._iseqFiles,
        sizePolicy,
      });

      node._invokeQueuePrompt();
    };

    node.onPrevClicked = () => {
      if (
        node._iseqHoldType ||
        node._iseqMode === MODE.AUTO_RUNNING ||
        node._iseqMode === MODE.STOPPING
      ) {
        return;
      }
      const current = node._getIndex();
      if (current > 0) {
        node._iseqCompletedCount = 0;
        node._iseqExecutedStepIndex = -1;
        node._setIndex(current - 1);
        pushState();
      }
    };

    node.onNextClicked = () => {
      if (
        node._iseqHoldType ||
        node._iseqMode === MODE.AUTO_RUNNING ||
        node._iseqMode === MODE.STOPPING
      ) {
        return;
      }
      const current = node._getIndex();
      if (node._iseqTotal > 0 && current < node._iseqTotal - 1) {
        node._iseqCompletedCount = 0;
        node._iseqExecutedStepIndex = -1;
        node._setIndex(current + 1);
        pushState();
      }
    };

    node.onHoldLastClicked = () => {
      if (node._iseqHoldType === "last") {
        resumeHold();
      } else {
        enterHold("last");
      }
    };

    node.onHoldNextClicked = () => {
      if (node._iseqHoldType === "next") {
        resumeHold();
      } else {
        enterHold("next");
      }
    };

    node.onResetClicked = async () => {
      const wasBusy =
        node._iseqMode === MODE.AUTO_RUNNING || node._iseqMode === MODE.STOPPING;
      const rid = consumeRunId();

      clearAllTimers();
      node._iseqHoldType = null;
      node._iseqResumeIndex = null;
      node._iseqMode = MODE.IDLE;
      node._iseqPromptInFlight = false;
      node._iseqStepFinished = false;
      node._iseqCompletedCount = 0;
      node._iseqExecutedStepIndex = -1;
      node._currentFilename = "";
      clearCheckpointSnapshot({ persistBackend: true });
      node._setIndex(0);
      pushState();

      await killActiveComfyTasks();

      if (wasBusy) {
        dispatchQueueEvent("iseq:queue-interrupt", {
          runId: rid,
          nodeId: node.id,
          reason: "queuer_reset",
        });
      }
    };

    node.onRescanClicked = async () => {
      if (
        node._iseqHoldType ||
        node._iseqMode === MODE.AUTO_RUNNING ||
        node._iseqMode === MODE.STOPPING
      ) {
        return;
      }
      await syncFromConnectedSlots();
    };

    node.onProgressSeek = (pct) => {
      if (node._iseqMode !== MODE.AUTO_RUNNING || node._iseqHoldType) {
        return;
      }
      if (node._iseqTotal <= 0) return;

      const targetIdx = queueEngine.seekIndexFromRatio(pct, node._iseqTotal);
      node._setIndex(targetIdx);
      pushState();
    };

    const eventBus = getEventBus();
    if (eventBus?.addEventListener) {
      const onExecutionAbort = () => {
        if (!node.graph) return;
        node._forceIdle(true);
      };

      const onExecutionSuccess = () => {
        if (!node.graph) return;
        if (node._iseqMode === MODE.STOPPING) {
          clearPendingComfyQueue();
          node._interruptRun("queuer_stop_on_prompt_executed");
          return;
        }
        if (node._iseqMode === MODE.AUTO_RUNNING) {
          node._iseqPromptInFlight = false;
          const curIdx = node._getIndex();
          if (curIdx > node._iseqExecutedStepIndex) {
            node._commitCompletedStep(curIdx);
          }
        }
      };

      const onStatusUpdate = (e) => {
        if (!node.graph) return;
        const execInfo = e?.detail?.exec_info;
        const remaining = execInfo?.queue_remaining;
        const isExecuting = execInfo?.executing != null;

        if (
          node._iseqMode === MODE.AUTO_RUNNING &&
          !isExecuting &&
          (remaining === 0 || remaining === undefined) &&
          !node._iseqPromptInFlight &&
          !node._iseqStepTimer &&
          node._iseqTotal > 0
        ) {
          const expectedIdx = node._getIndex();
          if (expectedIdx > node._iseqExecutedStepIndex) {
            if (node._iseqCacheFallbackTimer) {
              clearTimeout(node._iseqCacheFallbackTimer);
            }
            node._iseqCacheFallbackTimer = setTimeout(() => {
              node._iseqCacheFallbackTimer = null;
              if (
                node._iseqMode === MODE.AUTO_RUNNING &&
                !node._iseqPromptInFlight &&
                !node._iseqStepTimer &&
                expectedIdx > node._iseqExecutedStepIndex
              ) {
                node._commitCompletedStep(expectedIdx);
              }
            }, 150);
          }
        }
      };

      const onGlobalExecuted = (e) => {
        if (!node.graph) return;
        const detail = e?.detail || {};
        if (String(detail.node) !== String(node.id)) return;
        if (detail.output && typeof node._iseqHandleExecutedPayload === "function") {
          node._iseqHandleExecutedPayload(detail.output);
        }
      };

      eventBus.addEventListener("execution_error", onExecutionAbort);
      eventBus.addEventListener("execution_interrupted", onExecutionAbort);
      eventBus.addEventListener("execution_success", onExecutionSuccess);
      eventBus.addEventListener("status", onStatusUpdate);
      eventBus.addEventListener("executed", onGlobalExecuted);

      node._iseqQueuerCleanup = () => {
        eventBus.removeEventListener("execution_error", onExecutionAbort);
        eventBus.removeEventListener("execution_interrupted", onExecutionAbort);
        eventBus.removeEventListener("execution_success", onExecutionSuccess);
        eventBus.removeEventListener("status", onStatusUpdate);
        eventBus.removeEventListener("executed", onGlobalExecuted);
      };
    }

    const onPageHide = () => {
      if (node._iseqDisposed) return;
      if (
        node._iseqTotal > 0 &&
        (node._iseqMode === MODE.AUTO_RUNNING ||
          node._iseqMode === MODE.STOPPING ||
          !!node._iseqHoldType ||
          node._getIndex() > 0)
      ) {
        saveCheckpointSnapshot({ persistBackend: false });
      }
    };

    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pagehide", onPageHide);
      node._iseqPageHideCleanup = () => {
        window.removeEventListener("pagehide", onPageHide);
      };
    }

    hydrateCheckpointFromBackend();
    node._iseqSyncTimer = setTimeout(() => {
      syncFromConnectedSlots();
    }, 80);

    pushState();
    return ret;
  };

  nodeType.prototype.onConfigure = function () {
    const retCfg = origOnConfigure ? origOnConfigure.apply(this, arguments) : undefined;
    const node = this;
    if (typeof node._syncMaxSideSubWidgets === "function") {
      node._syncMaxSideSubWidgets();
    }
    return retCfg;
  };

  nodeType.prototype.onConnectionsChange = function () {
    const retConn = origOnConnectionsChange
      ? origOnConnectionsChange.apply(this, arguments)
      : undefined;
    const node = this;
    if (node._iseqQueuerLogicInitialized) {
      if (node._iseqConnSyncTimer) {
        clearTimeout(node._iseqConnSyncTimer);
      }
      node._iseqConnSyncTimer = setTimeout(async () => {
        node._iseqConnSyncTimer = null;
        const seq = (node._iseqSyncSeq = (node._iseqSyncSeq || 0) + 1);
        const infos = await Promise.all(
          [0, 1, 2].map((slotIdx) => resolveSlotSourceInfo(node, slotIdx)),
        );
        if (seq !== node._iseqSyncSeq || node._iseqDisposed) return;
        node._iseqSlotInfos = infos;
        node._iseqTotal = queueEngine.computeMaxTotal(infos);
        const longestSlot = infos.find(
          (it) => it.count === node._iseqTotal && it.files?.length > 0,
        );
        if (longestSlot) {
          node._iseqFiles = longestSlot.files;
        }
        if (typeof node._pushView === "function") {
          node._pushView();
        }
      }, 50);
    }
    return retConn;
  };

  nodeType.prototype.onExecuted = function (message) {
    const retExec = origOnExecuted ? origOnExecuted.apply(this, arguments) : undefined;
    if (typeof this._iseqHandleExecutedPayload === "function") {
      this._iseqHandleExecutedPayload(message);
    }
    return retExec;
  };

  nodeType.prototype.onRemoved = function () {
    this._iseqDisposed = true;
    if (this._iseqSavedFlashTimer) {
      clearTimeout(this._iseqSavedFlashTimer);
      this._iseqSavedFlashTimer = null;
    }
    if (this._iseqStoppingTimer) {
      clearTimeout(this._iseqStoppingTimer);
      this._iseqStoppingTimer = null;
    }
    if (this._iseqStepTimer) {
      clearTimeout(this._iseqStepTimer);
      this._iseqStepTimer = null;
    }
    if (this._iseqCacheFallbackTimer) {
      clearTimeout(this._iseqCacheFallbackTimer);
      this._iseqCacheFallbackTimer = null;
    }
    if (this._iseqSyncTimer) {
      clearTimeout(this._iseqSyncTimer);
      this._iseqSyncTimer = null;
    }
    if (this._iseqConnSyncTimer) {
      clearTimeout(this._iseqConnSyncTimer);
      this._iseqConnSyncTimer = null;
    }
    if (this._iseqWidgetSyncTimer) {
      clearTimeout(this._iseqWidgetSyncTimer);
      this._iseqWidgetSyncTimer = null;
    }
    if (typeof this._iseqQueuerCleanup === "function") {
      this._iseqQueuerCleanup();
      this._iseqQueuerCleanup = null;
    }
    if (typeof this._iseqPageHideCleanup === "function") {
      this._iseqPageHideCleanup();
      this._iseqPageHideCleanup = null;
    }
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}

export const registerQueuer = registerQueuerLogic;