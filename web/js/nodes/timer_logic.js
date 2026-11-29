// web/js/nodes/timer_logic.js
// Engine and controller layer for ImageSeqTimer.
// Includes two switchable ETA smoothing algorithms via ETA_SMOOTHING_MODE.

import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";
import { setupTimerUI } from "./timer_ui.js";

// Switch between "history_damped" (cumulative avg weighted higher early on)
// and "recent_weighted" (70% latest step cost, 30% cumulative avg).
export const ETA_SMOOTHING_MODE = "history_damped";

const DOUBLE_CLICK_MS = 350;
const FLASH_DURATION_MS = 130;
const MAX_DISPLAY_MS = (99 * 3600 + 99 * 60 + 99) * 1000;
const POLL_INTERVAL_MS = 250;
const POLL_IDLE_GRACE_MS = 1500;
const QUEUER_TRAIL_GUARD_MS = 2000;
const UI_REFRESH_MS = 100;

// --- Logic & Algorithm ---

class ComputeClock {
  constructor() {
    this.isRunning = false;
    this.isPaused = false;
    this.baseMs = 0;
    this.syncAt = 0;
  }

  start() {
    this.isRunning = true;
    this.isPaused = false;
    this.baseMs = 0;
    this.syncAt = performance.now();
  }

  pause() {
    if (!this.isRunning || this.isPaused) return;
    this.baseMs += performance.now() - this.syncAt;
    this.isPaused = true;
  }

  resume() {
    if (!this.isRunning || !this.isPaused) return;
    this.syncAt = performance.now();
    this.isPaused = false;
  }

  reset(keepRunning = false) {
    this.baseMs = 0;
    this.syncAt = keepRunning ? performance.now() : 0;
    this.isPaused = false;
    this.isRunning = !!keepRunning;
  }

  stop() {
    if (this.isRunning && !this.isPaused && this.syncAt > 0) {
      this.baseMs += performance.now() - this.syncAt;
    }
    this.isRunning = false;
    this.isPaused = false;
    this.syncAt = 0;
  }

  getMs() {
    let ms = Math.max(0, this.baseMs);
    if (this.isRunning && !this.isPaused && this.syncAt > 0) {
      ms += Math.max(0, performance.now() - this.syncAt);
    }
    return ms;
  }
}

class TotalClock {
  constructor() {
    this.isRunning = false;
    this.startTime = 0;
    this.frozenMs = 0;
  }

  start() {
    this.isRunning = true;
    this.startTime = Date.now();
    this.frozenMs = 0;
  }

  reset() {
    if (this.isRunning) {
      this.startTime = Date.now();
      this.frozenMs = 0;
    } else {
      this.frozenMs = 0;
    }
  }

  stop() {
    if (this.isRunning) {
      this.frozenMs = Math.max(this.frozenMs, Date.now() - this.startTime);
      this.isRunning = false;
    }
  }

  getMs() {
    if (this.isRunning && this.startTime > 0) {
      return Math.max(0, Date.now() - this.startTime);
    }
    return Math.max(0, this.frozenMs);
  }
}

function computeSmoothedStepMs({ mode, completedCount, effectiveMs, thisCostMs }) {
  const avgHistory = effectiveMs / completedCount;
  if (mode === "recent_weighted") {
    return avgHistory * 0.3 + thisCostMs * 0.7;
  }
  const latestWeight = completedCount <= 2 ? 0.2 : 0.3;
  return avgHistory * (1 - latestWeight) + thisCostMs * latestWeight;
}

class EtaClock {
  constructor(smoothingMode = ETA_SMOOTHING_MODE) {
    this.smoothingMode = smoothingMode;
    this.isRunning = false;
    this.frozenEtaMs = MAX_DISPLAY_MS;
    this.completedCount = 0;
    this.smoothedCostMs = 0;
    this.lastTotalClockMs = 0;
  }

  setSmoothingMode(mode) {
    if (mode === "history_damped" || mode === "recent_weighted") {
      this.smoothingMode = mode;
    }
  }

  start() {
    this.isRunning = true;
    this.frozenEtaMs = MAX_DISPLAY_MS;
    this.completedCount = 0;
    this.smoothedCostMs = 0;
    this.lastTotalClockMs = 0;
  }

