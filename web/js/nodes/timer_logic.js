// © 2026 Herman Kwan | Released under the MIT License
// web/js/nodes/timer_logic.js
// Engine and controller layer for ImageSeqTimer with one isolated state per node.
// @layer engine+controller
// @version v1.1.1.20261228.1 | @date 2026-12-28 | total_counts input, legacy row renamed on configure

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
  promptClaims,
  readReloadTransientState,
  attachMemberParamWatchers,
  readTimerSectionState,
  restoreSavedWorkflowViewState,
  scheduleGraphIdentityReconcile,
  unwrapEnvelope,
  writeReloadTransientState,
  writeTimerSectionState,
} from "../core/hub.js";
import { nodeRole, readNodeUid, readWorkflowUid } from "../core/identity.js";
import { isMemberNode, linkById, nodeById } from "../core/membership.js";
import {
  lookupPromptEntryFast,
  promptEntryBelongsToNode,
  promptIdFromEvent,
  queuerRunSessions,
} from "../core/envelope.js";
import { comfyGetJson } from "../core/api.js";
import {
  TimerInstanceState,
  clearTimerRunSession,
  findTimerRunSession,
  formatTimerMs,
  inferLinkedTimerTotal,
  resolveGenericTimerTotal,
  shouldAutoJumpTimerTotal,
  stashTimerRunSession,
  timerRunSessionKey,
} from "../core/timer_state.js";
import { setupTimerUI } from "./timer_ui.js";
import { migrateLegacyInterface } from "../core/interface_migration.js";

// total_counts covers image and prompt-only frames; total_images is the
// pre-1.1.1 serialized name, honoured until configure renames the row.
const TOTAL_INPUT_NAME = "total_counts";
const LEGACY_TOTAL_INPUT_NAME = "total_images";
const isTotalInputName = (name) =>
  name === TOTAL_INPUT_NAME || name === LEGACY_TOTAL_INPUT_NAME;
const totalSlotOf = (node) =>
  (node?.inputs || []).find((input) => input?.name === TOTAL_INPUT_NAME) ||
  (node?.inputs || []).find((input) => input?.name === LEGACY_TOTAL_INPUT_NAME) ||
  null;

const DOUBLE_CLICK_MS = 350;
const FLASH_DURATION_MS = 130;
const UI_REFRESH_MS = 100;
const PERSIST_DEBOUNCE_MS = 250;

// --- Per-Node Helpers ---

function totalWidget(node) {
  return (node?.widgets || []).find((w) => w && w.name === TOTAL_INPUT_NAME) ||
    (node?.widgets || []).find((w) => w && w.name === LEGACY_TOTAL_INPUT_NAME) ||
    null;
}

// The widget is the manual total seed; program code rewrites it only for
// the agreed zero-total jump in autoJumpTimerTotal below.
function widgetTotal(node) {
  return Math.max(0, Math.floor(Number(totalWidget(node)?.value) || 0));
}

// Host slots may carry both link shapes at once (an empty links array
// beside the singular input link); union them so a wired slot never
// reads as unconnected.
function slotLinkIds(slot) {
  if (!slot) return [];
  const raw = [
    ...(Array.isArray(slot.links) ? slot.links : slot.links != null ? [slot.links] : []),
    ...(slot.link != null ? [slot.link] : []),
  ];
  return [...new Set(raw.filter((v) => v != null))];
}

// Direct total link origin only; reroutes and math nodes are third-party,
// so a Loader reached through one counts per prompt, never as a batch.
function totalLinkOrigin(node) {
  const slot = totalSlotOf(node);
  const linkId = slotLinkIds(slot)[0];
  if (linkId == null || !node?.graph) return null;
  const link = linkById(node.graph, linkId);
  if (!link) return null;
  const origin = nodeById(node.graph, link.origin_id ?? link.originId ?? link.from_id);
  if (!origin) return null;
  const originSlot = (origin.outputs || [])[link.origin_slot ?? link.originSlot ?? link.from_slot];
  return { origin, originSlot, originSlotName: String(originSlot?.name || "") };
}

// Identity of one wired total source; a learned denominator is only ever
// reused for the same origin node and output slot it was learned from.
function linkedTotalSignature(link) {
  if (!link?.origin) return "";
  const type = String(link.origin.comfyClass || link.origin.type || "");
  return `${type}|${link.origin.id}|${link.originSlotName}`;
}

