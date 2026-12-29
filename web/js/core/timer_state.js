// © 2026 Herman Kwan | Released under the MIT License
// web/js/core/timer_state.js
// Pure per-instance Timer state: one object per Timer node, never shared between nodes.
// @layer core
// @version v1.1.1.20261228.1 | @date 2026-12-28 | Linked-total candidates include total_counts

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

// The one agreed exception to never rewriting a parameter: a zero total
// with no total link at all jumps to 1 on a direct run, whether it is the
// default 0, a 0 set back by hand, or a 0 restored from an old workflow.
// Any link (member Queuer, Loader TOTAL, or third-party) blocks the jump,
// and a manual N > 0 is kept as set.
export function shouldAutoJumpTimerTotal({
  widgetTotal = 0,
  linked = false,
  member = false,
} = {}) {
  return member !== true && linked !== true && safeCount(widgetTotal, 0) === 0;
}

// Generic total resolution: a direct Loader TOTAL link supplies the batch
// count, and any other linked total (third-party node, reroute, math node)
// supplies the per-prompt denominator once its value is known. An unknown
// linked value idles at zero and runs provisionally as one prompt until
// the backend execution return corrects the denominator on the first frame.
export function resolveGenericTimerTotal({
  manualTotal = 0,
  linkedKind = "",
  loaderTotal = 0,
  loaderOutputMethod = "sequence",
  linkedTotal = 0,
} = {}) {
  const manual = safeCount(manualTotal, 0);
  if (linkedKind === "loader") {
    const total = safeCount(loaderTotal, 0);
    return {
      idleTotal: total,
      runTotal: Math.max(1, total),
      source: "loader",
      batchFull: String(loaderOutputMethod || "").toLowerCase() === "image",
    };
  }
  if (linkedKind === "third-party") {
    const total = safeCount(linkedTotal, 0);
    return {
      idleTotal: total,
      runTotal: Math.max(1, total),
      source: "third-party",
      batchFull: false,
    };
  }
  if (manual > 0) {
    return { idleTotal: manual, runTotal: manual, source: "manual", batchFull: false };
  }
  return { idleTotal: 0, runTotal: 1, source: "auto", batchFull: false };
}

// --- Idle Inference of a Linked Total ---

// Widget names that plausibly carry the same count the wired output emits.
// Deliberately excludes per-prompt knobs such as batch_size, seed, or index:
// a wrong idle guess is corrected by the backend return, but a knob that is
// not a total at all would mislead until then.
const LINKED_TOTAL_WIDGET_NAMES = [
  "total_counts",
  "total_images",
  "total_count",
  "image_count",
  "images_count",
  "num_images",
  "number_of_images",
  "file_count",
  "files_count",
  "total",
  "count",
  "length",
  "value",
];