  stop() {
    this.isRunning = false;
    this.frozenEtaMs = 0;
  }

  reset() {
    this.start();
  }

  calculateOnce(completedCount, total, currentTotalClockMs) {
    if (!this.isRunning || !total || total <= 0) return;
    const realCompleted = Math.max(0, Math.floor(Number(completedCount) || 0));
    const safeClockMs = Math.max(0, Number(currentTotalClockMs) || 0);
    if (realCompleted < 1 || safeClockMs <= 0) {
      this.frozenEtaMs = MAX_DISPLAY_MS;
      return;
    }
    if (realCompleted > this.completedCount) {
      this.completedCount = realCompleted;
      const effectiveMs = Math.max(1, safeClockMs);
      const thisCostMs =
        this.lastTotalClockMs > 0
          ? Math.max(1, effectiveMs - this.lastTotalClockMs)
          : effectiveMs;
      this.lastTotalClockMs = effectiveMs;

      this.smoothedCostMs = computeSmoothedStepMs({
        mode: this.smoothingMode,
        completedCount: this.completedCount,
        effectiveMs,
        thisCostMs,
      });

      const remaining = Math.max(0, total - this.completedCount);
      this.frozenEtaMs =
        remaining === 0
          ? 0
          : Math.min(MAX_DISPLAY_MS, Math.round(this.smoothedCostMs * remaining));
    }
  }

  getMs() {
    if (!this.isRunning) return 0;
    if (this.completedCount < 1) return MAX_DISPLAY_MS;
    return this.frozenEtaMs;
  }
}

class ProgressEngine {
  constructor() {
    this.current = 0;
    this.total = 0;
    this.startStep = 1;
    this.completedSteps = 0;
    this.sessionCompletedSteps = 0;
    this.status = "READY";
    this.isCompleted = false;
  }

  start(total = 1, startStep = 1) {
    const safeTotal = total > 0 ? Math.floor(total) : 1;
    const rawStart = Number(startStep);
    const safeStart =
      Number.isFinite(rawStart) && rawStart >= 1
        ? Math.min(safeTotal, Math.floor(rawStart))
        : 1;
    this.total = safeTotal;
    this.startStep = safeStart;
    this.current = safeTotal > 0 ? safeStart : 0;
    this.completedSteps = Math.max(0, safeStart - 1);
    this.sessionCompletedSteps = 0;
    this.status = "RUNNING";
    this.isCompleted = false;
  }

  syncTotal(total) {
    if (this.status !== "RUNNING" && this.status !== "FINALIZING") return;
    const n = Math.floor(Number(total) || 0);
    if (n > 0) {
      this.total = Math.max(this.total, n);
      if (this.current < this.startStep) this.current = this.startStep;
      if (this.current > this.total) this.current = this.total;
    }
  }

  completeStep(total) {
    if (this.status !== "RUNNING" && this.status !== "FINALIZING") return;
    if (total != null && Number(total) > 0) {
      this.total = Math.max(this.total, Math.floor(Number(total)));
    }
    this.sessionCompletedSteps += 1;
    this.completedSteps = Math.min(
      this.total > 0 ? this.total : Number.MAX_SAFE_INTEGER,
      Math.max(this.completedSteps + 1, this.startStep + this.sessionCompletedSteps - 1),
    );
    const nextCurrent = this.startStep + this.sessionCompletedSteps;
    if (this.total > 0) {
      this.current = Math.min(this.total, nextCurrent);
    } else {
      this.current = nextCurrent;
    }
  }

  markFinalizing() {
    if (this.status === "RUNNING") {
      this.status = "FINALIZING";
    }
  }

  markCompleted(explicitTotal = null) {
    const candidateTotal =
      explicitTotal != null && Number(explicitTotal) > 0
        ? Math.floor(Number(explicitTotal))
        : this.total;
    if (candidateTotal > 0) {
      this.total = Math.max(this.total, candidateTotal);
      this.current = this.total;
      this.completedSteps = this.total;
    } else if (this.total > 0) {
      this.current = this.total;
      this.completedSteps = this.total;
    } else {
      this.total = Math.max(1, this.total || 1);
      this.current = this.total;
      this.completedSteps = this.total;
    }
    this.isCompleted = true;
    this.status = "COMPLETED";
  }

