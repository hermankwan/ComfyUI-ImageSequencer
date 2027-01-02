// © 2027 Herman Kwan | Released under the MIT License
// web/js/nodes/queuer_logic.js
// Engine and controller layer for ImageSeqQueuer: member dispatch and prompt-claimed driving.
// @layer engine+controller
// @version v1.1.4.20270102.1 | @date 2027-01-02 | Lost-prompt warning covers backend disconnect

import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";
import { comfyGetJson, listImages, listPrompts } from "../core/api.js";
import {
  HUB_EVENTS,
  HUB_RESTORE_MODES,
  HUB_SECTIONS,
  MODE,
  buildNodeStateKey,
  captureSavedWorkflowViewState,
  clearLoaderUploadScopeEndpoint,
  clearReloadTransientState,
  clearSavedWorkflowViewState,
  clearSnapshotSectionsState,
  clearViewerCacheEndpoint,
  deleteWorkflowSnapshotFile,
  dispatchToMembers,
  ensureDestructiveIdentitySettled,
  validateDestructiveGate,
  generateCompactUid,
  lookupPromptEntry,
  promptClaims,
  registerPromptClaim,
  unwrapEnvelope,
  ensureQueuerId,
  fetchFullSnapshotDocument,
  findActiveQueuerNode,
  getWorkflowRestoreMode,
  loadCheckpointSnapshot,
  notifyUploadCleanupFailure,
  markExplicitCheckpointResume,
  readReloadTransientState,
  readSnapshotSectionState,
  resolveWorkflowIdentity,
  restoreSavedWorkflowViewState,
  applyCheckpointMemberParams,
  attachMemberParamWatchers,
  saveCheckpointSnapshot,
  syncMemberParams,
  scheduleGraphIdentityReconcile,
  waitForSnapshotIdentity,
  writeReloadTransientState,
  writeSnapshotSectionState,
} from "../core/hub.js";
import { readNodeUid, readWorkflowUid } from "../core/identity.js";
import { migrateLegacyInterface } from "../core/interface_migration.js";
import {
  CHECKPOINT_SEQUENCE_NOT_FOUND,
  CheckpointConfirmMemory,
  CheckpointResumeArm,
  calibrateRescan,
  canSaveCheckpoint,
  checkpointDisplayNotice,
  checkpointLoaderEntry,
  decideResetSnapshotAction,
  gradedMatch,
  directoryInUploadScope,
  loaderEntryHasImagePayload,
  loaderPresence,
  loaderSectionHasSequence,
  normalizeLoaderSection,
  planCheckpointLoaderRestore,
  planResetUploadCleanup,
  queuerProgressIsNonEmpty,
  queuerRestorePlan,
  queuerRestoreWouldRegress,
  resumeStartIndex,
} from "../core/snapshot.js";
import {
  applyQueuerSlotLabels,
  classifyQueuerSlotSource,
  computeMembers,
  describeMembers,
  queuerSlotInputName,
  upstreamThroughReroutes,
} from "../core/membership.js";
import {
  extractPromptId,
  planRunSessionAdoption,
  promptContainsNode,
  promptIdFromEvent,
  promptNodeInput,
  promptWorkflowUid,
  queuerRunSessionKey,
  queuerRunSessions,
} from "../core/envelope.js";
import { setupQueuerUI } from "./queuer_ui.js";
import {
  formatQueuerSlotSummary,
  formatQueuerTotalText,
  preserveUnresolvedSlotCounts,
} from "./queuer_total.js";

const STEP_DELAY_MS = 150;
const SAVE_FLASH_MS = 800;
const MAX_VIEWER_CKPT_IMAGES = 300;

const MSG_SEQ_MISMATCH =
  "Sequence mismatch detected. Click Rescan after reloading the matched one, or Reset to clear.";
const MSG_SINGLE_QUEUER_LIMIT =
  "Only one ImageSeq Queuer is allowed per workflow.";

function markGraphSwitching(graph, durationMs = 2500) {
  const g = graph || null;
  if (!g) return;
  g._iseqSwitchingWorkflow = true;
  if (g._iseqSwitchTimer) clearTimeout(g._iseqSwitchTimer);
  const startedAt = Date.now();
  const releaseWhenSettled = () => {
    // The guard follows restore settlement, not a fixed switch duration.
    const pending = (Array.isArray(g._nodes) ? g._nodes : []).some(
      (n) => n && !n._iseqDisposed && n._iseqRestoreSettled === false,
    );
    if (pending && Date.now() - startedAt < 60000) {
      g._iseqSwitchTimer = setTimeout(releaseWhenSettled, 500);
      return;
    }
    g._iseqSwitchingWorkflow = false;
    g._iseqSwitchTimer = null;
  };
  g._iseqSwitchTimer = setTimeout(releaseWhenSettled, durationMs);
}

function hookGraphClearForSwitchGuard(graph) {
  const g = graph || null;
  if (!g || typeof g.clear !== "function" || g._iseqClearHooked) return;
  g._iseqClearHooked = true;
  const origClear = g.clear;
  g.clear = function () {
    markGraphSwitching(this, 2500);
    return origClear.apply(this, arguments);
  };
}

function isQueuerNode(node) {
  if (!node) return false;
  const cls = String(node.type || node.comfyClass || "");
  return cls === "ImageSeqQueuer" || cls.includes("ImageSeqQueuer");
}

function findOtherQueuerInGraph(node, graph = null) {
  const g = graph || node?.graph || null;
  const nodes = Array.isArray(g?._nodes) ? g._nodes : [];
  return (
    nodes.find(
      (n) => n && n !== node && !n._iseqDisposed && !n._iseqRejectedDuplicate && isQueuerNode(n),
    ) || null
  );
}

function notifySingleQueuerBlocked() {
  if (app?.extensionManager?.toast?.add) {
    app.extensionManager.toast.add({
      severity: "warn",
      summary: "ImageSeq Queuer",
      detail: MSG_SINGLE_QUEUER_LIMIT,
      life: 3200,
    });
  } else if (typeof window !== "undefined") {
    console.warn(`[ImageSeqQueuer] ${MSG_SINGLE_QUEUER_LIMIT}`);
  }
}

function toBasenameKey(candidate) {
  if (!candidate) return "";
  const trimmed = String(candidate).trim();
  if (!trimmed) return "";
  if (trimmed === "__image_input__") return "__image_input__";
  const clean = trimmed.split("?")[0].replace(/\\/g, "/");
  const parts = clean.split("/").filter(Boolean);
  return (parts[parts.length - 1] || clean).toLowerCase();
}

function extractComparableFileKey(item) {
  if (!item) return "";
  if (typeof item === "string") return toBasenameKey(item);
  if (typeof item === "object") {
    return toBasenameKey(
      item.filename || item.name || item.path || item.fullPath || item.file || "",
    );
  }
  return "";
}

function buildSortedBasenameSignature(rawSigOrFiles) {
  const list = Array.isArray(rawSigOrFiles)
    ? rawSigOrFiles
    : String(rawSigOrFiles || "")
        .split("|")
        .filter(Boolean);
  return list
    .map((entry) => extractComparableFileKey(entry))
    .filter(Boolean)
    .sort()
    .join("|");
}

function isExternalBatchOnly(files = [], hasExternalBatchInput = false) {
  if (hasExternalBatchInput) return true;
  if (!Array.isArray(files) || files.length === 0) return false;
  return files.every((f) => extractComparableFileKey(f) === "__image_input__");
}

function getEventBus() {
  return app?.api || api || null;
}

function isNodeBusy(node) {
  return Boolean(
    node._iseqDisposed ||
      node._iseqRejectedDuplicate ||
      node._iseqPromptInFlight ||
      node._iseqMode === MODE.AUTO_RUNNING ||
      node._iseqMode === MODE.STOPPING,
  );
}

export class QueueSequenceLogic {
  clampIndex(index, total, { allowZero = false } = {}) {
    const safeTotal = Math.max(0, Math.floor(Number(total) || 0));
    if (safeTotal <= 0) return 0;
    const raw = Number.isFinite(Number(index)) ? Math.floor(Number(index)) : 0;
    if (allowZero && raw <= 0) return 0;
    if (raw <= 0) return 1;
    return Math.max(1, Math.min(raw, safeTotal));
  }

  toZeroBasedIndex(index, total) {
    const safeTotal = Math.max(0, Math.floor(Number(total) || 0));
    if (safeTotal <= 0) return 0;
    const raw = Number.isFinite(Number(index)) ? Math.floor(Number(index)) : 0;
    if (raw <= 0) return 0;
    return Math.max(0, Math.min(raw - 1, safeTotal - 1));
  }

  toOneBasedIndex(zeroBasedIndex, total) {
    const safeTotal = Math.max(0, Math.floor(Number(total) || 0));
    if (safeTotal <= 0) return 0;
    const rawZero = Number.isFinite(Number(zeroBasedIndex)) ? Math.floor(Number(zeroBasedIndex)) : 0;
    const clampedZero = Math.max(0, Math.min(rawZero, safeTotal - 1));
    return clampedZero + 1;
  }

  buildSequenceSignature(files = []) {
    if (!Array.isArray(files) || files.length === 0) return "";
    return files
      .map((item) => extractComparableFileKey(item))
      .filter(Boolean)
      .join("|");
  }

  buildMultiSlotSignature(slotCounts = [], slotFiles = []) {
    return [0, 1, 2, 3, 4]
      .map((i) => {
        const cnt = Math.max(0, Number(slotCounts[i]) || 0);
        const sig = this.buildSequenceSignature(slotFiles[i] || []);
        return `S${i + 1}:${cnt}:${sig}`;
      })
      .join("||");
  }

  longestSlot(slotCounts = []) {
    return Math.max(
      0,
      ...(Array.isArray(slotCounts) ? slotCounts.map((n) => Math.max(0, Number(n) || 0)) : [0]),
    );
  }

  computeEffectiveMaxTotal(slotCounts = [], maxTotalLimit = 0) {
    const maxSlotLen = this.longestSlot(slotCounts);
    const limit = Math.max(0, Math.floor(Number(maxTotalLimit) || 0));
    if (maxSlotLen <= 0) return limit;
    return limit > 0 ? Math.min(maxSlotLen, limit) : maxSlotLen;
  }

  mapStepIndexForSlot(stepIndex, slotLen) {
    const len = Math.max(0, Math.floor(Number(slotLen) || 0));
    if (len <= 0) return 0;
    return ((Math.max(1, Math.floor(Number(stepIndex) || 1)) - 1) % len) + 1;
  }

  slotIndicesForStep(stepIndex, slotCounts = []) {
    return [0, 1, 2, 3, 4].map((i) => this.mapStepIndexForSlot(stepIndex, slotCounts?.[i] || 0));
  }

  planAfterStepCompleted({ activeIndex, total }) {
    const safeTotal = Math.max(0, Math.floor(Number(total) || 0));
    const safeIdx = this.clampIndex(activeIndex, safeTotal, { allowZero: false });
    if (safeTotal <= 0) {
      return { action: "done", completedCount: 0, nextIndex: 0 };
    }
    const completedCount = Math.min(safeTotal, safeIdx);
    if (completedCount >= safeTotal) {
      return { action: "done", completedCount: safeTotal, nextIndex: safeIdx };
    }
    return {
      action: "advance",
      completedCount,
      nextIndex: Math.min(safeTotal, safeIdx + 1),
    };
  }

  validateCheckpointAgainstSequence(
    ckpt,
    {
      files = [],
      total = 0,
      slotCounts = [0, 0, 0, 0, 0],
      slotFiles = [[], [], [], [], []],
      maxTotal = 0,
      loaderState = null,
      loaderSections = null,
      hasExternalBatchInput = false,
      allowAfterClearReload = false,
      confirmed = false,
    } = {},
  ) {
    if (!ckpt || typeof ckpt !== "object") {
      return { valid: false, level: "missing", needsConfirm: false, reason: MSG_SEQ_MISMATCH };
    }
    // A checkpoint saved with prompts never resumes after a permanent
    // prompt Clear, even when images alone still match the total; the
    // graded plan names it before the total check can misreport it as an
    // image count change. Pending prompts pass: the flag restores them.
    if (Array.isArray(loaderSections) && loaderSections.length > 0) {
      const promptPlan = planCheckpointLoaderRestore(
        ckpt,
        loaderSections.map((section) => ({
          nodeUid: String(section?.node_uid || section?.nodeUid || ""),
          active: section?.pending ? null : section,
          pending: section?.pending ? section : null,
          prompt: section,
        })),
      );
      const promptBlocked = promptPlan.decisions.find(
        (decision) => decision.level === "prompt_cleared",
      );
      if (promptBlocked) {
        return {
          valid: false, level: "prompt_cleared",
          needsConfirm: false, reason: promptBlocked.reason,
        };
      }
    }
    const ckptTotal = Math.max(0, Math.floor(Number(ckpt.total) || 0));
    const effectiveTotal =
      total > 0
        ? Math.max(0, Math.floor(Number(total) || 0))
        : this.computeEffectiveMaxTotal(slotCounts, maxTotal);
    if (ckptTotal <= 0 || effectiveTotal <= 0) {
      return { valid: false, level: "missing", needsConfirm: false, reason: MSG_SEQ_MISMATCH };
    }
    if (ckptTotal !== effectiveTotal) {
      return {
        valid: false,
        level: "count_mismatch",
        needsConfirm: false,
        reason: `Image count changed (${ckptTotal} -> ${effectiveTotal}); checkpoint cannot resume. Reset or reload the matching sequence.`,
      };
    }
    const resumeIdx = Math.floor(Number(ckpt.index) || 0);
    if (resumeIdx < 0 || resumeIdx > effectiveTotal) {
      return { valid: false, level: "missing", needsConfirm: false, reason: MSG_SEQ_MISMATCH };
    }
    if (isExternalBatchOnly(files, hasExternalBatchInput)) {
      return { valid: true, level: "exact", needsConfirm: false, reason: "" };
    }
    // Graded match per member Loader, keyed by node UID on both sides.
    const memberUids = (ckpt.members?.loaders || [])
      .map((member) => String(member?.node_uid || member?.nodeUid || member || ""))
      .filter(Boolean);
    let expectedLoaders = memberUids
      .map((uid) => checkpointLoaderEntry(ckpt, uid))
      .filter(Boolean);
    if (expectedLoaders.length === 0 && (ckpt.loader?.directory || ckpt.loader?.files)) {
      expectedLoaders = [ckpt.loader];
    }
    const currentSections = Array.isArray(loaderSections) && loaderSections.length > 0
      ? loaderSections
      : [{ directory: loaderState?.directory || "", files }];
    const currentByUid = new Map(
      currentSections
        .filter((section) => section?.node_uid || section?.nodeUid)
        .map((section) => [String(section.node_uid || section.nodeUid), section]),
    );
    let worst = { level: "exact", ok: true, needsConfirm: false, reason: "" };
    for (let i = 0; i < expectedLoaders.length; i += 1) {
      // A prompt-only frozen entry has no image sequence to grade; its
      // total is the prompt count, already checked above and by the
      // prompt plan. Grading it as images read pending/reloaded prompts
      // as a missing sequence and kept the checkpoint red after Reload.
      if (!loaderEntryHasImagePayload(expectedLoaders[i])) continue;
      const expectedUid = String(expectedLoaders[i]?.node_uid || expectedLoaders[i]?.nodeUid || "");
      // A section without a UID is the legacy single-Loader fallback only.
      const current = currentByUid.get(expectedUid) ||
        (currentByUid.size === 0 ? currentSections[i] || currentSections[0] : null);
      if (!current) {
        return {
          valid: false,
          level: "missing",
          needsConfirm: false,
          reason: CHECKPOINT_SEQUENCE_NOT_FOUND,
        };
      }
      const match = gradedMatch(expectedLoaders[i], current);
      if (!match.ok) {
        return {
          valid: false,
          ...match,
          reason: match.level === "missing" ? CHECKPOINT_SEQUENCE_NOT_FOUND : match.reason,
        };
      }
      if (match.needsConfirm) worst = match;
    }
    if (worst.needsConfirm && !confirmed) {
      return { valid: false, ...worst };
    }
    return { valid: true, level: worst.level, needsConfirm: false, reason: "" };
  }

  computeDisplayStep({
    index,
    completedCount,
    total,
    isFinished,
    mode = MODE.IDLE,
    hold = false,
    manualStepped = false,
    checkpointLoaded = false,
    promptInFlight = false,
  }) {
    const safeTotal = Math.max(0, Math.floor(Number(total) || 0));
    if (safeTotal <= 0) return 0;
    const safeIdx = this.clampIndex(index, safeTotal, { allowZero: true });
    const safeCompleted = Math.max(
      0,
      Math.min(safeTotal, Math.floor(Number(completedCount) || 0)),
    );
    if (isFinished && safeCompleted >= safeTotal) return safeTotal;
    // Cursor and completed are separate facts; idle progress is completed only.
    const cursorVisible =
      mode === MODE.AUTO_RUNNING ||
      mode === MODE.STOPPING ||
      promptInFlight ||
      hold ||
      manualStepped ||
      checkpointLoaded;
    return cursorVisible ? Math.max(safeCompleted, safeIdx) : safeCompleted;
  }

  computeProgressStep({
    mode,
    index,
    completedCount,
    total,
    isFinished,
    hold = false,
    manualStepped = false,
    checkpointLoaded = false,
    promptInFlight = false,
  }) {
    return this.computeDisplayStep({
      index,
      completedCount,
      total,
      isFinished,
      mode,
      hold,
      manualStepped,
      checkpointLoaded,
      promptInFlight,
    });
  }

