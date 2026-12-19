// web/js/nodes/timer_logic.js
// Engine and controller layer for ImageSeqTimer with one isolated state per node.
// @layer engine+controller
// @version v1.0.2.20261218.15 | @date 2026-12-18 | Drop unused register alias; Stale Timer restore loads cannot overwrite a resumed run

import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";
import {
  HUB_EVENTS,
  HUB_SECTIONS,
  buildNodeStateKey,
  captureSavedWorkflowViewState,
  clearReloadTransientState,
  clearSavedWorkflowViewState,
  consumeExplicitCheckpointResume,
  envelopeMeta,
  findActiveQueuerNode,
  loadCheckpointSnapshot,
  promptBelongsToNode,
  readReloadTransientState,
  readTimerSectionState,
  restoreSavedWorkflowViewState,
  scheduleGraphIdentityReconcile,
  unwrapEnvelope,
  writeReloadTransientState,
  writeTimerSectionState,
} from "../core/hub.js";
import { readNodeUid, readWorkflowUid } from "../core/identity.js";
import { isMemberNode } from "../core/membership.js";
import { promptIdFromEvent } from "../core/envelope.js";
import { TimerInstanceState, formatTimerMs } from "../core/timer_state.js";
import { setupTimerUI } from "./timer_ui.js";

const DOUBLE_CLICK_MS = 350;
const FLASH_DURATION_MS = 130;
const UI_REFRESH_MS = 100;
const PERSIST_DEBOUNCE_MS = 250;

// --- Per-Node Helpers ---

// Run batch size only; the idle display stays 0 / 0 until a run starts.
function widgetTotal(node) {
  const widget = (node.widgets || []).find((w) => w && w.name === "total_images");
  const value = Math.floor(Number(widget?.value) || 0);
  return value > 0 ? value : 1;
}

// Idle member total mirrors the loaded sequence; no sequence means zero.
function memberTotal(node) {
  const queuer = findActiveQueuerNode(node);
  return Math.max(0, Math.floor(Number(queuer?._iseqTotal) || 0));
}

function statusColor(state) {
  if (state.status === "READY") return "#B0BEC5";
  if (state.status === "INTERRUPT") return "#FFCC00";
  if (state.status === "ERROR") return "#FF3333";
  if (state.status === "COMPLETED") return "#00FF88";
  return "#00BFFF";
}

function timerEntryForNode(container, nodeUid) {
  if (!container || typeof container !== "object" || !nodeUid) return null;
  const timers = container.timers;
  if (timers && typeof timers === "object" && !Array.isArray(timers)) {
    if (timers[nodeUid]) return timers[nodeUid];
    const byUid = Object.values(timers).find(
      (entry) => entry && String(entry.node_uid ?? entry.nodeUid ?? "") === nodeUid,
    );
    if (byUid) return byUid;
  }
  const single = container.timer;
  if (single && typeof single === "object") {
    const entryUid = String(single.node_uid ?? single.nodeUid ?? "");
    if (entryUid && entryUid === nodeUid) return single;
  }
  return null;
}

// --- Node Registration ---