  markStopped(nextStatus = "READY") {
    this.isCompleted = false;
    this.status = nextStatus;
    if (this.total > 0) {
      const capped = Math.max(1, Math.min(this.total, this.completedSteps || 1));
      this.current = capped;
    }
  }

  resetAll() {
    this.current = 0;
    this.total = 0;
    this.startStep = 1;
    this.completedSteps = 0;
    this.sessionCompletedSteps = 0;
    this.status = "READY";
    this.isCompleted = false;
  }

  getDisplayText() {
    if (this.status === "READY") return "READY";
    if (this.total > 0) {
      const shown = Math.max(1, Math.min(this.total, this.current || this.startStep || 1));
      return `${shown} / ${this.total}`;
    }
    return this.status;
  }
}

class QueuerLinkAdapter {
  normalizeStartPayload(detail = {}) {
    const isLinkedChannel =
      detail?.channel === "iseq_queuer_link" ||
      detail?.isCheckpointResume !== undefined ||
      detail?.startStep !== undefined;
    const rawTotal = Number(detail?.total);
    const total = Number.isFinite(rawTotal) && rawTotal > 0 ? Math.floor(rawTotal) : 1;

    const rawStep =
      detail?.startStep !== undefined && detail?.startStep !== null
        ? Number(detail.startStep)
        : detail?.current !== undefined && detail?.current !== null
          ? Number(detail.current)
          : 1;

    const startStep =
      isLinkedChannel && Number.isFinite(rawStep) && rawStep >= 1
        ? Math.min(total, Math.floor(rawStep))
        : 1;

    return {
      isLinkedChannel,
      isCheckpointResume: Boolean(detail?.isCheckpointResume) || startStep > 1,
      total,
      startStep,
      sessionRemainingTotal: Math.max(1, total - startStep + 1),
    };
  }
}

const queuerLinkAdapter = new QueuerLinkAdapter();

class RunLifecycleEngine {
  constructor() {
    this.phase = "IDLE";
    this.source = "NONE";
    this.activeNodeId = null;
    this.activeRunId = null;
    this.runSeq = 0;
    this.lastQueuerEndTime = 0;
    this.isCheckpointResume = false;
    this.startStep = 1;
    this.pendingQueueEnd = false;
  }

  isActive() {
    return (
      this.phase === "RUNNING" ||
      this.phase === "FINALIZING" ||
      this.phase === "STOPPING"
    );
  }

  isQueuerManaged() {
    return this.source === "QUEUER";
  }

  isInQueuerTrailGuard(now = Date.now()) {
    return this.lastQueuerEndTime > 0 && now - this.lastQueuerEndTime < QUEUER_TRAIL_GUARD_MS;
  }

  isMatchingRun(detail = {}) {
    if (!this.activeRunId || !detail?.runId) return true;
    return String(detail.runId) === String(this.activeRunId);
  }

  onQueueStart(detail = {}) {
    const linkInfo = queuerLinkAdapter.normalizeStartPayload(detail);
    this.runSeq += 1;
    this.source = "QUEUER";
    this.lastQueuerEndTime = 0;
    this.pendingQueueEnd = false;
    this.activeRunId =
      detail.runId != null ? String(detail.runId) : `iseq-run-${this.runSeq}`;
    this.activeNodeId = detail.nodeId != null ? String(detail.nodeId) : null;
    this.isCheckpointResume = linkInfo.isCheckpointResume;
    this.startStep = linkInfo.startStep;
    this.phase = "RUNNING";
    return {
      action: "START_ALL",
      total: linkInfo.total,
      startStep: linkInfo.startStep,
      isCheckpointResume: linkInfo.isCheckpointResume,
    };
  }