// A previously executed upstream output, when the host kept one. Only
// total-like keys are read; anything else stays unknown until execution.
function knownLinkedOutput(link) {
  const slotValue = link?.originSlot?.value;
  if (typeof slotValue === "number" || typeof slotValue === "string") {
    return slotValue;
  }
  const outputs =
    app?.nodeOutputs?.[link?.origin?.id] ??
    app?.nodeOutputs?.[String(link?.origin?.id)];
  if (!outputs || typeof outputs !== "object") return null;
  const wanted = new Set([
    String(link.originSlotName || "").toLowerCase(),
    "total",
    "total_counts",
    "total_images",
    "total_count",
    "count",
    "image_count",
  ]);
  for (const [key, value] of Object.entries(outputs)) {
    if (!wanted.has(String(key).toLowerCase())) continue;
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === "number" || typeof first === "string") return first;
  }
  return null;
}

// Any wire on total_counts counts as linked for the jump decision, even if
// its origin cannot be resolved yet; only the slot link itself matters.
function hasTotalLink(node) {
  const slot = totalSlotOf(node);
  return slotLinkIds(slot).length > 0;
}

// Topology proof of member intent: total_counts wired to a Queuer
// MAX_TOTAL output, directly or through reroutes. Counting guards use
// this beside identity membership, because identity fail-closed (a
// missing or duplicated UID, an unsettled workflow UID) must never let
// a member Timer fall into the generic path, where an unknown linked
// total runs provisionally as [1/1] and overwrites the member round.
// Snapshot read/write still requires identity membership alone.
function queuerTotalLink(node) {
  if (!node?.graph) return null;
  const seen = new Set();
  let current = node;
  let inputName = totalSlotOf(node)?.name || TOTAL_INPUT_NAME;
  while (current && !seen.has(current)) {
    seen.add(current);
    const slot = (current.inputs || []).find((input) => input?.name === inputName);
    const linkId = slotLinkIds(slot)[0];
    if (linkId == null) return null;
    const link = linkById(node.graph, linkId);
    if (!link) return null;
    const origin = nodeById(node.graph, link.origin_id ?? link.originId ?? link.from_id);
    if (!origin || (origin.graph && origin.graph !== node.graph)) return null;
    const originSlot = (origin.outputs || [])[link.origin_slot ?? link.originSlot ?? link.from_slot];
    const originSlotName = String(originSlot?.name || "");
    if (nodeRole(origin) === "queuer" && originSlotName.toUpperCase() === "MAX_TOTAL") {
      return { queuer: origin, originSlotName };
    }
    if (!/reroute/i.test(String(origin.comfyClass || origin.type || ""))) return null;
    current = origin;
    inputName = (origin.inputs || [])[0]?.name;
    if (!inputName) return null;
  }
  return null;
}

function isMemberTimer(node) {
  return isMemberNode(node) || Boolean(queuerTotalLink(node));
}

// Identity of the current total_counts wiring. A remount or wheel-zoom
// rebuild can refire connection events for an unchanged link; only a
// signature change is a manual connect or disconnect that may reset a
// stopped generic Timer.
function totalLinkSignature(node) {
  const queuerLink = queuerTotalLink(node);
  if (queuerLink) return `queuer|${queuerLink.queuer.id}|MAX_TOTAL`;
  const link = totalLinkOrigin(node);
  if (link) return linkedTotalSignature(link);
  return hasTotalLink(node) ? "linked-unresolved" : "unlinked";
}

// Agreed exception: a zero total with no total link jumps the widget
// itself to 1 on a direct run and then counts as a manual 1, so it is
// retained and a later disconnect falls back to 1. This applies to the
// default 0, a 0 set back by hand, and a 0 restored from an old workflow
// alike. Member, Loader TOTAL, and third-party links never write it.
function autoJumpTimerTotal(node) {
  const widget = totalWidget(node);
  if (!widget) return false;
  if (
    !shouldAutoJumpTimerTotal({
      widgetTotal: widgetTotal(node),
      linked: hasTotalLink(node),
      member: isMemberTimer(node),
    })
  ) {
    return false;
  }
  node._iseqTimerManualTotal = 1;
  node._iseqTimerTotalLastValue = 1;
  // Sync the host display the same way other programmatic widget writes do:
  // value, any DOM input element, the widget callback, and a canvas redraw.
  node._iseqTimerTotalWriting = true;
  try {
    widget.value = 1;
    if (widget.inputEl) widget.inputEl.value = "1";
    if (typeof widget.callback === "function") widget.callback(1);
    widget.value = 1;
    if (widget.inputEl) widget.inputEl.value = "1";
  } finally {
    node._iseqTimerTotalWriting = false;
  }
  node.graph?.setDirtyCanvas?.(true, true);
  node.setDirtyCanvas?.(true, true);
  return true;
}