export function registerTimerLogic(nodeType) {
  if (!nodeType || !nodeType.prototype) return;
  if (!nodeType.prototype._iseqTimerUiHooked) {
    nodeType.prototype._iseqTimerUiHooked = true;
    setupTimerUI(nodeType);
  }

  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnConfigure = nodeType.prototype.onConfigure;
  const origOnConnectionsChange = nodeType.prototype.onConnectionsChange;
  const origOnExecuted = nodeType.prototype.onExecuted;
  const origOnRemoved = nodeType.prototype.onRemoved;

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;
    if (node._iseqTimerLogicInitialized) return ret;
    node._iseqTimerLogicInitialized = true;
    node._iseqTimerDisposed = false;
    node._lastDigitClick = 0;
    node._flashTime = 0;
    node._iseqTimerRestored = false;
    node._iseqTimerEpoch = 0;
    node._iseqUniversalPromptId = "";
    node._iseqCandidateStarts = new Map();
    node._iseqUniversalTerminals = new Map();
    scheduleGraphIdentityReconcile(node);

    // Fresh state for every node; nothing is inherited from other Timers.
    const state = new TimerInstanceState({
      workflowUid: readWorkflowUid(node.graph),
      nodeUid: readNodeUid(node, "timer"),
      total: 0,
    });
    node._iseqTimerState = state;

    const refreshIdentity = () => {
      const workflowUid = readWorkflowUid(node.graph);
      const nodeUid = readNodeUid(node, "timer");
      if (
        state.workflowUid &&
        state.nodeUid &&
        (state.workflowUid !== workflowUid || state.nodeUid !== nodeUid)
      ) {
        state.reset(0);
        node._iseqTimerRestored = false;
      }
      state.workflowUid = workflowUid;
      state.nodeUid = nodeUid;
    };

    const pushState = () => {
      if (node._iseqTimerDisposed || typeof node.updateUI !== "function") return;
      // An idle member Timer mirrors the Queuer total, not the widget default.
      if (isMemberNode(node) && state.status === "READY" && state.current === 0) {
        const total = memberTotal(node);
        if (total > 0) state.total = total;
      }
      const mode = node.properties?.displayMode || "COMPUTE";
      node.updateUI({
        timeStr: formatTimerMs(state.displayMs(mode)),
        statusText: state.displayText(),
        statusColor: statusColor(state),
        isMember: isMemberNode(node),
        isFlashing: Boolean(node._flashTime && Date.now() - node._flashTime < FLASH_DURATION_MS),
      });
    };
    node._iseqPushTimerState = pushState;

    const persist = (immediate = false) => {
      if (node._iseqTimerDisposed || !isMemberNode(node)) return;
      refreshIdentity();
      const queuer = findActiveQueuerNode(node);
      if (!queuer || !state.nodeUid) return;
      const key = buildNodeStateKey(node, HUB_SECTIONS.TIMER);
      const snap = { ...state.snapshot(), node_uid: key };
      writeReloadTransientState(node, HUB_SECTIONS.TIMER, snap, key);
      captureSavedWorkflowViewState(node, HUB_SECTIONS.TIMER, snap);
      const write = () => writeTimerSectionState(queuer, key, snap, node).catch(() => {});
      if (immediate) {
        write();
        return;
      }
      if (node._iseqTimerPersistTimer) clearTimeout(node._iseqTimerPersistTimer);
      node._iseqTimerPersistTimer = setTimeout(() => {
        node._iseqTimerPersistTimer = null;
        write();
      }, PERSIST_DEBOUNCE_MS);
    };
    node._iseqPersistTimer = persist;

    node.getTimerSnapshot = () => {
      refreshIdentity();
      return {
        ...state.snapshot(),
        node_uid: buildNodeStateKey(node, HUB_SECTIONS.TIMER),
      };
    };

    node.resetTimerState = () => {
      // A debounced pre-Reset write must not recreate a deleted snapshot.
      if (node._iseqTimerPersistTimer) {
        clearTimeout(node._iseqTimerPersistTimer);
        node._iseqTimerPersistTimer = null;
      }
      state.reset(isMemberNode(node) ? memberTotal(node) : 0);
      refreshIdentity();
      node._iseqUniversalPromptId = "";
      const key = buildNodeStateKey(node, HUB_SECTIONS.TIMER);
      clearReloadTransientState(node, HUB_SECTIONS.TIMER, key);
      clearSavedWorkflowViewState(node, HUB_SECTIONS.TIMER);
      if (isMemberNode(node)) persist(true);
      pushState();
    };

    node.onModeChanged = () => pushState();
    node.onColorChanged = () => pushState();

    node.onLedClick = (now = Date.now()) => {
      if (node._iseqTimerDisposed) return;
      const mode = node.properties?.displayMode || "COMPUTE";
      const isDoubleClick =
        node._lastDigitClick > 0 && now - node._lastDigitClick < DOUBLE_CLICK_MS;
      node._lastDigitClick = isDoubleClick ? 0 : now;
      if (isMemberNode(node)) {
        // Member clocks cannot pause or reset by hand; only Queuer Reset clears them.
        if (state.computePaused) state.resumeCompute(now);
        node._flashTime = now;
        pushState();
        return;
      }
      if (isDoubleClick) {
        node.resetTimerState();
        return;
      }
      if (mode === "COMPUTE" && state.isActive()) {
        if (state.computePaused) state.resumeCompute(now);
        else state.pauseCompute(now);
      } else {
        node._flashTime = now;
      }
      pushState();
    };

    const restoreMemberState = async () => {
      if (node._iseqTimerDisposed || node._iseqTimerRestored) return false;
      if (!isMemberNode(node)) return false;
      refreshIdentity();
      if (!state.nodeUid) return false;
      node._iseqTimerRestored = true;
      const epoch = node._iseqTimerEpoch;
      const queuer = findActiveQueuerNode(node);
      if (!queuer) return false;
      const key = buildNodeStateKey(node, HUB_SECTIONS.TIMER);

      // The snapshot is authoritative; transient state only fills an empty section.
      try {
        const [section, checkpoint] = await Promise.all([
          readTimerSectionState(node, key).catch(() => null),
          loadCheckpointSnapshot({ node: queuer }).catch(() => null),
        ]);
        if (node._iseqTimerDisposed || epoch !== node._iseqTimerEpoch) return false;
        // Adoption may have replaced this node's UID while the reads waited.
        refreshIdentity();
        const fromCheckpoint = timerEntryForNode(checkpoint, state.nodeUid);
        const sectionUid = String(section?.node_uid ?? section?.nodeUid ?? "");
        const fromSection =
          section && (!sectionUid || sectionUid === state.nodeUid) ? section : null;
        const entry = fromCheckpoint || fromSection;
        if (entry && state.restoreSnapshot(entry)) {
          pushState();
          return true;
        }
      } catch (_) {}
      const freshKey = buildNodeStateKey(node, HUB_SECTIONS.TIMER);
      const reloadSnap = readReloadTransientState(node, HUB_SECTIONS.TIMER, freshKey);
      if (
        reloadSnap &&
        String(reloadSnap.node_uid ?? reloadSnap.nodeUid ?? state.nodeUid) === state.nodeUid &&
        state.restoreSnapshot(reloadSnap)
      ) {
        pushState();
        return true;
      }
      const savedView = restoreSavedWorkflowViewState(node, HUB_SECTIONS.TIMER);
      if (
        savedView &&
        String(savedView.node_uid ?? savedView.nodeUid ?? "") === state.nodeUid &&
        state.restoreSnapshot(savedView)
      ) {
        pushState();
        return true;
      }
      if (state.status === "READY" && state.current === 0) {
        state.total = memberTotal(node);
        pushState();
      }
      return false;
    };
    node._iseqRestoreTimer = restoreMemberState;

    // --- Member Envelope Events ---

    const applyResumePayload = (detail) => {
      refreshIdentity();
      const entry =
        timerEntryForNode(detail, state.nodeUid) ||
        timerEntryForNode(detail.checkpoint, state.nodeUid);
      if (entry) state.restoreSnapshot(entry);
      state.syncProgress({
        total: detail.total,
        current: detail.current ?? detail.snapshotStep ?? detail.startStep,
        completed: detail.completedCount ?? detail.completed,
      });
      if (!state.isActive()) {
        state.status = "INTERRUPT";
        state.phase = "INTERRUPTED";
      }
      state.checkpointId = String(detail.checkpointId || detail.checkpoint_id || state.checkpointId || "");
      state.isCheckpointResume = true;
    };

    let lastResumeNonce = "";
    const handlers = {
      [HUB_EVENTS.QUEUE_START]: (detail, meta) => {
        node._iseqTimerEpoch = (node._iseqTimerEpoch || 0) + 1;
        const resumed = Boolean(detail.isCheckpointResume || detail.resumed);
        if (resumed) applyResumePayload(detail);
        state.startRun({
          total: detail.total || memberTotal(node),
          startStep: detail.startStep ?? detail.current ?? detail.index ?? 1,
          runId: meta.runId,
          checkpointId: detail.checkpointId || "",
          resumed,
          channel: "DEDICATED",
        });
        if (detail.completedCount != null || detail.completed != null) {
          state.syncProgress({ completed: detail.completedCount ?? detail.completed });
        }
        persist(true);
        pushState();
      },
      [HUB_EVENTS.QUEUE_TICK]: (detail) => {
        state.syncProgress({
          total: detail.total,
          current: detail.current,
          completed: detail.completedCount ?? detail.completed,
        });
        persist();
        pushState();
      },
      [HUB_EVENTS.QUEUE_END]: (detail) => {
        state.markCompleted(detail.total || state.total);
        persist(true);
        pushState();
      },
      [HUB_EVENTS.QUEUE_INTERRUPT]: (detail) => {
        state.syncProgress({
          total: detail.total,
          current: detail.current,
          completed: detail.completedCount ?? detail.completed,
        });
        state.markStopped("INTERRUPT");
        persist(true);
        pushState();
      },
      [HUB_EVENTS.CHECKPOINT_RESUME]: (detail) => {
        const nonce = `${detail.checkpointId || ""}|${detail.index ?? ""}|${detail.completedCount ?? ""}`;
        if (nonce === lastResumeNonce && Date.now() - (node._iseqLastResumeMs || 0) < 100) return;
        lastResumeNonce = nonce;
        node._iseqLastResumeMs = Date.now();
        node._iseqTimerEpoch = (node._iseqTimerEpoch || 0) + 1;
        const queuer = findActiveQueuerNode(node);
        if (queuer) consumeExplicitCheckpointResume(queuer);
        applyResumePayload(detail);
        persist(true);
        pushState();
      },
      [HUB_EVENTS.CHECKPOINT_SAVE]: (detail) => {
        state.checkpointId = String(detail.checkpointId || state.checkpointId || "");
        persist(true);
        pushState();
      },
      [HUB_EVENTS.CHECKPOINT_CLEAR]: () => {
        lastResumeNonce = "";
        node._iseqTimerEpoch = (node._iseqTimerEpoch || 0) + 1;
        node.resetTimerState();
      },
      [HUB_EVENTS.HOLD_CHANGE]: (detail) => {
        state.syncProgress({ total: detail.total, current: detail.index });
        pushState();
      },
      [HUB_EVENTS.HOLD_RERUN]: (detail) => {
        state.syncProgress({ total: detail.total, current: detail.index });
        persist();
        pushState();
      },
      [HUB_EVENTS.SEQUENCE_CHANGED]: (detail) => {
        if (!isMemberNode(node) || state.isActive()) return;
        const total =
          detail.total != null
            ? Math.max(0, Math.floor(Number(detail.total) || 0))
            : memberTotal(node);
        if (state.status === "READY" && state.current === 0) {
          state.total = total;
          pushState();
        }
      },
      [HUB_EVENTS.PROMPT_CLAIMED]: (detail, meta) => {
        const promptId = detail.promptId || meta.promptId;
        if (!promptId) return;
        if (detail.phase === "started") {
          if (detail.kind === "manual" && !state.isActive()) {
            state.startRun({
              total: detail.total || memberTotal(node),
              startStep: detail.index || 1,
              runId: meta.runId,
              channel: "DEDICATED",
            });
          }
          state.promptStarted(promptId, detail.startedAt || Date.now());
        } else if (detail.phase === "finished") {
          state.promptFinished(promptId);
          if (detail.kind === "manual" && detail.outcome === "success") {
            state.syncProgress({ completed: detail.index || state.current });
            state.markStopped("COMPLETED");
          } else if (detail.kind === "manual") {
            state.markStopped("INTERRUPT");
          }
          persist(true);
        }
        pushState();
      },
    };
    handlers[HUB_EVENTS.RESTORE_SNAPSHOT_STATE] = handlers[HUB_EVENTS.CHECKPOINT_RESUME];

    const eventBus = app?.api || api || null;
    const listeners = [];
    if (eventBus?.addEventListener) {
      for (const [name, handler] of Object.entries(handlers)) {
        const listener = (event) => {
          if (node._iseqTimerDisposed) return;
          const detail = unwrapEnvelope(event, node);
          if (!detail) return;
          handler(detail, envelopeMeta(event) || {});
        };
        eventBus.addEventListener(name, listener);
        listeners.push([name, listener]);
      }

      // --- Universal Prompt Timing ---

      const onExecutionStart = async (event) => {
        if (node._iseqTimerDisposed || isMemberNode(node)) return;
        const promptId = promptIdFromEvent(event);
        if (!promptId) return;
        const startedAt = Date.now();
        node._iseqCandidateStarts.set(promptId, startedAt);
        const owned = await promptBelongsToNode(promptId, node, {
          classType: "ImageSeqTimer",
        });
        node._iseqCandidateStarts.delete(promptId);
        if (!owned || node._iseqTimerDisposed || isMemberNode(node)) return;
        node._iseqUniversalPromptId = promptId;
        state.startRun({
          total: widgetTotal(node),
          startStep: 1,
          channel: "UNIVERSAL",
          now: startedAt,
        });
        state.promptStarted(promptId, startedAt);
        const terminal = node._iseqUniversalTerminals.get(promptId);
        node._iseqUniversalTerminals.delete(promptId);
        if (terminal) {
          node._iseqUniversalPromptId = "";
          state.promptFinished(promptId);
          if (terminal === "execution_success") state.markCompleted(widgetTotal(node));
          else state.markStopped(terminal === "execution_error" ? "ERROR" : "INTERRUPT");
        }
        pushState();
      };
      const onTerminal = (type) => (event) => {
        if (node._iseqTimerDisposed || isMemberNode(node)) return;
        const promptId = promptIdFromEvent(event);
        if (!promptId) return;
        if (promptId !== node._iseqUniversalPromptId) {
          node._iseqUniversalTerminals.set(promptId, type);
          if (node._iseqUniversalTerminals.size > 16) {
            node._iseqUniversalTerminals.delete(node._iseqUniversalTerminals.keys().next().value);
          }
          return;
        }
        node._iseqUniversalPromptId = "";
        state.promptFinished(promptId);
        if (type === "execution_success") state.markCompleted(widgetTotal(node));
        else state.markStopped(type === "execution_error" ? "ERROR" : "INTERRUPT");
        pushState();
      };
      const universalListeners = [
        ["execution_start", onExecutionStart],
        ["execution_success", onTerminal("execution_success")],
        ["execution_error", onTerminal("execution_error")],
        ["execution_interrupted", onTerminal("execution_interrupted")],
      ];
      for (const [name, listener] of universalListeners) {
        eventBus.addEventListener(name, listener);
        listeners.push([name, listener]);
      }
    }

    const onBeforeUnload = () => persist(true);
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("beforeunload", onBeforeUnload);
    }

    node._iseqTimerCleanup = () => {
      if (eventBus?.removeEventListener) {
        for (const [name, listener] of listeners) eventBus.removeEventListener(name, listener);
      }
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("beforeunload", onBeforeUnload);
      }
      if (node._iseqTimerPersistTimer) {
        clearTimeout(node._iseqTimerPersistTimer);
        node._iseqTimerPersistTimer = null;
      }
      if (node._iseqRefreshTimer) {
        clearInterval(node._iseqRefreshTimer);
        node._iseqRefreshTimer = null;
      }
    };

    node._iseqRefreshTimer = setInterval(() => {
      if (!node._iseqTimerDisposed && node.graph) pushState();
    }, UI_REFRESH_MS);

    pushState();
    return ret;
  };

  nodeType.prototype.onConfigure = function () {
    const ret = origOnConfigure ? origOnConfigure.apply(this, arguments) : undefined;
    scheduleGraphIdentityReconcile(this);
    if (!this._iseqTimerDisposed) {
      // Defer until links exist so membership reads true on workflow switch.
      setTimeout(() => {
        if (!this._iseqTimerDisposed) {
          this._iseqRestoreTimer?.();
          this._iseqPushTimerState?.();
        }
      }, 0);
    }
    return ret;
  };

  nodeType.prototype.onConnectionsChange = function () {
    const ret = origOnConnectionsChange
      ? origOnConnectionsChange.apply(this, arguments)
      : undefined;
    if (!this._iseqTimerDisposed) {
      if (isMemberNode(this)) {
        if (this._iseqTimerState?.computePaused) this._iseqTimerState.resumeCompute(Date.now());
        queueMicrotask(() => this._iseqRestoreTimer?.());
      }
      else if (this._iseqTimerState?.status === "READY") {
        this._iseqTimerState.total = 0;
      }
      this._iseqPushTimerState?.();
    }
    return ret;
  };

  nodeType.prototype.onExecuted = function (message) {
    const ret = origOnExecuted ? origOnExecuted.apply(this, arguments) : undefined;
    // Backend total only refines the display; timing is prompt-owned.
    const rawTotal = Array.isArray(message?.total_images)
      ? message.total_images[0]
      : message?.total_images;
    if (
      !this._iseqTimerDisposed &&
      this._iseqTimerState &&
      !isMemberNode(this) &&
      Number(rawTotal) > 0 &&
      this._iseqTimerState.status === "READY"
    ) {
      this._iseqTimerState.total = Math.floor(Number(rawTotal));
      this._iseqPushTimerState?.();
    }
    return ret;
  };

  nodeType.prototype.onRemoved = function () {
    this._iseqTimerDisposed = true;
    this._iseqTimerCleanup?.();
    this._iseqTimerCleanup = null;
    this._iseqTimerUiCleanup?.();
    this._iseqTimerUiCleanup = null;
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}