  onStandaloneStart(detail = {}) {
    if (this.isActive()) return { action: "NOOP" };
    if (this.isInQueuerTrailGuard()) return { action: "NOOP" };
    const rawTotal = Number(detail?.total);
    const total = Number.isFinite(rawTotal) && rawTotal > 0 ? Math.floor(rawTotal) : 1;
    const rawStep =
      detail?.startStep !== undefined && detail?.startStep !== null
        ? Number(detail.startStep)
        : detail?.current !== undefined && detail?.current !== null
          ? Number(detail.current)
          : 1;
    const startStep =
      Number.isFinite(rawStep) && rawStep >= 1
        ? Math.min(total, Math.floor(rawStep))
        : 1;

    this.runSeq += 1;
    this.source = "STANDALONE";
    this.pendingQueueEnd = false;
    this.activeRunId = `standalone-run-${this.runSeq}`;
    this.activeNodeId = detail.nodeId != null ? String(detail.nodeId) : null;
    this.isCheckpointResume = false;
    this.startStep = startStep;
    this.phase = "RUNNING";
    return {
      action: "START_ALL",
      total,
      startStep,
      isCheckpointResume: false,
    };
  }

  onQueueTick(detail = {}) {
    if (!this.isActive() || !this.isMatchingRun(detail)) {
      return { action: "NOOP" };
    }
    return {
      action: "SYNC_TOTAL",
      total: detail.total || progress.total || 1,
    };
  }

  onQueueStopping(detail = {}) {
    if (!this.isActive() || !this.isMatchingRun(detail)) {
      return { action: "NOOP" };
    }
    this.pendingQueueEnd = false;
    this.phase = "STOPPING";
    return { action: "KEEP_RUNNING_UNTIL_STOPPED" };
  }

  onQueueEnd(detail = {}) {
    if (!this.isMatchingRun(detail)) {
      return { action: "NOOP" };
    }
    const wasQueuer = this.isQueuerManaged();
    if (this.phase === "STOPPING") {
      this.pendingQueueEnd = false;
      if (wasQueuer) this.lastQueuerEndTime = Date.now();
      return this.settleAbort("INTERRUPT");
    }
    if (this.isActive()) {
      this.pendingQueueEnd = true;
      this.phase = "FINALIZING";
      if (wasQueuer) this.lastQueuerEndTime = Date.now();
      return { action: "WAIT_FOR_FINAL_STEP" };
    }
    return { action: "NOOP" };
  }

  onQueueInterrupt(detail = {}) {
    if (!this.isMatchingRun(detail)) {
      return { action: "NOOP" };
    }
    this.pendingQueueEnd = false;
    if (this.isQueuerManaged()) {
      this.lastQueuerEndTime = Date.now();
    }
    return this.settleAbort("INTERRUPT");
  }

  onExecutionSuccess() {
    if (!this.isActive()) return { action: "NOOP" };
    if (this.isQueuerManaged()) {
      if (this.phase === "FINALIZING" && this.pendingQueueEnd) {
        this.pendingQueueEnd = false;
        this.lastQueuerEndTime = Date.now();
        return {
          action: "FINALIZE_COMPLETED",
          total: progress.total,
        };
      }
      return { action: "STEP_DONE" };
    }
    return this.settleCompletion();
  }

  onExecutionError() {
    if (!this.isActive()) return { action: "NOOP" };
    this.pendingQueueEnd = false;
    if (this.isQueuerManaged()) {
      this.lastQueuerEndTime = Date.now();
    }
    return this.settleAbort("ERROR");
  }

  onExecutionInterrupted() {
    if (!this.isActive()) return { action: "NOOP" };
    this.pendingQueueEnd = false;
    if (this.isQueuerManaged()) {
      this.lastQueuerEndTime = Date.now();
    }
    return this.settleAbort("INTERRUPT");
  }

  onIdlePollDetected({ isExecuting, queueRemaining, current = 0, total = 0 }) {
    if (isExecuting && !this.isActive()) {
      return this.onStandaloneStart({ total: total || 1, current });
    }
    if (!this.isActive()) return { action: "NOOP" };
    if (!isExecuting && queueRemaining === 0) {
      if (this.phase === "STOPPING") {
        this.pendingQueueEnd = false;
        if (this.isQueuerManaged()) this.lastQueuerEndTime = Date.now();
        return this.settleAbort("INTERRUPT");
      }
      if (!this.isQueuerManaged()) {
        return this.settleCompletion();
      }
      if (this.phase === "FINALIZING" || (total > 0 && current >= total)) {
        this.pendingQueueEnd = false;
        this.lastQueuerEndTime = Date.now();
        return this.settleCompletion();
      }
    }
    return { action: "NOOP" };
  }