// Loader state comes from its checkpoint view, with widget and snapshot fallbacks.
function loaderLinkState(origin) {
  for (const name of ["getLoaderTimerState", "getLoaderTotalState", "getLoaderCheckpointState"]) {
    if (typeof origin?.[name] !== "function") continue;
    try {
      const state = origin[name]() || {};
      const hasActive = state.hasActiveSequence ?? state.has_active_sequence;
      const total = hasActive === false
        ? 0
        : Math.max(0, Math.floor(Number(state.total ?? state.total_count ?? state.count) || 0));
      return {
        total,
        outputMethod: String(state.outputMethod ?? state.output_method ?? "sequence"),
      };
    } catch (_) {}
  }
  const widget = (origin?.widgets || []).find((w) => w?.name === "output_method");
  const snap = typeof origin?.getSequenceSnapshot === "function"
    ? origin.getSequenceSnapshot()
    : origin?._sequenceSnapshot;
  const files = Array.isArray(snap?.files) ? snap.files : Array.isArray(snap?.items) ? snap.items : [];
  return { total: files.length, outputMethod: String(widget?.value || "sequence") };
}

// Effective generic total for display and for the next prompt round. A
// third-party denominator comes from idle inference first, then the value
// learned from the backend return for this exact link, then the running
// round itself; unknown stays zero idle and provisional one while running.
function genericTotal(node) {
  const link = totalLinkOrigin(node);
  const isLoader = Boolean(
    link && nodeRole(link.origin) === "loader" && link.originSlotName.toUpperCase() === "TOTAL",
  );
  const loader = isLoader ? loaderLinkState(link.origin) : { total: 0, outputMethod: "sequence" };
  let linkedTotal = 0;
  if (link && !isLoader) {
    const inferred = inferLinkedTimerTotal({
      originSlotName: link.originSlotName,
      widgets: link.origin.widgets || [],
      knownOutput: knownLinkedOutput(link),
    });
    const learned =
      node._iseqTimerLinkedTotal?.signature === linkedTotalSignature(link)
        ? node._iseqTimerLinkedTotal.total
        : 0;
    const state = node._iseqTimerState;
    const running =
      state?.totalSource === "third-party" && state.isActive() ? state.total : 0;
    linkedTotal = inferred > 0 ? inferred : learned > 0 ? learned : running;
  }
  return resolveGenericTimerTotal({
    manualTotal: node._iseqTimerManualTotal ?? widgetTotal(node),
    linkedKind: isLoader ? "loader" : link ? "third-party" : "",
    loaderTotal: loader.total,
    loaderOutputMethod: loader.outputMethod,
    linkedTotal,
  });
}

// Remember a backend-returned denominator for this exact link only; the
// manual widget seed is never written by a linked value.
function learnLinkedTotal(node, total) {
  const link = totalLinkOrigin(node);
  const value = Math.max(0, Math.floor(Number(total) || 0));
  if (!link || value <= 0) return false;
  if (nodeRole(link.origin) === "loader" && link.originSlotName.toUpperCase() === "TOTAL") {
    return false;
  }
  node._iseqTimerLinkedTotal = { signature: linkedTotalSignature(link), total: value };
  return true;
}

// Idle member total mirrors the loaded sequence; no sequence means zero.
// The wired Queuer is authoritative, not the first Queuer in the graph.
function memberQueuer(node) {
  return queuerTotalLink(node)?.queuer || findActiveQueuerNode(node);
}