function normalizeTotalName(name) {
  return String(name || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
}

// A numeric count or null when the value cannot be read as one. Booleans
// and empty strings are not counts; numeric strings and floats are floored.
function countOrNull(value) {
  if (typeof value === "boolean" || value == null) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

// Best idle guess at a third-party total before any execution: a known
// upstream output first, then a widget named like the wired output slot,
// then a total-like widget. Returns null when nothing can be inferred, so
// the caller idles at [0/0] and the first executed return sets [1/N].
export function inferLinkedTimerTotal({
  originSlotName = "",
  widgets = [],
  knownOutput = null,
} = {}) {
  const known = countOrNull(
    Array.isArray(knownOutput) ? knownOutput[0] : knownOutput,
  );
  if (known != null) return known;
  const numeric = (Array.isArray(widgets) ? widgets : [])
    .map((widget) => ({
      name: normalizeTotalName(widget?.name),
      value: countOrNull(widget?.value),
    }))
    .filter((widget) => widget.name && widget.value != null);
  const slotName = normalizeTotalName(originSlotName);
  if (slotName) {
    const exact = numeric.find((widget) => widget.name === slotName);
    if (exact) return exact.value;
  }
  for (const name of LINKED_TOTAL_WIDGET_NAMES) {
    const hit = numeric.find((widget) => widget.name === name);
    if (hit) return hit.value;
  }
  return null;
}

// One Timer node's clocks and progress; keyed by workflowUid plus nodeUid by the owner.
export class TimerInstanceState {
  constructor({ workflowUid = "", nodeUid = "", total = 0 } = {}) {
    this.workflowUid = String(workflowUid || "");
    this.nodeUid = String(nodeUid || "");
    this.reset(total);
  }

  reset(total = 0, { totalSource = "", batchFull = false } = {}) {
    this.totalSource = String(totalSource || "");
    this.batchFull = batchFull === true;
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
    this.etaSampledCompleted = 0;
    this._clearEtaSamples();
    this.activePromptIds = new Set();
    this.finishedPromptIds = new Set();
    return this;
  }

  _clearEtaSamples() {
    this.etaSampleCount = 0;
    this.etaSampleCostMs = 0;
    this.etaSampleWindow = false;
    this.etaDiscardNextSample = false;
    this.etaSampleBaseline = 0;
  }

  // Generic double-click while running clears all three clocks only; the
  // count, status, and claimed prompts keep running. The caller guards
  // membership, and a stopped Timer returns false for a whole-table reset.
  manualReset(now = Date.now()) {
    if (!this.isActive()) return false;
    this.computeBaseMs = 0;
    this.computePaused = false;
    this.computeStartedAt = this.activePromptIds.size > 0 ? now : 0;
    this.totalBaseMs = 0;
    this.totalStartedAt = now;
    this.etaBaseMs = null;
    this.etaSetAtTotalMs = 0;
    this.smoothedStepMs = 0;
    this.lastStepTotalMs = 0;
    this.etaSampledCompleted = 0;
    this._clearEtaSamples();
    // The in-flight item is a partial sample after reset, so ETA discards it.
    this.etaSampleWindow = true;
    this.etaDiscardNextSample = true;
    this.etaSampleBaseline = this.completedSteps;
    return true;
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
    // A batch has no per-item samples, so its ETA stays unknown while running.
    if (this.batchFull && this.status !== "COMPLETED") return null;
    if (this.total <= 0 || this.completedSteps < 1 || this.etaBaseMs == null) return null;
    if (this.completedSteps >= this.total) return 0;
    const elapsedSinceEstimate = Math.max(0, this.totalMs(now) - this.etaSetAtTotalMs);
    return Math.max(0, this.etaBaseMs - elapsedSinceEstimate);
  }

  startRun({ total, startStep = 1, runId = "", checkpointId = "", resumed = false, channel = "DEDICATED", now = Date.now(), batchFull = null, totalSource = null } = {}) {
    if (batchFull != null) this.batchFull = batchFull === true;
    if (totalSource != null) this.totalSource = String(totalSource || "");
    const safeTotal = Math.max(1, safeCount(total, this.total));
    const safeStart = Math.min(safeTotal, Math.max(1, safeCount(startStep, 1)));
    if (!resumed) {
      this.computeBaseMs = 0;
      this.totalBaseMs = 0;
      this.etaBaseMs = null;
      this.smoothedStepMs = 0;
      this.lastStepTotalMs = 0;
      this.etaSampledCompleted = 0;
      this._clearEtaSamples();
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
    // After a generic clock reset, ETA samples only items completed inside
    // the new clock window; the first completion is the discarded partial.
    if (this.etaSampleWindow) {
      if (this.completedSteps <= this.etaSampleBaseline) return;
      const totalMs = this.totalMs(now);
      const delta = this.completedSteps - this.etaSampleBaseline;
      this.etaSampleBaseline = this.completedSteps;
      if (this.etaDiscardNextSample) {
        this.etaDiscardNextSample = false;
        this.lastStepTotalMs = totalMs;
        this.etaBaseMs = this.total > 0 && this.completedSteps >= this.total ? 0 : null;
        this.etaSetAtTotalMs = totalMs;
        return;
      }
      const costMs = totalMs - this.lastStepTotalMs;
      this.lastStepTotalMs = totalMs;
      if (costMs <= 0 || this.total <= 0) return;
      this.etaSampleCount += delta;
      this.etaSampleCostMs += costMs;
      const average = this.etaSampleCostMs / this.etaSampleCount;
      // History average weighted 30 percent, latest frame cost 70 percent.
      this.smoothedStepMs = average * 0.3 + (costMs / delta) * 0.7;
      const remaining = Math.max(0, this.total - this.completedSteps);
      this.etaBaseMs = Math.min(MAX_DISPLAY_MS, Math.round(this.smoothedStepMs * remaining));
      this.etaSetAtTotalMs = totalMs;
      return;
    }
    const totalMs = this.totalMs(now);
    if (this.completedSteps < 1 || totalMs <= 0) return;
    // Sample only when the completed count actually advanced. Progress
    // syncs also arrive on prompt submit/start inside the next frame;
    // sampling there would read the submit gap as the last frame cost
    // and collapse the estimate until the next completion restores it.
    // A sync without a new completion only re-derives the base from the
    // existing smoothed cost (total may have changed), keeping the
    // original estimate anchor so the in-frame countdown is not lost.
    if (this.completedSteps === this.etaSampledCompleted && this.smoothedStepMs > 0) {
      const remaining = Math.max(0, this.total - this.completedSteps);
      this.etaBaseMs = Math.min(MAX_DISPLAY_MS, Math.round(this.smoothedStepMs * remaining));
      return;
    }
    const average = totalMs / this.completedSteps;
    // A completed count behind the sampled one (checkpoint reload) has
    // no trustworthy last-frame delta; fall back to the history average.
    const lastCost =
      this.completedSteps > this.etaSampledCompleted &&
      this.lastStepTotalMs > 0 &&
      totalMs > this.lastStepTotalMs
        ? (totalMs - this.lastStepTotalMs) /
          Math.max(1, this.completedSteps - this.etaSampledCompleted)
        : average;
    // History average weighted 30 percent, latest frame cost 70 percent.
    this.smoothedStepMs = average * 0.3 + lastCost * 0.7;
    this.lastStepTotalMs = totalMs;
    this.etaSampledCompleted = this.completedSteps;
    const remaining = Math.max(0, this.total - this.completedSteps);
    this.etaBaseMs = Math.min(MAX_DISPLAY_MS, Math.round(this.smoothedStepMs * remaining));
    this.etaSetAtTotalMs = totalMs;
  }

  // One claimed Queue All prompt joins the member round or opens it. This
  // runs on the claimed submit/start and on the host execution_start, so a
  // fresh round after a completed one shows [1/N] on the first frame even
  // when the QUEUE_START envelope was dropped; a continuing round only
  // syncs progress and never resets clocks or regresses the count.
  beginMemberPrompt({ total, index = 1, completed = null, runId = "", now = Date.now() } = {}) {
    const safeTotal = Math.max(1, safeCount(total, this.total || 1));
    const safeIndex = Math.min(safeTotal, Math.max(1, safeCount(index, 1)));
    const safeCompleted = Math.min(
      safeTotal,
      completed == null ? safeIndex - 1 : safeCount(completed, safeIndex - 1),
    );
    const run = String(runId || "");
    // A new run id at index 1 only opens a fresh round when the old round
    // had progress; a checkpoint resume at frame 1 keeps its clocks.
    const newRun = Boolean(
      run &&
        this.runId &&
        run !== this.runId &&
        safeIndex <= 1 &&
        (this.completedSteps > 0 || this.current > 1 || !this.isActive()),
    );
    const continuing =
      this.isActive() &&
      this.totalSource === "member" &&
      this.total === safeTotal &&
      !newRun;
    if (continuing) {
      this.syncProgress({
        total: safeTotal,
        current: Math.max(this.current, safeIndex),
        completed: Math.max(this.completedSteps, safeCompleted),
        now,
      });
      if (run) this.runId = run;
      return { newRound: false, resumed: false };
    }
    // A checkpoint resume keeps its clocks; a completed or generic round
    // that a member prompt replaces starts fresh.
    const resumed = this.status === "INTERRUPT" && safeIndex > 1;
    this.startRun({
      total: safeTotal,
      startStep: safeIndex,
      runId: run,
      resumed,
      channel: "DEDICATED",
      now,
      batchFull: false,
      totalSource: "member",
    });
    this.syncProgress({ total: safeTotal, current: safeIndex, completed: safeCompleted, now });
    if (!resumed) {
      // A fresh round owns fresh clocks even when the last round's TOTAL
      // clock was still marked running by a missed terminal envelope.
      this.computeStartedAt = 0;
      this.totalStartedAt = now;
    }
    return { newRound: true, resumed };
  }

  // One generic prompt joins the current round or opens a fresh round.
  beginGenericPrompt({ total, batchFull = false, totalSource = "", now = Date.now() } = {}) {
    const safeTotal = Math.max(1, safeCount(total, 1));
    // A corrected denominator (linked total learned or changed between
    // prompts) continues the same round; only a source or batch-mode
    // change, or running past the total, opens a fresh round.
    const continuing =
      this.status === "RUNNING" &&
      this.batchFull === (batchFull === true) &&
      this.totalSource === String(totalSource || "") &&
      this.completedSteps > 0 &&
      this.completedSteps < safeTotal;
    if (continuing) {
      this.total = safeTotal;
      this.current = this.completedSteps + 1;
      this.phase = "RUNNING";
      if (this.totalStartedAt <= 0) this.totalStartedAt = now;
      return { newRound: false };
    }
    this.startRun({
      total: safeTotal,
      startStep: 1,
      channel: "UNIVERSAL",
      now,
      batchFull: batchFull === true,
      totalSource: String(totalSource || ""),
    });
    // A fresh round owns fresh clocks even when the last round never froze.
    this.computeStartedAt = 0;
    this.totalStartedAt = now;
    return { newRound: true };
  }

  // A generic prompt outcome advances the round count, never the widget.
  finishGenericPrompt(promptId, outcome = "success", now = Date.now()) {
    this.promptFinished(promptId, now);
    if (outcome !== "success") {
      if (this.batchFull) this.completedSteps = this.total;
      this.markStopped(outcome === "error" ? "ERROR" : "INTERRUPT", now);
      return this.status;
    }
    this.completedSteps = this.batchFull
      ? this.total
      : Math.min(this.total, this.completedSteps + 1);
    if (this.completedSteps >= this.total) {
      this.markCompleted(this.total, now);
    } else {
      this.status = "RUNNING";
      this.phase = "RUNNING";
      this.current = this.completedSteps + 1;
      this._refreshEta(now);
    }
    return this.status;
  }

  // The backend return carries the actual wired total_counts value, which
  // is the only trustworthy denominator for a third-party link the
  // frontend could not read while idle. Applying it never touches the
  // widget or the clocks, except that a round which finished against the
  // provisional single-prompt total reopens when more items remain.
  // Loader batch and member totals are governed elsewhere and refuse here.
  applyExecutedLinkedTotal(total, now = Date.now()) {
    if (this.batchFull || this.totalSource !== "third-party") return false;
    if (this.status === "READY") return false;
    const next = safeCount(total, 0);
    if (next <= 0) return false;
    this.total = next;
    if (this.completedSteps > next) this.completedSteps = next;
    if (this.status === "COMPLETED") {
      if (this.completedSteps < next) {
        this.status = "RUNNING";
        this.phase = "RUNNING";
        this.current = this.completedSteps + 1;
        // TOTAL is wall clock for the continuing round; COMPUTE stays
        // frozen until the next claimed prompt actually executes.
        if (this.totalStartedAt <= 0) this.totalStartedAt = now;
      } else {
        this.current = next;
      }
    } else if (this.status === "INTERRUPT" || this.status === "ERROR") {
      this.current = Math.max(
        1,
        Math.min(next, this.current || this.completedSteps || 1),
      );
    } else {
      this.current = Math.max(
        1,
        Math.min(next, Math.max(this.current, this.completedSteps + 1)),
      );
    }
    if (this.completedSteps > 0) this._refreshEta(now);
    return true;
  }

  // Idle totals follow their source; terminal counts stay frozen until reset.
  setIdleTotal(total, { totalSource = null, batchFull = null } = {}) {
    if (this.status !== "READY" || this.current !== 0) return false;
    this.total = safeCount(total, 0);
    if (totalSource != null) this.totalSource = String(totalSource || "");
    if (batchFull != null) this.batchFull = batchFull === true;
    return true;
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
    this.totalSource = String(snap.total_source || snap.totalSource || "");
    this.batchFull = snap.batch_full === true || snap.batchFull === true;
    this.checkpointId = String(snap.checkpoint_id || snap.checkpointId || "");
    this.isCheckpointResume = Boolean(snap.isCheckpointResume || this.checkpointId);
    const status = String(snap.status || snap.progress?.status || "").toUpperCase();
    this.status = status || (this.totalBaseMs > 0 ? "INTERRUPT" : "READY");
    this.phase = this.status === "COMPLETED" ? "COMPLETED" : this.status === "READY" ? "IDLE" : "INTERRUPTED";
    this.etaBaseMs = null;
    this.lastStepTotalMs = 0;
    this.smoothedStepMs = 0;
    this.etaSampledCompleted = 0;
    this._clearEtaSamples();
    if (this.completedSteps > 0 && this.totalBaseMs > 0) this._refreshEta(now);
    return true;
  }

  // Adopt a member run that kept executing while its workflow was switched
  // away and its node was recreated. Clocks continue from the stashed
  // snapshot: TOTAL always advances, COMPUTE advances only while the
  // claimed prompt was still executing (until its terminal time, if any).
  adoptRunningSnapshot(snap, { now = Date.now(), terminalAt = 0 } = {}) {
    if (!snap || typeof snap !== "object") return false;
    const status = String(snap.status || "").toUpperCase();
    if (status !== "RUNNING") return false;
    if (!this.restoreSnapshot(snap, { now })) return false;
    const stashedAt = Math.max(0, Number(snap.updatedAt ?? snap.updated_at) || 0);
    const activeIds = Array.isArray(snap.active_prompt_ids)
      ? snap.active_prompt_ids.map(String).filter(Boolean)
      : Array.isArray(snap.activePromptIds)
        ? snap.activePromptIds.map(String).filter(Boolean)
        : [];
    this.activePromptIds = new Set(activeIds);
    this.runId = String(snap.run_id || snap.runId || this.runId || "");
    this.channel = "DEDICATED";
    this.status = "RUNNING";
    this.phase = "RUNNING";
    this.computePaused = false;
    const endedAt = Math.max(0, Number(terminalAt) || 0);
    if (stashedAt > 0) {
      // TOTAL is wall clock for the whole run, including the switched-away
      // gap and any wait for the next dispatch.
      this.totalBaseMs += Math.max(0, now - stashedAt);
      if (activeIds.length > 0) {
        const computeUntil = endedAt > stashedAt ? endedAt : now;
        this.computeBaseMs += Math.max(0, computeUntil - stashedAt);
      }
    }
    this.totalStartedAt = now;
    this.computeStartedAt = endedAt > 0 || activeIds.length === 0 ? 0 : now;
    if (this.completedSteps > 0) this._refreshEta(now);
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
      run_id: this.runId || "",
      active_prompt_ids: [...this.activePromptIds],
      total_source: this.totalSource || "",
      batch_full: this.batchFull === true,
      updatedAt: now,
      updated_at: now,
    };
  }

  displayText() {
    if (this.total <= 0) return "0 / 0";
    if (this.status === "READY" && this.current === 0) return `0 / ${this.total}`;
    // Batch frames have no per-item event, so running shows the full count.
    if (this.batchFull && ["RUNNING", "INTERRUPT", "ERROR"].includes(this.status)) {
      return `${this.total} / ${this.total}`;
    }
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

// --- Member Timer Run Sessions (workflow-switch survival) ---
// The live member snapshot is stashed here keyed by workflow plus node
// identity, so a Timer recreated by a workflow switch adopts its running
// clocks instead of restoring a frozen interrupted display.

const _timerRunSessions = new Map();

export function timerRunSessionKey(workflowUid, nodeUid) {
  const wf = String(workflowUid || "").trim();
  const uid = String(nodeUid || "").trim();
  return wf && uid ? `${wf}:${uid}` : "";
}

export function stashTimerRunSession(key, snapshot) {
  if (!key || !snapshot || typeof snapshot !== "object") return false;
  if (String(snapshot.status || "").toUpperCase() !== "RUNNING") return false;
  _timerRunSessions.set(String(key), { ...snapshot });
  return true;
}

export function peekTimerRunSession(key) {
  return _timerRunSessions.get(String(key || "")) || null;
}

export function clearTimerRunSession(key) {
  return _timerRunSessions.delete(String(key || ""));
}

// Exact identity first; a unique node-UID match covers identity adoption
// settling after the first restore attempt on switch return.
export function findTimerRunSession(workflowUid, nodeUid) {
  const exact = peekTimerRunSession(timerRunSessionKey(workflowUid, nodeUid));
  if (exact) return exact;
  const uid = String(nodeUid || "").trim();
  if (!uid) return null;
  const matches = [..._timerRunSessions.entries()].filter(([key]) => key.endsWith(`:${uid}`));
  return matches.length === 1 ? matches[0][1] : null;
}