  settleCompletion() {
    if (this.phase === "COMPLETED" && !this.isActive()) {
      return { action: "NOOP" };
    }
    this.phase = "COMPLETED";
    this.source = "NONE";
    this.activeNodeId = null;
    this.activeRunId = null;
    this.pendingQueueEnd = false;
    return { action: "STOP_COMPLETED" };
  }

  settleAbort(statusLabel = "INTERRUPT") {
    const nextPhase = statusLabel === "ERROR" ? "ERROR" : "INTERRUPTED";
    if (this.phase === nextPhase && !this.isActive()) {
      return { action: "NOOP" };
    }
    this.phase = nextPhase;
    this.source = "NONE";
    this.activeNodeId = null;
    this.activeRunId = null;
    this.pendingQueueEnd = false;
    return { action: "STOP_ABORT", statusLabel };
  }

  resetIfIdle() {
    if (!this.isActive()) {
      this.phase = "IDLE";
      this.source = "NONE";
      this.activeNodeId = null;
      this.activeRunId = null;
      this.pendingQueueEnd = false;
    }
  }
}

// --- Node Control ---

const timer = {
  compute: new ComputeClock(),
  total: new TotalClock(),
  eta: new EtaClock(ETA_SMOOTHING_MODE),
};
const progress = new ProgressEngine();
const lifecycle = new RunLifecycleEngine();

let lastCompletionTime = 0;
let lastPollTime = 0;

function readConfiguredTotalFromTimerNodes() {
  const nodes = app?.graph?._nodes || [];
  for (const n of nodes) {
    if (!n) continue;
    const cls = String(n.comfyClass || n.type || "");
    if (!cls.includes("Timer")) continue;
    const w = Array.isArray(n.widgets)
      ? n.widgets.find((item) => item && item.name === "total_images")
      : null;
    const val = Number(w?.value);
    if (Number.isFinite(val) && val > 0) {
      return Math.floor(val);
    }
  }
  return 1;
}

function applyLifecycleEffect(effect) {
  if (!effect || effect.action === "NOOP") return;

  if (effect.action === "START_ALL") {
    lastPollTime = Date.now();
    timer.compute.start();
    timer.total.start();
    timer.eta.start();
    progress.start(effect.total, effect.startStep || 1);
    return;
  }

  if (effect.action === "SYNC_TOTAL") {
    lastPollTime = Date.now();
    progress.syncTotal(effect.total);
    return;
  }

  if (effect.action === "WAIT_FOR_FINAL_STEP") {
    lastPollTime = Date.now();
    progress.markFinalizing();
    return;
  }

  if (effect.action === "STEP_DONE") {
    lastPollTime = Date.now();
    progress.completeStep();
    if (lifecycle.isCheckpointResume) {
      const sessionRemaining = Math.max(0, progress.total - progress.completedSteps);
      const sessionSampleSpan = Math.max(
        1,
        progress.sessionCompletedSteps + sessionRemaining,
      );
      timer.eta.calculateOnce(
        Math.max(1, progress.sessionCompletedSteps),
        sessionSampleSpan,
        timer.total.getMs(),
      );
    } else {
      timer.eta.calculateOnce(
        progress.completedSteps,
        progress.total,
        timer.total.getMs(),
      );
    }
    return;
  }

  if (effect.action === "FINALIZE_COMPLETED") {
    lastCompletionTime = Date.now();
    progress.completeStep(effect.total);
    timer.compute.stop();
    timer.total.stop();
    timer.eta.stop();
    progress.markCompleted(effect.total || progress.total);
    lifecycle.phase = "COMPLETED";
    lifecycle.source = "NONE";
    lifecycle.activeNodeId = null;
    lifecycle.activeRunId = null;
    return;
  }

  if (effect.action === "STOP_COMPLETED") {
    lastCompletionTime = Date.now();
    timer.compute.stop();
    timer.total.stop();
    timer.eta.stop();
    progress.markCompleted(progress.total);
    return;
  }

  if (effect.action === "STOP_ABORT") {
    lastCompletionTime = Date.now();
    timer.compute.stop();
    timer.total.stop();
    timer.eta.stop();
    progress.markStopped(effect.statusLabel || "INTERRUPT");
  }
}

