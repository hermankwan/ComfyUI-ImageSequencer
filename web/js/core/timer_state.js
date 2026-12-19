// web/js/core/timer_state.js
// Pure per-instance Timer state: one object per Timer node, never shared between nodes.
// @layer core
// @version v1.0.2.20261217.2 | @date 2026-12-17 | Stage 7.3 idle total zero until a sequence or run exists

const MAX_DISPLAY_MS = (99 * 3600 + 99 * 60 + 99) * 1000;

export function formatTimerMs(ms) {
  if (ms == null || !Number.isFinite(ms)) return "--:--:--";
  if (ms <= 0) return "00:00:00";
  if (ms >= MAX_DISPLAY_MS) return "99:99:99";
  const totalSec = Math.floor(ms / 1000);
  const hh = String(Math.floor(totalSec / 3600)).padStart(2, "0");
  const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0");
  const ss = String(totalSec % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function safeCount(value, fallback = 0) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

// One Timer node's clocks and progress; keyed by workflowUid plus nodeUid by the owner.
export class TimerInstanceState {
  constructor({ workflowUid = "", nodeUid = "", total = 0 } = {}) {
    this.workflowUid = String(workflowUid || "");
    this.nodeUid = String(nodeUid || "");
    this.reset(total);
  }

  reset(total = 0) {
    this.status = "READY";
    this.phase = "IDLE";
    this.channel = "UNIVERSAL";
    this.current = 0;
    this.completedSteps = 0;
    this.total = safeCount(total, 0);
    this.startStep = 1;
    this.runId = "";
    this.checkpointId = "";
    this.isCheckpointResume = false;
    this.computeBaseMs = 0;
    this.computeStartedAt = 0;
    this.computePaused = false;
    this.totalBaseMs = 0;
    this.totalStartedAt = 0;
    this.etaBaseMs = null;
    this.etaSetAtTotalMs = 0;
    this.smoothedStepMs = 0;
    this.lastStepTotalMs = 0;
    this.activePromptIds = new Set();
    this.finishedPromptIds = new Set();
    return this;
  }

  get key() {
    return `${this.workflowUid}:${this.nodeUid}`;
  }

  isActive() {
    return this.phase === "RUNNING" || this.phase === "FINALIZING" || this.phase === "STOPPING";
  }

  computeMs(now = Date.now()) {
    let ms = this.computeBaseMs;
    if (this.computeStartedAt > 0 && !this.computePaused) {
      ms += Math.max(0, now - this.computeStartedAt);
    }
    return ms;
  }

  totalMs(now = Date.now()) {
    let ms = this.totalBaseMs;
    if (this.totalStartedAt > 0) ms += Math.max(0, now - this.totalStartedAt);
    return ms;
  }

  // ETA counts down inside a frame and stays unknown before the first completion.
  etaMs(now = Date.now()) {
    if (this.total <= 0 || this.completedSteps < 1 || this.etaBaseMs == null) return null;
    if (this.completedSteps >= this.total) return 0;
    const elapsedSinceEstimate = Math.max(0, this.totalMs(now) - this.etaSetAtTotalMs);
    return Math.max(0, this.etaBaseMs - elapsedSinceEstimate);
  }

  startRun({ total, startStep = 1, runId = "", checkpointId = "", resumed = false, channel = "DEDICATED", now = Date.now() } = {}) {
    const safeTotal = Math.max(1, safeCount(total, this.total));
    const safeStart = Math.min(safeTotal, Math.max(1, safeCount(startStep, 1)));
    if (!resumed) {
      this.computeBaseMs = 0;
      this.totalBaseMs = 0;
      this.etaBaseMs = null;
      this.smoothedStepMs = 0;
      this.lastStepTotalMs = 0;
    }
    this.total = safeTotal;
    this.startStep = safeStart;
    this.current = safeStart;
    this.completedSteps = resumed
      ? Math.max(this.completedSteps, safeStart - 1)
      : safeStart - 1;
    this.runId = String(runId || "");
    this.checkpointId = String(checkpointId || this.checkpointId || "");
    this.isCheckpointResume = Boolean(resumed);
    this.channel = channel;
    this.phase = "RUNNING";
    this.status = "RUNNING";
    this.computePaused = false;
    this.computeStartedAt = 0;
    if (this.totalStartedAt <= 0) this.totalStartedAt = now;
    if (resumed && this.completedSteps > 0) this._refreshEta(now);
    return this;
  }

  // COMPUTE only accumulates while a claimed prompt is actually executing.
  promptStarted(promptId, now = Date.now()) {
    const id = String(promptId || "");
    if (!id || this.finishedPromptIds.has(id)) return false;
    this.activePromptIds.add(id);
    if (this.computeStartedAt <= 0 && !this.computePaused) this.computeStartedAt = now;
    if (this.totalStartedAt <= 0) this.totalStartedAt = now;
    if (!this.isActive()) {
      this.phase = "RUNNING";
      this.status = "RUNNING";
    }
    return true;
  }

  promptFinished(promptId, now = Date.now()) {
    const id = String(promptId || "");
    if (id) {
      this.activePromptIds.delete(id);
      this.finishedPromptIds.add(id);
    }
    if (this.activePromptIds.size === 0 && this.computeStartedAt > 0) {
      this.computeBaseMs += Math.max(0, now - this.computeStartedAt);
      this.computeStartedAt = 0;
    }
    return true;
  }

  syncProgress({ total, current, completed, now = Date.now() } = {}) {
    if (total != null && Number.isFinite(Number(total))) {
      this.total = safeCount(total, this.total);
    }
    if (Number.isFinite(Number(completed))) {
      this.completedSteps = Math.min(this.total, safeCount(completed, this.completedSteps));
    }
    if (Number(current) >= 1) {
      this.current = Math.min(this.total, safeCount(current, this.current));
    } else if (this.isActive()) {
      this.current = Math.min(this.total, Math.max(1, this.completedSteps + 1));
    }
    if (this.completedSteps > 0) this._refreshEta(now);
    return this;
  }

  _refreshEta(now = Date.now()) {
    const totalMs = this.totalMs(now);
    if (this.completedSteps < 1 || totalMs <= 0) return;
    const average = totalMs / this.completedSteps;
    const lastCost =
      this.lastStepTotalMs > 0 && totalMs > this.lastStepTotalMs
        ? totalMs - this.lastStepTotalMs
        : average;
    // History average weighted 30 percent, latest frame cost 70 percent.
    this.smoothedStepMs = average * 0.3 + lastCost * 0.7;
    this.lastStepTotalMs = totalMs;
    const remaining = Math.max(0, this.total - this.completedSteps);
    this.etaBaseMs = Math.min(MAX_DISPLAY_MS, Math.round(this.smoothedStepMs * remaining));
    this.etaSetAtTotalMs = totalMs;
  }

  markCompleted(total, now = Date.now()) {
    if (Number(total) > 0) this.total = Math.max(1, safeCount(total, this.total));
    this.completedSteps = this.total;
    this.current = this.total;
    this.status = "COMPLETED";
    this.phase = "COMPLETED";
    this._freezeClocks(now);
    this.etaBaseMs = 0;
    this.etaSetAtTotalMs = this.totalMs(now);
    return this;
  }

  markStopped(status = "INTERRUPT", now = Date.now()) {
    this.status = status;
    this.phase = status === "ERROR" ? "ERROR" : status === "COMPLETED" ? "COMPLETED" : "INTERRUPTED";
    if (this.total > 0) {
      this.current = Math.max(1, Math.min(this.total, this.current || this.completedSteps || 1));
    }
    this._freezeClocks(now);
    return this;
  }

  _freezeClocks(now = Date.now()) {
    this.computeBaseMs = this.computeMs(now);
    this.computeStartedAt = 0;
    this.computePaused = false;
    this.totalBaseMs = this.totalMs(now);
    this.totalStartedAt = 0;
    this.activePromptIds.clear();
  }

  pauseCompute(now = Date.now()) {
    if (this.computeStartedAt > 0 && !this.computePaused) {
      this.computeBaseMs += Math.max(0, now - this.computeStartedAt);
      this.computeStartedAt = 0;
      this.computePaused = true;
    }
  }

  resumeCompute(now = Date.now()) {
    if (this.computePaused) {
      this.computePaused = false;
      if (this.activePromptIds.size > 0) this.computeStartedAt = now;
    }
  }

  restoreSnapshot(snap, { now = Date.now() } = {}) {
    if (!snap || typeof snap !== "object") return false;
    const total = safeCount(
      snap.total_count ?? (typeof snap.total === "number" ? snap.total : snap.progress?.total),
      0,
    );
    const completed = safeCount(
      snap.completed_steps ?? snap.completedSteps ?? snap.progress?.completedSteps,
      0,
    );
    // A stored zero total stays zero; legacy snapshots without one keep progress.
    this.total = total > 0 ? total : completed > 0 ? Math.max(this.total, completed) : 0;
    this.current = Math.min(
      this.total,
      Math.max(0, safeCount(snap.current ?? snap.progress?.current, 0)),
    );
    this.completedSteps = Math.min(this.total, completed);
    this.computeBaseMs = Math.max(
      0,
      Number(snap.compute_ms ?? snap.computeMs ?? snap.compute?.accumulatedMs) || 0,
    );
    this.totalBaseMs = Math.max(
      0,
      Number(snap.total_ms ?? snap.totalMs ?? snap.totalClock?.accumulatedMs) || 0,
    );
    this.computeStartedAt = 0;
    this.totalStartedAt = 0;
    this.computePaused = false;
    this.checkpointId = String(snap.checkpoint_id || snap.checkpointId || "");
    this.isCheckpointResume = Boolean(snap.isCheckpointResume || this.checkpointId);
    const status = String(snap.status || snap.progress?.status || "").toUpperCase();
    this.status = status || (this.totalBaseMs > 0 ? "INTERRUPT" : "READY");
    this.phase = this.status === "COMPLETED" ? "COMPLETED" : this.status === "READY" ? "IDLE" : "INTERRUPTED";
    this.etaBaseMs = null;
    this.lastStepTotalMs = 0;
    if (this.completedSteps > 0 && this.totalBaseMs > 0) this._refreshEta(now);
    return true;
  }

  snapshot(now = Date.now()) {
    const computeMs = this.computeMs(now);
    const totalMs = this.totalMs(now);
    const etaMs = this.etaMs(now);
    return {
      node_uid: this.nodeUid,
      workflow_uid: this.workflowUid,
      checkpoint_id: this.checkpointId,
      checkpointId: this.checkpointId,
      status: this.status,
      phase: this.phase,
      current: this.current,
      completed_steps: this.completedSteps,
      completedSteps: this.completedSteps,
      total: this.total,
      total_count: this.total,
      compute_ms: computeMs,
      computeMs,
      total_ms: totalMs,
      totalMs,
      eta_ms: etaMs ?? 0,
      etaMs: etaMs ?? 0,
      compute: { accumulatedMs: computeMs, isPaused: this.computePaused },
      totalClock: { accumulatedMs: totalMs },
      eta: { accumulatedMs: etaMs ?? 0 },
      progress: {
        current: this.current,
        total: this.total,
        startStep: this.startStep,
        completedSteps: this.completedSteps,
        status: this.status,
        isCompleted: this.status === "COMPLETED",
      },
      isCheckpointResume: this.isCheckpointResume,
      updatedAt: now,
      updated_at: now,
    };
  }

  displayText() {
    if (this.total <= 0) return "0 / 0";
    if (this.status === "READY" && this.current === 0) return `0 / ${this.total}`;
    const shown =
      this.status === "COMPLETED"
        ? this.total
        : Math.max(1, Math.min(this.total, this.current || 1));
    return `${shown} / ${this.total}`;
  }

  displayMs(mode = "COMPUTE", now = Date.now()) {
    if (mode === "TOTAL") return this.totalMs(now);
    if (mode === "ETA") return this.etaMs(now);
    return this.computeMs(now);
  }
}