  buildViewModel({
    mode,
    index,
    completedCount,
    total,
    slotCounts = [0, 0, 0, 0, 0],
    slotKinds = [],
    promptCount = 0,
    slotWarning = "",
    maxTotalLimit = 0,
    maxTotalConnected = false,
    filename,
    checkpoint,
    checkpointLoaded,
    isFinished,
    mismatchMessage,
    checkpointHint = "",
    saveJustSaved,
    snapshotMarkerStep,
    hold = false,
    holdIndex = 0,
    promptInFlight = false,
    interrupted = false,
    manualStepped = false,
    blockedDuplicate = false,
    truncated = false,
    restoring = false,
    resetting = false,
  }) {
    if (blockedDuplicate) {
      return {
        mode: MODE.IDLE,
        hold: false,
        holdIndex: 0,
        progressPct: 0,
        markerStep: 0,
        markerPct: null,
        showMarker: false,
        progressLabel: "[ 0 / 0 ]",
        hasCheckpoint: false,
        ckptAction: "save",
        ckptIcon: "💾",
        ckptTitle: MSG_SINGLE_QUEUER_LIMIT,
        ckptDisabled: true,
        saveJustSaved: false,
        checkpointMismatch: true,
        mismatchMessage: MSG_SINGLE_QUEUER_LIMIT,
        checkpointHint: "",
        queueBtnLabel: "Queue all",
        queueBtnDisabled: true,
        prevDisabled: true,
        nextDisabled: true,
        holdLabel: "Hold",
        holdActive: false,
        holdDisabled: true,
        totalCapped: false,
        rescanDisabled: true,
        resetDisabled: true,
        resetLabel: "Reset",
        resetting: false,
        slotWarning: "",
        summaryText: `• ${formatQueuerSlotSummary()}\n• Index: 0 | ${formatQueuerTotalText()}`,
      };
    }

    const activeMode = mode || MODE.IDLE;
    const safeTotal = Math.max(0, Math.floor(Number(total) || 0));
    const safeIdx = this.clampIndex(index, safeTotal, { allowZero: true });
    const safeCompleted = Math.max(
      0,
      Math.min(safeTotal, Math.floor(Number(completedCount) || 0)),
    );
    const isHeld = Boolean(hold) && safeTotal > 0;
    const heldIndex = isHeld
      ? this.clampIndex(holdIndex || safeIdx || safeCompleted || 1, safeTotal, { allowZero: false })
      : 0;
    const isSequenceDone =
      safeTotal > 0 && (Boolean(isFinished) || safeCompleted >= safeTotal);

    const displayArgs = {
      mode: activeMode,
      index: isHeld ? heldIndex : safeIdx,
      completedCount: safeCompleted,
      total: safeTotal,
      isFinished: isSequenceDone,
      hold: isHeld,
      manualStepped: Boolean(manualStepped),
      checkpointLoaded: Boolean(checkpointLoaded),
      promptInFlight: Boolean(promptInFlight),
    };
    // A pending-clear hint keeps the checkpoint progress on screen; the live
    // total already dropped with the cleared slot and must not read [0/N].
    const hintTotal = checkpointHint && !mismatchMessage && checkpoint
      ? Math.max(0, Math.floor(Number(checkpoint.total) || 0)) : 0;
    const displayTotal = hintTotal > 0 ? hintTotal : safeTotal;
    const currentStep = mismatchMessage
      ? 0
      : hintTotal > 0
        ? Math.max(0, Math.min(hintTotal, Math.floor(Number(
            checkpoint.completed_count ?? checkpoint.completedCount ?? checkpoint.index) || 0)))
        : this.computeDisplayStep(displayArgs);

    const progressPct = displayTotal > 0 ? (currentStep / displayTotal) * 100 : 0;

    const hasSavedCheckpoint = Boolean(checkpoint && typeof checkpoint === "object");
    const resolvedMarkerStep =
      displayTotal > 0 && !mismatchMessage && hasSavedCheckpoint && Number(snapshotMarkerStep) > 0
        ? Math.max(1, Math.min(displayTotal, Math.floor(Number(snapshotMarkerStep))))
        : 0;
    const markerPct =
      displayTotal > 0 && resolvedMarkerStep > 0
        ? (resolvedMarkerStep / displayTotal) * 100
        : null;

    const longestForLabel = this.longestSlot(slotCounts);
    const capForLabel = Math.max(0, Math.floor(Number(maxTotalLimit) || 0));
    const labelParts = resetting
      ? ["Resetting..."]
      : restoring
      ? ["Restoring..."]
      : [
      hintTotal <= 0 && (truncated === true ||
      (capForLabel > 0 && longestForLabel > capForLabel && safeTotal === capForLabel))
        ? `[ ${currentStep} / ${displayTotal} max ]`
        : `[ ${currentStep} / ${displayTotal} ]`,
        ];
    if (saveJustSaved && !restoring && !resetting) {
      labelParts.push("Saved");
    }
    if (filename && !mismatchMessage && !checkpointHint && safeTotal > 0 && currentStep > 0 && !restoring && !resetting) {
      labelParts.push(filename);
    }

    const isRunning = activeMode === MODE.AUTO_RUNNING;
    const isStopping = activeMode === MODE.STOPPING;
    const isBusy = isRunning || isStopping || isHeld || Boolean(promptInFlight);

    const canHold = !isRunning && !isStopping && !promptInFlight && safeTotal > 0;
    const holdLabel = isHeld ? `Hold @${heldIndex} | Release` : "Hold";
    const holdDisabled = isHeld ? Boolean(promptInFlight) : !canHold;

    const counts = [0, 1, 2, 3, 4].map((i) =>
      Math.max(0, Math.floor(Number(slotCounts?.[i]) || 0)));
    const longest = this.longestSlot(counts);
    const cap = Math.max(0, Math.floor(Number(maxTotalLimit) || 0));
    const totalCapped =
      truncated === true || (cap > 0 && longest > cap && safeTotal === cap);
    const summaryText = [
      `• ${formatQueuerSlotSummary({
        slotCounts: counts,
        slotKinds,
        promptCount,
      })}`,
      `• Index: ${safeIdx}${isHeld ? ` (held)` : ""} | ${formatQueuerTotalText({ total: safeTotal, connected: Boolean(maxTotalConnected) })}`,
    ].join("\n");

    const saveGate = canSaveCheckpoint({
      mode: activeMode,
      interrupted,
      finished: isSequenceDone,
      manualStepped,
      hasCheckpoint: hasSavedCheckpoint,
      promptInFlight,
      hold: isHeld,
      total: safeTotal,
      completed: safeCompleted,
    });
    const ckptTitle = isStopping
      ? "Waiting for current image processing to finish before saving checkpoint..."
      : hasSavedCheckpoint
        ? "Click 🚩 to load/resume saved checkpoint (repeatable; Reset to clear)"
        : saveGate.ok
          ? "Save checkpoint"
          : saveGate.reason;

    return {
      mode: activeMode,
      hold: isHeld,
      holdIndex: heldIndex,
      totalCapped,
      progressPct,
      markerStep: resolvedMarkerStep,
      markerPct,
      showMarker: markerPct !== null,
      progressLabel: labelParts.join("  "),
      hasCheckpoint: hasSavedCheckpoint,
      ckptAction: hasSavedCheckpoint ? "restore" : "save",
      ckptIcon: hasSavedCheckpoint ? "🚩" : "💾",
      ckptTitle,
      ckptDisabled: resetting || restoring
        ? true
        : hasSavedCheckpoint
          ? isRunning || isStopping || isHeld || Boolean(promptInFlight)
          : !saveGate.ok,
      saveJustSaved: Boolean(saveJustSaved),
      checkpointMismatch: Boolean(mismatchMessage),
      mismatchMessage: mismatchMessage || "",
      checkpointHint: mismatchMessage ? "" : checkpointHint || "",
      queueBtnLabel: isRunning ? "Stop" : isStopping ? "Stopping..." : "Queue all",
      // An unsupported wired slot warns and blocks Queue all while idle;
      // Stop stays available during a run.
      queueBtnDisabled: resetting || restoring || isStopping || isHeld ||
        (!isRunning && (safeTotal <= 0 || Boolean(slotWarning))),
      prevDisabled:
        resetting || restoring || isRunning || isStopping || Boolean(promptInFlight) || safeTotal <= 0 || safeIdx <= 1,
      nextDisabled:
        resetting || restoring ||
        isRunning ||
        isStopping ||
        Boolean(promptInFlight) ||
        safeTotal <= 0 ||
        safeIdx <= 0 ||
        safeIdx >= safeTotal,
      holdLabel,
      holdActive: isHeld,
      holdDisabled: resetting || restoring || holdDisabled,
      rescanDisabled: resetting || restoring || isBusy,
      resetDisabled: resetting || restoring || isStopping || Boolean(promptInFlight),
      resetLabel: resetting ? "Resetting..." : "Reset",
      resetting: Boolean(resetting),
      restoring: Boolean(restoring),
      slotWarning: String(slotWarning || ""),
      summaryText,
    };
  }
}

const queueLogic = new QueueSequenceLogic();

// Resolve one mixed slot's wired source through reroutes/passthrough and
// classify its payload kind from the connected output.
function getSlotSource(queuerNode, slotIndex) {
  const inputName = queuerSlotInputName(slotIndex + 1);
  const input = (queuerNode?.inputs || []).find((inp) => inp?.name === inputName);
  const connected = Boolean(
    input && (input.link != null ||
      (Array.isArray(input.links) && input.links.some((id) => id != null))),
  );
  const graph = queuerNode?.graph || null;
  const upstream = graph ? upstreamThroughReroutes(graph, queuerNode, inputName) : null;
  if (!upstream?.node) {
    return { origin: null, connected, kind: connected ? "unknown" : "empty", unsupportedType: "" };
  }
  const origin = upstream.node;
  const rawSlot = Array.isArray(upstream.link)
    ? upstream.link[2]
    : upstream.link?.origin_slot ?? upstream.link?.originSlot ?? upstream.link?.from_slot;
  const output = (origin.outputs || [])[Number(rawSlot)] || null;
  const ownLoader = isOwnSeqLoader(origin);
  const outputMethod = ownLoader
    ? (origin.widgets || []).find((w) => w?.name === "output_method")?.value || ""
    : "";
  const { kind, unsupportedType } = classifyQueuerSlotSource({
    ownLoader,
    outputName: output?.name || "",
    outputType: output?.type || "",
    outputMethod,
  });
  return { origin, connected: true, kind, unsupportedType };
}

// Live slot kinds and the unsupported warning, read straight from the
// wiring so connect/disconnect updates the readout without a resync. A
// connected slot whose source is still restoring keeps its last kind.
function readQueuerSlotKinds(node) {
  const previous = Array.isArray(node?._iseqSlotKinds) ? node._iseqSlotKinds : [];
  const kinds = [];
  const warnings = [];
  for (let i = 0; i < 5; i += 1) {
    const source = getSlotSource(node, i);
    const kind = source.kind === "unknown" && source.connected && previous[i]
      ? previous[i] : source.kind;
    kinds.push(kind);
    if (source.kind === "unsupported") {
      warnings.push(`Slot ${i + 1}: unsupported input type (${source.unsupportedType}).`);
    }
  }
  return { kinds, warning: warnings.join(" ") };
}

function isOwnSeqLoader(node) {
  if (!node) return false;
  const cls = String(node.type || node.comfyClass || "");
  return (
    cls.includes("ImageSeqLoader") ||
    typeof node.getLoaderCheckpointState === "function"
  );
}

function findConnectedLoaderNodes(queuerNode) {
  if (!queuerNode?.graph) return [];
  return computeMembers(queuerNode.graph, queuerNode).loaderNodes;
}

function findConnectedLoaderNode(queuerNode) {
  return findConnectedLoaderNodes(queuerNode)[0] || null;
}

function isGraphConfiguring(node) {
  return Boolean(
    app?.configuringGraph ||
      node?.graph?._iseqLoadingWorkflow ||
      node?.graph?._iseqSwitchingWorkflow,
  );
}

function clearLoaderPermanentFlagOnRescan(queuerNode) {
  for (const loader of findConnectedLoaderNodes(queuerNode)) {
    try {
      if (typeof loader.clearClearedFlag === "function") loader.clearClearedFlag();
      if (typeof loader.resetClearedState === "function") loader.resetClearedState();
      if ("_iseqClearedPermanently" in loader) loader._iseqClearedPermanently = false;
      if ("_iseqClearedCount" in loader) loader._iseqClearedCount = 0;
      if ("isClearedPermanently" in loader && typeof loader.isClearedPermanently !== "function") {
        loader.isClearedPermanently = false;
      }
      if (loader._iseqLoaderState && typeof loader._iseqLoaderState === "object") {
        loader._iseqLoaderState.isClearedPermanently = false;
      }
    } catch (_) {}
  }
}

function readLoaderPendingClearFromStorage(_loaderNode) {
  // Pending lists live in the snapshot now; browser storage is not a state copy.
  return null;
}

// Member Loaders only; unconnected Loaders never affect the Reset decision.
function inspectLoaderKeepSnapshotState(queuerNode) {
  const loaderNodes = findConnectedLoaderNodes(queuerNode).filter(
    (loader) => loader && !loader._iseqDisposed,
  );
  const presences = loaderNodes.map((loader) => {
    const ckptState =
      typeof loader.getLoaderCheckpointState === "function"
        ? loader.getLoaderCheckpointState()
        : null;
    const snap =
      typeof loader.getSequenceSnapshot === "function"
        ? loader.getSequenceSnapshot()
        : null;
    const directoryWidget = (loader.widgets || []).find((w) => w?.name === "directory");
    const directory = String(directoryWidget?.value || snap?.directory || ckptState?.directory || "");
    const workflowUid = readWorkflowUid(queuerNode.graph);
    const loaderUid = readNodeUid(loader, "loader");
    const checkpointLoaders = queuerNode._iseqCheckpoint?.members?.loaders || [];
    return loaderPresence({
      checkpointState: ckptState,
      snapshot: snap,
      directory,
      uploadedCount: Array.isArray(loader._iseqUploadedFiles)
        ? loader._iseqUploadedFiles.length
        : 0,
      inUploadScope: directoryInUploadScope(directory, workflowUid, loaderUid),
      checkpointReferenced: checkpointLoaders.some(
        (entry) => String(entry?.node_uid || entry?.nodeUid || entry || "") === loaderUid,
      ),
      restoreSettled: loader._iseqRestoreSettled !== false,
      clearedPermanently: Boolean(
        loader._iseqClearedPermanently || loader._iseqLoaderState?.isClearedPermanently,
      ),
      reloading: Boolean(loader._iseqReloadingSequence),
      pendingHint: Boolean(
        (typeof loader.hasReloadableSequence === "function" &&
          loader.hasReloadableSequence()) ||
        (typeof loader.hasPendingPrompts === "function" &&
          loader.hasPendingPrompts()) ||
          loader.properties?.iseq_pending_clear_sequence?.markedForDelete ||
          loader._iseqHubPendingClear?.markedForDelete ||
          readLoaderPendingClearFromStorage(loader),
      ),
    });
  });
  const activeLoaders = loaderNodes.filter(
    (_, index) => presences[index].loaded || presences[index].pending,
  );
  return {
    hasSequenceOrPending: activeLoaders.length > 0,
    activeLoaders,
    loaderNodes,
    presences,
  };
}

// The saved member Loader section is checked before deletion in case restore has not hydrated it.
async function decideResetSnapshot(queuerNode, loaderCheck) {
  if (loaderCheck.hasSequenceOrPending) {
    return { ...decideResetSnapshotAction(loaderCheck.presences), presences: loaderCheck.presences };
  }
  const doc = await fetchFullSnapshotDocument(queuerNode, "", { force: true }).catch(() => null);
  // An unreadable snapshot fails closed; only a proven empty section may be deleted.
  if (!doc) {
    const presences = loaderCheck.presences.length
      ? loaderCheck.presences.map((presence) => ({ ...presence, sectionHasSequence: true }))
      : [{ loaded: false, pending: false, sectionHasSequence: true }];
    return { ...decideResetSnapshotAction(presences), presences };
  }
  const loaderSections = doc.sections?.[HUB_SECTIONS.LOADER] || {};
  const presences = loaderCheck.loaderNodes.map((loader, index) => ({
    ...loaderCheck.presences[index],
    sectionHasSequence: loaderSectionHasSequence(
      loaderSections[readNodeUid(loader, "loader")],
    ),
  }));
  // A disconnected Loader section with a sequence is not proven empty either.
  const memberUids = new Set(loaderCheck.loaderNodes.map((l) => readNodeUid(l, "loader")));
  const orphanHasSequence = Object.entries(loaderSections).some(
    ([uid, section]) => !memberUids.has(uid) && loaderSectionHasSequence(section),
  );
  if (orphanHasSequence) {
    presences.push({ loaded: false, pending: false, sectionHasSequence: true });
  }
  return { ...decideResetSnapshotAction(presences), presences };
}

function notifyResetSnapshot(detail) {
  if (app?.extensionManager?.toast?.add) {
    app.extensionManager.toast.add({
      severity: "warn",
      summary: "ImageSeq Queuer Reset",
      detail,
      life: 4200,
    });
  } else {
    console.warn(`[ImageSeqQueuer] ${detail}`);
  }
}

function purgeWorkflowSnapshotBrowserCache(queuerNode, { preserveLoaderCache = false } = {}) {
  if (typeof window === "undefined") return;
  const wfId = resolveWorkflowIdentity(queuerNode, { createIfMissing: false });
  const uid = String(wfId?.workflow_uid || "").trim();

  for (const store of [window.sessionStorage, window.localStorage]) {
    if (!store) continue;
    try {
      const toRemove = [];
      for (let i = 0; i < store.length; i += 1) {
        const k = store.key(i);
        if (!k) continue;
        if (k.startsWith("iseq_full_snapshot_v1:")) {
          if (!uid || k.includes(uid)) toRemove.push(k);
        } else if (uid && k.startsWith(`iseq_reload_state_v1:${uid}:`)) {
          if (preserveLoaderCache && k.includes(`:${uid}:${HUB_SECTIONS.LOADER}:`)) {
            continue;
          }
          toRemove.push(k);
        } else if (!preserveLoaderCache && uid && k.startsWith(`iseq_loader_cache_v3:${uid}:`)) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) store.removeItem(k);
    } catch (_) {}
  }
}

function buildLoaderSnapshotEntry(loaderNode, fallbackTotal, activeStep) {
  const loaderSnap =
    typeof loaderNode?.getSequenceSnapshot === "function"
      ? loaderNode.getSequenceSnapshot()
      : null;
  const loaderState =
    typeof loaderNode?.getLoaderCheckpointState === "function"
      ? loaderNode.getLoaderCheckpointState()
      : null;
  const pendingSeq = loaderState?.pendingSequence || null;
  const isPending = Boolean(
    pendingSeq && !loaderState?.hasActiveSequence && loaderState?.canReload,
  );
  const source = isPending ? pendingSeq : loaderSnap || loaderState || {};
  const items = Array.isArray(source.items) ? source.items : [];
  const files = items.length > 0
    ? items
    : Array.isArray(source.files)
      ? source.files
      : Array.isArray(loaderState?.files)
        ? loaderState.files
        : [];
  const entry = normalizeLoaderSection({
    directory: source.directory ?? loaderState?.directory ?? "",
    include_subfolders: source.includeSubfolders ?? source.include_subfolders ??
      loaderState?.includeSubfolders ?? false,
    file_types: source.fileTypes ?? source.file_types ?? loaderState?.fileTypes ?? "all",
    sort_order: source.sortOrder ?? source.sort_order ?? loaderState?.sortOrder ?? "natural",
    output_method: loaderState?.outputMethod ?? source.outputMethod ?? "sequence",
    // Prompt fields are part of the Loader section; omitting them emptied
    // the live prompt folder at checkpoint save and sequence sync.
    prompt_directory: loaderState?.prompt_directory ?? source.prompt_directory ?? "",
    prompt_file: loaderState?.prompt_file ?? source.prompt_file ?? "",
    prompt_items: loaderState?.prompt_items ?? source.prompt_items ?? [],
    prompt_cleared: Boolean(loaderState?.prompt_cleared ?? source.prompt_cleared),
    // Pending prompts stay pending in Queuer-built entries and checkpoints.
    prompt_pending_clear: Boolean(loaderState?.prompt_pending_clear ?? source.prompt_pending_clear),
    pending_prompt_directory: loaderState?.pending_prompt_directory ?? source.pending_prompt_directory ?? "",
    pending_prompt_file: loaderState?.pending_prompt_file ?? source.pending_prompt_file ?? "",
    pending_prompt_items: loaderState?.pending_prompt_items ?? source.pending_prompt_items ?? [],
    sourceType: source.sourceType ?? loaderState?.sourceType ?? "local_path",
    source_label: source.source_label ?? source.sourceLabel ?? "",
    files,
    pending: isPending,
    total: files.length > 0 ? files.length : Number(source.total ?? loaderState?.total) || fallbackTotal,
    current_index: activeStep,
  });
  return { ...entry, node_uid: readNodeUid(loaderNode, "loader") };
}

function serializeViewerImagesForCheckpoint(viewerNode) {
  const rawImgs = Array.isArray(viewerNode?._viewerState?.images)
    ? viewerNode._viewerState.images
    : [];
  return rawImgs.slice(-MAX_VIEWER_CKPT_IMAGES).map((img) => {
    const url = img.url || img.fullPath || "";
    const compareUrl = img.compareUrl || img.comparePath || "";
    const out = {
      step: Number(img.step ?? img.step_index ?? 0) || undefined,
      sub: Number(img.sub ?? 0) || 0,
      source_name: img.source_name || img.sourceName || "",
      filename: img.filename || "",
      url,
      // Cache and source refs must survive the checkpoint freeze, or restored
      // frames lose their preview and look evicted.
      a_cache: img.evicted ? null : img.aCacheRel || img.aCache || null,
      a_source: img.aSource || null,
      b_source: img.bSource || null,
      b_cache: img.bCacheRel || img.bCache || null,
      evicted: Boolean(img.evicted),
      width: img.width ?? null,
      height: img.height ?? null,
      size_bytes: img.sizeBytes ?? img.size_bytes ?? null,
      flag: img.flag || "none",
    };
    if (compareUrl) out.compare_url = compareUrl;
    if (img.compareWidth != null) out.compare_width = img.compareWidth;
    if (img.compareHeight != null) out.compare_height = img.compareHeight;
    return out;
  });
}