function getEventBus() {
  return app?.api || api || null;
}

if (typeof window !== "undefined" && !window._iseqTimerEventHooked) {
  window._iseqTimerEventHooked = true;
  const eventBus = getEventBus();

  if (eventBus?.addEventListener) {
    eventBus.addEventListener("iseq:queue-start", (e) => {
      applyLifecycleEffect(lifecycle.onQueueStart(e?.detail || {}));
    });

    eventBus.addEventListener("iseq:queue-tick", (e) => {
      applyLifecycleEffect(lifecycle.onQueueTick(e?.detail || {}));
    });

    eventBus.addEventListener("iseq:queue-stopping", (e) => {
      applyLifecycleEffect(lifecycle.onQueueStopping(e?.detail || {}));
    });

    eventBus.addEventListener("iseq:queue-end", (e) => {
      applyLifecycleEffect(lifecycle.onQueueEnd(e?.detail || {}));
    });

    const handleQueueInterrupt = (e) => {
      applyLifecycleEffect(lifecycle.onQueueInterrupt(e?.detail || {}));
    };

    eventBus.addEventListener("iseq:queue-interrupt", handleQueueInterrupt);
    eventBus.addEventListener("iseq:queue-abort", handleQueueInterrupt);
    eventBus.addEventListener("iseq:queue-stop", handleQueueInterrupt);

    eventBus.addEventListener("executing", (e) => {
      const nodeId = e?.detail?.node ?? e?.detail;
      if (nodeId != null && !lifecycle.isActive() && !lifecycle.isInQueuerTrailGuard()) {
        applyLifecycleEffect(
          lifecycle.onStandaloneStart({
            total: readConfiguredTotalFromTimerNodes(),
          }),
        );
      }
    });

    eventBus.addEventListener("execution_success", () => {
      applyLifecycleEffect(lifecycle.onExecutionSuccess());
    });

    eventBus.addEventListener("execution_error", () => {
      applyLifecycleEffect(lifecycle.onExecutionError());
    });

    eventBus.addEventListener("execution_interrupted", () => {
      applyLifecycleEffect(lifecycle.onExecutionInterrupted());
    });
  }

  if (window._iseqTimerPollInterval) {
    clearInterval(window._iseqTimerPollInterval);
  }

  window._iseqTimerPollInterval = setInterval(() => {
    const now = Date.now();
    if (!lifecycle.isActive()) {
      if (lifecycle.isInQueuerTrailGuard(now)) return;
      if (now - lastPollTime <= POLL_INTERVAL_MS * 2) return;
      lastPollTime = now;
      fetch("/prompt")
        .then((res) => res.json())
        .then((data) => {
          const isExecuting = data?.exec_info?.executing != null;
          const queueRemaining = data?.exec_info?.queue_remaining || 0;
          if (isExecuting) {
            applyLifecycleEffect(
              lifecycle.onIdlePollDetected({
                isExecuting,
                queueRemaining,
                current: progress.current,
                total: progress.total || readConfiguredTotalFromTimerNodes(),
              }),
            );
          }
        })
        .catch(() => {});
      return;
    }

    const anchor = Math.max(lastPollTime, lastCompletionTime);
    if (now - anchor <= POLL_IDLE_GRACE_MS) return;

    lastPollTime = now;
    fetch("/prompt")
      .then((res) => res.json())
      .then((data) => {
        const isExecuting = data?.exec_info?.executing != null;
        const queueRemaining = data?.exec_info?.queue_remaining || 0;
        applyLifecycleEffect(
          lifecycle.onIdlePollDetected({
            isExecuting,
            queueRemaining,
            current: progress.current,
            total: progress.total,
          }),
        );
      })
      .catch(() => {});
  }, POLL_INTERVAL_MS);
}