function memberTotal(node) {
  const queuer = memberQueuer(node);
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
    node._iseqTimerPendingLinkedTotals = new Map();
    node._iseqTimerLinkedTotal = null;
    node._iseqTimerLastGenericPromptId = "";
    node._iseqTimerManualTotal = widgetTotal(node);
    node._iseqTimerTotalLastValue = node._iseqTimerManualTotal;
    node._iseqTimerTotalWriting = false;
    node._iseqTimerRestoring = false;
    node._iseqTimerTotalLinkSignature = totalLinkSignature(node);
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
      if (isMemberTimer(node) && state.status === "READY" && state.current === 0) {
        const total = memberTotal(node);
        if (total > 0) state.total = total;
      } else if (!isMemberTimer(node)) {
        // Idle generic totals follow their source: Loader, linked, manual.
        const effective = genericTotal(node);
        state.setIdleTotal(effective.idleTotal, {
          totalSource: effective.source,
          batchFull: effective.batchFull,
        });
      }
      const mode = node.properties?.displayMode || "COMPUTE";
      node.updateUI({
        timeStr: formatTimerMs(state.displayMs(mode)),
        statusText: state.displayText(),
        statusColor: statusColor(state),
        isMember: isMemberTimer(node),
        isFlashing: Boolean(node._flashTime && Date.now() - node._flashTime < FLASH_DURATION_MS),
      });
    };
    node._iseqPushTimerState = pushState;

    // The live member snapshot is stashed in module state so a workflow
    // switch that recreates this node adopts running clocks, not a freeze.
    const stashLiveTimer = () => {
      if (!state.isActive() || state.channel !== "DEDICATED") return;
      refreshIdentity();
      const key = timerRunSessionKey(state.workflowUid, state.nodeUid);
      if (!key) return;
      node._iseqTimerSessionKey = key;
      stashTimerRunSession(key, { ...state.snapshot(), node_uid: state.nodeUid });
    };
    node._iseqStashLiveTimer = stashLiveTimer;

    const persist = (immediate = false) => {
      stashLiveTimer();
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
      clearTimerRunSession(
        node._iseqTimerSessionKey || timerRunSessionKey(state.workflowUid, state.nodeUid),
      );
      // A debounced pre-Reset write must not recreate a deleted snapshot.
      if (node._iseqTimerPersistTimer) {
        clearTimeout(node._iseqTimerPersistTimer);
        node._iseqTimerPersistTimer = null;
      }
      const member = isMemberTimer(node);
      if (member) {
        state.reset(memberTotal(node), { totalSource: "member", batchFull: false });
      } else {
        const effective = genericTotal(node);
        state.reset(effective.idleTotal, {
          totalSource: effective.source,
          batchFull: effective.batchFull,
        });
      }
      refreshIdentity();
      node._iseqUniversalPromptId = "";
      node._iseqTimerLastGenericPromptId = "";
      node._iseqTimerPendingLinkedTotals?.clear();
      const key = buildNodeStateKey(node, HUB_SECTIONS.TIMER);
      clearReloadTransientState(node, HUB_SECTIONS.TIMER, key);
      clearSavedWorkflowViewState(node, HUB_SECTIONS.TIMER);
      if (isMemberTimer(node)) persist(true);
      pushState();
    };

    // A manual total edit resets an idle generic Timer to [0/N] or [0/0].
    const bindTotalWidget = () => {
      const widget = totalWidget(node);
      if (!widget || widget._iseqTimerBound) return;
      widget._iseqTimerBound = true;
      const origCallback = widget.callback;
      widget.callback = function (value) {
        const result = origCallback ? origCallback.apply(this, arguments) : undefined;
        const next = Math.max(0, Math.floor(Number(value ?? widget.value) || 0));
        node._iseqTimerManualTotal = next;
        if (node._iseqTimerTotalWriting) {
          // The auto-jump write already set the manual seed; it must not
          // reset the run that is about to start.
          node._iseqTimerTotalLastValue = next;
          return result;
        }
        const changed = next !== node._iseqTimerTotalLastValue;
        node._iseqTimerTotalLastValue = next;
        if (!changed && node._iseqTimerRestoring) {
          // Host re-applying the stored value during restore; no reset.
          pushState();
          return result;
        }
        if (!isMemberTimer(node) && !state.isActive() && !totalLinkOrigin(node)) {
          node.resetTimerState();
        } else {
          pushState();
        }
        return result;
      };
    };
    node._iseqBindTimerTotalWidget = bindTotalWidget;
    bindTotalWidget();
    attachMemberParamWatchers(node, HUB_SECTIONS.TIMER);
    node._iseqOnMemberParamsApplied = () => {
      node._iseqTimerManualTotal = widgetTotal(node);
      node._iseqTimerTotalLastValue = node._iseqTimerManualTotal;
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
      if (isMemberTimer(node)) {
        // Member clocks cannot pause or reset by hand; only Queuer Reset clears them.
        if (state.computePaused) state.resumeCompute(now);
        node._flashTime = now;
        pushState();
        return;
      }
      if (isDoubleClick) {
        // Running generic Timers reset clocks only; the count and the claimed
        // prompt keep going. Stopped, completed, or interrupted Timers clear
        // clocks and count together and stay stopped.
        if (!state.manualReset(now)) node.resetTimerState();
        else pushState();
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
      if (node._iseqTimerDisposed) return false;
      if (node._iseqTimerRestored && state.isActive()) return false;
      if (!isMemberNode(node)) return false;
      refreshIdentity();
      if (!state.nodeUid) return false;
      const stashKey = timerRunSessionKey(state.workflowUid, state.nodeUid);
      const stashed = findTimerRunSession(state.workflowUid, state.nodeUid);
      if (stashed) {
        const activeId = Array.isArray(stashed.active_prompt_ids)
          ? stashed.active_prompt_ids[0]
          : "";
        const session = activeId ? queuerRunSessions.getByPrompt(activeId) : null;
        const seenCurrent = state.current;
        const seenCompleted = state.completedSteps;
        if (state.adoptRunningSnapshot(stashed, { terminalAt: session?.terminalAt || 0 })) {
          // A tick that landed before adoption must not regress.
          state.syncProgress({
            total: state.total,
            current: Math.max(seenCurrent, state.current),
            completed: Math.max(seenCompleted, state.completedSteps),
          });
          node._iseqTimerSessionKey = stashKey;
          node._iseqTimerRestored = true;
          pushState();
          return true;
        }
      }
      if (node._iseqTimerRestored) return false;
      node._iseqTimerRestored = true;
      // A section miss or an empty READY entry never overwrites progress
      // already on this node (interrupt clocks and count included).
      const stateHasProgress =
        state.completedSteps > 0 ||
        state.current > 0 ||
        state.computeMs() > 0 ||
        state.totalMs() > 0 ||
        ["INTERRUPT", "COMPLETED", "ERROR"].includes(state.status);
      const restoreEntry = (entry) => {
        if (!entry || typeof entry !== "object") return false;
        const entryProgress =
          Math.max(0, Math.floor(Number(entry.completed_steps ?? entry.completedSteps) || 0)) +
          Math.max(0, Math.floor(Number(entry.current) || 0)) +
          Math.max(0, Number(entry.compute_ms ?? entry.computeMs) || 0) +
          Math.max(0, Number(entry.total_ms ?? entry.totalMs) || 0);
        if (stateHasProgress && entryProgress <= 0) return false;
        return state.restoreSnapshot(entry);
      };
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
        const liveEntry =
          fromSection && String(fromSection.status || "").toUpperCase() === "RUNNING"
            ? fromSection
            : entry;
        const liveActiveId = Array.isArray(liveEntry?.active_prompt_ids)
          ? liveEntry.active_prompt_ids[0]
          : "";
        const liveSession = liveActiveId ? queuerRunSessions.getByPrompt(liveActiveId) : null;
        const seenCurrent = state.current;
        const seenCompleted = state.completedSteps;
        if (
          liveEntry &&
          String(liveEntry.status || "").toUpperCase() === "RUNNING" &&
          liveSession &&
          state.adoptRunningSnapshot(liveEntry, { terminalAt: liveSession.terminalAt || 0 })
        ) {
          state.syncProgress({
            total: state.total,
            current: Math.max(seenCurrent, state.current),
            completed: Math.max(seenCompleted, state.completedSteps),
          });
          pushState();
          return true;
        }
        if (entry && restoreEntry(entry)) {
          pushState();
          return true;
        }
      } catch (_) {}
      const freshKey = buildNodeStateKey(node, HUB_SECTIONS.TIMER);
      const reloadSnap = readReloadTransientState(node, HUB_SECTIONS.TIMER, freshKey);
      if (
        reloadSnap &&
        String(reloadSnap.node_uid ?? reloadSnap.nodeUid ?? state.nodeUid) === state.nodeUid &&
        restoreEntry(reloadSnap)
      ) {
        pushState();
        return true;
      }
      const savedView = restoreSavedWorkflowViewState(node, HUB_SECTIONS.TIMER);
      if (
        savedView &&
        String(savedView.node_uid ?? savedView.nodeUid ?? "") === state.nodeUid &&
        restoreEntry(savedView)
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
          batchFull: false,
          totalSource: "member",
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
        if (!state.isActive()) {
          state.status = "RUNNING";
          state.phase = "RUNNING";
          if (state.totalStartedAt <= 0) state.totalStartedAt = Date.now();
        }
        persist();
        pushState();
      },
      [HUB_EVENTS.QUEUE_END]: (detail) => {
        state.markCompleted(detail.total || state.total);
        clearTimerRunSession(node._iseqTimerSessionKey);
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
        clearTimerRunSession(node._iseqTimerSessionKey);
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
      [HUB_EVENTS.CHECKPOINT_CLEAR]: (detail) => {
        lastResumeNonce = "";
        node._iseqTimerEpoch = (node._iseqTimerEpoch || 0) + 1;
        node.resetTimerState();
        // Reset resyncs Queuer slot counts before clearing; mirror that
        // total so the member Timer idles at [0/N], not the cleared round.
        const total = Math.max(0, Math.floor(Number(detail?.total) || 0));
        if (isMemberTimer(node) && total > 0 && state.current === 0) {
          state.total = total;
          pushState();
        }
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
        if (!isMemberTimer(node) || state.isActive()) return;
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
        // A claimed Queue All prompt carries the round total and index;
        // initializing from it on submit/start keeps the first frame at
        // [1/N] on a fresh round even if QUEUE_START never arrived.
        const beginClaimedQueuePrompt = () => {
          if (detail.kind && detail.kind !== "queue_all") return;
          state.beginMemberPrompt({
            total: detail.total || memberTotal(node),
            index: detail.index || detail.current || 1,
            completed: detail.completedCount ?? detail.completed ?? null,
            runId: meta.runId || "",
          });
        };
        if (detail.phase === "submitted") {
          beginClaimedQueuePrompt();
          stashLiveTimer();
        } else if (detail.phase === "started") {
          beginClaimedQueuePrompt();
          if (detail.kind === "manual" && !state.isActive()) {
            state.startRun({
              total: detail.total || memberTotal(node),
              startStep: detail.index || 1,
              runId: meta.runId,
              channel: "DEDICATED",
              batchFull: false,
              totalSource: "member",
            });
          }
          state.promptStarted(promptId, detail.startedAt || Date.now());
          stashLiveTimer();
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
        if (node._iseqTimerDisposed) return;
        const promptId = promptIdFromEvent(event);
        if (!promptId) return;
        const startedAt = Date.now();
        if (isMemberTimer(node)) {
          // Member prompts never take the generic path: an unknown linked
          // total there runs as [1/1] and would overwrite the member
          // round. During Queue All the wired Queuer's live total and
          // index initialize a fresh round on the first frame (a
          // completed previous round included) and only sync a
          // continuing one; Hold and manual prompts stay with the
          // claimed-prompt handler above.
          const queuer = memberQueuer(node);
          const mode = String(queuer?._iseqMode || "");
          if (queuer && (mode === "AUTO_RUNNING" || mode === "STOPPING")) {
            // Host execution events are global: only this Queuer's claimed
            // prompt, or a prompt proven to contain this Timer, may open
            // or sync the member round.
            const claim = promptClaims.claimOf(promptId);
            const claimedHere = Boolean(
              claim &&
                (claim.sourceNodeUid === readNodeUid(queuer, "queuer") ||
                  claim.memberNodeUids?.has(readNodeUid(node, "timer"))),
            );
            const claimIdentityKnown = Boolean(
              claim && (claim.sourceNodeUid || claim.memberNodeUids?.size > 0),
            );
            const owned =
              claimedHere ||
              (!claimIdentityKnown &&
                promptEntryBelongsToNode(
                  await lookupPromptEntryFast(promptId, comfyGetJson),
                  node,
                  { classType: "ImageSeqTimer" },
                ));
            if (owned && !node._iseqTimerDisposed && isMemberTimer(node)) {
              state.beginMemberPrompt({
                total: memberTotal(node),
                index:
                  typeof queuer._getIndex === "function" ? queuer._getIndex() || 1 : 1,
                completed: queuer._iseqCompletedCount ?? null,
                runId: queuer._iseqRunId || "",
                now: startedAt,
              });
              state.promptStarted(promptId, startedAt);
              stashLiveTimer();
              pushState();
            }
          }
          return;
        }
        node._iseqCandidateStarts.set(promptId, startedAt);
        // Claimed prompts use the registry; unclaimed terminal prompts are
        // proven from queue and history in parallel before history lags.
        const owned = promptClaims.claimOf(promptId)
          ? await promptBelongsToNode(promptId, node, { classType: "ImageSeqTimer" })
          : promptEntryBelongsToNode(
              await lookupPromptEntryFast(promptId, comfyGetJson),
              node,
              { classType: "ImageSeqTimer" },
            );
        node._iseqCandidateStarts.delete(promptId);
        if (!owned || node._iseqTimerDisposed || isMemberTimer(node)) {
          node._iseqTimerPendingLinkedTotals.delete(promptId);
          return;
        }
        node._iseqUniversalPromptId = promptId;
        node._iseqTimerLastGenericPromptId = promptId;
        // An executed return that beat the ownership proof already carries
        // this prompt's wired total; learn it before resolving the round.
        const pendingTotal = node._iseqTimerPendingLinkedTotals.get(promptId);
        node._iseqTimerPendingLinkedTotals.delete(promptId);
        if (pendingTotal > 0) learnLinkedTotal(node, pendingTotal);
        // Only a proven direct run of this Timer may jump an unlinked
        // zero total to 1; linked totals and a manual N are left alone.
        autoJumpTimerTotal(node);
        const effective = genericTotal(node);
        state.beginGenericPrompt({
          total: effective.runTotal,
          batchFull: effective.batchFull,
          totalSource: effective.source,
          now: startedAt,
        });
        state.promptStarted(promptId, startedAt);
        const terminal = node._iseqUniversalTerminals.get(promptId);
        node._iseqUniversalTerminals.delete(promptId);
        if (terminal) {
          node._iseqUniversalPromptId = "";
          state.finishGenericPrompt(
            promptId,
            terminal === "execution_success"
              ? "success"
              : terminal === "execution_error" ? "error" : "interrupt",
          );
        }
        pushState();
      };
      const onTerminal = (type) => (event) => {
        if (node._iseqTimerDisposed) return;
        const promptId = promptIdFromEvent(event);
        if (!promptId) return;
        if (isMemberTimer(node)) {
          // Member outcomes are governed by the Queuer tick/end/interrupt
          // envelopes; the host terminal only stops this prompt's COMPUTE
          // accumulation, it never finishes a generic round.
          void type;
          if (state.activePromptIds.has(promptId)) state.promptFinished(promptId);
          pushState();
          return;
        }
        if (promptId !== node._iseqUniversalPromptId) {
          node._iseqUniversalTerminals.set(promptId, type);
          if (node._iseqUniversalTerminals.size > 16) {
            node._iseqUniversalTerminals.delete(node._iseqUniversalTerminals.keys().next().value);
          }
          return;
        }
        node._iseqUniversalPromptId = "";
        state.finishGenericPrompt(
          promptId,
          type === "execution_success"
            ? "success"
            : type === "execution_error" ? "error" : "interrupt",
        );
        pushState();
      };
      // The backend return echoes the actual wired total_counts value.
      // Intake runs here, prompt-checked like Viewer/Saver, never through
      // the identity-less onExecuted: another workflow's prompt must not
      // set this Timer's denominator. Only a third-party link consumes it;
      // member, Loader batch, manual, and auto totals are governed above.
      const onExecutedTotal = async (event) => {
        if (node._iseqTimerDisposed || isMemberTimer(node)) return;
        const detail = event?.detail || {};
        if (String(detail.node) !== String(node.id) || !detail.output) return;
        const promptId = promptIdFromEvent(event);
        if (!promptId) return;
        const echoed = detail.output.total_counts ?? detail.output.total_images;
        const raw = Array.isArray(echoed) ? echoed[0] : echoed;
        const total = Math.floor(Number(raw));
        if (!Number.isFinite(total) || total <= 0) return;
        const link = totalLinkOrigin(node);
        if (!link) return;
        if (
          nodeRole(link.origin) === "loader" &&
          link.originSlotName.toUpperCase() === "TOTAL"
        ) {
          return;
        }
        const owned = promptClaims.claimOf(promptId)
          ? await promptBelongsToNode(promptId, node, { classType: "ImageSeqTimer" })
          : promptEntryBelongsToNode(
              await lookupPromptEntryFast(promptId, comfyGetJson),
              node,
              { classType: "ImageSeqTimer" },
            );
        if (!owned || node._iseqTimerDisposed || isMemberTimer(node)) return;
        if (
          node._iseqCandidateStarts.has(promptId) ||
          node._iseqUniversalTerminals.has(promptId)
        ) {
          // The round has not begun yet; execution_start consumes this.
          node._iseqTimerPendingLinkedTotals.set(promptId, total);
          if (node._iseqTimerPendingLinkedTotals.size > 16) {
            node._iseqTimerPendingLinkedTotals.delete(
              node._iseqTimerPendingLinkedTotals.keys().next().value,
            );
          }
          return;
        }
        // A return for an older prompt must not overwrite a newer round.
        if (
          promptId !== node._iseqUniversalPromptId &&
          promptId !== node._iseqTimerLastGenericPromptId
        ) {
          return;
        }
        if (state.applyExecutedLinkedTotal(total)) {
          learnLinkedTotal(node, total);
          pushState();
        }
      };
      const universalListeners = [
        ["executed", onExecutedTotal],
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

  nodeType.prototype.onConfigure = function (info) {
    // Rename a pre-1.1.1 total_images row in place: slot, link, and the
    // saved widget value all stay exactly where they were.
    migrateLegacyInterface(this, "ImageSeqTimer", info);
    const ret = origOnConfigure ? origOnConfigure.apply(this, arguments) : undefined;
    migrateLegacyInterface(this, "ImageSeqTimer", info);
    scheduleGraphIdentityReconcile(this);
    if (!this._iseqTimerDisposed) {
      // Restored links are not a manual connection and must not reset state.
      // A restored 0 is the manual seed like any other: unlinked, it jumps
      // to 1 on the next direct run, same as a default or hand-set 0.
      this._iseqTimerManualTotal = widgetTotal(this);
      this._iseqTimerTotalLastValue = this._iseqTimerManualTotal;
      this._iseqBindTimerTotalWidget?.();
      this._iseqTimerTotalLinkSignature = totalLinkSignature(this);
      this._iseqTimerRestoring = true;
      if (this._iseqTimerRestoreTimer) clearTimeout(this._iseqTimerRestoreTimer);
      this._iseqTimerRestoreTimer = setTimeout(() => {
        this._iseqTimerRestoring = false;
        this._iseqTimerRestoreTimer = null;
        this._iseqPushTimerState?.();
      }, 1200);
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

  nodeType.prototype.onConnectionsChange = function (type, slotIndex, connected, linkInfo, ioInfo) {
    const ret = origOnConnectionsChange
      ? origOnConnectionsChange.apply(this, arguments)
      : undefined;
    if (this._iseqTimerDisposed) return ret;
    const isInput = type === 1 || type === "input";
    const inputName = isInput
      ? String(ioInfo?.name || this.inputs?.[slotIndex]?.name || "")
      : "";
    // Passthrough wiring never changes membership, totals, or clocks.
    if (inputName === "passthrough") {
      this._iseqPushTimerState?.();
      return ret;
    }
    const linkSignature = isTotalInputName(inputName) ? totalLinkSignature(this) : null;
    const sameLinkSignature =
      linkSignature != null && linkSignature === this._iseqTimerTotalLinkSignature;
    if (linkSignature != null) this._iseqTimerTotalLinkSignature = linkSignature;
    if (isMemberTimer(this)) {
      if (this._iseqTimerState?.computePaused) this._iseqTimerState.resumeCompute(Date.now());
      queueMicrotask(() => this._iseqRestoreTimer?.());
      this._iseqPushTimerState?.();
      return ret;
    }
    if (inputName && !isTotalInputName(inputName)) {
      this._iseqPushTimerState?.();
      return ret;
    }
    const state = this._iseqTimerState;
    if (state?.isActive()) {
      // A running round keeps its clocks and count; only a direct Loader
      // link may refresh the denominator and batch display mode in flight.
      // A third-party denominator corrects at the next prompt or executed
      // return, and disconnect fallback applies to the next round.
      const effective = genericTotal(this);
      if (effective.source === "loader" && effective.idleTotal > 0) {
        state.total = effective.idleTotal;
        state.batchFull = effective.batchFull;
        state.totalSource = "loader";
      }
    } else if (
      !this._iseqTimerRestoring &&
      isTotalInputName(inputName) &&
      !sameLinkSignature
    ) {
      // Manual connect or disconnect re-initializes a stopped generic Timer.
      // A refired event for the unchanged link (remount, wheel zoom)
      // keeps interrupted clocks and count:
      // Loader or inferable third-party [0/N], unknown third-party [0/0]
      // until the first executed return, disconnect back to the manual seed.
      this.resetTimerState?.();
      return ret;
    }
    this._iseqPushTimerState?.();
    return ret;
  };

  nodeType.prototype.onExecuted = function (message) {
    const ret = origOnExecuted ? origOnExecuted.apply(this, arguments) : undefined;
    // Backend total intake runs through the prompt-checked executed
    // listener above; this identity-less hook must not set a denominator.
    void message;
    return ret;
  };

  nodeType.prototype.onRemoved = function () {
    // Workflow switch destroys this node; stash the live member run so the
    // recreated Timer adopts continuous clocks and count on return.
    this._iseqStashLiveTimer?.();
    this._iseqTimerDisposed = true;
    if (this._iseqTimerRestoreTimer) clearTimeout(this._iseqTimerRestoreTimer);
    this._iseqTimerCleanup?.();
    this._iseqTimerCleanup = null;
    this._iseqTimerUiCleanup?.();
    this._iseqTimerUiCleanup = null;
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}

export const registerTimer = registerTimerLogic;