function collectDownstreamState(
  queuerNode,
  checkpoint_id,
  index,
  completed_count,
  total,
  slot_counts,
) {
  const members = computeMembers(queuerNode?.graph, queuerNode);
  const loaderNodes = members.loaderNodes;
  const primaryLoader = loaderNodes[0] || null;
  const primaryLoaderSnap =
    typeof primaryLoader?.getSequenceSnapshot === "function"
      ? primaryLoader.getSequenceSnapshot()
      : null;


  const safeDisplayIdx = queueLogic.clampIndex(index, total, { allowZero: true });
  const activeStep = safeDisplayIdx > 0 ? safeDisplayIdx : 1;
  const zeroBasedIdx = queueLogic.toZeroBasedIndex(activeStep, total);

  const loaderItems = Array.isArray(primaryLoaderSnap?.items) ? primaryLoaderSnap.items : [];
  const matchedLoaderItem =
    loaderItems[zeroBasedIdx] ||
    loaderItems.find((it) => it && Number(it.index) === Number(zeroBasedIdx)) ||
    null;

  const loaderEntries = loaderNodes.map((ln) =>
    buildLoaderSnapshotEntry(ln, total, activeStep),
  );
  const loaderSummary =
    loaderEntries[0] || {
      total,
      current_index: activeStep,
    };

  const downstreamSourceLabel = loaderSummary?.source_label || "";
  const viewers = members.viewerNodes.map((n) => {
    const images = serializeViewerImagesForCheckpoint(n);
    const safeCurrentIdx =
      images.length > 0
        ? Math.max(0, Math.min(activeStep - 1, images.length - 1))
        : 0;
    return {
      node_uid: readNodeUid(n, "viewer"),
      current_index: safeCurrentIdx,
      completed_count,
      total,
      compare_mode: n.properties?.compareMode || "off",
      split_ratio:
        typeof n.properties?.splitRatio === "number" ? n.properties.splitRatio : 0.5,
      user_locked: Boolean(n.properties?.userLocked),
      frames: images,
    };
  });

  // Collect member Saver state from the node itself; never fabricate history.
  const savers = members.saverNodes.map((n) => {
    const snap = typeof n.getSaverSnapshot === "function" ? n.getSaverSnapshot() : null;
    const base = snap && typeof snap === "object" ? snap : {};
    return {
      ...base,
      node_uid: readNodeUid(n, "saver"),
      source_label: base.source_label || downstreamSourceLabel,
      stats: {
        ...(base.stats || {}),
        total_count: total,
        completed_count,
        current_index: activeStep,
        status: "checkpoint_saved",
      },
    };
  });

  const timers = {};
  for (const timerNode of members.timerNodes) {
    const timerUid = readNodeUid(timerNode, "timer");
    if (!timerUid) continue;
    const snap =
      typeof timerNode.getTimerSnapshot === "function" ? timerNode.getTimerSnapshot() : {};
    const isInterrupted =
      queuerNode?._iseqMode === MODE.STOPPING ||
      String(snap.status || "").trim().toUpperCase() === "INTERRUPT";
    timers[timerUid] = {
      ...snap,
      node_uid: timerUid,
      status: isInterrupted ? "INTERRUPT" : snap.status || "READY",
      current: activeStep,
      completed_steps: completed_count,
      total,
      compute_ms: Number(snap.compute_ms ?? snap.computeMs ?? 0) || 0,
      total_ms: Number(snap.total_ms ?? snap.totalMs ?? 0) || 0,
      eta_ms: Number(snap.eta_ms ?? snap.etaMs ?? 0) || 0,
    };
  }

  return {
    members: describeMembers(members),
    loader: {
      ...loaderSummary,
      ...(loaderEntries.length > 1 ? { loaders: loaderEntries } : {}),
    },
    queuer: {
      node_uid: readNodeUid(queuerNode, "queuer"),
      index: safeDisplayIdx,
      completed_count,
      total,
      slot_counts: [...slot_counts],
    },
    timers,
    viewer: { viewers },
    saver: { savers },
  };
}

async function persistCheckpointSectionsSnapshot(queuerNode, snapshot, downstream) {
  if (!queuerNode || queuerNode._iseqDisposed || queuerNode._iseqRejectedDuplicate) return;
  const memberNodeOf = (uid) =>
    (queuerNode.graph?._nodes || []).find((n) => uid && readNodeUid(n) === uid) || null;
  const write = (section, entry) => {
    const uid = entry?.node_uid || "";
    if (!uid) return Promise.resolve(false);
    return writeSnapshotSectionState(
      queuerNode,
      section,
      uid,
      { ...entry, checkpoint_id: snapshot.checkpoint_id },
      memberNodeOf(uid),
    );
  };
  await write(HUB_SECTIONS.QUEUER, {
    ...downstream.queuer,
    node_uid: readNodeUid(queuerNode, "queuer"),
    snapshot_step: snapshot.snapshot_step,
    status: "INTERRUPT",
  });
  const loaderEntries = downstream?.loader?.loaders ||
    (downstream?.loader?.node_uid ? [downstream.loader] : []);
  for (const entry of loaderEntries) await write(HUB_SECTIONS.LOADER, entry);
  for (const entry of Object.values(downstream?.timers || {})) {
    await write(HUB_SECTIONS.TIMER, entry);
  }
  for (const entry of downstream?.viewer?.viewers || []) {
    await write(HUB_SECTIONS.VIEWER, entry);
  }
  for (const entry of downstream?.saver?.savers || []) {
    await write(HUB_SECTIONS.SAVER, entry);
  }
}

function resetNodeRuntimeStateAndCacheProperties(node, section) {
  if (!node || typeof node !== "object") return;

  if (node.properties && typeof node.properties === "object") {
    delete node.properties.iseq_saver_snapshot;
    delete node.properties.checkpointId;
    delete node.properties.checkpoint_id;
    delete node.properties.iseq_last_snapshot;
  }

  if (section === HUB_SECTIONS.QUEUER) {
    if (node.properties && typeof node.properties === "object") {
      delete node.properties.iseq_queuer_snapshot;
    }
  } else if (section === HUB_SECTIONS.VIEWER) {
    if (node._viewerState && typeof node._viewerState === "object") {
      node._viewerState.images = [];
      node._viewerState.currentIndex = 0;
      node._viewerState.completedCount = 0;
      node._viewerState.total = 0;
    }
    if (typeof node.clearViewerCache === "function") {
      try {
        node.clearViewerCache();
      } catch (_) {}
    }
    if (typeof node.renderViewerUI === "function") {
      try {
        node.renderViewerUI({ images: [], currentIndex: 0, total: 0 });
      } catch (_) {}
    }
  } else if (section === HUB_SECTIONS.SAVER) {
    if (node._saverState && typeof node._saverState === "object") {
      node._saverState.historyByIndex = {};
      node._saverState.fileName = "";
      node._saverState.fullPath = "";
      node._saverState.lastPath = "";
      node._saverState.resolution = "";
      node._saverState.fileSize = "";
      node._saverState.created = "";
      node._saverState.savedCount = 0;
      node._saverState.skippedCount = 0;
    }
    if (typeof node.resetSaverState === "function") {
      try {
        node.resetSaverState();
      } catch (_) {}
    }
  } else if (section === HUB_SECTIONS.TIMER) {
    if (typeof node.resetTimerState === "function") {
      try {
        node.resetTimerState();
      } catch (_) {}
    }
  }

  node.setDirtyCanvas?.(true, true);
}

async function clearQueuerAndDownstreamNodesAndCaches(
  queuerNode,
  keepLoaderSequence,
  checkpointMembers = null,
  { skipSnapshotWrites = false } = {},
) {
  if (!queuerNode || queuerNode._iseqDisposed || queuerNode._iseqRejectedDuplicate) return "";
  const wfId = resolveWorkflowIdentity(queuerNode, { createIfMissing: false });
  const workflowUid = String(wfId?.workflow_uid || "").trim();
  const members = computeMembers(queuerNode.graph, queuerNode);
  const clears = [];

  const clearMember = (node, section, extraKeys = []) => {
    const key = buildNodeStateKey(node, section);
    clearReloadTransientState(node, section, key);
    clearSavedWorkflowViewState(node, section);
    resetNodeRuntimeStateAndCacheProperties(node, section);
    for (const k of new Set([key, ...extraKeys].filter(Boolean))) {
      clears.push({ section, nodeKey: k });
    }
  };

  clearMember(queuerNode, HUB_SECTIONS.QUEUER);
  for (const n of members.viewerNodes) clearMember(n, HUB_SECTIONS.VIEWER);
  for (const n of members.saverNodes) clearMember(n, HUB_SECTIONS.SAVER);
  for (const n of members.timerNodes) clearMember(n, HUB_SECTIONS.TIMER);
  if (!keepLoaderSequence) {
    for (const n of members.loaderNodes) clearMember(n, HUB_SECTIONS.LOADER);
  }

  // Checkpoint members that have since disconnected still lose their saved state.
  const checkpointUids = [
    ...(checkpointMembers?.viewers || []).map((uid) => [HUB_SECTIONS.VIEWER, uid]),
    ...(checkpointMembers?.savers || []).map((uid) => [HUB_SECTIONS.SAVER, uid]),
    ...(checkpointMembers?.timers || []).map((uid) => [HUB_SECTIONS.TIMER, uid]),
  ];
  for (const [section, uid] of checkpointUids) {
    if (!uid || members.memberNodeUids.has(uid)) continue;
    clears.push({ section, nodeKey: uid });
  }

  // Member runtime/UI state above is already cleared synchronously; the
  // snapshot batch and Viewer cache deletion now run concurrently. When the
  // whole snapshot file is about to be deleted, empty-section writes into it
  // are pure waste and are skipped (queued earlier writes still land first
  // because delete_file shares the same write queue).
  const snapshotClear = skipSnapshotWrites
    ? Promise.resolve(true)
    : clearSnapshotSectionsState(queuerNode, clears, { clearCheckpoint: true });

  // Reset clears member viewer scopes plus checkpoint members since disconnected.
  const viewerUids = [
    ...new Set([
      ...members.viewers,
      ...((checkpointMembers?.viewers || []).map((uid) => String(uid || "").trim())),
    ].filter(Boolean)),
  ];
  const cacheClear = workflowUid && viewerUids.length > 0
    ? clearViewerCacheEndpoint({ workflowUid, viewerUids })
    : Promise.resolve(null);
  const [, result] = await Promise.all([snapshotClear, cacheClear]);
  if (result) {
    if (!result.ok) {
      const detail = result.error || "Viewer cached previews could not be cleared; nothing was deleted.";
      if (app?.extensionManager?.toast?.add) {
        app.extensionManager.toast.add({
          severity: "warn",
          summary: "ImageSeq Viewer cache",
          detail,
          life: 4200,
        });
      } else {
        console.warn(`[ImageSeqQueuer] ${detail}`);
      }
    }
  }

  return workflowUid;
}