function formatMs(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "00:00:00";
  if (ms >= MAX_DISPLAY_MS) return "99:99:99";
  const totalSec = Math.floor(ms / 1000);
  const hh = String(Math.floor(totalSec / 3600)).padStart(2, "0");
  const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0");
  const ss = String(totalSec % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function resolveStatusColor(displayText, currentProgress) {
  if (displayText === "READY") return "#B0BEC5";
  if (currentProgress.status === "INTERRUPT") return "#FFCC00";
  if (currentProgress.status === "ERROR") return "#FF3333";
  if (currentProgress.isCompleted) return "#00FF88";
  return "#00BFFF";
}

export function registerTimerLogic(nodeType) {
  if (!nodeType || !nodeType.prototype) return;
  if (!nodeType.prototype._iseqTimerUiHooked) {
    nodeType.prototype._iseqTimerUiHooked = true;
    setupTimerUI(nodeType);
  }

  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnRemoved = nodeType.prototype.onRemoved;

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;

    if (node._iseqTimerLogicInitialized) return ret;
    node._iseqTimerLogicInitialized = true;
    node._iseqTimerDisposed = false;

    node._lastDigitClick = 0;
    node._flashTime = 0;

    node.onModeChanged = () => {};
    node.onColorChanged = () => {};

    const pushState = () => {
      if (node._iseqTimerDisposed) return;
      const mode = node.properties?.displayMode || "COMPUTE";
      let displayMs = 0;
      if (mode === "COMPUTE") displayMs = timer.compute.getMs();
      else if (mode === "TOTAL") displayMs = timer.total.getMs();
      else if (mode === "ETA") displayMs = timer.eta.getMs();

      const timeStr = formatMs(displayMs);
      const statusText = progress.getDisplayText();
      const statusColor = resolveStatusColor(statusText, progress);
      const isFlashing =
        !!node._flashTime && Date.now() - node._flashTime < FLASH_DURATION_MS;

      if (typeof node.updateUI === "function") {
        node.updateUI({
          timeStr,
          statusText,
          statusColor,
          isFlashing,
        });
      }
    };

    const isWorkflowRunning = (macroActive) =>
      Boolean(macroActive || timer.compute.isRunning || timer.total.isRunning);

    const resetBothWhenIdle = () => {
      timer.compute.reset(false);
      timer.total.reset();
      progress.resetAll();
      lifecycle.resetIfIdle();
    };

    node.onLedClick = (now = Date.now()) => {
      if (node._iseqTimerDisposed) return;
      const mode = node.properties?.displayMode || "COMPUTE";
      const prevClick = node._lastDigitClick || 0;
      const isDoubleClick = prevClick > 0 && now - prevClick < DOUBLE_CLICK_MS;
      const macroActive = lifecycle.isActive();
      const running = isWorkflowRunning(macroActive);

      if (mode === "COMPUTE") {
        if (isDoubleClick) {
          node._lastDigitClick = 0;
          if (running) {
            timer.compute.reset(Boolean(timer.compute.isRunning || macroActive));
          } else {
            resetBothWhenIdle();
          }
        } else {
          node._lastDigitClick = now;
          if (timer.compute.isRunning) {
            if (timer.compute.isPaused) timer.compute.resume();
            else timer.compute.pause();
          } else if (macroActive) {
            timer.compute.start();
          }
        }
      } else if (mode === "TOTAL") {
        if (isDoubleClick) {
          node._lastDigitClick = 0;
          if (running) {
            timer.total.reset();
          } else {
            resetBothWhenIdle();
          }
        } else {
          node._lastDigitClick = now;
          if (timer.total.isRunning || macroActive) {
            node._flashTime = now;
          }
        }
      } else if (mode === "ETA") {
        node._lastDigitClick = now;
        if (macroActive || timer.eta.isRunning) {
          node._flashTime = now;
        }
      }

      pushState();
    };

    if (node._iseqRefreshTimer) {
      clearInterval(node._iseqRefreshTimer);
    }

    node._iseqRefreshTimer = setInterval(() => {
      if (node._iseqTimerDisposed || !node.graph) return;
      pushState();
    }, UI_REFRESH_MS);

    pushState();
    return ret;
  };

  nodeType.prototype.onRemoved = function () {
    this._iseqTimerDisposed = true;
    if (this._iseqRefreshTimer) {
      clearInterval(this._iseqRefreshTimer);
      this._iseqRefreshTimer = null;
    }
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}

export const registerTimer = registerTimerLogic;