export function registerQueuerLogic(nodeType) {
  if (!nodeType || !nodeType.prototype) return;
  if (!nodeType.prototype._iseqQueuerUiHooked) {
    nodeType.prototype._iseqQueuerUiHooked = true;
    setupQueuerUI(nodeType);
  }

  const origAdded = nodeType.prototype.onAdded;
  const origCreated = nodeType.prototype.onNodeCreated;
  const origConfigure = nodeType.prototype.onConfigure;
  const origExecuted = nodeType.prototype.onExecuted;
  const origConnectionsChange = nodeType.prototype.onConnectionsChange;
  const origRemoved = nodeType.prototype.onRemoved;

  nodeType.prototype.onAdded = function (graph) {
    hookGraphClearForSwitchGuard(graph || this.graph);
    const ret = origAdded ? origAdded.apply(this, arguments) : undefined;
    const existing = findOtherQueuerInGraph(this, graph);
    if (existing) {
      this._iseqRejectedDuplicate = true;
      notifySingleQueuerBlocked();
      setTimeout(() => {
        try {
          (graph || this.graph)?.remove?.(this);
        } catch (_) {}
      }, 0);
    }
    return ret;
  };

  nodeType.prototype.onNodeCreated = function () {
    hookGraphClearForSwitchGuard(this.graph);
    const ret = origCreated ? origCreated.apply(this, arguments) : undefined;
    const node = this;
    if (node._iseqQueuerLogicInitialized) return ret;
    node._iseqQueuerLogicInitialized = true;

    node._iseqDisposed = false;
    node._iseqPageUnloading = false;
    node._iseqRejectedDuplicate = Boolean(findOtherQueuerInGraph(node));
    node._iseqMode = MODE.IDLE;
    node._iseqTotal = 0;
    node._iseqSlotCounts = [0, 0, 0, 0, 0];
    node._iseqSlotKinds = ["empty", "empty", "empty"];
    node._iseqSlotWarning = "";
    node._iseqSlotFiles = [[], [], []];
    node._iseqCompletedCount = 0;
    node._iseqSnapshotMarkerStep = 0;
    node._iseqIsFinished = false;
    node._iseqPromptInFlight = false;
    node._iseqSawExecuting = false;
    node._iseqFiles = [];
    node._currentFilename = "";
    node._iseqCheckpoint = null;
    node._iseqCheckpointLoaded = false;
    node._iseqResumeArm = new CheckpointResumeArm();
    node._iseqConfirmMemory = new CheckpointConfirmMemory();
    node._iseqCheckpointLoadPromise = null;
    node._iseqCheckpointLoadToken = null;
    node._iseqRestoreSettled = false;
    node._iseqRestorePromise = null;
    node._iseqSavePromise = null;
    node._iseqResetPromise = null;
    node._iseqResetting = false;
    node._iseqQueuePromise = null;
    node._iseqInterrupted = false;
    node._iseqManualStepped = false;
    node._iseqMismatchMessage = "";
      node._iseqCheckpointHint = "";
    node._iseqHold = false;
    node._iseqHoldIndex = 0;
    node._iseqMaxTotalLimit = 0;
    node._iseqResumeIndex = null;
    node._iseqSaveFlashUntil = 0;
    node._iseqStepTimer = null;
    node._iseqFlashTimer = null;
    node._iseqRunId = "";
    node._iseqActivePromptId = "";
    node._iseqHoldPromptId = "";
    node._iseqManualPromptId = "";
    node._iseqRecentExecEvents = [];
    node._iseqRunSessionKey = "";
    node._iseqParkedDispatchTimer = null;

    if (node._iseqRejectedDuplicate) {
      notifySingleQueuerBlocked();
      setTimeout(() => {
        try {
          node.graph?.remove?.(node);
        } catch (_) {}
      }, 0);
      return ret;
    }

    applyQueuerSlotLabels(node);
    ensureQueuerId(node);
    resolveWorkflowIdentity(node, { createIfMissing: true });
    scheduleGraphIdentityReconcile(node);

    const emitToMembers = (name, payload, options = {}) =>
      dispatchToMembers(name, payload, node, {
        runId: node._iseqRunId || "",
        ...options,
      });

    const getWidget = (name) =>
      Array.isArray(node.widgets) ? node.widgets.find((w) => w && w.name === name) : null;

    // The live run also lives in the module-level session registry, so a
    // workflow switch that destroys this node cannot stall Queue All: the
    // recreated Queuer adopts the session and keeps dispatching.
    const runSessionKey = () =>
      node._iseqRunSessionKey ||
      queuerRunSessionKey(readWorkflowUid(node.graph), readNodeUid(node, "queuer"));
    const sessionPatch = (patch = {}) => ({
      mode: node._iseqMode,
      total: node._iseqTotal,
      slotCounts: [...node._iseqSlotCounts],
      index: node._getIndex(),
      completed: node._iseqCompletedCount,
      checkpoint: node._iseqCheckpoint,
      snapshotMarkerStep: node._iseqSnapshotMarkerStep,
      ...patch,
    });
    const syncRunSession = (patch = {}) => {
      const key = runSessionKey();
      if (!key) return null;
      node._iseqRunSessionKey = key;
      return queuerRunSessions.update(key, sessionPatch(patch));
    };
    const beginRunSession = () => {
      const workflowUid = readWorkflowUid(node.graph);
      const queuerUid = readNodeUid(node, "queuer");
      const key = queuerRunSessionKey(workflowUid, queuerUid);
      if (!key) return null;
      node._iseqRunSessionKey = key;
      return queuerRunSessions.begin({
        workflowUid,
        queuerUid,
        runId: node._iseqRunId,
        ...sessionPatch(),
      });
    };
    const endRunSession = () => {
      const key = runSessionKey();
      if (key) queuerRunSessions.end(key);
    };
    // app.queuePrompt queues the active graph only; dispatching while this
    // workflow is switched away would queue the wrong workflow.
    const isGraphActive = () => !app?.graph || !node.graph || app.graph === node.graph;

    const syncUniformDependents = () => {
      const uniformW = getWidget("uniform_max_side");
      const targetW = getWidget("target_max_side");
      const propW = getWidget("proportional_only");
      const enabled = Boolean(uniformW?.value);

      for (const w of [targetW, propW]) {
        if (!w) continue;
        w.disabled = !enabled;
        w.computedDisabled = !enabled;
        if (w.options && typeof w.options === "object") {
          w.options.disabled = !enabled;
        }
        if (w.inputEl) {
          w.inputEl.disabled = !enabled;
          w.inputEl.style.opacity = enabled ? "1" : "0.38";
          w.inputEl.style.pointerEvents = enabled ? "auto" : "none";
        }
      }

      if (targetW && !targetW._iseqDrawWrapped && typeof targetW.draw === "function") {
        targetW._iseqDrawWrapped = true;
        const origDraw = targetW.draw;
        targetW.draw = function (ctx) {
          const prevAlpha = ctx.globalAlpha;
          if (this.disabled) ctx.globalAlpha = prevAlpha * 0.38;
          try {
            return origDraw.apply(this, arguments);
          } finally {
            ctx.globalAlpha = prevAlpha;
          }
        };
      }

      node.setDirtyCanvas?.(true, true);
    };
    node._iseqSyncUniformDependents = syncUniformDependents;

    const wrapWidgetCallbacks = () => {
      for (const name of ["uniform_max_side", "index", "total"]) {
        const w = getWidget(name);
        if (!w || w._iseqWrapped) continue;
        w._iseqWrapped = true;
        const origCb = w.callback;
        w.callback = function () {
          const r = origCb ? origCb.apply(this, arguments) : undefined;
          if (name === "uniform_max_side") syncUniformDependents();
          else if (name === "index") pushView();
          else syncSequenceFromLoader();
          return r;
        };
      }
    };

    // A wired total is an optional cap, so its live source value must be resolved through links.
    const resolveOutputValue = (origin, outputName, depth = 0) => {
      if (!origin || depth > 8) return 0;
      const cls = String(origin.type || origin.comfyClass || "");
      if (cls.includes("Reroute") || outputName === "") {
        const input = (origin.inputs || []).find((inp) => inp?.link != null);
        if (!input) return 0;
        const link =
          typeof node.graph?.links?.get === "function"
            ? node.graph.links.get(input.link)
            : node.graph?.links?.[input.link];
        const next = link ? node.graph?.getNodeById?.(link.origin_id) : null;
        const nextName = next?.outputs?.[link?.origin_slot]?.name || "";
        return resolveOutputValue(next, nextName, depth + 1);
      }
      if (cls.includes("ImageSeqLoader") && outputName === "TOTAL") {
        const snapTotal = Number(origin.getSequenceSnapshot?.()?.total);
        const stateTotal = Number(origin.getLoaderCheckpointState?.()?.total);
        const total = snapTotal > 0 ? snapTotal : stateTotal;
        return Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
      }
      if (cls.includes("ImageSeqQueuer") && outputName === "MAX_TOTAL") {
        return Math.max(0, Math.floor(Number(origin._iseqTotal) || 0));
      }
      const widgets = Array.isArray(origin.widgets) ? origin.widgets : [];
      const named = widgets.find(
        (w) => String(w?.name || "").toLowerCase() === String(outputName).toLowerCase(),
      );
      const numeric = named || widgets.find((w) => Number.isFinite(Number(w?.value)));
      const value = Number(numeric?.value);
      return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
    };

    const isTotalConnected = () =>
      (node.inputs || []).some((inp) => inp?.name === "total" && inp.link != null);

    const getTotalLimit = () => {
      const input = (node.inputs || []).find((inp) => inp?.name === "total");
      if (input?.link != null && node.graph) {
        const link =
          typeof node.graph.links?.get === "function"
            ? node.graph.links.get(input.link)
            : node.graph.links?.[input.link];
        const origin = link ? node.graph.getNodeById?.(link.origin_id) : null;
        const outputName = origin?.outputs?.[link?.origin_slot]?.name || "";
        return resolveOutputValue(origin, outputName);
      }
      const w = getWidget("total");
      const v = w ? Number(w.value) : 0;
      return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
    };

    node._getIndex = () => {
      const w = getWidget("index");
      const val = w ? Number(w.value) : 0;
      return Number.isFinite(val) ? Math.max(0, Math.floor(val)) : 0;
    };

    node._setIndex = (nextIdx, { allowZero = true } = {}) => {
      const w = getWidget("index");
      if (!w) return;
      w.value = queueLogic.clampIndex(nextIdx, node._iseqTotal || 999999, { allowZero });
      if (typeof w.callback === "function") w.callback(w.value);
    };

    const captureTransientAndSavedView = () => {
      if (node._iseqDisposed || node._iseqRejectedDuplicate) return;
      // Pre-restore zero state must never overwrite the view a reopen will read.
      if (!node._iseqRestoreSettled) return;
      const savedCkpt = node._iseqCheckpoint || null;
      const viewPayload = {
        index: node._getIndex(),
        completedCount: node._iseqCompletedCount,
        total: node._iseqTotal,
        slotCounts: [...node._iseqSlotCounts],
        snapshotMarkerStep: savedCkpt ? node._iseqSnapshotMarkerStep : 0,
        isFinished: Boolean(node._iseqIsFinished),
        checkpointLoaded: Boolean(savedCkpt && node._iseqCheckpointLoaded),
        hold: Boolean(node._iseqHold),
        holdIndex: node._iseqHoldIndex || 0,
        resumeIndex: node._iseqResumeIndex ?? null,
        filename: node._currentFilename || "",
        hasCheckpoint: Boolean(savedCkpt),
        checkpoint: savedCkpt,
      };
      const nodeKey = buildNodeStateKey(node, HUB_SECTIONS.QUEUER);
      writeReloadTransientState(node, HUB_SECTIONS.QUEUER, viewPayload, nodeKey);
      captureSavedWorkflowViewState(node, HUB_SECTIONS.QUEUER, viewPayload);
    };

    const pushView = () => {
      if (node._iseqDisposed || typeof node.renderQueuerUI !== "function") return;
      applyQueuerSlotLabels(node);
      const slotState = readQueuerSlotKinds(node);
      node._iseqSlotKinds = slotState.kinds;
      node._iseqSlotWarning = slotState.warning;
      wrapWidgetCallbacks();
      attachMemberParamWatchers(node, HUB_SECTIONS.QUEUER);
      syncUniformDependents();
      node.renderQueuerUI(
        queueLogic.buildViewModel({
          mode: node._iseqMode,
          index: node._getIndex(),
          completedCount: node._iseqCompletedCount,
          total: node._iseqTotal,
          slotCounts: node._iseqSlotCounts,
          slotKinds: node._iseqSlotKinds,
          promptCount: node._iseqPromptCount || 0,
          slotWarning: node._iseqSlotWarning,
          maxTotalLimit: node._iseqMaxTotalLimit || 0,
          maxTotalConnected: isTotalConnected(),
          truncated: Boolean(node._iseqBackendTruncated),
          filename: node._currentFilename,
          checkpoint: node._iseqCheckpoint,
          checkpointLoaded: Boolean(node._iseqCheckpoint && node._iseqCheckpointLoaded),
          isFinished: node._iseqIsFinished,
          mismatchMessage: node._iseqMismatchMessage,
          checkpointHint: node._iseqCheckpointHint || "",
          saveJustSaved: Date.now() < (node._iseqSaveFlashUntil || 0),
          snapshotMarkerStep: node._iseqCheckpoint ? node._iseqSnapshotMarkerStep : 0,
          hold: Boolean(node._iseqHold),
          holdIndex: node._iseqHoldIndex || 0,
          promptInFlight: Boolean(node._iseqPromptInFlight),
          blockedDuplicate: Boolean(node._iseqRejectedDuplicate),
        interrupted: Boolean(node._iseqInterrupted),
        manualStepped: Boolean(node._iseqManualStepped),
        restoring: !node._iseqRestoreSettled,
        resetting: Boolean(node._iseqResetting),
        }),
      );
      captureTransientAndSavedView();
    };
    node._pushView = pushView;

    const stopTimers = () => {
      if (node._iseqStepTimer) {
        clearTimeout(node._iseqStepTimer);
        node._iseqStepTimer = null;
      }
    };

    // The arm object is authoritative; the boolean only mirrors it for view state.
    const syncArmMirror = () => {
      node._iseqCheckpointLoaded = node._iseqResumeArm.isArmedFor(node._iseqCheckpoint);
    };

    // Explicit actions run in click order; only earlier actions are awaited.
    const waitForCheckpointActions = async ({ restore = true, save = true, reset = true, queue = true } = {}) => {
      const pending = [
        restore && node._iseqRestorePromise,
        save && node._iseqSavePromise,
        reset && node._iseqResetPromise,
        queue && node._iseqQueuePromise,
      ].filter(Boolean);
      await Promise.allSettled(pending);
    };

    const resetToFreshInitialState = () => {
      stopTimers();
      endRunSession();
      node._iseqPromptInFlight = false;
      node._iseqSawExecuting = false;
      node._iseqMode = MODE.IDLE;
      node._iseqHold = false;
      node._iseqHoldIndex = 0;
      node._iseqResumeIndex = null;
      node._iseqCompletedCount = 0;
      node._iseqSnapshotMarkerStep = 0;
      node._iseqIsFinished = false;
      node._iseqCheckpoint = null;
      node._iseqConfirmMemory?.clear();
      node._iseqResumeArm.disarm({ clearCheckpoint: true });
      syncArmMirror();
      node._iseqInterrupted = false;
      node._iseqManualStepped = false;
      node._iseqMismatchMessage = "";
      node._iseqCheckpointHint = "";
      node._currentFilename = "";
      node._setIndex(0, { allowZero: true });
    };

    const applyRestoredSnapshotState = (ckpt, total, { loaded = true, keepArmEpoch = false } = {}) => {
      const safeTotal = total > 0 ? total : Math.max(1, Number(ckpt.total) || 1);
      // A restored index of zero stays zero; it is not progress.
      const restoredIdx = queueLogic.clampIndex(ckpt.index, safeTotal, { allowZero: true });
      const rawCompleted = Number(ckpt.completed_count ?? ckpt.completedCount ?? 0);
      const restoredCompleted = Math.max(0, Math.min(safeTotal, rawCompleted));
      const rawStep = Number(ckpt.snapshot_step ?? ckpt.snapshotStep ?? 0);
      const restoredStep = Math.max(
        0,
        Math.min(safeTotal, rawStep > 0 ? rawStep : restoredIdx),
      );

      stopTimers();
      node._iseqPromptInFlight = false;
      node._iseqSawExecuting = false;
      node._iseqMode = MODE.IDLE;
      node._iseqHold = false;
      node._iseqHoldIndex = 0;
      node._iseqResumeIndex = null;
      node._iseqIsFinished = false;
      node._iseqMismatchMessage = "";
      node._iseqCheckpointHint = "";
      node._iseqCheckpoint = ckpt;
      if (loaded) {
        if (!(keepArmEpoch && node._iseqResumeArm.isArmedFor(ckpt))) {
          node._iseqResumeArm.arm(ckpt);
        }
      } else node._iseqResumeArm.noteRestoreLoaded(ckpt);
      syncArmMirror();
      node._iseqInterrupted = false;
      node._iseqManualStepped = false;
      node._iseqSnapshotMarkerStep = restoredStep;
      node._iseqTotal = safeTotal;
      if (Array.isArray(ckpt.slot_counts) && ckpt.slot_counts.some((c) => Number(c) > 0)) {
        node._iseqSlotCounts = [0, 1, 2, 3, 4].map((i) =>
          Math.max(0, Math.floor(Number(ckpt.slot_counts[i]) || 0)),
        );
      }
      node._setIndex(restoredIdx, { allowZero: true });
      node._iseqCompletedCount = restoredCompleted;
      const saverUid = ckpt.members?.savers?.[0] || "";
      const saverLast = (saverUid && ckpt.savers?.[saverUid]?.last_image?.filename) || "";
      node._currentFilename = ckpt.filename || saverLast || "";
      return { restoredIdx, restoredCompleted, restoredStep, restoredTotal: safeTotal };
    };

    const applyInterruptedStateWithoutCheckpoint = (viewData) => {
      if (!viewData || typeof viewData !== "object") return false;
      const total = Math.max(0, Math.floor(Number(viewData.total ?? 0) || 0));
      const idx = queueLogic.clampIndex(viewData.index ?? 0, total || 999999, { allowZero: true });
      stopTimers();
      node._iseqPromptInFlight = false;
      node._iseqSawExecuting = false;
      node._iseqMode = MODE.IDLE;
      node._iseqTotal = total;
      if (Array.isArray(viewData.slotCounts)) {
        node._iseqSlotCounts = [0, 1, 2, 3, 4].map((i) =>
          Math.max(0, Math.floor(Number(viewData.slotCounts[i]) || 0)),
        );
      }
      node._iseqCompletedCount = Math.max(
        0,
        Math.min(
          total || 999999,
          Number(viewData.completedCount ?? viewData.completed_count ?? 0) || 0,
        ),
      );
      node._iseqSnapshotMarkerStep = 0;
      node._iseqIsFinished = Boolean(viewData.isFinished ?? viewData.is_finished);
      node._iseqHold = Boolean(
        viewData.hold || viewData.holdType === "last" || viewData.holdType === "next",
      );
      node._iseqHoldIndex = node._iseqHold
        ? Math.max(1, Math.floor(Number(viewData.holdIndex) || idx || 1))
        : 0;
      node._iseqResumeIndex = viewData.resumeIndex != null ? Number(viewData.resumeIndex) : null;
      node._currentFilename = String(viewData.filename || "");
      node._iseqCheckpoint = null;
      node._iseqResumeArm.disarm({ clearCheckpoint: true });
      syncArmMirror();
      node._iseqInterrupted = String(viewData.status || "").toUpperCase() === "INTERRUPT";
      node._iseqManualStepped = false;
      node._iseqMismatchMessage = "";
      node._iseqCheckpointHint = "";
      node._setIndex(idx, { allowZero: true });
      return true;
    };

    const recheckMismatchWhenSequenceChanges = (seqState) => {
      const ckpt = node._iseqCheckpoint;
      if (!ckpt) {
        node._iseqMismatchMessage = "";
        node._iseqCheckpointHint = "";
        return false;
      }
      const confirmed = node._iseqConfirmMemory.isConfirmed(ckpt, seqState);
      const check = queueLogic.validateCheckpointAgainstSequence(ckpt, {
        ...seqState,
        confirmed,
      });
      // Display only, per member Loader: a pending list hints the same for
      // every slot, whether clearing it moved the effective total or not.
      const notice = checkpointDisplayNotice({
        check,
        plan: planCheckpointRestore(ckpt, seqState),
        checkpoint: ckpt,
        confirmed,
      });
      if (!notice.mismatchMessage && !notice.checkpointHint && check.valid) {
        // A sequence resync never resets progress or the arm while a run is live.
        const idle = node._iseqMode === MODE.IDLE && !node._iseqPromptInFlight;
        const hadNotice = Boolean(node._iseqMismatchMessage || node._iseqCheckpointHint);
        if (idle && hadNotice && node._iseqResumeArm.isArmedFor(ckpt)) {
          applyRestoredSnapshotState(ckpt, seqState.total || ckpt.total, { keepArmEpoch: true });
        }
        node._iseqMismatchMessage = "";
        node._iseqCheckpointHint = "";
        return true;
      }
      node._iseqMismatchMessage = notice.mismatchMessage || (notice.checkpointHint ? "" : MSG_SEQ_MISMATCH);
      node._iseqCheckpointHint = notice.checkpointHint;
      return false;
    };

    const readSingleSlotData = async (slotIndex, allowPendingReload = false, memberLoader = null) => {
      const source = getSlotSource(node, slotIndex);
      const origin = memberLoader || source.origin;
      if (!origin) {
        return {
          files: [], count: 0, loaderState: null, externalBatch: false,
          kind: source.kind, unsupportedType: source.unsupportedType,
        };
      }

      const ownLoader = isOwnSeqLoader(origin);
      // The member Loader is the wired source; classify by its connected
      // output name, with output_method as the restore-time fallback.
      const { kind, unsupportedType } = source.origin === origin
        ? source
        : classifyQueuerSlotSource({
            ownLoader,
            outputMethod: (origin.widgets || [])
              .find((w) => w?.name === "output_method")?.value || "",
          });
      if (kind === "unsupported") {
        return {
          files: [], count: 0, loaderState: null, externalBatch: false,
          kind, unsupportedType,
        };
      }
      const loaderState =
        ownLoader && typeof origin.getLoaderCheckpointState === "function"
          ? origin.getLoaderCheckpointState()
          : null;
      const snap =
        ownLoader && typeof origin.getSequenceSnapshot === "function"
          ? origin.getSequenceSnapshot()
          : null;

      if (ownLoader) {
        const hasActiveSeq = Boolean(
          loaderState?.hasActiveSequence ||
            (Array.isArray(snap?.items) && snap.items.length > 0) ||
            (Array.isArray(snap?.files) && snap.files.length > 0) ||
            String(snap?.directory || "").trim(),
        );
        const hasReloadPending = Boolean(
          loaderState?.canReload || origin.hasReloadableSequence?.(),
        );

        if (
          !allowPendingReload &&
          !hasActiveSeq &&
          (loaderState?.isClearedPermanently || hasReloadPending)
        ) {
          return { files: [], count: 0, loaderState, externalBatch: false, kind, unsupportedType };
        }

        const snapItems =
          Array.isArray(snap?.items) && snap.items.length > 0
            ? snap.items
            : Array.isArray(snap?.files) && snap.files.length > 0
              ? snap.files
              : hasActiveSeq && Array.isArray(loaderState?.files) && loaderState.files.length > 0
                ? loaderState.files
                : [];

        if (snapItems.length > 0) {
          return { files: snapItems, count: snapItems.length, loaderState, externalBatch: false, kind, unsupportedType };
        }

        const dir = String(
          snap?.directory || (hasActiveSeq ? loaderState?.directory : "") || "",
        ).trim();
        if (dir) {
          try {
            const res = await listImages({
              dir,
              types: snap?.fileTypes || snap?.file_types || loaderState?.fileTypes || "all",
              subdirs: Boolean(
                snap?.includeSubfolders ??
                  snap?.include_subfolders ??
                  loaderState?.includeSubfolders,
              ),
              sort: snap?.sortOrder || snap?.sort_order || loaderState?.sortOrder || "natural",
            });
            const files =
              Array.isArray(res?.items) && res.items.length > 0
                ? res.items
                : Array.isArray(res?.files)
                  ? res.files
                  : [];
            return { files, count: files.length, loaderState, externalBatch: false, kind, unsupportedType };
          } catch (_) {}
        }

        return { files: [], count: 0, loaderState, externalBatch: false, kind, unsupportedType };
      }

      const reportedCount = Math.max(
        0,
        Math.floor(Number(origin?._iseqBatchCount ?? origin?.batchCount ?? 0) || 0),
      );
      const ckptSlotArr = node._iseqCheckpoint?.slot_counts || node._iseqCheckpoint?.slotCounts;
      const ckptSlotCnt = Math.max(0, Math.floor(Number(ckptSlotArr?.[slotIndex]) || 0));
      const count = reportedCount > 0 ? reportedCount : ckptSlotCnt;
      // Third-party IMAGE counts as a tensor batch, STRING as a sequence
      // list; idle has no payload, so both count by report/checkpoint and
      // the first executed slot_counts corrects them.
      return {
        files: count > 0 ? Array.from({ length: count }, () => "__image_input__") : [],
        count,
        loaderState: null,
        externalBatch: true,
        kind,
        unsupportedType,
      };
    };

    const syncLoaderSnapshotFromEvent = async (detail = {}) => {
      if (node._iseqDisposed || node._iseqRejectedDuplicate) return;
      const activeQueuer = findActiveQueuerNode(node);
      if (!activeQueuer || activeQueuer !== node) return;
      const connectedLoaders = findConnectedLoaderNodes(node);
      const targetLoader =
        connectedLoaders.find(
          (ln) => detail?.nodeUid && readNodeUid(ln, "loader") === detail.nodeUid,
        ) ||
        connectedLoaders.find(
          (ln) => detail?.nodeId != null && String(ln.id) === String(detail.nodeId),
        ) ||
        null;
      if (!targetLoader) return;
      const entry = buildLoaderSnapshotEntry(
        targetLoader,
        node._iseqTotal,
        queueLogic.clampIndex(node._getIndex(), node._iseqTotal, { allowZero: false }) || 1,
      );
      await writeSnapshotSectionState(
        node,
        HUB_SECTIONS.LOADER,
        entry.node_uid,
        entry,
        targetLoader,
      );
    };

    const syncSequenceFromLoader = async ({
      allowPendingReload = false,
      persistLoader = false,
      eventDetail = null,
      authoritative = false,
    } = {}) => {
      if (node._iseqDisposed || node._iseqRejectedDuplicate) return null;
      // A sequence resync never rewrites the bounds of a live run.
      if (node._iseqMode === MODE.AUTO_RUNNING || node._iseqMode === MODE.STOPPING) {
        return null;
      }
      const members = computeMembers(node.graph, node);
      const slots = await Promise.all([
        readSingleSlotData(0, allowPendingReload, members.loaders.get(1)?.node || null),
        readSingleSlotData(1, allowPendingReload, members.loaders.get(2)?.node || null),
        readSingleSlotData(2, allowPendingReload, members.loaders.get(3)?.node || null),
        readSingleSlotData(3, allowPendingReload, members.loaders.get(4)?.node || null),
        readSingleSlotData(4, allowPendingReload, members.loaders.get(5)?.node || null),
      ]);
      if (
        node._iseqDisposed ||
        node._iseqMode === MODE.AUTO_RUNNING ||
        node._iseqMode === MODE.STOPPING
      ) {
        return null;
      }

      const readSlotCounts = slots.map((s) => s.count);
      const slotFiles = slots.map((s) => s.files);
      // A restore, connection, or remount resync must not collapse the
      // total under interrupted progress when a still-connected slot
      // cannot be resolved right now (external passthrough source, a
      // Loader still restoring). Sequence-changed and Rescan resyncs are
      // authoritative and may drop a slot to zero.
      const connectedSlots = [1, 2, 3, 4, 5].map((slot) => {
        const input = (node.inputs || []).find(
          (inp) => inp?.name === queuerSlotInputName(slot),
        );
        return Boolean(
          input &&
            (input.link != null ||
              (Array.isArray(input.links) && input.links.some((id) => id != null))),
        );
      });
      node._iseqSlotKinds = slots.map((slot) => slot.kind || "empty");
      node._iseqSlotWarning = slots
        .map((slot, i) => slot.kind === "unsupported"
          ? `Slot ${i + 1}: unsupported input type (${slot.unsupportedType}).` : "")
        .filter(Boolean)
        .join(" ");
      const hasProgress = queuerProgressIsNonEmpty({
        completedCount: node._iseqCompletedCount,
        index: node._getIndex(),
        interrupted: node._iseqInterrupted,
        isFinished: node._iseqIsFinished,
        hold: node._iseqHold,
        checkpoint: node._iseqCheckpoint,
      });
      const slotCounts = authoritative
        ? readSlotCounts
        : preserveUnresolvedSlotCounts({
            slotCounts: readSlotCounts,
            previousSlotCounts: node._iseqSlotCounts,
            connectedSlots,
            hasProgress,
          });
      for (let i = 0; i < 5; i += 1) {
        if (slotCounts[i] > readSlotCounts[i] && slotFiles[i].length === 0) {
          slotFiles[i] = node._iseqSlotFiles?.[i] || [];
        }
      }
      const primaryFiles = slotFiles.find((arr) => arr.length > 0) || [];
      // Prompt slot count folds into the longest-slot total; slot_counts
      // stays five-wide for snapshot compatibility.
      let promptCount = 0;
      const promptLoaderNode = members.promptLoader?.node || null;
      if (promptLoaderNode) {
        promptCount = Math.max(0, Math.floor(Number(promptLoaderNode._iseqPromptTotal) || 0));
        if (!promptCount) {
          const dirWidget = (promptLoaderNode.widgets || []).find((w) => w?.name === "prompt_directory");
          const dir = String(dirWidget?.value || "").trim();
          if (dir) {
            const res = await listPrompts(dir);
            if (res?.ok) promptCount = Math.max(0, Math.floor(Number(res.total) || 0));
          }
        }
      }
      node._iseqPromptCount = promptCount;
      const maxTotalLimit = getTotalLimit();
      const effectiveTotal = queueLogic.computeEffectiveMaxTotal(
        [...slotCounts, promptCount], maxTotalLimit);
      const loaderState = slots.find((s) => s.loaderState)?.loaderState || null;
      const hasExternalBatchInput = slots.some((s) => s.externalBatch);

      const ckpt = node._iseqCheckpoint;
      const ckptSlotCounts = Array.isArray(ckpt?.slot_counts)
        ? [0, 1, 2, 3, 4].map((i) => Math.max(0, Math.floor(Number(ckpt.slot_counts[i]) || 0)))
        : null;
      // While member Loaders are still restoring, an empty read must not erase
      // the checkpoint display; the sequence-changed resync corrects it.
      const preserveCheckpoint =
        effectiveTotal === 0 && ckpt && Number(ckpt.total) > 0 &&
        !slotCounts.some((c) => c > 0);
      node._iseqSlotCounts =
        preserveCheckpoint && ckptSlotCounts?.some((c) => c > 0) ? ckptSlotCounts : slotCounts;
      node._iseqBackendTruncated =
        maxTotalLimit > 0 && queueLogic.longestSlot(slotCounts) > maxTotalLimit;
      node._iseqSlotFiles = slotFiles;
      node._iseqFiles = primaryFiles;
      node._iseqMaxTotalLimit = maxTotalLimit;

      const hasAnyLoaderInput = slotCounts.some((c) => c > 0) || promptCount > 0 || Boolean(loaderState);
      if (preserveCheckpoint) {
        node._iseqTotal = Math.floor(Number(ckpt.total) || 0);
      } else if (
        effectiveTotal > 0 ||
        !node._iseqCheckpointLoaded ||
        hasAnyLoaderInput ||
        allowPendingReload
      ) {
        node._iseqTotal = effectiveTotal;
      }

      const loaderSections = findConnectedLoaderNodes(node).map((ln) =>
        buildLoaderSnapshotEntry(ln, effectiveTotal, 1),
      );
      const stateObj = {
        files: primaryFiles,
        loaderSections,
        total: node._iseqTotal,
        slotCounts: node._iseqSlotCounts,
        slotKinds: node._iseqSlotKinds,
        promptCount,
        slotWarning: node._iseqSlotWarning,
        slotFiles,
        maxTotal: maxTotalLimit,
        maxTotalLimit,
        longestSlot: queueLogic.longestSlot(slotCounts),
        totalCapped: maxTotalLimit > 0 && queueLogic.longestSlot(slotCounts) > maxTotalLimit,
        loaderState,
        rawTotal: effectiveTotal,
        checkpointPreserved: preserveCheckpoint,
        hasExternalBatchInput,
        allowAfterClearReload: allowPendingReload,
      };

      recheckMismatchWhenSequenceChanges(stateObj);
      pushView();

      // A Loader Clear already writes its own section; persisting it again
      // here rewrote the whole snapshot a second time and made Clear feel
      // slow in multi-node workflows. Other sequence changes still persist.
      const loaderCleared = ["cleared", "prompts_cleared"].includes(eventDetail?.reason);
      if (persistLoader && !loaderCleared && (effectiveTotal > 0 || hasAnyLoaderInput)) {
        await syncLoaderSnapshotFromEvent(eventDetail);
      }

      return stateObj;
    };
    node._iseqSyncSequence = syncSequenceFromLoader;

    const confirmGradedMatch = (check) => {
      if (!check.needsConfirm) return check.valid;
      const accepted = typeof window !== "undefined" && typeof window.confirm === "function"
        ? window.confirm(`ImageSequencer: ${check.reason}`)
        : false;
      return accepted;
    };

    // Member Loaders only; a pending list is graded as a candidate, never as loaded.
    const planCheckpointRestore = (ckpt, seqState) => {
      const sections = Array.isArray(seqState?.loaderSections) ? seqState.loaderSections : [];
      return planCheckpointLoaderRestore(
        ckpt,
        findConnectedLoaderNodes(node).map((loader, index) => {
          const nodeUid = readNodeUid(loader, "loader");
          const entry = sections.find(
            (section) => String(section?.node_uid || section?.nodeUid || "") === nodeUid,
          ) || sections[index] || null;
          return {
            nodeUid,
            active: entry && !entry.pending ? entry : null,
            pending: entry?.pending ? entry : null,
            // Prompt state rides the same entry, pending image or not.
            prompt: entry,
          };
        }),
      );
    };

    const resolveCheckpointSequenceState = async (ckpt) => {
      let seqState = await syncSequenceFromLoader({ allowPendingReload: false });
      if (!seqState || node._iseqDisposed) {
        return { ok: false, reloaded: false, seqState, reason: MSG_SEQ_MISMATCH };
      }
      // Grade active and pending lists first; a blocked or declined plan reloads nothing.
      const plan = planCheckpointRestore(ckpt, seqState);
      if (plan.action === "blocked") {
        return { ok: false, reloaded: false, seqState, reason: plan.reason, plan };
      }
      // A confirmation persisted in the snapshot answers the same dialog
      // after refresh/reopen; only a changed manifest asks again.
      const alreadyConfirmed = node._iseqConfirmMemory.isConfirmed(ckpt, seqState);
      const confirmed = alreadyConfirmed || (plan.action === "confirm" &&
        confirmGradedMatch({ needsConfirm: true, reason: plan.reason }));
      if (plan.action === "confirm" && !confirmed) {
        return { ok: false, reloaded: false, seqState, reason: plan.reason, plan };
      }
      // Reload only the planned pending lists, exactly like each Reload button.
      let reloaded = false;
      for (const uid of plan.reloadNodeUids) {
        const loader = findConnectedLoaderNodes(node).find(
          (candidate) => readNodeUid(candidate, "loader") === uid,
        );
        const restored = loader && typeof loader.onReloadSequenceClicked === "function"
          ? Boolean(await loader.onReloadSequenceClicked())
          : false;
        if (!restored || node._iseqDisposed) {
          return {
            ok: false,
            reloaded,
            seqState,
            reason: CHECKPOINT_SEQUENCE_NOT_FOUND,
            plan,
          };
        }
        reloaded = true;
      }
      if (reloaded) {
        seqState = await syncSequenceFromLoader({ allowPendingReload: false });
        if (!seqState || node._iseqDisposed) {
          return { ok: false, reloaded, seqState, reason: MSG_SEQ_MISMATCH, plan };
        }
      }
      // The flag also restores pending prompts once the graded plan has
      // passed; a permanent prompt clear never reaches here (the plan
      // blocks it), and a planned pending restore that fails blocks too
      // instead of resuming promptless.
      let promptsRestored = false;
      const plannedPromptUids = new Set(plan.promptReloadNodeUids || []);
      for (const loader of findConnectedLoaderNodes(node)) {
        const uid = readNodeUid(loader, "loader");
        const restored = typeof loader.restorePendingPrompts === "function"
          ? Boolean(await loader.restorePendingPrompts())
          : false;
        if (restored) promptsRestored = true;
        if (plannedPromptUids.has(uid) && !restored) {
          return {
            ok: false,
            reloaded,
            seqState,
            reason: "Pending prompts could not be restored; checkpoint cannot resume. Reload the prompts or Reset.",
            plan,
          };
        }
      }
      if (promptsRestored) {
        reloaded = true;
        seqState = await syncSequenceFromLoader({ allowPendingReload: false });
        if (!seqState || node._iseqDisposed) {
          return { ok: false, reloaded, seqState, reason: MSG_SEQ_MISMATCH, plan };
        }
      }
      // Totals and slots are rechecked against the now-active sequences.
      const check = queueLogic.validateCheckpointAgainstSequence(ckpt, {
        ...seqState,
        confirmed,
      });
      if (check.valid) {
        if (confirmed && node._iseqConfirmMemory.record(ckpt, seqState)) {
          void persistQueuerSectionSnapshot({ action: "checkpoint_confirm" });
        }
        return { ok: true, reloaded, seqState, confirmed, plan };
      }
      if (check.needsConfirm && (alreadyConfirmed || confirmGradedMatch(check))) {
        if (node._iseqConfirmMemory.record(ckpt, seqState)) {
          void persistQueuerSectionSnapshot({ action: "checkpoint_confirm" });
        }
        return { ok: true, reloaded, seqState, confirmed: true, plan };
      }
      return { ok: false, reloaded, seqState, reason: check.reason || MSG_SEQ_MISMATCH, plan };
    };

    const readInterruptedFallbackState = async (mode) => {
      const nodeKey = buildNodeStateKey(node, HUB_SECTIONS.QUEUER);
      const secView = await readSnapshotSectionState(node, HUB_SECTIONS.QUEUER, nodeKey);
      if (secView && typeof secView === "object" && (secView.total > 0 || secView.index > 0)) {
        return {
          index: secView.index ?? 0,
          completedCount: secView.completed ?? secView.completed_count ?? 0,
          total: secView.total ?? 0,
          slotCounts: secView.slot_counts ?? [0, 0, 0, 0, 0],
          isFinished: String(secView.status || "").toUpperCase() === "FINISHED",
          status: secView.status || "",
          activePromptId: secView.active_prompt_id || secView.activePromptId || "",
          runId: secView.run_id || secView.runId || "",
          filename: "",
        };
      }
      // Adoption may have replaced the UID during the section read; rekey the view reads.
      const freshKey = buildNodeStateKey(node, HUB_SECTIONS.QUEUER);
      if (mode === HUB_RESTORE_MODES.RELOAD || mode === HUB_RESTORE_MODES.UNSAVED_REOPEN) {
        const reloadView = readReloadTransientState(node, HUB_SECTIONS.QUEUER, freshKey);
        if (reloadView) return reloadView;
      }
      if (mode === HUB_RESTORE_MODES.SAVED_REOPEN) {
        const savedView = restoreSavedWorkflowViewState(node, HUB_SECTIONS.QUEUER);
        if (savedView) return savedView;
      }
      return null;
    };

    const runHubCheckpointLoad = async (token, { keepIdle = true } = {}) => {
      // A live run adopted after a workflow switch outranks every restore.
      if (await adoptRunSession()) return node._iseqCheckpoint;
      // A load started before the flag, save, Reset, or Queue All must not
      // land afterwards and disarm the resume or reset a live run.
      const stale = () =>
        node._iseqDisposed ||
        !node._iseqResumeArm.restoreLoadIsCurrent(token) ||
        node._iseqMode === MODE.AUTO_RUNNING ||
        node._iseqMode === MODE.STOPPING ||
        node._iseqPromptInFlight;
      const identityKey = () =>
        `${resolveWorkflowIdentity(node, { createIfMissing: false }).workflow_uid}:` +
        `${readNodeUid(node, "queuer")}`;
      // Progress already on this node outranks a restore re-read: a
      // remount or configure refire (wheel zoom rebuilding the node DOM)
      // must never regress interrupted work or reset it on a miss.
      const existingProgress = () => ({
        completedCount: node._iseqCompletedCount,
        index: node._getIndex(),
        total: node._iseqTotal,
        interrupted: node._iseqInterrupted,
        isFinished: node._iseqIsFinished,
        hold: node._iseqHold,
        checkpoint: node._iseqCheckpoint,
      });

      // Identity settles first; an empty read before adoption must never clear progress.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await waitForSnapshotIdentity(node);
        if (stale()) return node._iseqCheckpoint;
        const before = identityKey();
        if (before.startsWith(":")) return null;
        const ckpt = await loadCheckpointSnapshot({ node });
        if (stale()) return node._iseqCheckpoint;
        // Adoption landed mid-read, so the empty result belongs to the old identity.
        if (identityKey() !== before && attempt === 0) continue;
        // Unsaved reopen: live Queuer params win over the widget values.
        const liveQueuerSection = await syncMemberParams(node, HUB_SECTIONS.QUEUER);
        // A persisted graded-match confirmation answers the dialog again
        // after refresh/reopen, so the same moved sequence is not re-asked.
        if (liveQueuerSection?.checkpoint_confirm) {
          node._iseqConfirmMemory.restore(liveQueuerSection.checkpoint_confirm);
        }
        if (stale()) return node._iseqCheckpoint;

        if (ckpt && typeof ckpt === "object") {
          if (queuerRestoreWouldRegress(existingProgress(), ckpt)) {
            // Keep the checkpoint for the flag, keep the live progress.
            node._iseqCheckpoint = ckpt;
            node._iseqResumeArm.noteRestoreLoaded(ckpt);
            syncArmMirror();
            pushView();
            return node._iseqCheckpoint;
          }
          const plan = queuerRestorePlan({ checkpoint: ckpt });
          applyRestoredSnapshotState(ckpt, plan.total, { loaded: false });
          pushView();
          // Recheck now that the persisted confirmation is restored, so a
          // confirmed moved sequence shows no repeat hint after reopen.
          void syncSequenceFromLoader({ allowPendingReload: false });
          emitToMembers(HUB_EVENTS.RESTORE_SNAPSHOT_STATE, {
            nodeId: node.id,
            checkpointId: ckpt.checkpoint_id || "",
            checkpoint: ckpt,
            index: node._getIndex(),
            current: node._iseqSnapshotMarkerStep,
            snapshotStep: node._iseqSnapshotMarkerStep,
            completed: node._iseqCompletedCount,
            completedCount: node._iseqCompletedCount,
            total: node._iseqTotal,
            waitingQueueAll: true,
            timer: ckpt.timer || null,
            timers: ckpt.timers || null,
            members: ckpt.members || null,
            loader: ckpt.loader || null,
            viewer: ckpt.viewer || null,
            saver: ckpt.saver || null,
            source_labels: ckpt.source_labels || null,
            sourceLabels: ckpt.source_labels || null,
          });
          return node._iseqCheckpoint;
        }

        // The live section is authoritative in every restore mode, like Timer and Viewer.
        const interruptedView = await readInterruptedFallbackState(
          getWorkflowRestoreMode(node),
        );
        if (stale()) return node._iseqCheckpoint;
        if (identityKey() !== before && attempt === 0) continue;
        if (
          String(interruptedView?.status || "").toUpperCase() === "RUNNING" &&
          (await adoptRunSession({ fromSection: interruptedView }))
        ) {
          return node._iseqCheckpoint;
        }
        const plan = queuerRestorePlan({ interrupted: interruptedView });
        if (plan.source === "interrupted") {
          if (queuerRestoreWouldRegress(existingProgress(), interruptedView)) {
            pushView();
            return node._iseqCheckpoint;
          }
          if (applyInterruptedStateWithoutCheckpoint(interruptedView)) {
            pushView();
            return null;
          }
        }
        break;
      }

      if (queuerProgressIsNonEmpty(existingProgress())) {
        // Section and checkpoint miss never overwrite non-empty progress.
        pushView();
        return node._iseqCheckpoint;
      }
      if (keepIdle) {
        resetToFreshInitialState();
      } else {
        node._iseqCheckpoint = null;
        node._iseqResumeArm.disarm({ clearCheckpoint: true });
        syncArmMirror();
      }
      pushView();
      return node._iseqCheckpoint;
    };

    // Same-epoch loads share one flight; configure forces a fresh read after identity restore.
    const loadHubCheckpoint = ({ keepIdle = true, force = false } = {}) => {
      const inFlight = node._iseqCheckpointLoadPromise;
      if (
        inFlight &&
        !force &&
        node._iseqCheckpointLoadToken?.epoch === node._iseqResumeArm.epoch
      ) {
        return inFlight;
      }
      const token = node._iseqResumeArm.beginRestoreLoad();
      node._iseqCheckpointLoadToken = token;
      const promise = runHubCheckpointLoad(token, { keepIdle }).finally(() => {
        if (token.seq === node._iseqResumeArm.loadSeq) {
          node._iseqRestoreSettled = true;
          pushView();
        }
        if (node._iseqCheckpointLoadPromise === promise) {
          node._iseqCheckpointLoadPromise = null;
          node._iseqCheckpointLoadToken = null;
        }
      });
      node._iseqCheckpointLoadPromise = promise;
      return promise;
    };
    node._iseqLoadHubCheckpoint = loadHubCheckpoint;

    const persistQueuerSectionSnapshot = async (extra = {}) => {
      captureTransientAndSavedView();
      const wfId = resolveWorkflowIdentity(node, { createIfMissing: true });
      if (!wfId.workflow_uid) return;
      const nodeKey = buildNodeStateKey(node, HUB_SECTIONS.QUEUER);
      await writeSnapshotSectionState(
        node,
        HUB_SECTIONS.QUEUER,
        nodeKey,
        {
          node_id: String(node.id ?? ""),
          index: node._getIndex(),
          completed_count: node._iseqCompletedCount,
          total: node._iseqTotal,
          slot_counts: [...node._iseqSlotCounts],
          hold: Boolean(node._iseqHold),
          hold_mode: node._iseqHold ? "current" : "",
          hold_index: node._iseqHoldIndex || 0,
          snapshot_step: node._iseqCheckpoint ? node._iseqSnapshotMarkerStep : 0,
          status: node._iseqIsFinished
            ? "FINISHED"
            : node._iseqInterrupted
              ? "INTERRUPT"
              : node._iseqMode === MODE.AUTO_RUNNING || node._iseqMode === MODE.STOPPING
                ? "RUNNING"
                : "IDLE",
          active_prompt_id: node._iseqActivePromptId || "",
          run_id: node._iseqRunId || "",
          ...(node._iseqConfirmMemory?.serialize()
            ? { checkpoint_confirm: node._iseqConfirmMemory.serialize() }
            : {}),
          ...extra,
        },
        node,
      );
    };

    // Hold is one switch locking the current frame for manual parameter reruns.
    const holdPayload = (action, extra = {}) => {
      const index = queueLogic.clampIndex(
        node._iseqHoldIndex || node._getIndex() || node._iseqCompletedCount || 1,
        node._iseqTotal || 1,
        { allowZero: false },
      );
      const slotIndices = queueLogic.slotIndicesForStep(index, node._iseqSlotCounts);
      return {
        nodeId: node.id,
        action,
        hold: Boolean(node._iseqHold),
        holdRerun: action === "rerun",
        isRepeatRun: action === "rerun",
        kind: "hold",
        holdMode: node._iseqHold ? "current" : null,
        hold_mode: node._iseqHold ? "current" : null,
        index,
        current: index,
        completed: node._iseqCompletedCount,
        completedCount: node._iseqCompletedCount,
        total: node._iseqTotal,
        slotIndices,
        slot_indices: slotIndices,
        ...extra,
      };
    };

    const enterHold = () => {
      if (
        node._iseqDisposed ||
        node._iseqRejectedDuplicate ||
        node._iseqHold ||
        node._iseqPromptInFlight ||
        node._iseqMode === MODE.AUTO_RUNNING ||
        node._iseqMode === MODE.STOPPING ||
        node._iseqTotal <= 0
      ) {
        return;
      }
      const current = node._iseqIsFinished
        ? node._iseqTotal
        : node._getIndex() || node._iseqCompletedCount || 1;
      node._iseqHold = true;
      node._iseqHoldIndex = queueLogic.clampIndex(current, node._iseqTotal, {
        allowZero: false,
      });
      node._iseqResumeIndex = null;
      node._setIndex(node._iseqHoldIndex, { allowZero: false });
      pushView();
      persistQueuerSectionSnapshot({ action: "hold_enter" });
      emitToMembers(HUB_EVENTS.HOLD_CHANGE, holdPayload("enter"));
    };

    const releaseHold = () => {
      if (node._iseqDisposed || !node._iseqHold) return;
      const index = queueLogic.clampIndex(
        node._iseqHoldIndex || node._getIndex() || 1,
        node._iseqTotal || 1,
        { allowZero: false },
      );
      node._iseqHold = false;
      node._iseqHoldIndex = 0;
      node._iseqResumeIndex = null;
      node._setIndex(index, { allowZero: false });
      pushView();
      persistQueuerSectionSnapshot({ action: "hold_release" });
      emitToMembers(HUB_EVENTS.HOLD_CHANGE, holdPayload("release", { index, current: index }));
    };

    const finishRun = () => {
      stopTimers();
      endRunSession();
      node._iseqPromptInFlight = false;
      node._iseqSawExecuting = false;
      node._iseqMode = MODE.IDLE;
      node._iseqCompletedCount = node._iseqTotal;
      node._iseqIsFinished = true;
      node._iseqInterrupted = false;
      node._iseqManualStepped = false;
      pushView();
      persistQueuerSectionSnapshot({ action: "queue_end" });
      emitToMembers(HUB_EVENTS.QUEUE_END, {
        nodeId: node.id,
        total: node._iseqTotal,
        completed: node._iseqCompletedCount,
        completedCount: node._iseqCompletedCount,
      });
      node._iseqActivePromptId = "";
      node._iseqRunId = "";
    };

    const interruptRun = (reason = "stopped") => {
      stopTimers();
      endRunSession();
      node._iseqPromptInFlight = false;
      node._iseqSawExecuting = false;
      const wasBusy =
        node._iseqMode === MODE.AUTO_RUNNING || node._iseqMode === MODE.STOPPING;
      node._iseqMode = MODE.IDLE;
      if (wasBusy) {
        node._iseqInterrupted = true;
        node._iseqManualStepped = false;
        // The current frame finished before the stop took effect.
        node._iseqCompletedCount = Math.max(
          node._iseqCompletedCount,
          Math.min(node._iseqTotal, node._getIndex()),
        );
      }
      pushView();
      if (wasBusy) {
        persistQueuerSectionSnapshot({ action: "queue_interrupt", reason });
        emitToMembers(HUB_EVENTS.QUEUE_INTERRUPT, {
          nodeId: node.id,
          total: node._iseqTotal,
          completed: node._iseqCompletedCount,
          completedCount: node._iseqCompletedCount,
          current: node._getIndex(),
          reason,
        });
      }
      node._iseqActivePromptId = "";
      node._iseqRunId = "";
    };

    const handleClaimedExecEvent = (type, promptId) => {
      if (!promptId || node._iseqDisposed) return;
      // A finished claim that is no longer the active prompt is a duplicate
      // terminal (or the executing-event fallback already committed it).
      const claim = promptClaims.claimOf(promptId);
      if (
        claim?.state === "finished" &&
        promptId !== node._iseqActivePromptId &&
        promptId !== node._iseqHoldPromptId &&
        promptId !== node._iseqManualPromptId
      ) {
        return;
      }
      if (type === "execution_start") {
        queuerRunSessions.noteStarted(promptId);
        promptClaims.markState(promptId, "running");
        emitPromptClaimed(promptId, "started", {
          kind:
            promptId === node._iseqHoldPromptId
              ? "hold"
              : promptId === node._iseqManualPromptId
                ? "manual"
                : "queue_all",
          startedAt: Date.now(),
        });
        return;
      }
      if (type === "execution_success") {
        queuerRunSessions.noteTerminal(promptId, type);
        if (promptId === node._iseqHoldPromptId || node._iseqHold) {
          commitCurrentStepDone(promptId);
          return;
        }
        if (promptId === node._iseqManualPromptId) {
          promptClaims.finish(promptId);
          emitPromptClaimed(promptId, "finished", { kind: "manual", outcome: "success" });
          node._iseqManualPromptId = "";
          pushView();
          return;
        }
        if (node._iseqMode === MODE.STOPPING) {
          promptClaims.finish(promptId);
          emitPromptClaimed(promptId, "finished", { outcome: "success" });
          node._iseqPromptInFlight = false;
          interruptRun("stopped_after_step");
          return;
        }
        if (
          node._iseqMode === MODE.AUTO_RUNNING &&
          (node._iseqPromptInFlight || promptId === node._iseqActivePromptId)
        ) {
          commitCurrentStepDone(promptId);
        }
        return;
      }
      if (type === "execution_error" || type === "execution_interrupted") {
        queuerRunSessions.noteTerminal(promptId, type);
        const kind =
          promptId === node._iseqHoldPromptId
            ? "hold"
            : promptId === node._iseqManualPromptId
              ? "manual"
              : "queue_all";
        promptClaims.finish(promptId);
        emitPromptClaimed(promptId, "finished", { kind, outcome: type });
        if (kind === "hold") node._iseqHoldPromptId = "";
        if (kind === "manual") node._iseqManualPromptId = "";
        node._iseqPromptInFlight = false;
        if (kind === "queue_all") interruptRun("execution_abort");
        else pushView();
      }
    };

    const replayBufferedExecEvents = (promptId) => {
      const buffered = node._iseqRecentExecEvents.filter((evt) => evt.promptId === promptId);
      node._iseqRecentExecEvents = node._iseqRecentExecEvents.filter(
        (evt) => evt.promptId !== promptId,
      );
      for (const evt of buffered) {
        if (evt.type !== "execution_start") handleClaimedExecEvent(evt.type, promptId);
      }
    };

    const emitPromptClaimed = (promptId, phase, extra = {}) => {
      emitToMembers(
        HUB_EVENTS.PROMPT_CLAIMED,
        {
          nodeId: node.id,
          promptId,
          phase,
          kind: extra.kind || "queue_all",
          hold: Boolean(node._iseqHold),
          holdRerun: extra.kind === "hold",
          isRepeatRun: extra.kind === "hold",
          index: node._iseqHold ? node._iseqHoldIndex || node._getIndex() : node._getIndex(),
          current: node._getIndex(),
          completed: node._iseqCompletedCount,
          completedCount: node._iseqCompletedCount,
          total: node._iseqTotal,
          ...extra,
        },
        { promptId },
      );
    };

    const listQueueEntries = async () => {
      const queue = await comfyGetJson("/queue");
      return [
        ...(Array.isArray(queue?.queue_running) ? queue.queue_running : []),
        ...(Array.isArray(queue?.queue_pending) ? queue.queue_pending : []),
      ];
    };

    const submitClaimedPrompt = async () => {
      const submittedAt = Date.now();
      const expectedIndex = node._getIndex();
      const members = computeMembers(node.graph, node);
      const memberNodeUids = [...members.memberNodeUids];
      const beforeIds = new Set(
        (await listQueueEntries()).map((entry) => String(entry?.[1] || "")).filter(Boolean),
      );
      if (node._iseqDisposed || node._iseqMode !== MODE.AUTO_RUNNING) return "";

      // app.queuePrompt hides the prompt_id, so capture it at the api layer.
      const apiObj = app?.api || api;
      const originalQueuePrompt = apiObj?.queuePrompt;
      const captured = [];
      const matchesSubmit = (args) => {
        const body = args?.[1]?.output || args?.[1]?.prompt || null;
        if (!body || !promptContainsNode(body, node.id, "ImageSeqQueuer")) return false;
        const index = promptNodeInput(body, node.id, "index");
        return index == null || Number(index) === Number(expectedIndex);
      };
      let wrapper = null;
      if (typeof originalQueuePrompt === "function") {
        wrapper = async function (...args) {
          const result = await originalQueuePrompt.apply(this, args);
          const promptId = extractPromptId(result);
          if (promptId && matchesSubmit(args)) captured.push(promptId);
          return result;
        };
        try {
          apiObj.queuePrompt = wrapper;
        } catch (_) {
          wrapper = null;
        }
      }

      let result;
      try {
        result = await app.queuePrompt(0, 1);
      } finally {
        if (wrapper && apiObj.queuePrompt === wrapper) {
          apiObj.queuePrompt = originalQueuePrompt;
        }
      }

      let promptId = extractPromptId(result) || captured[0] || "";
      if (!promptId) {
        const fresh = (await listQueueEntries()).filter(
          (entry) => entry?.[1] && !beforeIds.has(String(entry[1])),
        );
        const hit = fresh.find(
          (entry) =>
            promptContainsNode(entry, node.id, "ImageSeqQueuer") &&
            Number(promptNodeInput(entry, node.id, "index") ?? expectedIndex) ===
              Number(expectedIndex),
        );
        promptId = hit ? String(hit[1]) : "";
      }
      if (!promptId) return "";

      registerPromptClaim(promptId, node._iseqRunId, {
        workflowUid: readWorkflowUid(node.graph),
        sourceNodeUid: readNodeUid(node, "queuer"),
        memberNodeUids,
        index: expectedIndex,
      });
      node._iseqActivePromptId = promptId;
      queuerRunSessions.noteSubmitted(runSessionKey(), promptId, { index: expectedIndex });
      if (!node._iseqDisposed) persistQueuerSectionSnapshot({ action: "queue_submit" });
      const started = node._iseqRecentExecEvents.find(
        (evt) => evt.promptId === promptId && evt.type === "execution_start",
      );
      emitPromptClaimed(promptId, started ? "started" : "submitted", {
        submittedAt,
        startedAt: started?.at || 0,
      });
      if (started) promptClaims.markState(promptId, "running");
      return promptId;
    };

    const parkDispatchUntilActive = () => {
      if (node._iseqParkedDispatchTimer) return;
      node._iseqParkedDispatchTimer = setInterval(() => {
        if (node._iseqDisposed || node._iseqMode !== MODE.AUTO_RUNNING) {
          clearInterval(node._iseqParkedDispatchTimer);
          node._iseqParkedDispatchTimer = null;
          return;
        }
        if (isGraphActive() && !node._iseqPromptInFlight) {
          clearInterval(node._iseqParkedDispatchTimer);
          node._iseqParkedDispatchTimer = null;
          triggerNextPrompt();
        }
      }, 400);
    };

    const triggerNextPrompt = () => {
      if (
        node._iseqDisposed ||
        node._iseqRejectedDuplicate ||
        node._iseqHold ||
        node._iseqMode !== MODE.AUTO_RUNNING ||
        node._iseqPromptInFlight
      ) {
        return;
      }
      if (!isGraphActive()) {
        // Switched away: never queue the other workflow. The session keeps
        // pendingDispatch, and dispatch resumes on return (watcher here if
        // this node survives, adoption if it is recreated).
        syncRunSession({ pendingDispatch: true });
        parkDispatchUntilActive();
        return;
      }
      node._iseqPromptInFlight = true;
      node._iseqSawExecuting = false;
      if (typeof app?.queuePrompt !== "function") {
        node._iseqPromptInFlight = false;
        interruptRun("queue_prompt_unavailable");
        return;
      }
      submitClaimedPrompt()
        .then((promptId) => {
          if (node._iseqDisposed) return;
          if (!promptId) {
            node._iseqPromptInFlight = false;
            console.warn(
              "[ImageSeqQueuer] queuePrompt returned no claimable prompt_id; run stopped.",
            );
            interruptRun("prompt_id_unavailable");
            return;
          }
          replayBufferedExecEvents(promptId);
        })
        .catch(() => {
          node._iseqPromptInFlight = false;
          interruptRun("queue_prompt_failed");
        });
    };

    const scheduleNextPrompt = () => {
      stopTimers();
      const delaySec = Number(getWidget("delay_sec")?.value);
      const cooldownMs = Number.isFinite(delaySec) && delaySec > 0 ? delaySec * 1000 : 0;
      node._iseqStepTimer = setTimeout(
        () => {
          node._iseqStepTimer = null;
          triggerNextPrompt();
        },
        Math.max(STEP_DELAY_MS, cooldownMs),
      );
    };

    const commitCurrentStepDone = (promptId = "") => {
      if (node._iseqDisposed) return;
      const finishedPromptId = promptId || node._iseqActivePromptId || node._iseqHoldPromptId;
      node._iseqPromptInFlight = false;
      node._iseqSawExecuting = false;
      if (finishedPromptId) {
        promptClaims.finish(finishedPromptId);
        emitPromptClaimed(finishedPromptId, "finished", {
          kind: node._iseqHold ? "hold" : "queue_all",
          outcome: "success",
        });
      }
      if (finishedPromptId === node._iseqActivePromptId) node._iseqActivePromptId = "";
      if (finishedPromptId === node._iseqHoldPromptId) node._iseqHoldPromptId = "";
      if (finishedPromptId === node._iseqManualPromptId) node._iseqManualPromptId = "";

      if (node._iseqHold) {
        node._iseqMode = MODE.IDLE;
        pushView();
        persistQueuerSectionSnapshot({ action: "hold_rerun" });
        emitToMembers(
          HUB_EVENTS.HOLD_RERUN,
          holdPayload("rerun", { phase: "finished", promptId: finishedPromptId }),
          { promptId: finishedPromptId },
        );
        return;
      }

      if (node._iseqMode === MODE.STOPPING) {
        interruptRun("stopped_after_step");
        return;
      }

      if (node._iseqMode !== MODE.AUTO_RUNNING) return;

      const plan = queueLogic.planAfterStepCompleted({
        activeIndex: node._getIndex(),
        total: node._iseqTotal,
      });
      node._iseqCompletedCount = plan.completedCount;
      queuerRunSessions.noteStepCommitted(runSessionKey(), {
        index: plan.nextIndex || node._getIndex(),
        completed: plan.completedCount,
      });

      if (plan.action === "done") {
        finishRun();
        return;
      }

      node._setIndex(plan.nextIndex, { allowZero: false });
      pushView();
      persistQueuerSectionSnapshot({ action: "queue_tick" });
      emitToMembers(HUB_EVENTS.QUEUE_TICK, {
        nodeId: node.id,
        current: plan.nextIndex,
        completed: node._iseqCompletedCount,
        completedCount: node._iseqCompletedCount,
        total: node._iseqTotal,
        slotIndices: queueLogic.slotIndicesForStep(plan.nextIndex, node._iseqSlotCounts),
        slot_indices: queueLogic.slotIndicesForStep(plan.nextIndex, node._iseqSlotCounts),
        slotCounts: [...node._iseqSlotCounts],
        maxTotalLimit: node._iseqMaxTotalLimit || 0,
      });
      scheduleNextPrompt();
    };


    // Adopt the live Queue All session after a workflow switch recreated
    // this node. Terminal outcomes buffered while switched away commit
    // here; a still-running prompt is waited on; a committed step whose
    // dispatch was parked dispatches now that this graph is back.
    const adoptSessionFromSection = (section, workflowUid, queuerUid) => {
      const promptId = String(section?.activePromptId || section?.active_prompt_id || "");
      if (!promptId || !workflowUid || !queuerUid) return null;
      const session = queuerRunSessions.begin({
        workflowUid,
        queuerUid,
        runId: section.runId || section.run_id || generateCompactUid(),
        mode: MODE.AUTO_RUNNING,
        total: section.total,
        slotCounts: section.slotCounts || section.slot_counts,
        index: section.index,
        completed: section.completedCount ?? section.completed,
        checkpoint: node._iseqCheckpoint,
        snapshotMarkerStep: node._iseqSnapshotMarkerStep,
      });
      if (!session) return null;
      if (!promptClaims.claimOf(promptId)) {
        const members = computeMembers(node.graph, node);
        registerPromptClaim(promptId, session.runId, {
          workflowUid,
          sourceNodeUid: queuerUid,
          memberNodeUids: [...members.memberNodeUids],
          index: session.index,
          state: "running",
        });
      }
      queuerRunSessions.noteSubmitted(session.key, promptId, { index: session.index });
      return session;
    };

    const verifyAdoptedPrompt = async (promptId, attempt = 0) => {
      if (node._iseqDisposed || node._iseqActivePromptId !== promptId) return;
      if (node._iseqMode !== MODE.AUTO_RUNNING && node._iseqMode !== MODE.STOPPING) return;
      const session = queuerRunSessions.getByPrompt(promptId);
      if (session?.terminalType) {
        handleClaimedExecEvent(session.terminalType, promptId);
        return;
      }
      let entry = null;
      try {
        entry = await lookupPromptEntry(promptId);
      } catch (_) {
        entry = null;
      }
      if (node._iseqDisposed || node._iseqActivePromptId !== promptId) return;
      const fresh = queuerRunSessions.getByPrompt(promptId);
      if (fresh?.terminalType) {
        handleClaimedExecEvent(fresh.terminalType, promptId);
        return;
      }
      // A queue tuple means the prompt is still queued or running: wait.
      if (Array.isArray(entry)) return;
      if (entry && typeof entry === "object") {
        const statusStr = String(entry.status?.status_str || entry.status?.status || "");
        if (statusStr === "error" || entry.status?.completed === false && statusStr) {
          queuerRunSessions.noteTerminal(promptId, "execution_error");
          handleClaimedExecEvent("execution_error", promptId);
        } else {
          queuerRunSessions.noteTerminal(promptId, "execution_success");
          handleClaimedExecEvent("execution_success", promptId);
        }
        return;
      }
      // Not in queue or history and no terminal arrived: recheck a few
      // times, then stop visibly instead of stalling in Stop state forever.
      if (attempt < 3) {
        setTimeout(() => verifyAdoptedPrompt(promptId, attempt + 1), 1500);
        return;
      }
      node._iseqMismatchMessage =
        "The in-flight prompt was lost (workflow switch or backend disconnect); run stopped. Queue All to continue.";
        node._iseqCheckpointHint = "";
      interruptRun("prompt_lost_after_switch");
      pushView();
    };

    const adoptRunSession = async ({ fromSection = null } = {}) => {
      if (node._iseqDisposed || node._iseqRejectedDuplicate || node._iseqHold) return false;
      if (node._iseqMode === MODE.AUTO_RUNNING || node._iseqMode === MODE.STOPPING) {
        return true;
      }
      // Identity settles first: a forked copy must never adopt the run.
      await waitForSnapshotIdentity(node);
      if (node._iseqDisposed || node._iseqMode !== MODE.IDLE) {
        return node._iseqMode === MODE.AUTO_RUNNING || node._iseqMode === MODE.STOPPING;
      }
      const workflowUid = readWorkflowUid(node.graph);
      const queuerUid = readNodeUid(node, "queuer");
      let session = queuerRunSessions.get(workflowUid, queuerUid);
      if (!session && fromSection) {
        session = adoptSessionFromSection(fromSection, workflowUid, queuerUid);
      }
      if (!session || session.total <= 0) return false;
      node._iseqRunSessionKey = session.key;
      node._iseqMode = session.mode === MODE.STOPPING ? MODE.STOPPING : MODE.AUTO_RUNNING;
      node._iseqRunId = session.runId || node._iseqRunId;
      node._iseqTotal = session.total;
      node._iseqSlotCounts = [...session.slotCounts];
      node._iseqCompletedCount = Math.min(session.total, session.completed);
      if (session.checkpoint) node._iseqCheckpoint = session.checkpoint;
      node._iseqSnapshotMarkerStep = session.snapshotMarkerStep || 0;
      node._iseqInterrupted = false;
      node._iseqIsFinished = false;
      node._iseqManualStepped = false;
      node._iseqMismatchMessage = "";
      node._iseqCheckpointHint = "";
      node._iseqActivePromptId = session.activePromptId || "";
      node._iseqPromptInFlight = Boolean(session.activePromptId && !session.terminalType);
      node._iseqRestoreSettled = true;
      node._setIndex(session.index || session.completed + 1, { allowZero: false });
      pushView();
      persistQueuerSectionSnapshot({ action: "queue_adopt" });
      const plan = planRunSessionAdoption(session);
      if (node._iseqMode === MODE.STOPPING && !session.activePromptId) {
        if (node._iseqCompletedCount >= node._iseqTotal) finishRun();
        else interruptRun("stopped_after_switch");
      } else if (plan.action === "commit" || plan.action === "interrupt") {
        handleClaimedExecEvent(plan.type || "execution_success", plan.promptId);
      } else if (plan.action === "dispatch") {
        scheduleNextPrompt();
      } else if (plan.action === "finish") {
        finishRun();
      } else if (plan.action === "wait") {
        verifyAdoptedPrompt(plan.promptId);
      }
      return true;
    };
    node._iseqAdoptRunSession = adoptRunSession;
    node._iseqSyncRunSessionOnRemove = () => {
      const pendingDispatch =
        node._iseqMode === MODE.AUTO_RUNNING &&
        !node._iseqPromptInFlight &&
        !node._iseqActivePromptId &&
        node._iseqCompletedCount < node._iseqTotal;
      syncRunSession({ pendingDispatch });
    };

    const failRestoreOrMismatch = (reason = MSG_SEQ_MISMATCH) => {
      stopTimers();
      node._iseqPromptInFlight = false;
      node._iseqSawExecuting = false;
      node._iseqMode = MODE.IDLE;
      node._iseqResumeArm.disarm();
      node._iseqCheckpointLoaded = false;
      node._iseqCompletedCount = 0;
      node._iseqSnapshotMarkerStep = 0;
      node._currentFilename = "";
      node._setIndex(0, { allowZero: true });
      node._iseqMismatchMessage = reason || MSG_SEQ_MISMATCH;
      node._iseqCheckpointHint = "";
      pushView();
      return false;
    };

    const emitCheckpointResume = (ckpt, total, extra = {}) => {
      markExplicitCheckpointResume(node, ckpt);
      // Frozen member params land before progress restore and section writes.
      applyCheckpointMemberParams(node, ckpt);
      const { restoredIdx, restoredCompleted, restoredStep, restoredTotal } =
        applyRestoredSnapshotState(ckpt, total);
      pushView();
      persistQueuerSectionSnapshot({ action: "checkpoint_resume" });
      const resume = resumeStartIndex(ckpt, restoredTotal);
      const detail = {
        nodeId: node.id,
        checkpointId: ckpt.checkpoint_id || "",
        checkpoint: ckpt,
        index: restoredIdx,
        startIndex: resume.startIndex,
        current: restoredStep,
        startStep: restoredStep,
        snapshotStep: restoredStep,
        completed: restoredCompleted,
        completedCount: restoredCompleted,
        total: restoredTotal,
        resumed: true,
        isCheckpointResume: true,
        waitingQueueAll: true,
        timer: ckpt.timer || null,
        timers: ckpt.timers || null,
        members: ckpt.members || null,
        loader: ckpt.loader || null,
        viewer: ckpt.viewer || null,
        saver: ckpt.saver || null,
        ...extra,
      };
      emitToMembers(HUB_EVENTS.CHECKPOINT_RESUME, detail);
      emitToMembers(HUB_EVENTS.RESTORE_SNAPSHOT_STATE, detail);
      return true;
    };

    const runSaveCheckpoint = async () => {
      await waitForCheckpointActions({ save: false });
      if (node._iseqDisposed) return;
      const gate = canSaveCheckpoint({
        mode: node._iseqMode,
        interrupted: node._iseqInterrupted,
        finished: node._iseqIsFinished,
        manualStepped: node._iseqManualStepped,
        hasCheckpoint: Boolean(node._iseqCheckpoint),
        promptInFlight: node._iseqPromptInFlight,
        hold: Boolean(node._iseqHold),
        total: node._iseqTotal,
        completed: node._iseqCompletedCount,
      });
      if (!gate.ok) {
        node._iseqMismatchMessage = gate.reason;
        node._iseqCheckpointHint = "";
        pushView();
        try {
          app?.extensionManager?.toast?.add?.({
            severity: "warn",
            summary: "ImageSeq Queuer",
            detail: gate.reason,
            life: 5000,
          });
        } catch (_) {}
        return;
      }
      const wfId = resolveWorkflowIdentity(node, { createIfMissing: true });
      if (!wfId.workflow_uid) return;
      const now = Date.now();
      const idx = node._iseqIsFinished
        ? node._iseqTotal
        : queueLogic.clampIndex(node._getIndex(), node._iseqTotal, { allowZero: false });
      const completed = Math.max(0, Math.min(node._iseqTotal, idx));
      const checkpoint_id = `ckpt_${idx}_${now}`;
      const downstream = collectDownstreamState(
        node,
        checkpoint_id,
        idx,
        completed,
        node._iseqTotal,
        node._iseqSlotCounts,
      );
      const snapshot = {
        checkpoint_id,
        updated_at: now,
        index: idx,
        completed,
        completed_count: completed,
        snapshot_step: idx,
        total: node._iseqTotal,
        slot_counts: [...node._iseqSlotCounts],
        ...downstream,
      };
      const persisted = await saveCheckpointSnapshot(snapshot, node);
      if (!persisted || node._iseqDisposed) return;
      node._iseqCompletedCount = completed;
      node._iseqCheckpoint = persisted;
      // A just-saved checkpoint is armed for the next Queue All only.
      node._iseqResumeArm.arm(persisted);
      syncArmMirror();
      node._iseqSnapshotMarkerStep = idx;
      node._iseqMismatchMessage = "";
      node._iseqCheckpointHint = "";
      await persistCheckpointSectionsSnapshot(node, persisted, downstream);
      node._iseqSaveFlashUntil = Date.now() + SAVE_FLASH_MS;
      if (node._iseqFlashTimer) clearTimeout(node._iseqFlashTimer);
      node._iseqFlashTimer = setTimeout(() => {
        node._iseqFlashTimer = null;
        pushView();
      }, SAVE_FLASH_MS + 40);
      pushView();
      emitToMembers(HUB_EVENTS.CHECKPOINT_SAVE, {
        checkpointId: checkpoint_id,
        checkpoint: persisted,
        index: snapshot.index,
        completedCount: completed,
        snapshotStep: idx,
        total: snapshot.total,
        slotCounts: snapshot.slot_counts,
        timers: persisted.timers || null,
        members: persisted.members || null,
        loader: persisted.loader || null,
        viewer: persisted.viewer || null,
        saver: persisted.saver || null,
      });
    };

    node.onSaveCheckpointClicked = () => {
      if (node._iseqSavePromise) return node._iseqSavePromise;
      const promise = runSaveCheckpoint().finally(() => {
        if (node._iseqSavePromise === promise) node._iseqSavePromise = null;
      });
      node._iseqSavePromise = promise;
      return promise;
    };

    const runRestoreCheckpoint = async () => {
      await waitForCheckpointActions({ restore: false });
      if (isNodeBusy(node)) return false;
      const epochAtStart = node._iseqResumeArm.epoch;

      const ckpt = node._iseqCheckpoint || (await loadHubCheckpoint({ keepIdle: false }));
      if (!ckpt) return failRestoreOrMismatch();

      const matchResult = await resolveCheckpointSequenceState(ckpt);
      // Reset or another explicit action during the reload cancels this arm.
      if (node._iseqDisposed || node._iseqResumeArm.epoch !== epochAtStart) return false;
      if (!matchResult.ok) return failRestoreOrMismatch(matchResult.reason);

      return emitCheckpointResume(ckpt, matchResult.seqState.total || ckpt.total, {
        reloadedFromClear: Boolean(matchResult.reloaded),
      });
    };

    node.onRestoreCheckpointClicked = () => {
      if (node._iseqRestorePromise) return node._iseqRestorePromise;
      const promise = runRestoreCheckpoint().finally(() => {
        if (node._iseqRestorePromise === promise) node._iseqRestorePromise = null;
      });
      node._iseqRestorePromise = promise;
      return promise;
    };

    node.onRescanClicked = async () => {
      if (isNodeBusy(node)) return false;
      clearLoaderPermanentFlagOnRescan(node);
      const seqState = await syncSequenceFromLoader({
        allowPendingReload: false,
        authoritative: true,
      });
      if (!seqState) return false;
      const calibrated = calibrateRescan({
        slotCounts: seqState.slotCounts,
        total: seqState.total,
        index: node._getIndex(),
        completed: node._iseqCompletedCount,
      });
      node._iseqSlotCounts = calibrated.slotCounts;
      node._iseqTotal = calibrated.total;
      node._iseqCompletedCount = calibrated.completed;
      if (node._iseqHold && calibrated.total > 0) {
        node._iseqHoldIndex = queueLogic.clampIndex(node._iseqHoldIndex, calibrated.total, {
          allowZero: false,
        });
        node._setIndex(node._iseqHoldIndex, { allowZero: false });
      } else {
        node._setIndex(calibrated.index, { allowZero: true });
      }
      const ckpt = node._iseqCheckpoint;
      if (ckpt) {
        const confirmed = node._iseqConfirmMemory.isConfirmed(ckpt, seqState);
        const check = queueLogic.validateCheckpointAgainstSequence(ckpt, {
          ...seqState,
          confirmed,
        });
        const notice = checkpointDisplayNotice({
          check,
          plan: planCheckpointRestore(ckpt, seqState),
          checkpoint: ckpt,
          confirmed,
        });
        node._iseqMismatchMessage =
          notice.mismatchMessage || (check.valid || notice.checkpointHint ? "" : MSG_SEQ_MISMATCH);
        node._iseqCheckpointHint = notice.checkpointHint;
      } else {
        node._iseqMismatchMessage = "";
        node._iseqCheckpointHint = "";
      }
      pushView();
      persistQueuerSectionSnapshot({ action: "rescan" });
      return true;
    };

    node.onHoldClicked = () => {
      if (node._iseqHold) releaseHold();
      else enterHold();
    };

    const runQueueAll = async () => {
      if (node._iseqDisposed || node._iseqRejectedDuplicate || node._iseqHold) return;

      if (node._iseqMode === MODE.AUTO_RUNNING) {
        stopTimers();
        node._iseqMode = MODE.STOPPING;
        syncRunSession({ mode: MODE.STOPPING, pendingDispatch: false });
        pushView();
        // Delete only this run's pending prompts, never the whole queue.
        const pendingIds = promptClaims.pendingPromptIds(node._iseqRunId);
        const deleteItem = app?.api?.deleteItem || api?.deleteItem;
        let deletedActive = false;
        for (const promptId of pendingIds) {
          try {
            await deleteItem?.call(app?.api || api, "queue", promptId);
            promptClaims.finish(promptId);
            if (promptId === node._iseqActivePromptId) deletedActive = true;
          } catch (_) {}
        }
        if (!node._iseqPromptInFlight || deletedActive) {
          node._iseqPromptInFlight = false;
          interruptRun("user_stop");
        }
        return;
      }
      if (node._iseqMode === MODE.STOPPING) return;
      if (await adoptRunSession()) return;

      // Queue All clicked right after the flag still resumes the checkpoint.
      await waitForCheckpointActions({ queue: false });
      if (node._iseqDisposed || node._iseqHold || node._iseqMode !== MODE.IDLE) return;
      const epochAtStart = node._iseqResumeArm.epoch;

      let seqState = await syncSequenceFromLoader({ allowPendingReload: false });
      if (!seqState) return;

      const savedCkpt = node._iseqCheckpoint || null;
      // A checkpoint saved with prompts blocks Queue all outright after a
      // permanent prompt Clear, armed or not: a fresh promptless run is
      // not a way around it. Reload the prompts or Reset to clear it.
      if (savedCkpt) {
        const promptPlan = planCheckpointRestore(savedCkpt, seqState);
        const promptBlocked = promptPlan.decisions.find(
          (decision) => decision.level === "prompt_cleared",
        );
        if (promptBlocked) {
          node._iseqMismatchMessage = promptBlocked.reason;
          node._iseqCheckpointHint = "";
          pushView();
          return;
        }
      }
      // An armed checkpoint resumes directly; no checkpoint or a consumed arm starts fresh.
      const useRestoredCheckpoint = node._iseqResumeArm.isArmedFor(savedCkpt);
      if (useRestoredCheckpoint) {
        // A sequence or prompts cleared after the flag load must be
        // active again before running; pending copies restore here.
        const plan = planCheckpointRestore(savedCkpt, seqState);
        if (plan.action === "blocked" || plan.reloadNodeUids.length > 0 ||
            (plan.promptReloadNodeUids || []).length > 0) {
          const resolved = await resolveCheckpointSequenceState(savedCkpt);
          if (!resolved.ok) {
            failRestoreOrMismatch(resolved.reason);
            return;
          }
          seqState = resolved.seqState;
        }
        const check = queueLogic.validateCheckpointAgainstSequence(savedCkpt, {
          ...seqState,
          confirmed: true,
        });
        if (!check.valid) {
          failRestoreOrMismatch(check.reason);
          return;
        }
      } else if (seqState.total <= 0 || seqState.rawTotal <= 0) {
        node._iseqMismatchMessage = MSG_SEQ_MISMATCH;
        node._iseqCheckpointHint = "";
        pushView();
        return;
      }
      // An intervening explicit action cancels this start instead of
      // silently turning an armed resume into a fresh run.
      if (node._iseqResumeArm.epoch !== epochAtStart) {
        pushView();
        return;
      }
      const effectiveTotal = seqState.total;
      const resume = useRestoredCheckpoint
        ? resumeStartIndex(savedCkpt, effectiveTotal)
        : { startIndex: 1, done: false };
      if (resume.done) {
        node._iseqResumeArm.consumeForQueueStart(savedCkpt, effectiveTotal);
        syncArmMirror();
        node._iseqIsFinished = true;
        node._iseqCompletedCount = effectiveTotal;
        node._setIndex(effectiveTotal, { allowZero: false });
        node._iseqMismatchMessage = "";
        node._iseqCheckpointHint = "";
        pushView();
        return;
      }
      const consumed = node._iseqResumeArm.consumeForQueueStart(savedCkpt, effectiveTotal);
      const startIndex = consumed.startIndex;
      const startCompleted = consumed.completed;
      node._iseqTotal = effectiveTotal;
      node._iseqMismatchMessage = "";
      node._iseqCheckpointHint = "";
      node._iseqIsFinished = false;
      node._iseqInterrupted = false;
      node._iseqManualStepped = false;
      node._iseqPromptInFlight = false;
      node._iseqSawExecuting = false;
      node._iseqMode = MODE.AUTO_RUNNING;
      node._iseqRunId = promptClaims.beginRun(generateCompactUid());
      node._iseqActivePromptId = "";
      node._iseqCompletedCount = startCompleted;
      // The arm is one-shot; the checkpoint stays for the next flag click.
      syncArmMirror();
      if (!useRestoredCheckpoint) node._iseqSnapshotMarkerStep = 0;
      node._setIndex(startIndex, { allowZero: false });
      // An armed checkpoint resume runs with the frozen member params, even
      // when Queue All starts it without a fresh flag click.
      if (useRestoredCheckpoint) applyCheckpointMemberParams(node, savedCkpt);
      beginRunSession();
      pushView();
      persistQueuerSectionSnapshot({ action: "queue_start" });
      emitToMembers(HUB_EVENTS.QUEUE_START, {
        nodeId: node.id,
        checkpointId: useRestoredCheckpoint ? savedCkpt.checkpoint_id || "" : "",
        index: startIndex,
        startIndex,
        current: startIndex,
        startStep: startIndex,
        completed: startCompleted,
        completedCount: startCompleted,
        total: effectiveTotal,
        slotCounts: seqState.slotCounts,
        slotIndices: queueLogic.slotIndicesForStep(startIndex, seqState.slotCounts),
        slot_indices: queueLogic.slotIndicesForStep(startIndex, seqState.slotCounts),
        maxTotalLimit: seqState.maxTotalLimit || 0,
        totalCapped: Boolean(seqState.totalCapped),
        files: (seqState.slotFiles?.find((arr) => arr.length > 0) || []).map((item) =>
          typeof item === "string" ? item : item?.path || item?.filename || "",
        ),
        slotFiles: seqState.slotFiles || [],
        resumed: useRestoredCheckpoint,
        isCheckpointResume: useRestoredCheckpoint,
        timers: useRestoredCheckpoint ? savedCkpt.timers || null : null,
        members: useRestoredCheckpoint ? savedCkpt.members || null : null,
        // Fresh runs carry the loaded sequence label too, so preview and
        // actual save agree from the first frame.
        sourceLabels: useRestoredCheckpoint
          ? savedCkpt.source_labels || null
          : Object.fromEntries(
              (seqState.loaderSections || [])
                .filter((entry) => entry?.node_uid && entry?.source_label)
                .map((entry) => [entry.node_uid, entry.source_label]),
            ),
      });
      triggerNextPrompt();
    };

    node.onQueueAllClicked = () => {
      const running =
        node._iseqMode === MODE.AUTO_RUNNING || node._iseqMode === MODE.STOPPING;
      // Unsupported wired slot: warn in the dombox, never queue.
      if (!running && readQueuerSlotKinds(node).warning) {
        pushView();
        return undefined;
      }
      if (!running && node._iseqQueuePromise) return node._iseqQueuePromise;
      const promise = runQueueAll().finally(() => {
        if (node._iseqQueuePromise === promise) node._iseqQueuePromise = null;
      });
      if (!running) node._iseqQueuePromise = promise;
      return promise;
    };

    const stepManualIndex = (delta) => {
      if (
        node._iseqDisposed ||
        node._iseqRejectedDuplicate ||
        node._iseqPromptInFlight ||
        node._iseqMode === MODE.AUTO_RUNNING ||
        node._iseqMode === MODE.STOPPING ||
        node._iseqTotal <= 0
      ) {
        return;
      }
      const cur = queueLogic.clampIndex(
        node._iseqHold ? node._iseqHoldIndex || node._getIndex() : node._getIndex(),
        node._iseqTotal,
        { allowZero: false },
      );
      const next = queueLogic.clampIndex(cur + delta, node._iseqTotal, { allowZero: false });
      if (next === cur) return;
      node._setIndex(next, { allowZero: false });
      node._iseqManualStepped = true;
      if (node._iseqHold) {
        node._iseqHoldIndex = next;
        pushView();
        persistQueuerSectionSnapshot({ action: "hold_move" });
        emitToMembers(HUB_EVENTS.HOLD_CHANGE, holdPayload("move"));
        return;
      }
      if (node._iseqResumeArm.armed) {
        node._iseqResumeArm.disarm();
        syncArmMirror();
      }
      node._iseqCompletedCount = 0;
      node._iseqIsFinished = false;
      node._iseqInterrupted = false;
      pushView();
      persistQueuerSectionSnapshot({ action: "manual_step" });
    };

    node.onPrevClicked = () => stepManualIndex(-1);
    node.onNextClicked = () => stepManualIndex(1);

    const runReset = async () => {
      await waitForCheckpointActions({ reset: false });
      if (isNodeBusy(node) || node._iseqRejectedDuplicate) return;
      // Restore must settle for Queuer and member Loaders before any deletion.
      const restoreWaits = [
        !node._iseqRestoreSettled && node._iseqCheckpointLoadPromise,
        ...findConnectedLoaderNodes(node)
          .filter((loader) => loader._iseqRestoreSettled === false)
          .map((loader) => loader._iseqRestorePromise),
      ].filter(Boolean);
      if (restoreWaits.length > 0) {
        await Promise.race([
          Promise.allSettled(restoreWaits),
          new Promise((resolve) => setTimeout(resolve, 10000)),
        ]);
      }
      const loadersUnsettled = findConnectedLoaderNodes(node).some(
        (loader) => loader._iseqRestoreSettled === false,
      );
      if (!node._iseqRestoreSettled || loadersUnsettled) {
        notifyResetSnapshot(
          "Restore has not settled yet; Reset deleted nothing. Wait a moment and try again.",
        );
        return;
      }
      ensureQueuerId(node);
      resolveWorkflowIdentity(node, { createIfMissing: true });
      const gate = await ensureDestructiveIdentitySettled(node, { reason: "queuer_reset" });
      if (!gate.ok || node._iseqDisposed) return;
      const checkpointMembers = node._iseqCheckpoint?.members || null;

      // Loader state is read before any clearing so Reset never deletes a kept sequence.
      const loaderCheck = inspectLoaderKeepSnapshotState(node);
      const decision = await decideResetSnapshot(node, loaderCheck);
      if (node._iseqDisposed || !validateDestructiveGate(node, gate)) {
        notifyResetSnapshot("Workflow identity changed; Reset deleted nothing.");
        return;
      }
      console.info(
        `[ImageSequencer] queuer reset decision=${decision.action} reason=reset_${decision.action}`,
      );
      const keepLoaderSequence = decision.keepLoaderSequence;
      const preserveLoaderSection = decision.action !== "delete";
      let snapshotDeleted = false;

      resetToFreshInitialState();
      pushView();
      const workflowUid = await clearQueuerAndDownstreamNodesAndCaches(
        node,
        preserveLoaderSection,
        checkpointMembers,
        { skipSnapshotWrites: decision.deleteSnapshot },
      );
      if (node._iseqDisposed) return;

      if (keepLoaderSequence) {
        purgeWorkflowSnapshotBrowserCache(node, { preserveLoaderCache: true });
        for (const ln of loaderCheck.activeLoaders) {
          const entry = buildLoaderSnapshotEntry(ln, 0, 0);
          await writeSnapshotSectionState(node, HUB_SECTIONS.LOADER, entry.node_uid, entry, ln);
        }
      } else if (decision.deleteSnapshot) {
        purgeWorkflowSnapshotBrowserCache(node, { preserveLoaderCache: false });
        snapshotDeleted = await deleteWorkflowSnapshotFile(node, { force: true });
        if (!snapshotDeleted) {
          notifyResetSnapshot(
            "Reset cleared the state, but the empty snapshot file could not be deleted.",
          );
        }
        // Proven-empty member Loaders may still hold residual scoped uploads,
        // including when an earlier Reset already deleted the snapshot file.
        const cleanupUids = planResetUploadCleanup({
          action: decision.action,
          loaders: loaderCheck.loaderNodes.map((loader, index) => ({
            uid: readNodeUid(loader, "loader"),
            ...(decision.presences?.[index] || {}),
          })),
        });
        if (cleanupUids.length < loaderCheck.loaderNodes.length) {
          // A member Loader without identity deletes nothing and says so.
          notifyUploadCleanupFailure(
            { error: "A member Loader has no identity; its uploaded files were not deleted." },
            "ImageSeq Queuer Reset",
          );
        }
        await Promise.all(cleanupUids.map((loaderUid) => clearLoaderUploadScopeEndpoint({
          workflowUid,
          loaderUid,
          summary: "ImageSeq Queuer Reset",
          reason: "reset_proven_empty",
          gate,
          node,
        })));
      } else {
        // A saved Loader sequence that restore has not hydrated yet keeps its file untouched.
        purgeWorkflowSnapshotBrowserCache(node, { preserveLoaderCache: true });
        notifyResetSnapshot(
          "Snapshot kept: the saved Loader state could not be verified as empty. " +
            "Wait for restore, or Clear the Loader again, then Reset.",
        );
      }
      if (node._iseqDisposed) return;

      // Reset is authoritative like Rescan: counts are re-read from the
      // currently wired Loaders, never preserved from the cleared round.
      await syncSequenceFromLoader({
        allowPendingReload: keepLoaderSequence,
        persistLoader: keepLoaderSequence,
        authoritative: true,
      });
      node._setIndex(0, { allowZero: true });
      pushView();

      emitToMembers(HUB_EVENTS.CHECKPOINT_CLEAR, {
        nodeId: node.id,
        workflowUid,
        resetDownstreamOnly: preserveLoaderSection,
        keptLoaderSequence: keepLoaderSequence,
        snapshotDeleted,
        total: node._iseqTotal,
        slotCounts: [...node._iseqSlotCounts],
      });
    };

    node.onResetClicked = () => {
      if (node._iseqResetPromise) return node._iseqResetPromise;
      // Immediate feedback: the click must visibly land before any await.
      node._iseqResetting = true;
      pushView();
      const promise = runReset().finally(() => {
        node._iseqResetting = false;
        if (node._iseqResetPromise === promise) node._iseqResetPromise = null;
        pushView();
      });
      node._iseqResetPromise = promise;
      return promise;
    };

    node._iseqHandleExecuted = (message = {}) => {
      if (node._iseqDisposed || node._iseqRejectedDuplicate) return;
      const hasOwnActivity = Boolean(
        node._iseqActivePromptId ||
          node._iseqHoldPromptId ||
          node._iseqManualPromptId ||
          node._iseqMode === MODE.AUTO_RUNNING ||
          node._iseqMode === MODE.STOPPING,
      );
      if (!hasOwnActivity) return;
      const echoedTotal = message.total_counts ?? message.total_images;
      const rawTotal = Array.isArray(echoedTotal) ? echoedTotal[0] : echoedTotal;
      if (Number.isFinite(Number(rawTotal)) && Number(rawTotal) > 0) {
        node._iseqTotal = Math.floor(Number(rawTotal));
      }
      const capValue = message.total ?? message.max_total;
      const rawCap = Array.isArray(capValue) ? capValue[0] : capValue;
      if (Number.isFinite(Number(rawCap))) {
        node._iseqMaxTotalLimit = Math.max(0, Math.floor(Number(rawCap)));
      }
      const rawTruncated = Array.isArray(message.truncated)
        ? message.truncated[0]
        : message.truncated;
      if (typeof rawTruncated === "boolean") node._iseqBackendTruncated = rawTruncated;
      const rawSlotCounts = Array.isArray(message.slot_counts)
        ? message.slot_counts[0]
        : message.slot_counts;
      if (Array.isArray(rawSlotCounts) && rawSlotCounts.length > 0) {
        node._iseqSlotCounts = [0, 1, 2, 3, 4].map((i) =>
          Math.max(0, Math.floor(Number(rawSlotCounts[i]) || 0)),
        );
      }
      const rawPath = Array.isArray(message.image_path)
        ? message.image_path[0]
        : message.image_path;
      if (typeof rawPath === "string" && rawPath) {
        node._currentFilename = rawPath.split(/[/\\]/).pop() || "";
      }

      if (node._iseqHold) {
        pushView();
        return;
      }
      if (node._iseqMode === MODE.STOPPING && !node._iseqPromptInFlight) {
        interruptRun("stopped_after_step");
        return;
      }
      pushView();
    };

    const onBeforeUnload = () => {
      node._iseqPageUnloading = true;
      captureTransientAndSavedView();
    };
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("beforeunload", onBeforeUnload);
      window.addEventListener("pagehide", onBeforeUnload);
    }

    const eventBus = getEventBus();
    if (eventBus?.addEventListener) {
      const bufferExecEvent = (type, promptId) => {
        if (!promptId) return;
        node._iseqRecentExecEvents.push({ type, promptId, at: Date.now() });
        node._iseqRecentExecEvents = node._iseqRecentExecEvents
          .filter((evt) => Date.now() - evt.at < 30000)
          .slice(-32);
      };

      const detectManualPrompt = async (promptId) => {
        if (!promptId || promptClaims.claimOf(promptId)) return;
        if (node._iseqMode === MODE.AUTO_RUNNING || node._iseqMode === MODE.STOPPING) return;
        const entry = await lookupPromptEntry(promptId);
        if (!entry || node._iseqDisposed) return;
        const entryWorkflowUid = promptWorkflowUid(entry);
        if (entryWorkflowUid && entryWorkflowUid !== readWorkflowUid(node.graph)) return;
        if (!promptContainsNode(entry, node.id, "ImageSeqQueuer")) return;
        const promptIndex = Number(promptNodeInput(entry, node.id, "index"));
        const kind = node._iseqHold ? "hold" : "manual";
        const heldIndex = node._iseqHoldIndex || node._getIndex();
        if (kind === "hold" && Number.isFinite(promptIndex) && promptIndex !== heldIndex) {
          return;
        }
        const members = computeMembers(node.graph, node);
        const runId = promptClaims.beginRun(generateCompactUid());
        registerPromptClaim(promptId, runId, {
          workflowUid: readWorkflowUid(node.graph),
          sourceNodeUid: readNodeUid(node, "queuer"),
          memberNodeUids: [...members.memberNodeUids],
          index: Number.isFinite(promptIndex) ? promptIndex : node._getIndex(),
          state: "running",
        });
        if (kind === "hold") node._iseqHoldPromptId = promptId;
        else node._iseqManualPromptId = promptId;
        if (kind === "hold") {
          emitToMembers(
            HUB_EVENTS.HOLD_RERUN,
            holdPayload("rerun", { phase: "started", promptId }),
            { promptId },
          );
        }
        emitPromptClaimed(promptId, "started", {
          kind,
          hold: kind === "hold",
          holdRerun: kind === "hold",
          isRepeatRun: kind === "hold",
          startedAt: Date.now(),
        });
        replayBufferedExecEvents(promptId);
      };

      const onExecutedEvt = (e) => {
        if (!node.graph || node._iseqDisposed || node._iseqRejectedDuplicate) return;
        const d = e?.detail || {};
        const promptId = promptIdFromEvent(e);
        if (promptId && !promptClaims.claimOf(promptId)) return;
        if (String(d.node) === String(node.id) && d.output) {
          node._iseqHandleExecuted(d.output);
        }
      };

      const onExecutionStartEvt = (e) => {
        if (!node.graph || node._iseqDisposed || node._iseqRejectedDuplicate) return;
        const promptId = promptIdFromEvent(e);
        if (!promptId) return;
        bufferExecEvent("execution_start", promptId);
        queuerRunSessions.noteStarted(promptId);
        if (node._iseqMode === MODE.IDLE && queuerRunSessions.getByPrompt(promptId)) {
          adoptRunSession();
          return;
        }
        if (promptClaims.claimOf(promptId)) {
          handleClaimedExecEvent("execution_start", promptId);
        } else {
          detectManualPrompt(promptId);
        }
      };

      const onExecutingEvt = (e) => {
        if (!node.graph || node._iseqDisposed || node._iseqRejectedDuplicate) return;
        const promptId = promptIdFromEvent(e);
        if (!promptId || promptId !== node._iseqActivePromptId) return;
        if ((e?.detail?.node ?? null) != null) node._iseqSawExecuting = true;
        else if (node._iseqSawExecuting && node._iseqPromptInFlight) {
          commitCurrentStepDone(promptId);
        }
      };

      const onTerminalEvt = (type) => (e) => {
        if (!node.graph || node._iseqDisposed || node._iseqRejectedDuplicate) return;
        const promptId = promptIdFromEvent(e);
        if (!promptId) return;
        bufferExecEvent(type, promptId);
        queuerRunSessions.noteTerminal(promptId, type);
        if (node._iseqMode === MODE.IDLE && queuerRunSessions.getByPrompt(promptId)) {
          // Completion after switching back, before adoption ran: adopt and
          // commit the buffered outcome instead of dropping it as idle.
          adoptRunSession();
          return;
        }
        if (promptClaims.claimOf(promptId)) handleClaimedExecEvent(type, promptId);
      };

      const onSeqChangedEvt = (e) => {
        if (!node.graph || node._iseqDisposed || node._iseqRejectedDuplicate) return;
        const detail = unwrapEnvelope(e, node);
        if (!detail) return;
        setTimeout(() => {
          if (!node._iseqDisposed) {
            syncSequenceFromLoader({
              allowPendingReload: false,
              persistLoader: true,
              eventDetail: detail,
              authoritative: true,
            });
          }
        }, 0);
      };

      const listeners = [
        ["executed", onExecutedEvt],
        ["execution_start", onExecutionStartEvt],
        ["executing", onExecutingEvt],
        ["execution_success", onTerminalEvt("execution_success")],
        ["execution_error", onTerminalEvt("execution_error")],
        ["execution_interrupted", onTerminalEvt("execution_interrupted")],
        [HUB_EVENTS.SEQUENCE_CHANGED, onSeqChangedEvt],
      ];
      for (const [evt, fn] of listeners) eventBus.addEventListener(evt, fn);
      node._iseqCleanupListeners = () => {
        if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
          window.removeEventListener("beforeunload", onBeforeUnload);
          window.removeEventListener("pagehide", onBeforeUnload);
        }
        for (const [evt, fn] of listeners) eventBus.removeEventListener(evt, fn);
      };
    }

    pushView();
    loadHubCheckpoint({ keepIdle: true }).then(async () => {
      await adoptRunSession();
      syncSequenceFromLoader({ allowPendingReload: false, persistLoader: true });
    });
    return ret;
  };

  nodeType.prototype.onConfigure = function (info) {
    markGraphSwitching(this.graph, 2500);
    const ret = origConfigure ? origConfigure.apply(this, arguments) : undefined;
    migrateLegacyInterface(this, "ImageSeqQueuer", info);
    if (this._iseqQueuerLogicInitialized && !this._iseqDisposed) {
      if (findOtherQueuerInGraph(this)) {
        this._iseqRejectedDuplicate = true;
        notifySingleQueuerBlocked();
        this._pushView?.();
        setTimeout(() => {
          try {
            this.graph?.remove?.(this);
          } catch (_) {}
        }, 0);
        return ret;
      }
      ensureQueuerId(this);
      scheduleGraphIdentityReconcile(this);
      applyQueuerSlotLabels(this);
      this._iseqSyncUniformDependents?.();
      this._iseqAdoptRunSession?.();
      for (const delayMs of [350, 1200]) {
        setTimeout(() => {
          if (!this._iseqDisposed) this._iseqAdoptRunSession?.();
        }, delayMs);
      }
      // Configure restores identity and bound path, so it supersedes the created load.
      this._iseqLoadHubCheckpoint?.({ keepIdle: true, force: true }).then(() => {
        syncSequenceAfterConfigure(this);
      });
    }
    return ret;
  };

  // Mixed slots accept any link; an unsupported source warns in the
  // dombox and disables Queue all instead of refusing the connection.
  // Connection changes only call node-owned handlers, never closure names from onNodeCreated.
  nodeType.prototype.onConnectionsChange = function (type, slotIndex, connected, linkInfo, ioInfo) {
    const ret = origConnectionsChange
      ? origConnectionsChange.apply(this, arguments)
      : undefined;
    if (
      !this._iseqQueuerLogicInitialized ||
      this._iseqDisposed ||
      this._iseqRejectedDuplicate
    ) {
      return ret;
    }
    applyQueuerSlotLabels(this);
    // Kinds and the unsupported warning follow the wiring immediately;
    // counts resync debounced below.
    if (!isGraphConfiguring(this)) this._pushView?.();
    if (this._iseqConnectionSyncTimer) clearTimeout(this._iseqConnectionSyncTimer);
    this._iseqConnectionSyncTimer = setTimeout(() => {
      this._iseqConnectionSyncTimer = null;
      if (!this._iseqDisposed && typeof this._iseqSyncSequence === "function") {
        this._iseqSyncSequence({ allowPendingReload: false, persistLoader: true });
      }
    }, 50);
    return ret;
  };

  nodeType.prototype.onExecuted = function (message) {
    const ret = origExecuted ? origExecuted.apply(this, arguments) : undefined;
    if (
      !this._iseqDisposed &&
      !this._iseqRejectedDuplicate &&
      typeof this._iseqHandleExecuted === "function"
    ) {
      this._iseqHandleExecuted(message);
    }
    return ret;
  };

  nodeType.prototype.onRemoved = function () {
    const wasRejectedDuplicate = Boolean(this._iseqRejectedDuplicate);
    const activeGraph = this.graph || null;
    const isSwitchingWorkflow = Boolean(
      this._iseqPageUnloading ||
        activeGraph?._iseqSwitchingWorkflow ||
        activeGraph?._iseqLoadingWorkflow ||
        (activeGraph && Array.isArray(activeGraph._nodes) && activeGraph._nodes.length === 0),
    );

    // A live run survives removal in the session registry; the recreated
    // Queuer adopts it on return. A step timer pending at removal becomes
    // a parked dispatch in the session.
    if (
      (this._iseqMode === MODE.AUTO_RUNNING || this._iseqMode === MODE.STOPPING) &&
      typeof this._iseqSyncRunSessionOnRemove === "function"
    ) {
      this._iseqSyncRunSessionOnRemove();
    }
    this._iseqDisposed = true;
    if (this._iseqParkedDispatchTimer) {
      clearInterval(this._iseqParkedDispatchTimer);
      this._iseqParkedDispatchTimer = null;
    }
    if (this._iseqStepTimer) {
      clearTimeout(this._iseqStepTimer);
      this._iseqStepTimer = null;
    }
    if (this._iseqFlashTimer) {
      clearTimeout(this._iseqFlashTimer);
      this._iseqFlashTimer = null;
    }
    if (this._iseqConnectionSyncTimer) {
      clearTimeout(this._iseqConnectionSyncTimer);
      this._iseqConnectionSyncTimer = null;
    }
    this._iseqCleanupListeners?.();
    this._iseqCleanupListeners = null;
    this._iseqUIDOMBox?.destroy?.();

    if (!wasRejectedDuplicate && !isSwitchingWorkflow) {
      // Removal after Save As must fork first; unverified identity deletes nothing.
      const removedNode = this;
      void ensureDestructiveIdentitySettled(removedNode, {
        reason: "queuer_removed",
        allowDisposed: true,
      }).then((gate) => {
        if (gate.ok) return deleteWorkflowSnapshotFile(removedNode);
        return false;
      });
    }

    if (origRemoved) origRemoved.apply(this, arguments);
  };
}

function syncSequenceAfterConfigure(node) {
  setTimeout(() => {
    if (
      !node._iseqDisposed &&
      !node._iseqRejectedDuplicate &&
      typeof node._pushView === "function"
    ) {
      node._iseqSyncUniformDependents?.();
      node._iseqSyncSequence?.({ allowPendingReload: false, persistLoader: false });
      node._pushView();
    }
  }, 80);
}

export const registerQueuer = registerQueuerLogic;
