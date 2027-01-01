// © 2027 Herman Kwan | Released under the MIT License
// web/js/core/hub.js
// Snapshot hub: schema v2 persistence, envelope bus, and prompt claims on the identity layer.
// @layer core
// @version v1.1.2.20261229.1 | @date 2026-12-29 | Prompt pending clear guards and reopen rescue

import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";
import {
  BOUND_PATH_KEY,
  NODE_UID_KEY,
  WORKFLOW_UID_KEY,
  bumpGraphEpoch,
  decideSnapshotAdoption,
  identityRegistry,
  planAdoptedNodeUids,
  captureIdentityContext,
  decideIdentitySettlement,
  clearNodeStateProperties,
  readNodeOwnerWorkflowUid,
  stampNodeOwnerWorkflow,
  ensureNodeUid,
  ensureWorkflowUid,
  generateUid,
  isImageSeqNode,
  isSubgraphGraph,
  rootGraphFor,
  canonicalNodeUid,
  nodeRole,
  isUnsavedPlaceholderPath,
  normalizeBoundPath,
  peekGraphSession,
  readGraphBoundPath,
  stampNodeBoundPath,
  readNodeUid,
  readWorkflowUid,
  reconcileGraphIdentity as reconcileIdentity,
  registerGraphIdentity,
  sanitizeUidSegment as sanitizeIdentitySegment,
  sessionFor,
  validateIdentityContext,
} from "./identity.js";
import {
  HUB_EVENTS,
  PromptClaimRegistry,
  createEnvelope,
  envelopeMeta,
  extractPromptId,
  isKnownHubEvent,
  promptContainsNode,
  promptIdFromEvent,
  promptWorkflowUid,
  queuerRunSessions,
  unwrapEnvelope,
} from "./envelope.js";
import {
  DeletedSnapshotGuard,
  SnapshotHealCache,
  WriteQueue,
  computeNameCode,
  emptySection,
  migrateSnapshotDoc,
  normalizeCheckpoint,
  normalizeMembers,
  normalizeSection,
  normalizeWorkflowName as normalizeSnapshotWorkflowName,
  parseLegacySectionKey,
  readCheckpointEntry,
  rescueLoaderPromptDirectory,
  sectionHasSnapshotContent,
  uploadCleanupFailureDetail,
} from "./snapshot.js";
import {
  apiPostWithStatus,
  cacheClear,
  cacheRefs,
  cacheStats,
  comfyGetJson,
  deleteUploadScope,
  identityPathInfo,
  registerComfyFetchApi,
} from "./api.js";
import { pruneLegacyGraphExtra, purgeLegacyStorage } from "./legacy.js";
import {
  ParamEditScheduler,
  applyMemberParams,
  collectMemberParams,
  memberParamKeys,
  memberParamsAuthority,
  normalizeMemberParams,
  resolveMemberParams,
} from "./member_params.js";
import {
  canWriteSnapshotSection,
  computeMembers,
  findQueuerNode,
  isMemberNode,
  describeMembers,
  memberTargetUids,
} from "./membership.js";

export { HUB_EVENTS, envelopeMeta, extractPromptId, promptIdFromEvent, unwrapEnvelope };
export { computeMembers, findQueuerNode, memberTargetUids };

// Queuer execution modes, moved here when the legacy state layer was deleted.
export const MODE = Object.freeze({
  IDLE: "IDLE",
  AUTO_RUNNING: "AUTO_RUNNING",
  STOPPING: "STOPPING",
  ABORTED: "ABORTED",
});

// --- Endpoints, Storage Keys & Constants ---

const HUB_CKPT_ENDPOINT = "/queuer_checkpoint";
const HUB_SNAPSHOT_STATE_ENDPOINT = "/snapshot_state";

export const HUB_SNAPSHOT_DIR = "snapshots";
export const HUB_SESSION_FLAG_KEY = "iseq_tab_session_v1";
export const HUB_RELOAD_STATE_PREFIX = "iseq_reload_state_v1:";
export const HUB_EXPLICIT_RESUME_KEY = "iseq_explicit_ckpt_resume_v1";
export const HUB_SAVED_VIEW_EXTRA_KEY = "iseq_saved_view_state_v1";
const HUB_LAST_SNAPSHOT_PATH_KEY = "iseq_last_snapshot_path";
const HUB_FULL_SNAPSHOT_CACHE_PREFIX = "iseq_full_snapshot_v1:";

export const HUB_SECTIONS = Object.freeze({
  LOADER: "loader",
  QUEUER: "queuer",
  TIMER: "timer",
  VIEWER: "viewer",
  SAVER: "saver",
});

export const HUB_RESTORE_MODES = Object.freeze({
  FRESH: "fresh",
  RELOAD: "reload",
  SAVED_REOPEN: "saved_reopen",
  UNSAVED_REOPEN: "unsaved_reopen",
});

const DEFAULT_NODE_PREFIX = "node";

let _reloadDetectedThisLoad = null;
let _pageUnloadingFlag = false;
const _inFlightSnapshotLoads = new Map();
const _forkChecksInFlight = new WeakMap();
const _boundChecksInFlight = new WeakMap();
const _reconcileScheduled = new WeakSet();
const _snapshotWriteQueue = new WriteQueue();
const _snapshotVersions = new Map();
const _deletedSnapshotGuard = new DeletedSnapshotGuard();
const _snapshotHealCache = new SnapshotHealCache();
let _snapshotHealInFlightKey = "";
let _versionConflictNotifiedAt = 0;
// One writer token per page load: the server merges this tab's own section
// writes even on a stale expected version, and only another tab conflicts.
const _snapshotWriterId =
  `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

function snapshotVersionKey(id) {
  return id?.workflow_uid && id?.queuer_id ? `${id.workflow_uid}:${id.queuer_id}` : "";
}

function rememberSnapshotVersion(id, version, { force = false } = {}) {
  const key = snapshotVersionKey(id);
  if (!key || !Number.isFinite(Number(version))) return;
  // The baseline only moves forward: a cached or in-flight stale read must
  // never regress it, or the next write conflicts with our own last write.
  const next = Number(version);
  const known = _snapshotVersions.get(key);
  if (force || known == null || next > known) _snapshotVersions.set(key, next);
}

function expectedSnapshotVersion(id) {
  const key = snapshotVersionKey(id);
  return key && _snapshotVersions.has(key) ? _snapshotVersions.get(key) : null;
}

function notifyVersionConflict(kind = "conflict") {
  const now = Date.now();
  if (now - _versionConflictNotifiedAt < 5000) return;
  _versionConflictNotifiedAt = now;
  const message = kind === "rebuilt"
    ? "ImageSequencer: this workflow snapshot file was missing, so it was rebuilt " +
      "from the current in-memory state, including the checkpoint if one was loaded."
    : kind === "lost"
      ? "ImageSequencer: this workflow snapshot file is missing and could not be " +
        "rebuilt from memory; reload the workflow to continue from the latest state."
      : "ImageSequencer: this workflow snapshot changed in another tab or window. " +
        "The conflicting write was refused; reload the workflow to continue from the latest state.";
  console.warn(message);
  try {
    app?.extensionManager?.toast?.add?.({
      severity: "warn",
      summary: kind === "conflict" ? "ImageSequencer snapshot conflict" : "ImageSequencer snapshot rebuilt",
      detail: message,
      life: 9000,
    });
  } catch (_) {}
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  const markPageUnloading = () => {
    _pageUnloadingFlag = true;
  };
  window.addEventListener("beforeunload", markPageUnloading);
  window.addEventListener("pagehide", markPageUnloading);
}

// --- Hub Events: Single-Path Envelope Bus ---

function getEventBus() {
  if (app?.api && typeof app.api.dispatchEvent === "function") return app.api;
  if (api && typeof api.dispatchEvent === "function") return api;
  return null;
}

// Dispatch one frozen envelope on the api bus only; unaddressed events are dropped.
export function dispatchHubEvent(name, payload = {}, options = {}) {
  if (!isKnownHubEvent(name)) {
    console.warn(`[ImageSequencer] unknown hub event dropped: ${name}`);
    return null;
  }
  const graph = options.graph || options.sourceNode?.graph || null;
  if (graph) sessionFor(graph);
  const envelope = createEnvelope(name, payload, { ...options, graph });
  if (!envelope.workflowUid || !envelope.sessionId || envelope.targetNodeUids.length === 0) {
    if (!options.allowEmptyTargets) {
      console.warn(`[ImageSequencer] unaddressed hub event dropped: ${name}`);
    }
    return null;
  }
  const bus = getEventBus();
  if (!bus) return null;
  try {
    bus.dispatchEvent(new CustomEvent(name, { detail: envelope }));
  } catch (_) {
    return null;
  }
  return envelope;
}

// Compute member targets from topology at dispatch time and send one envelope.
export function dispatchToMembers(name, payload, queuerNode, options = {}) {
  const graph = queuerNode?.graph || null;
  const members = options.members || computeMembers(graph, queuerNode);
  const targets = memberTargetUids(members, options.roles || null);
  if (options.includeQueuer) {
    const queuerUid = readNodeUid(queuerNode, "queuer");
    if (queuerUid) targets.push(queuerUid);
  }
  if (options.extraTargetUids) targets.push(...options.extraTargetUids);
  return dispatchHubEvent(name, payload, {
    graph,
    sourceNode: queuerNode,
    targetNodeUids: targets,
    runId: options.runId || "",
    promptId: options.promptId || "",
    allowEmptyTargets: true,
  });
}

export function subscribeHubEvents(handlers = {}) {
  const bus = getEventBus();
  const entries = Object.entries(handlers || {}).filter(
    ([name, fn]) => isKnownHubEvent(name) && typeof fn === "function",
  );
  if (!bus?.addEventListener) return () => {};
  for (const [evtName, fn] of entries) bus.addEventListener(evtName, fn);
  return () => {
    for (const [evtName, fn] of entries) bus.removeEventListener?.(evtName, fn);
  };
}

// --- Prompt Claims and Queue Lookup ---

export const promptClaims = new PromptClaimRegistry();

export function registerPromptClaim(promptId, runId, meta = {}) {
  ensureGlobalExecutionBuffer();
  return promptClaims.register(promptId, runId, meta);
}

// --- Global Execution Buffer (workflow-switch survival) ---
// Node listeners die with their node on a workflow switch. This hub-level
// listener never does: terminal outcomes land in the Queuer run session and
// claimed executed outputs are buffered for Viewer/Saver replay on return.

const _executedBuffer = new Map();
const EXECUTED_BUFFER_MAX = 64;
const EXECUTED_BUFFER_TTL_MS = 30 * 60 * 1000;
let _globalExecutionBufferReady = false;

function executedBufferKey(promptId, nodeId) {
  return `${String(promptId || "")}:${String(nodeId ?? "")}`;
}

function pruneExecutedBuffer(now = Date.now()) {
  for (const [key, entry] of _executedBuffer) {
    if (now - entry.at > EXECUTED_BUFFER_TTL_MS) _executedBuffer.delete(key);
  }
  while (_executedBuffer.size > EXECUTED_BUFFER_MAX) {
    _executedBuffer.delete(_executedBuffer.keys().next().value);
  }
}

export function markExecutedConsumed(promptId, nodeId) {
  const entry = _executedBuffer.get(executedBufferKey(promptId, nodeId));
  if (entry) entry.consumed = true;
  return Boolean(entry);
}

// Unconsumed claimed outputs addressed to this node, oldest first.
export function takeBufferedExecuted({ promptId = "", nodeId = "", nodeUid = "", workflowUid = "" } = {}) {
  pruneExecutedBuffer();
  const out = [];
  for (const entry of _executedBuffer.values()) {
    if (entry.consumed) continue;
    if (promptId && entry.promptId !== String(promptId)) continue;
    if (String(entry.nodeId) !== String(nodeId)) continue;
    if (workflowUid && entry.workflowUid && entry.workflowUid !== workflowUid) continue;
    if (nodeUid && entry.memberNodeUids.size > 0 && !entry.memberNodeUids.has(nodeUid)) continue;
    entry.consumed = true;
    out.push(entry);
  }
  return out;
}

function ensureGlobalExecutionBuffer() {
  if (_globalExecutionBufferReady) return;
  const bus = getEventBus();
  if (!bus?.addEventListener) return;
  _globalExecutionBufferReady = true;
  bus.addEventListener("execution_start", (e) => {
    const promptId = promptIdFromEvent(e);
    if (promptId) queuerRunSessions.noteStarted(promptId);
  });
  for (const type of ["execution_success", "execution_error", "execution_interrupted"]) {
    bus.addEventListener(type, (e) => {
      const promptId = promptIdFromEvent(e);
      if (promptId) queuerRunSessions.noteTerminal(promptId, type);
    });
  }
  bus.addEventListener("executed", (e) => {
    const detail = e?.detail || {};
    const promptId = promptIdFromEvent(e);
    if (!promptId || detail.node == null || !detail.output) return;
    const claim = promptClaims.claimOf(promptId);
    if (!claim) return;
    pruneExecutedBuffer();
    _executedBuffer.set(executedBufferKey(promptId, detail.node), {
      promptId,
      nodeId: String(detail.node),
      output: detail.output,
      workflowUid: claim.workflowUid || "",
      memberNodeUids: new Set(claim.memberNodeUids || []),
      consumed: false,
      at: Date.now(),
    });
    pruneExecutedBuffer();
  });
}

ensureGlobalExecutionBuffer();

registerComfyFetchApi(
  typeof api?.fetchApi === "function" ? api.fetchApi.bind(api) : null,
);

// Find a prompt in the running or pending queue, then in history.
export async function lookupPromptEntry(promptId) {
  const id = String(promptId || "").trim();
  if (!id) return null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const queue = await comfyGetJson("/queue");
    for (const list of [queue?.queue_running, queue?.queue_pending]) {
      if (!Array.isArray(list)) continue;
      const hit = list.find((entry) => Array.isArray(entry) && String(entry[1]) === id);
      if (hit) return hit;
    }
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  try {
    const transformed =
      typeof api?.getQueue === "function" ? await api.getQueue() : null;
    for (const list of [transformed?.Running, transformed?.Pending]) {
      if (!Array.isArray(list)) continue;
      const hit = list.find(
        (entry) => entry && String(entry.prompt_id ?? entry.promptId ?? entry.id ?? "") === id,
      );
      if (hit) return hit;
    }
  } catch (_) {}
  const doc = await comfyGetJson(`/history/${encodeURIComponent(id)}`);
  return doc?.[id] || null;
}

// True only when the prompt provably belongs to this node and workflow.
export async function promptBelongsToNode(promptId, node, { classType = "" } = {}) {
  const id = String(promptId || "").trim();
  if (!id || !node?.graph) return false;
  const claim = promptClaims.claimOf(id);
  const nodeUid = readNodeUid(node);
  if (claim) {
    if (claim.workflowUid && claim.workflowUid !== readWorkflowUid(node.graph)) return false;
    if (claim.memberNodeUids.size > 0) return Boolean(nodeUid && claim.memberNodeUids.has(nodeUid));
    return claim.workflowUid === readWorkflowUid(node.graph);
  }
  const entry = await lookupPromptEntry(id);
  if (!entry) return false;
  const entryWorkflowUid = promptWorkflowUid(entry);
  if (entryWorkflowUid && entryWorkflowUid !== readWorkflowUid(node.graph)) return false;
  if (!promptContainsNode(entry, node.id, classType)) return false;
  // Without a workflow stamp, a claimed prompt from another run never matches here.
  return true;
}

// --- Storage & Session Helpers ---

function readStorageJson(storage, storageKey) {
  if (!storage || !storageKey) return null;
  try {
    const raw = storage.getItem(storageKey);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function writeStorageJson(storage, storageKey, value) {
  if (!storage || !storageKey) return;
  try {
    if (value === null || value === undefined) {
      storage.removeItem(storageKey);
    } else {
      storage.setItem(storageKey, JSON.stringify(value));
    }
  } catch (_) {}
}

function readLocalJson(storageKey) {
  if (typeof window === "undefined" || !window.localStorage) return null;
  return readStorageJson(window.localStorage, storageKey);
}

function writeLocalJson(storageKey, value) {
  if (typeof window === "undefined" || !window.localStorage) return;
  writeStorageJson(window.localStorage, storageKey, value);
}

function readSessionJson(storageKey) {
  if (typeof window === "undefined" || !window.sessionStorage) return null;
  return readStorageJson(window.sessionStorage, storageKey);
}

function writeSessionJson(storageKey, value) {
  if (typeof window === "undefined" || !window.sessionStorage) return;
  writeStorageJson(window.sessionStorage, storageKey, value);
}

function purgeStorageKeysByPrefix(prefix) {
  if (typeof window === "undefined" || !prefix) return;
  for (const store of [window.sessionStorage, window.localStorage]) {
    if (!store) continue;
    try {
      const keys = [];
      for (let i = 0; i < store.length; i += 1) {
        const k = store.key(i);
        if (k && k.startsWith(prefix)) keys.push(k);
      }
      for (const k of keys) store.removeItem(k);
    } catch (_) {}
  }
}

function detectNavigationReload() {
  if (typeof window === "undefined") return false;
  try {
    const navEntries =
      typeof performance !== "undefined" && typeof performance.getEntriesByType === "function"
        ? performance.getEntriesByType("navigation")
        : [];
    if (Array.isArray(navEntries) && navEntries.length > 0 && navEntries[0]?.type === "reload") {
      return true;
    }
    if (performance?.navigation && performance.navigation.type === 1) {
      return true;
    }
  } catch (_) {}
  return false;
}

export function isPageReloadSession() {
  if (_reloadDetectedThisLoad !== null) return _reloadDetectedThisLoad;
  if (typeof window === "undefined" || !window.sessionStorage) {
    _reloadDetectedThisLoad = false;
    return false;
  }
  try {
    const existing = window.sessionStorage.getItem(HUB_SESSION_FLAG_KEY);
    const navReload = detectNavigationReload();
    _reloadDetectedThisLoad = Boolean(existing || navReload);
    if (!existing) {
      window.sessionStorage.setItem(HUB_SESSION_FLAG_KEY, String(Date.now()));
    }
    return _reloadDetectedThisLoad;
  } catch (_) {
    _reloadDetectedThisLoad = false;
    return false;
  }
}

// --- Explicit Checkpoint Resume Guard ---

export function markExplicitCheckpointResume(node = null, meta = {}) {
  const id = resolveWorkflowIdentity(node, { createIfMissing: false });
  const scope = id.workflow_uid;
  if (!scope) return;
  writeSessionJson(HUB_EXPLICIT_RESUME_KEY, {
    scope,
    checkpoint_id: String(meta.checkpoint_id || meta.checkpointId || ""),
    ts: Date.now(),
  });
}

export function hasExplicitCheckpointResume(node = null) {
  const rec = readSessionJson(HUB_EXPLICIT_RESUME_KEY);
  if (!rec || typeof rec !== "object") return false;
  const age = Date.now() - Number(rec.ts || 0);
  if (!Number.isFinite(age) || age < 0 || age > 30000) return false;
  const id = resolveWorkflowIdentity(node, { createIfMissing: false });
  return Boolean(id.workflow_uid && rec.scope === id.workflow_uid);
}

export function consumeExplicitCheckpointResume(node = null) {
  const allowed = hasExplicitCheckpointResume(node);
  if (allowed) {
    writeSessionJson(HUB_EXPLICIT_RESUME_KEY, null);
  }
  return allowed;
}

// --- Node & Queuer Coordination Helpers ---

export function isQueuerNodeInstance(n) {
  if (!n) return false;
  const cls = String(n.type || n.comfyClass || "");
  return (
    cls === "ImageSeqQueuer" ||
    cls.includes("ImageSeqQueuer") ||
    typeof n.renderQueuerUI === "function" ||
    typeof n.onQueueAllClicked === "function"
  );
}

function isActiveQueuerGraphNode(n) {
  return Boolean(
    n &&
      !n._iseqDisposed &&
      !n._iseqRejectedDuplicate &&
      !n._iseqBlockedDuplicate &&
      isQueuerNodeInstance(n),
  );
}

export function findActiveQueuerNode(node = null) {
  const graph = rootGraphFor(node?.graph || null);
  const nodes = Array.isArray(graph?._nodes) ? graph._nodes : [];
  return nodes.find((n) => isActiveQueuerGraphNode(n)) || null;
}

export function hasActiveQueuerNode(node = null) {
  return Boolean(findActiveQueuerNode(node));
}

export function enforceSingleQueuerConstraint(graph, incomingNode, onDuplicateBlocked = null) {
  const targetGraph = graph || incomingNode?.graph || null;
  if (!incomingNode || !isQueuerNodeInstance(incomingNode)) return true;
  if (incomingNode._iseqBlockedDuplicate || incomingNode._iseqRejectedDuplicate) {
    return false;
  }

  const nodes = Array.isArray(targetGraph?._nodes) ? targetGraph._nodes : [];
  const existingOther = nodes.find(
    (n) => n && n !== incomingNode && !n._iseqDisposed && isQueuerNodeInstance(n),
  );

  if (existingOther) {
    incomingNode._iseqBlockedDuplicate = true;
    incomingNode._iseqRejectedDuplicate = true;
    setTimeout(() => {
      try {
        if (targetGraph && typeof targetGraph.remove === "function") {
          targetGraph.remove(incomingNode);
        }
      } catch (_) {}
      try {
        onDuplicateBlocked?.(existingOther, incomingNode);
      } catch (_) {}
    }, 0);
    return false;
  }

  return true;
}

function isImageSeqGraphNode(n) {
  if (!n || n._iseqDisposed || n._iseqRejectedDuplicate || n._iseqBlockedDuplicate) return false;
  return isImageSeqNode(n) || Boolean(readNodeUid(n) || n._saverState);
}

export function hasImageSeqWorkflowNodes(node = null) {
  const graph = node?.graph || null;
  const nodes = Array.isArray(graph?._nodes) ? graph._nodes : [];
  return nodes.some((n) => isImageSeqGraphNode(n));
}

export function canQueuerWriteSnapshot(queuerNode = null) {
  const candidate = queuerNode;
  if (
    !candidate ||
    candidate._iseqDisposed ||
    candidate._iseqRejectedDuplicate ||
    candidate._iseqBlockedDuplicate
  ) {
    return false;
  }
  if (!isQueuerNodeInstance(candidate)) return false;

  if (!candidate.graph) return false;
  if (peekGraphSession(candidate.graph)?.identityPending) return false;
  const activeQueuer = findActiveQueuerNode(candidate);
  return Boolean(activeQueuer && activeQueuer === candidate);
}

export function canReadSnapshotForNode(node = null, _section = "", _payload = null) {
  return hasActiveQueuerNode(node);
}

export function canCoordinateSnapshot(node = null) {
  return hasActiveQueuerNode(node);
}

// --- Workflow Identity & Strict 4-Segment Naming Helpers ---

export function generateCompactUid() {
  return generateUid();
}

export function sanitizeUidSegment(raw, fallback = "") {
  return sanitizeIdentitySegment(raw, fallback);
}

// Display title normalization returns empty for placeholders and raw UIDs.
function normalizeWorkflowTitle(rawTitle, knownUid = "") {
  const text = normalizeSnapshotWorkflowName(rawTitle);
  if (!text || text === "Unsaved Workflow") return "";
  if (/^wf_[a-z0-9]+_[a-z0-9]+$/i.test(text)) return "";
  if (knownUid && text === String(knownUid).trim()) return "";
  return text;
}

export function normalizeWorkflowName(rawName = "") {
  return normalizeSnapshotWorkflowName(rawName);
}

export function computeWorkflowNameCode(workflowName = "") {
  return computeNameCode(workflowName);
}

export function computeChecksum(input) {
  return computeWorkflowNameCode(input);
}

export function ensureQueuerId(queuerNode) {
  if (!queuerNode) return "";
  return ensureNodeUid(queuerNode, "queuer");
}

export function formatSnapshotFileName(workflow_key, queuer_id = "", name_code = "") {
  const wfKey = sanitizeUidSegment(workflow_key, "");
  const qId = sanitizeUidSegment(queuer_id, "");
  if (!wfKey || !qId) return "";
  const code = sanitizeUidSegment(name_code, "") || computeWorkflowNameCode(wfKey);
  return `ss_${wfKey}_${qId}_${code}.json`;
}

export function formatSnapshotRelativePath(workflow_key, queuer_id = "", name_code = "") {
  const fileName = formatSnapshotFileName(workflow_key, queuer_id, name_code);
  return fileName ? `${HUB_SNAPSHOT_DIR}/${fileName}` : "";
}

export function buildBoundSnapshotFileName({ graph = null, queuerNode = null, workflowName = "" } = {}) {
  const targetGraph = graph || queuerNode?.graph || null;
  const activeQueuer = queuerNode || findActiveQueuerNode({ graph: targetGraph });
  if (!targetGraph || !activeQueuer) return "";
  const wfKey = ensureWorkflowUid(targetGraph);
  const qId = ensureQueuerId(activeQueuer);
  const code = computeWorkflowNameCode(workflowName || targetGraph.extra?.workflow_name || "");
  return formatSnapshotFileName(wfKey, qId, code);
}

function graphExtra(node = null, create = false) {
  const graph = node?.graph || null;
  if (!graph) return null;
  if (create) {
    graph.extra = graph.extra && typeof graph.extra === "object" ? graph.extra : {};
  }
  return graph.extra && typeof graph.extra === "object" ? graph.extra : null;
}

function ensureGraphExtra(node = null) {
  return graphExtra(node, true);
}

function workflowObjectForGraph(graph) {
  const comfyApp = typeof window !== "undefined" && window.app ? window.app : app;
  const wm = comfyApp?.extensionManager?.workflow || comfyApp?.workflowManager || null;
  if (!graph || !Array.isArray(wm?.workflows)) return null;
  return wm.workflows.find((w) => w?.graph === graph) || null;
}

export function inspectSavedWorkflowInfo(node = null) {
  const graph = rootGraphFor(node?.graph || null);
  if (!graph) {
    return { is_saved: false, workflow_name: "", workflow_path: "", bound_path: "", invalid_location: false };
  }
  const wf = workflowObjectForGraph(graph);
  const comfyApp = typeof window !== "undefined" && window.app ? window.app : app;
  const wm = comfyApp?.extensionManager?.workflow || comfyApp?.workflowManager || null;
  const active = wm?.activeWorkflow || wm?.currentWorkflow || null;
  const hostWorkflow = active && (!active.graph || active.graph === graph) ? active : wf;
  const isUnsavedPlaceholder = [hostWorkflow?.path, hostWorkflow?.fullFilename, hostWorkflow?.filename, hostWorkflow?.name, hostWorkflow?.title]
    .some((c) => isUnsavedPlaceholderPath(c) || /^unsaved workflow(?: \(\d+\))?$/i.test(String(c || "").trim()));
  const existingUid = readWorkflowUid(graph);
  // The stored bound path never proves the current path; only the host does.
  const pathCandidates = [
    wf?.path, wf?.fullFilename, wf?.filename,
    hostWorkflow?.path, hostWorkflow?.fullFilename, hostWorkflow?.filename,
    graph.extra?.ds?.filename,
  ];
  let rawPath = String(
    pathCandidates.find((c) => {
      const text = String(c || "").trim();
      return text && /[\\/]/.test(text) && !isUnsavedPlaceholderPath(text);
    }) || "",
  ).trim();
  // Some host builds report only the file name for a saved workflow in the
  // workflows root. Without this the bound path is never learned, never
  // stamped into the file, and every open re-runs fork detection blind.
  if (!rawPath && !isUnsavedPlaceholder) {
    const fileOnly = pathCandidates
      .map((c) => String(c || "").trim())
      .find((text) => /^[^\\/]+\.json$/i.test(text) && !isUnsavedPlaceholderPath(text));
    if (fileOnly && (hostWorkflow?.isPersisted !== false || wf?.isPersisted)) {
      rawPath = `workflows/${fileOnly}`;
    }
  }
  const titleCandidates = [
    wf?.name,
    wf?.title,
    wf?.filename,
    wf?.path,
    graph.extra?.workflow_name,
    rawPath,
  ];
  const workflowName =
    titleCandidates.map((c) => normalizeWorkflowTitle(c, existingUid)).find(Boolean) || "";
  return {
    is_saved: Boolean(rawPath),
    workflow_name: workflowName,
    workflow_path: normalizeBoundPath(rawPath),
    bound_path: readGraphBoundPath(graph),
    // A host workflow that is not persisted and has no real path is proof
    // of a blank/unsaved workflow even when its title is not the
    // placeholder name; a saved file whose path is not known yet is not.
    is_unsaved_placeholder:
      isUnsavedPlaceholder ||
      Boolean(hostWorkflow && hostWorkflow.isPersisted === false && !rawPath),
    invalid_location: false,
  };
}

function markWorkflowDirty(graph) {
  try { graph?.change?.(); } catch (_) {}
  try { graph?.setDirtyCanvas?.(true, true); } catch (_) {}
  const wf = workflowObjectForGraph(graph);
  try { if (wf) wf.isModified = true; } catch (_) {}
  try { wf?.changeTracker?.checkState?.(); } catch (_) {}
}

const _forkToastAt = new Map();
function notifyWorkflowFork(decision, graph = null) {
  if (graph) {
    graph._iseqForkedFromWorkflowUid = decision.oldUid || "";
    graph._iseqAdoptedFromWorkflowUid = "";
    // Forked/pasted nodes must not keep source node UIDs or saved view state.
    if (graph.extra) delete graph.extra[HUB_SAVED_VIEW_EXTRA_KEY];
    reconcileIdentity(graph);
    markWorkflowDirty(graph);
  }
  if (decision.silent) {
    const targets = (graph?._nodes || [])
      .filter((n) => n && isImageSeqNode(n))
      .map((n) => readNodeUid(n))
      .filter(Boolean);
    dispatchHubEvent(
      HUB_EVENTS.WORKFLOW_FORKED,
      { oldWorkflowUid: decision.oldUid, workflowUid: decision.workflowUid, reason: decision.reason },
      { graph, targetNodeUids: targets },
    );
    return;
  }
  const message =
    "ImageSequencer: this workflow shares an identity with another copy, " +
    "so it was given a new identity and will not inherit the other checkpoint.";
  console.warn(message, decision.oldUid, "->", decision.workflowUid);
  // One toast per forked identity, however many graphs/nodes report it.
  const toastKey = decision.oldUid || decision.workflowUid || "";
  const lastToast = _forkToastAt.get(toastKey) || 0;
  if (toastKey && Date.now() - lastToast < 30000) {
    const targets = (graph?._nodes || [])
      .filter((n) => n && isImageSeqNode(n))
      .map((n) => readNodeUid(n))
      .filter(Boolean);
    dispatchHubEvent(
      HUB_EVENTS.WORKFLOW_FORKED,
      { oldWorkflowUid: decision.oldUid, workflowUid: decision.workflowUid, reason: decision.reason },
      { graph, targetNodeUids: targets },
    );
    return;
  }
  if (toastKey) _forkToastAt.set(toastKey, Date.now());
  try {
    app?.extensionManager?.toast?.add?.({
      severity: "warn",
      summary: "ImageSequencer workflow forked",
      detail: message,
      life: 8000,
    });
  } catch (_) {}
  const targets = (graph?._nodes || [])
    .filter((n) => n && isImageSeqNode(n))
    .map((n) => readNodeUid(n))
    .filter(Boolean);
  dispatchHubEvent(
    HUB_EVENTS.WORKFLOW_FORKED,
    {
      oldWorkflowUid: decision.oldUid,
      workflowUid: decision.workflowUid,
      reason: decision.reason,
    },
    { graph, targetNodeUids: targets },
  );
}

async function checkBoundPathInfo(boundPath) {
  return identityPathInfo(boundPath);
}

// Persisted bound claim only (extra or node-property mirror). Session
// memory can belong to another workflow that occupied this graph object.
function storedBoundPath(graph) {
  return readGraphBoundPath(graph);
}

// A bound path learned or corrected after a save must reach the file, or
// the next open rediscovers the stale claim and warns again.
function handleRegisterDecision(graph, decision) {
  if (decision?.persistChanged && decision.action !== "fork") markWorkflowDirty(graph);
  return decision;
}

// A missing graph bound path is checked against the snapshot document itself,
// so a stripped copy cannot silently claim the original identity on first save.
async function lookupSnapshotBoundPath(graph) {
  const queuerNode = findActiveQueuerNode({ graph });
  const workflowUid = readWorkflowUid(graph);
  if (!queuerNode || !workflowUid) return { verified: true, boundPath: "" };
  const queuerId = readNodeUid(queuerNode, "queuer");
  if (!queuerId) return { verified: true, boundPath: "" };
  const info = inspectSavedWorkflowInfo({ graph });
  const nameCode = computeWorkflowNameCode(info.workflow_name || "");
  const result = await postSnapshot(HUB_CKPT_ENDPOINT, {
    action: "get",
    workflow_uid: workflowUid,
    queuer_id: queuerId,
    workflow_name: info.workflow_name || "",
    checksum: nameCode,
    name_code: nameCode,
    file_path: formatSnapshotRelativePath(workflowUid, queuerId, nameCode),
    bound_path: "",
  }).catch(() => null);
  if (!result?.ok || !result.data?.doc) return { verified: false, boundPath: "" };
  return {
    verified: true,
    boundPath: normalizeBoundPath(result.data.doc.bound_path || ""),
  };
}

function ensureBoundPathChecked(graph, currentPath) {
  const prior = _boundChecksInFlight.get(graph);
  if (prior) return prior;
  const session = sessionFor(graph);
  if (session?.boundCheckFailedAt && Date.now() - session.boundCheckFailedAt < 5000) {
    return Promise.resolve({ action: "pending", reason: "bound_unverified" });
  }
  if (session) session.identityPending = true;
  const task = (async () => {
    const lookup = await lookupSnapshotBoundPath(graph);
    if (!lookup.verified) {
      if (session) {
        session.identityPending = true;
        session.boundUnverified = true;
        session.boundCheckFailedAt = Date.now();
      }
      console.warn(
        "ImageSequencer: snapshot bound path could not be verified; destructive actions stay blocked.",
      );
      return { action: "pending", reason: "bound_unverified" };
    }
    if (session) {
      session.boundUnverified = false;
      session.boundCheckFailedAt = 0;
    }
    const snapshotBound = lookup.boundPath;
    let pathExists = null;
    let boundPathIdentityUid = "";
    if (snapshotBound && snapshotBound !== currentPath) {
      const info = await checkBoundPathInfo(snapshotBound);
      pathExists = info.exists;
      boundPathIdentityUid = info.workflowUid;
      if (pathExists === null) {
        if (session) session.identityPending = true;
        return { action: "pending", reason: "bound_path_unchecked" };
      }
    }
    const decision = handleRegisterDecision(graph, registerGraphIdentity(graph, {
      boundPath: currentPath,
      snapshotBoundPath: snapshotBound,
      pathExists,
      boundPathIdentityUid,
      unsavedWorkflow: inspectSavedWorkflowInfo({ graph }).is_unsaved_placeholder,
      onFork: (d) => notifyWorkflowFork(d, graph),
    }));
    if (decision.action !== "pending") ensureSnapshotAdoption(graph);
    return decision;
  })().finally(() => _boundChecksInFlight.delete(graph));
  _boundChecksInFlight.set(graph, task);
  return task;
}

function registerGraphWithForkCheck(graph, boundPath) {
  if (isSubgraphGraph(graph)) graph = rootGraphFor(graph);
  // Closed/discarded graph objects must not count as a simultaneous copy.
  const comfyApp = typeof window !== "undefined" && window.app ? window.app : app;
  const wm = comfyApp?.extensionManager?.workflow || comfyApp?.workflowManager || null;
  if (Array.isArray(wm?.workflows) && wm.workflows.some((w) => w?.graph === graph)) {
    identityRegistry.retainGraphs(wm.workflows.map((w) => w?.graph).filter(Boolean));
  }
  const currentPath = normalizeBoundPath(boundPath);
  const session = peekGraphSession(graph);
  // Bound-empty saved workflows verify against the snapshot before binding,
  // unless this session was seen unsaved first, which proves a first save.
  if (
    currentPath &&
    !storedBoundPath(graph) &&
    !session?.unsavedProof &&
    !session?.forked &&
    !identityRegistry.hasOtherLiveWorkflow(graph, readWorkflowUid(graph))
  ) {
    ensureBoundPathChecked(graph, currentPath);
    return { action: "pending", reason: "bound_check" };
  }
  const decision = handleRegisterDecision(graph, registerGraphIdentity(graph, {
    boundPath,
    unsavedWorkflow: inspectSavedWorkflowInfo({ graph }).is_unsaved_placeholder,
    onFork: (d) => notifyWorkflowFork(d, graph),
  }));
  if (decision.action !== "pending" || _forkChecksInFlight.has(graph)) return decision;
  const checkedUid = readWorkflowUid(graph);
  const task = checkBoundPathInfo(decision.boundPath)
    .then((info) => {
      if (info.exists === null) {
        console.warn("ImageSequencer: bound workflow path could not be verified; snapshot access stays blocked.");
        return null;
      }
      // Identity changed while checking (fork/switch); stale evidence
      // must not fork or rebind the workflow now in this graph.
      if (readWorkflowUid(graph) !== checkedUid) return null;
      const resolved = handleRegisterDecision(graph, registerGraphIdentity(graph, {
        boundPath,
        pathExists: info.exists,
        boundPathIdentityUid: info.workflowUid,
        unsavedWorkflow: inspectSavedWorkflowInfo({ graph }).is_unsaved_placeholder,
        onFork: (d) => notifyWorkflowFork(d, graph),
      }));
      // Identity settled after the fork check, so adoption may proceed now.
      ensureSnapshotAdoption(graph);
      return resolved;
    })
    .finally(() => _forkChecksInFlight.delete(graph));
  _forkChecksInFlight.set(graph, task);
  return decision;
}

// Save As changes only the host path, so a light poll watches for that change;
// destructive gates re-check synchronously and never rely on the poll alone.
const _watchedGraphs = new Set();
let _pathWatchTimer = null;
function watchWorkflowPath(graph) {
  startOrphanWatch();
  if (!graph || typeof setInterval !== "function") return;
  for (const entry of _watchedGraphs) {
    if (entry.ref?.deref() === graph) return;
  }
  _watchedGraphs.add({
    ref: typeof WeakRef === "function" ? new WeakRef(graph) : { deref: () => graph },
    lastPath: inspectSavedWorkflowInfo({ graph }).workflow_path,
  });
  if (_pathWatchTimer) return;
  _pathWatchTimer = setInterval(() => {
    for (const entry of [..._watchedGraphs]) {
      const watched = entry.ref?.deref();
      if (!watched) {
        _watchedGraphs.delete(entry);
        continue;
      }
      const nodes = Array.isArray(watched._nodes) ? watched._nodes : [];
      if (!nodes.some((n) => n && isImageSeqNode(n))) continue;
      const currentPath = inspectSavedWorkflowInfo({ graph: watched }).workflow_path;
      if (currentPath !== entry.lastPath) {
        entry.lastPath = currentPath;
        reconcileGraphIdentity(watched);
      }
    }
    if (_watchedGraphs.size === 0 && _pathWatchTimer) {
      clearInterval(_pathWatchTimer);
      _pathWatchTimer = null;
    }
  }, 750);
  _pathWatchTimer?.unref?.();
}



// --- Orphan Snapshot Cleanup ---
// No public host close hook exists; the host itself prompts on unsaved close,
// and removal from the workflow list is the discard signal. Page unload
// (F5/crash) never deletes: restored workflows reappear in the list.
const _trackedWorkflows = new Map();
let _orphanWatchTimer = null;
let _orphanStartupDone = false;
let _orphanStablePolls = 0;
let _orphanPollsSinceSweep = 0;
let _orphanLastOpenKey = "";
function collectOpenWorkflows() {
  const comfyApp = typeof window !== "undefined" && window.app ? window.app : app;
  const wm = comfyApp?.extensionManager?.workflow || comfyApp?.workflowManager || null;
  if (!Array.isArray(wm?.workflows)) return null;
  const open = new Map();
  for (const wf of wm.workflows) {
    const graph = wf?.graph;
    if (!graph) continue;
    const uid = readWorkflowUid(graph);
    if (!uid) continue;
    const queuer = findActiveQueuerNode({ graph });
    const info = inspectSavedWorkflowInfo({ graph });
    open.set(uid, {
      workflow_uid: uid,
      queuer_id: queuer ? readNodeUid(queuer, "queuer") : "",
      is_saved: Boolean(info.is_saved || (wf?.isPersisted && normalizeBoundPath(wf?.path || ""))),
    });
  }
  return open;
}
export function diffClosedUnsavedWorkflows(tracked, open) {
  const closed = [];
  for (const [uid, entry] of tracked || []) {
    if (!open?.has(uid) && !entry.is_saved && entry.queuer_id) closed.push(entry);
  }
  return closed;
}
function startOrphanWatch() {
  if (_orphanWatchTimer || typeof setInterval !== "function") return;
  _orphanWatchTimer = setInterval(async () => {
    if (_pageUnloadingFlag) return;
    const open = collectOpenWorkflows();
    if (!open) return;
    for (const [uid, entry] of open) {
      const prev = _trackedWorkflows.get(uid);
      _trackedWorkflows.set(uid, { ...entry, is_saved: Boolean(entry.is_saved || prev?.is_saved), queuer_id: entry.queuer_id || prev?.queuer_id || "" });
    }
    const openKey = [...open.keys()].sort().join(",");
    _orphanStablePolls = openKey === _orphanLastOpenKey ? _orphanStablePolls + 1 : 0;
    _orphanLastOpenKey = openKey;
    _orphanPollsSinceSweep += 1;
    if (_orphanStablePolls >= 5 && (!_orphanStartupDone || _orphanPollsSinceSweep >= 70)) {
      _orphanStartupDone = true;
      _orphanPollsSinceSweep = 0;
      // Startup sweep, repeated past the backend grace window so a quick
      // restart cannot strand an orphan: never-saved snapshots whose
      // workflow is not open or restorable (restored tabs are listed).
      postSnapshot(HUB_SNAPSHOT_STATE_ENDPOINT, {
        action: "cleanup_orphans",
        open_workflow_uids: [...open.keys()],
      }).catch(() => {});
    }
    for (const entry of diffClosedUnsavedWorkflows(_trackedWorkflows, open)) {
      _trackedWorkflows.delete(entry.workflow_uid);
      await postSnapshot(HUB_SNAPSHOT_STATE_ENDPOINT, {
        action: "discard_workflow",
        workflow_uid: entry.workflow_uid,
        queuer_id: entry.queuer_id,
        reason: "discard_unsaved_workflow",
      }).catch(() => null);
    }
  }, 1000);
  _orphanWatchTimer?.unref?.();
}

// --- Bound-Path Snapshot Adoption ---

const _adoptionByGraph = new WeakMap();

function notifyAdoption(title, detail) {
  console.warn(`[ImageSequencer] ${detail}`);
  try {
    app?.extensionManager?.toast?.add?.({ severity: "warn", summary: title, detail, life: 9000 });
  } catch (_) {}
}

// Apply an adopted identity to the graph and its current member nodes in place.
function applyAdoptedIdentity(graph, queuerNode, candidate, boundPath) {
  const oldWorkflowUid = readWorkflowUid(graph);
  graph._iseqAdoptedFromWorkflowUid = oldWorkflowUid;
  graph._iseqForkedFromWorkflowUid = "";
  graph.extra = graph.extra && typeof graph.extra === "object" ? graph.extra : {};
  graph.extra[WORKFLOW_UID_KEY] = candidate.workflow_uid;
  graph.extra[BOUND_PATH_KEY] = boundPath;
  if (candidate.file_name) {
    graph.extra[HUB_LAST_SNAPSHOT_PATH_KEY] = `${HUB_SNAPSHOT_DIR}/${candidate.file_name}`;
  }
  const session = sessionFor(graph);
  session.workflowUid = candidate.workflow_uid;
  session.boundPath = boundPath;
  session.boundForUid = candidate.workflow_uid;
  session.identityPending = false;
  queuerNode.properties =
    queuerNode.properties && typeof queuerNode.properties === "object" ? queuerNode.properties : {};
  queuerNode.properties[NODE_UID_KEY] = candidate.queuer_uid;
  stampNodeOwnerWorkflow(queuerNode, candidate.workflow_uid);
  const members = computeMembers(graph, queuerNode);
  const plan = planAdoptedNodeUids(
    {
      loader: [...members.loaders.values()].map((e) => ({ node: e.node, slot: e.slot })),
      viewer: members.viewerNodes,
      saver: members.saverNodes,
      timer: members.timerNodes,
    },
    candidate,
  );
  for (const [node, uid] of plan.entries()) {
    node.properties =
      node.properties && typeof node.properties === "object" ? node.properties : {};
    node.properties[NODE_UID_KEY] = uid;
    stampNodeOwnerWorkflow(node, candidate.workflow_uid);
  }
  // Generic nodes keep their UID; only their owner stamp follows the workflow.
  for (const node of graph._nodes || []) {
    if (!node || !isImageSeqNode(node)) continue;
    if (readNodeOwnerWorkflowUid(node) === oldWorkflowUid) {
      stampNodeOwnerWorkflow(node, candidate.workflow_uid);
    }
    if (readNodeOwnerWorkflowUid(node) === candidate.workflow_uid) {
      stampNodeBoundPath(node, boundPath);
    }
  }
  rememberSnapshotVersion(
    { workflow_uid: candidate.workflow_uid, queuer_id: candidate.queuer_uid },
    candidate.version,
  );
  bumpGraphEpoch(graph);
}

// Reopening a workflow file whose saved identity is missing or partial adopts
// the snapshot already bound to that exact path instead of orphaning it.
export function ensureSnapshotAdoption(node = null) {
  const graph = rootGraphFor(node?.graph || (node && Array.isArray(node._nodes) ? node : null));
  if (!graph) return Promise.resolve({ action: "none", reason: "no_graph" });
  const queuerNode =
    node && isQueuerNodeInstance(node) && !node._iseqBlockedDuplicate && !node._iseqRejectedDuplicate
      ? node
      : findActiveQueuerNode({ graph });
  if (!queuerNode) return Promise.resolve({ action: "none", reason: "no_queuer" });
  const session = peekGraphSession(graph);
  if (session?.forked) return Promise.resolve({ action: "none", reason: "forked" });
  if (session?.identityPending || _boundChecksInFlight.has(graph)) {
    return Promise.resolve({ action: "pending", reason: "fork_check" });
  }
  const boundPath = inspectSavedWorkflowInfo({ graph }).workflow_path;
  if (boundPath && !storedBoundPath(graph) && !session?.unsavedProof) {
    registerGraphWithForkCheck(graph, boundPath);
    return Promise.resolve({ action: "pending", reason: "bound_check" });
  }
  if (!boundPath) return Promise.resolve({ action: "none", reason: "no_bound_path" });
  const prior = _adoptionByGraph.get(graph);
  if (prior && prior.boundPath === boundPath && prior.workflowUid === readWorkflowUid(graph)) {
    return prior.promise;
  }
  const promise = (async () => {
    const currentWorkflowUid = readWorkflowUid(graph);
    const currentQueuerUid = readNodeUid(queuerNode, "queuer");
    const result = await postSnapshot(HUB_SNAPSHOT_STATE_ENDPOINT, {
      action: "adopt_lookup",
      bound_path: boundPath,
      workflow_uid: currentWorkflowUid,
      queuer_id: currentQueuerUid,
    }).catch(() => null);
    if (!result?.ok) {
      // A failed lookup is retryable; never memoize it as a decision.
      if (_adoptionByGraph.get(graph)?.promise === promise) _adoptionByGraph.delete(graph);
      return { action: "unavailable", reason: "lookup_failed" };
    }
    // A fork or workflow switch settled identity while the lookup was in
    // flight; adopting now would resurrect the identity just split from.
    if (peekGraphSession(graph)?.forked || readWorkflowUid(graph) !== currentWorkflowUid) {
      return { action: "none", reason: "identity_changed" };
    }
    // Links may finish configuring while the lookup is in flight.
    const members = computeMembers(graph, queuerNode);
    const decision = decideSnapshotAdoption({
      boundPath,
      currentWorkflowUid,
      currentQueuerUid,
      currentMemberUids: [...members.memberNodeUids],
      candidates: result.data?.candidates || [],
      exactExists: result.data?.exact_exists === true,
      savedWorkflowUid: session?.initialWorkflowUid || "",
      savedBoundPath: session?.initialBoundPath || "",
    });
    if (decision.action === "adopt" && decision.candidate) {
      if (identityRegistry.hasOtherLiveWorkflow(graph, decision.candidate.workflow_uid)) {
        notifyAdoption(
          "ImageSequencer snapshot not adopted",
          "Another open workflow already uses the snapshot bound to this file, " +
            "so this copy keeps its own identity and will not inherit that state.",
        );
        return { action: "ambiguous", reason: "live_identity_conflict" };
      }
      applyAdoptedIdentity(graph, queuerNode, decision.candidate, boundPath);
      markWorkflowDirty(graph);
      notifyAdoption(
        "ImageSequencer snapshot restored",
        "This workflow file had no complete saved identity, so the snapshot " +
          "already bound to its path was adopted. Save the workflow to keep it.",
      );
      return decision;
    }
    if (decision.action === "ambiguous") {
      notifyAdoption(
        "ImageSequencer snapshot not adopted",
        "Several snapshots are bound to this workflow path and none can be " +
          "proven to be its state, so nothing was inherited. Save the workflow " +
          "to fix its identity for future opens.",
      );
    }
    return decision;
  })();
  _adoptionByGraph.set(graph, { boundPath, workflowUid: readWorkflowUid(graph), promise });
  return promise;
}

// Restore reads wait out the fork check and adoption so empty never means unsettled identity.
export async function waitForSnapshotIdentity(node = null) {
  const graph = node?.graph || (node && Array.isArray(node._nodes) ? node : null);
  if (!graph) return { action: "none", reason: "no_graph" };
  let result = { action: "none", reason: "settled" };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    // A Save As path change is detected here even if the poll has not run yet.
    const currentPath = inspectSavedWorkflowInfo({ graph }).workflow_path;
    const bound = storedBoundPath(graph);
    if (currentPath && bound && currentPath !== bound) {
      registerGraphWithForkCheck(graph, currentPath);
    } else if (currentPath && !bound && !peekGraphSession(graph)?.unsavedProof) {
      registerGraphWithForkCheck(graph, currentPath);
    }
    const boundCheck = _boundChecksInFlight.get(graph);
    if (boundCheck) await boundCheck.catch(() => null);
    const forkCheck = _forkChecksInFlight.get(graph);
    if (forkCheck) await forkCheck.catch(() => null);
    result = await ensureSnapshotAdoption(node);
    if (!peekGraphSession(graph)?.identityPending) break;
    if (!_forkChecksInFlight.has(graph) && !_boundChecksInFlight.has(graph)) break;
  }
  return result;
}

let _legacyStoragePurged = false;

export function reconcileGraphIdentity(graph) {
  if (!graph || typeof graph !== "object") return null;
  if (isSubgraphGraph(graph)) {
    const root = rootGraphFor(graph);
    if (root && root !== graph) reconcileGraphIdentity(root);
    const subResult = reconcileIdentity(graph);
    if (subResult.persistChanged && root && root !== graph) markWorkflowDirty(root);
    return subResult;
  }
  if (!_legacyStoragePurged && typeof window !== "undefined") {
    _legacyStoragePurged = true;
    purgeLegacyStorage([window.sessionStorage, window.localStorage]);
  }
  pruneLegacyGraphExtra(graph.extra);
  const result = reconcileIdentity(graph);
  if (!result.workflowUid) return result;
  sessionFor(graph);
  if (result.renewed.length > 0) bumpGraphEpoch(graph);
  const info = inspectSavedWorkflowInfo({ graph });
  watchWorkflowPath(graph);
  if (result.persistChanged) markWorkflowDirty(graph);
  registerGraphWithForkCheck(graph, info.workflow_path);
  // Adoption settles identity before member restores read their sections.
  ensureSnapshotAdoption(graph);
  return result;
}

export function scheduleGraphIdentityReconcile(node = null) {
  const graph = node?.graph || null;
  if (!graph || _reconcileScheduled.has(graph)) return;
  _reconcileScheduled.add(graph);
  setTimeout(() => {
    _reconcileScheduled.delete(graph);
    reconcileGraphIdentity(graph);
  }, 0);
}

export function resolveWorkflowIdentity(node = null, { createIfMissing = true } = {}) {
  const graph = rootGraphFor(node?.graph || null);
  const empty = {
    workflow_uid: "",
    queuer_id: "",
    name_code: "",
    checksum: "",
    file_name: "",
    file_path: "",
    workflow_name: "",
    workflow_path: "",
    is_saved: false,
    invalid_location: false,
  };
  if (!graph) return empty;
  const info = inspectSavedWorkflowInfo(node);
  let uid = readWorkflowUid(graph);
  if (createIfMissing) {
    uid = ensureWorkflowUid(graph);
    sessionFor(graph);
    registerGraphWithForkCheck(graph, info.workflow_path);
    uid = readWorkflowUid(graph);
  }
  const activeQueuer =
    node && isQueuerNodeInstance(node) && !node._iseqBlockedDuplicate && !node._iseqRejectedDuplicate
      ? node
      : findActiveQueuerNode({ graph });
  const queuerId = activeQueuer
    ? createIfMissing
      ? ensureQueuerId(activeQueuer)
      : readNodeUid(activeQueuer, "queuer")
    : "";
  const extra = graphExtra({ graph }, createIfMissing);
  const workflowName =
    normalizeWorkflowTitle(info.workflow_name, uid) ||
    normalizeWorkflowTitle(extra?.workflow_name || "", uid) ||
    "";
  const nameCode = uid ? computeWorkflowNameCode(workflowName) : "";
  const fileName = uid && queuerId ? formatSnapshotFileName(uid, queuerId, nameCode) : "";
  const filePath = uid && queuerId ? formatSnapshotRelativePath(uid, queuerId, nameCode) : "";
  if (createIfMissing && extra) {
    if (workflowName) extra.workflow_name = workflowName;
    if (filePath && !extra[HUB_LAST_SNAPSHOT_PATH_KEY]) {
      extra[HUB_LAST_SNAPSHOT_PATH_KEY] = filePath;
    }
  }
  return {
    workflow_uid: uid,
    queuer_id: queuerId,
    name_code: nameCode,
    checksum: nameCode,
    file_name: fileName,
    file_path: filePath,
    workflow_name: workflowName,
    workflow_path: info.workflow_path || "",
    is_saved: Boolean(info.is_saved),
    invalid_location: false,
  };
}

export function resolveWorkflowMetaForSaver(node = null) {
  const id = resolveWorkflowIdentity(node, { createIfMissing: false });
  const info = inspectSavedWorkflowInfo(node);
  const rawName = id.workflow_name || info.workflow_name || "";
  const cleaned = normalizeWorkflowTitle(rawName, id.workflow_uid || "");
  return {
    workflow_name: cleaned || "Unsaved Workflow",
    workflow_uid: id.workflow_uid || "",
    workflow_path: id.workflow_path || info.workflow_path || "",
    is_saved: Boolean(id.is_saved || info.is_saved),
  };
}

export function clearUnsavedWorkflowIdentity() {
  // Deprecated: workflow identity is never deleted by removal or tab switches.
  return false;
}

export function getWorkflowScopeName(node = null) {
  return resolveWorkflowIdentity(node, { createIfMissing: true }).workflow_uid;
}

// --- Workflow Restore Mode & View State Persistence ---

export function getWorkflowRestoreMode(node = null) {
  const isReload = isPageReloadSession();
  const id = resolveWorkflowIdentity(node, { createIfMissing: false });
  const extra = graphExtra(node);
  const hasSavedView = Boolean(
    extra?.[HUB_SAVED_VIEW_EXTRA_KEY] && typeof extra[HUB_SAVED_VIEW_EXTRA_KEY] === "object",
  );
  const graphNodes = Array.isArray(node?.graph?._nodes) ? node.graph._nodes : [];
  const hasExistingNodes = graphNodes.some((n) => n && n !== node && isImageSeqGraphNode(n));

  if (isReload) {
    return HUB_RESTORE_MODES.RELOAD;
  }

  if (id.is_saved || hasSavedView) {
    return HUB_RESTORE_MODES.SAVED_REOPEN;
  }

  if (id.workflow_uid || hasExistingNodes) {
    return HUB_RESTORE_MODES.UNSAVED_REOPEN;
  }

  return HUB_RESTORE_MODES.FRESH;
}

const HEAVY_STATE_KEYS = new Set([
  "checkpoint", "sequence", "pendingClear", "pending_clear", "files", "items",
  "images", "frames", "history", "historyByIndex", "history_by_index",
]);

function stripHeavyState(payload) {
  if (!payload || typeof payload !== "object") return {};
  const out = {};
  for (const [key, value] of Object.entries(payload)) {
    if (!HEAVY_STATE_KEYS.has(key)) out[key] = value;
  }
  return out;
}

function getReloadStateStorageKey(node = null, section = "", nodeKey = "") {
  const id = resolveWorkflowIdentity(node, { createIfMissing: false });
  if (!id.workflow_uid) return "";
  const sec = String(section || "all").trim().toLowerCase();
  const nk = normalizeSectionStateKey(sec, nodeKey, node);
  return nk ? `${HUB_RELOAD_STATE_PREFIX}${id.workflow_uid}:${nk}:${sec}` : "";
}

export function writeReloadTransientState(node, section, payload = {}, nodeKey = "") {
  if (!node || !section || !payload || typeof payload !== "object") return false;
  const key = getReloadStateStorageKey(node, section, nodeKey);
  if (!key) return false;
  const queuer = findActiveQueuerNode(node);
  const record = {
    section: String(section).toLowerCase(),
    payload: stripHeavyState(payload),
    updated_at: Date.now(),
    // Transient state is only valid for the exact snapshot identity that wrote it.
    workflow_uid: resolveWorkflowIdentity(node, { createIfMissing: false }).workflow_uid,
    queuer_uid: queuer ? readNodeUid(queuer, "queuer") : "",
  };
  writeSessionJson(key, record);
  writeLocalJson(key, record);
  return true;
}

export function readReloadTransientState(node, section, nodeKey = "") {
  if (!node || !section) return null;
  const mode = getWorkflowRestoreMode(node);
  if (
    !isPageReloadSession() &&
    mode !== HUB_RESTORE_MODES.RELOAD &&
    mode !== HUB_RESTORE_MODES.UNSAVED_REOPEN
  ) {
    return null;
  }
  const key = getReloadStateStorageKey(node, section, nodeKey);
  if (!key) return null;
  const sess = readSessionJson(key);
  const loc = readLocalJson(key);
  const chosen =
    sess && loc
      ? (Number(sess.updated_at || 0) >= Number(loc.updated_at || 0) ? sess : loc)
      : sess || loc;
  if (!chosen || typeof chosen !== "object" || !chosen.payload) return null;
  // Unstamped or foreign-identity transient state must never resurrect old progress.
  const id = resolveWorkflowIdentity(node, { createIfMissing: false });
  const queuer = findActiveQueuerNode(node);
  const queuerUid = queuer ? readNodeUid(queuer, "queuer") : "";
  if (!chosen.queuer_uid || chosen.queuer_uid !== queuerUid) return null;
  if (chosen.workflow_uid && chosen.workflow_uid !== id.workflow_uid) return null;
  return chosen.payload;
}

export function clearReloadTransientState(node, section = "", nodeKey = "") {
  if (!node) return;
  if (section) {
    const key = getReloadStateStorageKey(node, section, nodeKey);
    if (!key) return;
    writeSessionJson(key, null);
    writeLocalJson(key, null);
    return;
  }
  for (const sec of Object.values(HUB_SECTIONS)) {
    const key = getReloadStateStorageKey(node, sec, nodeKey);
    writeSessionJson(key, null);
    writeLocalJson(key, null);
  }
}

export function clearReloadStateByWorkflow(workflowUid = "", section = "") {
  if (typeof window === "undefined") return;
  const uid = sanitizeUidSegment(workflowUid, "");
  const sec = String(section || "").trim().toLowerCase();
  const prefix = uid ? `${HUB_RELOAD_STATE_PREFIX}${uid}:` : HUB_RELOAD_STATE_PREFIX;

  for (const store of [window.sessionStorage, window.localStorage]) {
    if (!store) continue;
    try {
      const toRemove = [];
      for (let i = 0; i < store.length; i += 1) {
        const k = store.key(i);
        if (!k || !k.startsWith(prefix)) continue;
        if (!sec || k.includes(`:${sec}:`)) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) store.removeItem(k);
    } catch (_) {}
  }
}

export function captureSavedWorkflowViewState(node, section, viewStatePayload = {}) {
  const extra = ensureGraphExtra(node);
  const sec = String(section || "").trim().toLowerCase();
  if (!extra || !sec || !viewStatePayload || typeof viewStatePayload !== "object") return false;

  const current =
    extra[HUB_SAVED_VIEW_EXTRA_KEY] && typeof extra[HUB_SAVED_VIEW_EXTRA_KEY] === "object"
      ? extra[HUB_SAVED_VIEW_EXTRA_KEY]
      : {};
  const nodeTag = readNodeUid(node);
  if (!nodeTag) return false;
  current[sec] = current[sec] && typeof current[sec] === "object" ? current[sec] : {};
  const queuer = findActiveQueuerNode(node);
  current[sec][nodeTag] = {
    ...stripHeavyState(viewStatePayload),
    updated_at: Date.now(),
    _iseq_queuer_uid: queuer ? readNodeUid(queuer, "queuer") : "",
  };
  extra[HUB_SAVED_VIEW_EXTRA_KEY] = current;
  return true;
}

export function restoreSavedWorkflowViewState(node, section) {
  const mode = getWorkflowRestoreMode(node);
  if (mode !== HUB_RESTORE_MODES.SAVED_REOPEN) return null;

  const extra = graphExtra(node);
  const sec = String(section || "").trim().toLowerCase();
  const bucket = extra?.[HUB_SAVED_VIEW_EXTRA_KEY]?.[sec];
  if (!bucket || typeof bucket !== "object") return null;

  const nodeTag = readNodeUid(node);
  const entry = nodeTag && bucket[nodeTag] ? bucket[nodeTag] : null;
  if (!entry) return null;
  // A saved view from another snapshot identity is stale, not a restore source.
  const queuer = findActiveQueuerNode(node);
  const queuerUid = queuer ? readNodeUid(queuer, "queuer") : "";
  if (!entry._iseq_queuer_uid || entry._iseq_queuer_uid !== queuerUid) return null;
  return entry;
}

export function clearSavedWorkflowViewState(node, section = "") {
  const extra = graphExtra(node);
  if (!extra?.[HUB_SAVED_VIEW_EXTRA_KEY]) return;
  if (!section) {
    delete extra[HUB_SAVED_VIEW_EXTRA_KEY];
    return;
  }
  const sec = String(section || "").trim().toLowerCase();
  if (extra[HUB_SAVED_VIEW_EXTRA_KEY][sec]) {
    delete extra[HUB_SAVED_VIEW_EXTRA_KEY][sec];
  }
}

export function ensureNodeInstanceUid(node, rolePrefix = DEFAULT_NODE_PREFIX, { forceNew = false } = {}) {
  if (!node) return "";
  const sec = String(rolePrefix || DEFAULT_NODE_PREFIX).trim().toLowerCase() || DEFAULT_NODE_PREFIX;
  const role = nodeRole(node) || sec;
  let renew = forceNew;
  const existing = readNodeUid(node, role);
  const graphWorkflowUid = readWorkflowUid(node.graph);
  const owner = readNodeOwnerWorkflowUid(node);
  if (existing && owner && graphWorkflowUid && owner !== graphWorkflowUid) renew = true;
  if (existing && !renew && Array.isArray(node.graph?._nodes)) {
    const nodes = node.graph._nodes;
    const selfIndex = nodes.indexOf(node);
    renew = nodes.some((other, index) => {
      if (!other || other === node || other._iseqDisposed) return false;
      if (readNodeUid(other) !== existing) return false;
      return selfIndex === -1 || index < selfIndex;
    });
  }
  if (renew && existing) clearNodeStateProperties(node);
  ensureNodeUid(node, role, { forceNew: renew });
  if (graphWorkflowUid) stampNodeOwnerWorkflow(node, graphWorkflowUid);
  return readNodeUid(node, role);
}

// Deprecated: identity fields survive removal; only state properties are cleared.
export function clearNodeIdentityMetadata(node) {
  clearNodeStateProperties(node);
  return false;
}

export function normalizeSectionStateKey(section = "saver", rawKey = "", node = null) {
  const sec = String(section || DEFAULT_NODE_PREFIX).trim().toLowerCase() || DEFAULT_NODE_PREFIX;
  if (node && nodeRole(node)) ensureNodeInstanceUid(node, sec);
  const fromNode = node ? readNodeUid(node, sec) : "";
  const raw = String(rawKey || "").trim();
  const fromRaw = raw ? parseLegacySectionKey(sec, raw) || canonicalNodeUid(raw, sec) : "";
  const uid = fromNode || (/^[0-9]+$/.test(fromRaw) || fromRaw === "default" || fromRaw === "latest" ? "" : fromRaw);
  return uid || "";
}

export function buildNodeStateKey(node, prefix = "saver", explicitKey = "") {
  const sec = String(prefix || "saver").trim().toLowerCase() || "saver";
  return normalizeSectionStateKey(sec, explicitKey, node);
}

// --- Section Normalization (schema v2, see snapshot.js) ---

export function normalizeSectionPayload(sectionName, payload = {}, node = null, nodeKey = "") {
  const sec = String(sectionName || "").trim().toLowerCase();
  const normalized = normalizeSection(sec, payload && typeof payload === "object" ? payload : {});
  const uid = normalizeSectionStateKey(sec, nodeKey, node);
  return uid ? { ...normalized, node_uid: uid } : normalized;
}

function isWorkflowGraphSwitching(node = null) {
  if (_pageUnloadingFlag) return true;
  const graph = node?.graph || null;
  if (!graph) return true;
  if (graph._iseqSwitchingWorkflow || graph._iseqLoadingWorkflow) return true;
  const nodes = Array.isArray(graph._nodes) ? graph._nodes : [];
  return nodes.length === 0 && Boolean(node) && !node._iseqExplicitUserRemove;
}

function identityPending(node = null) {
  return Boolean(node?.graph && peekGraphSession(node.graph)?.identityPending);
}

// --- Snapshot Document Access (schema v2) ---

const _fullSnapshotMemoryCache = new Map();
const _fullSnapshotCacheAt = new Map();
// Restore bursts share one document read; local writes invalidate it at once.
const FULL_SNAPSHOT_CACHE_TTL_MS = 1500;
function invalidateSnapshotDocCache(id) {
  const key = snapshotVersionKey(id);
  if (!key) return;
  _fullSnapshotMemoryCache.delete(key);
  _fullSnapshotCacheAt.delete(key);
}

function identityMeta(id) {
  return {
    workflow_uid: id.workflow_uid,
    queuer_id: id.queuer_id,
    workflow_name: id.workflow_name || "",
    checksum: id.name_code || id.checksum || "",
    name_code: id.name_code || id.checksum || "",
    file_path: id.file_path || "",
    bound_path: id.workflow_path || "",
    is_saved: Boolean(id.is_saved || id.workflow_path),
    writer_id: _snapshotWriterId,
  };
}

async function postSnapshot(endpoint, body) {
  return apiPostWithStatus(endpoint, body);
}

// Replay last in-memory writes after the snapshot file vanished (409, v0).
// Runs on the write queue so it cannot interleave with live section writes.
function scheduleSnapshotHeal(id, plan) {
  const key = snapshotVersionKey(id);
  if (!key || _snapshotHealInFlightKey === key) return;
  _snapshotHealInFlightKey = key;
  _snapshotWriteQueue.enqueue(async () => {
    try {
      for (const item of plan.sections) {
        const result = await postSnapshot(HUB_SNAPSHOT_STATE_ENDPOINT, {
          action: "save",
          section: item.section,
          node_key: item.node_key,
          ...identityMeta(id),
          expected_version: expectedSnapshotVersion(id),
          members: item.members,
          state: item.state,
        });
        if (!result.ok) throw new Error("section replay refused");
        rememberSnapshotVersion(id, result.data?.version, { force: true });
      }
      if (plan.checkpoint?.checkpoint) {
        const result = await postSnapshot(HUB_CKPT_ENDPOINT, {
          action: "save",
          ...identityMeta(id),
          expected_version: expectedSnapshotVersion(id),
          members: plan.checkpoint.members,
          checkpoint: plan.checkpoint.checkpoint,
        });
        if (!result.ok) throw new Error("checkpoint replay refused");
        rememberSnapshotVersion(id, result.data?.version, { force: true });
      }
      invalidateSnapshotDocCache(id);
      notifyVersionConflict("rebuilt");
    } catch (_) {
      notifyVersionConflict("lost");
    } finally {
      _snapshotHealInFlightKey = "";
    }
  });
}

function handleWriteResult(id, result, { expectedVersion = null } = {}) {
  if (result.status === 409 || result.data?.error === "version_conflict") {
    // Adopt the server baseline so one conflict cannot repeat forever;
    // the refused write itself is never silently retried over newer state.
    rememberSnapshotVersion(id, result.data?.version, { force: true });
    invalidateSnapshotDocCache(id);
    // Version 0 after a known version means the file is gone, not another
    // tab: rebuild from in-memory writes unless Reset deleted it on purpose.
    const key = snapshotVersionKey(id);
    const plan = _deletedSnapshotGuard.isDeleted(key)
      ? null
      : _snapshotHealCache.plan(key, {
          status: 409,
          serverVersion: result.data?.version,
          expectedVersion,
        });
    if (plan) scheduleSnapshotHeal(id, plan);
    else if (Number(result.data?.version) === 0 && Number(expectedVersion) > 0
      && !_deletedSnapshotGuard.isDeleted(key)) notifyVersionConflict("lost");
    else notifyVersionConflict();
    return false;
  }
  if (!result.ok) return false;
  rememberSnapshotVersion(id, result.data?.version);
  invalidateSnapshotDocCache(id);
  return true;
}

// Learn the current version once so a first write cannot silently overwrite another tab.
async function ensureVersionKnown(id) {
  if (expectedSnapshotVersion(id) !== null) return;
  const result = await postSnapshot(HUB_CKPT_ENDPOINT, { action: "get", ...identityMeta(id) });
  if (result.ok) rememberSnapshotVersion(id, result.data?.version ?? 0);
}

function membersPayload(queuerNode) {
  if (!queuerNode?.graph) return normalizeMembers();
  return describeMembers(computeMembers(queuerNode.graph, queuerNode));
}

function entryWithUid(uid, entry) {
  return entry && typeof entry === "object" ? { ...entry, node_uid: uid } : entry;
}

// In-memory compat view of a frozen v2 checkpoint; stored data stays nodeUid-keyed maps.
export function checkpointCompatView(ckpt) {
  if (!ckpt || typeof ckpt !== "object") return null;
  const normalized = normalizeCheckpoint(ckpt);
  if (!normalized) return null;
  const members = normalized.members;
  const primaryLoaderUid = members.loaders[0]?.node_uid || "";
  const loaderEntries = Object.entries(normalized.loader).map(([uid, e]) => entryWithUid(uid, e));
  const viewerEntries = Object.entries(normalized.viewers).map(([uid, e]) => entryWithUid(uid, e));
  const saverEntries = Object.entries(normalized.savers).map(([uid, e]) => entryWithUid(uid, e));
  const timerEntries = Object.entries(normalized.timers).map(([uid, e]) => entryWithUid(uid, e));
  const primaryTimerUid = members.timers[0] || "";
  return {
    ...normalized,
    loaders: normalized.loader,
    loader: primaryLoaderUid && normalized.loader[primaryLoaderUid]
      ? { ...normalized.loader[primaryLoaderUid], node_uid: primaryLoaderUid, loaders: loaderEntries }
      : { loaders: loaderEntries },
    viewer: { viewers: viewerEntries },
    saver: { savers: saverEntries },
    timer: primaryTimerUid ? entryWithUid(primaryTimerUid, normalized.timers[primaryTimerUid]) : null,
  };
}

function buildV2Checkpoint(snapshot, queuerNode) {
  const members = snapshot.members
    ? normalizeMembers(snapshot.members)
    : membersPayload(queuerNode);
  const toMap = (section, mapRaw, listRaw) => {
    const out = {};
    if (mapRaw && typeof mapRaw === "object" && !Array.isArray(mapRaw)) {
      for (const [key, value] of Object.entries(mapRaw)) {
        if (!value || typeof value !== "object") continue;
        const uid = parseLegacySectionKey(section, key) ||
          canonicalNodeUid(value.node_uid || value.nodeUid, section);
        if (uid) out[uid] = value;
      }
    }
    for (const entry of Array.isArray(listRaw) ? listRaw : []) {
      if (!entry || typeof entry !== "object") continue;
      const uid = canonicalNodeUid(entry.node_uid || entry.nodeUid, section) ||
        parseLegacySectionKey(section, entry.state_key || entry.stateKey);
      if (uid) out[uid] = entry;
    }
    return out;
  };
  const loaderMap = toMap(
    "loader",
    snapshot.loaders || (snapshot.loader && !snapshot.loader.directory && !snapshot.loader.files
      ? snapshot.loader
      : null),
    snapshot.loader?.loaders || (snapshot.loader?.node_uid ? [snapshot.loader] : []),
  );
  const raw = {
    checkpoint_id: String(snapshot.checkpoint_id || ""),
    updated_at: Number(snapshot.updated_at) || Date.now(),
    index: Number(snapshot.index) || 0,
    completed: Number(snapshot.completed ?? snapshot.completed_count) || 0,
    snapshot_step: Number(snapshot.snapshot_step) || 0,
    total: Number(snapshot.total) || 0,
    slot_counts: Array.isArray(snapshot.slot_counts) ? [...snapshot.slot_counts] : [0, 0, 0, 0, 0],
    members,
    source_labels: snapshot.source_labels || {},
    loader: loaderMap,
    queuer: snapshot.queuer || {},
    viewers: toMap("viewer", snapshot.viewers, snapshot.viewer?.viewers),
    savers: toMap("saver", snapshot.savers, snapshot.saver?.savers),
    timers: toMap("timer", snapshot.timers, snapshot.timer?.node_uid ? [snapshot.timer] : []),
  };
  return normalizeCheckpoint(raw, readNodeUid(queuerNode, "queuer"));
}

export async function fetchFullSnapshotDocument(node = null, explicitUid = "", { force = false } = {}) {
  if (!node?.graph) return null;
  await waitForSnapshotIdentity(node);
  if (identityPending(node)) return null;
  const id = resolveWorkflowIdentity(node, { createIfMissing: false });
  const explicit = sanitizeUidSegment(explicitUid || "", "");
  if (explicit && explicit !== id.workflow_uid) return null;
  if (!id.workflow_uid || !id.queuer_id) return null;
  const inflightKey = `${id.workflow_uid}:${id.queuer_id}`;
  if (_inFlightSnapshotLoads.has(inflightKey)) return _inFlightSnapshotLoads.get(inflightKey);
  const cached = _fullSnapshotMemoryCache.get(inflightKey);
  if (!force && cached && Date.now() - (_fullSnapshotCacheAt.get(inflightKey) || 0) < FULL_SNAPSHOT_CACHE_TTL_MS) {
    return cached;
  }
  const context = captureIdentityContext(node.graph, node);
  const task = (async () => {
    const result = await postSnapshot(HUB_CKPT_ENDPOINT, { action: "get", ...identityMeta(id) });
    if (!validateIdentityContext(node.graph, context, node)) return null;
    if (!result.ok || !result.data?.doc) return null;
    const { doc, rejected } = migrateSnapshotDoc(result.data.doc, {
      workflowUid: id.workflow_uid,
      queuerUid: id.queuer_id,
      workflowName: id.workflow_name,
      boundPath: id.workflow_path,
      fileName: id.file_name,
      filePath: id.file_path,
    });
    if (rejected) return null;
    rememberSnapshotVersion(id, doc.version);
    const view = {
      ...doc,
      queuer_id: id.queuer_id,
      checkpoint: checkpointCompatView(doc.checkpoint),
    };
    const cachedView = _fullSnapshotMemoryCache.get(inflightKey);
    if (!cachedView || Number(view.version || 0) >= Number(cachedView.version || 0)) {
      _fullSnapshotMemoryCache.set(inflightKey, view);
      _fullSnapshotCacheAt.set(inflightKey, Date.now());
    }
    return view;
  })().finally(() => _inFlightSnapshotLoads.delete(inflightKey));
  _inFlightSnapshotLoads.set(inflightKey, task);
  return task;
}

// Writes fail closed while a Save As fork or bound check is still settling.
function identityWriteBlocked(graph) {
  if (!graph) return true;
  const currentPath = inspectSavedWorkflowInfo({ graph }).workflow_path;
  const bound = storedBoundPath(graph);
  if (currentPath && bound && currentPath !== bound) {
    registerGraphWithForkCheck(graph, currentPath);
    // A synchronous rebind/rename settles identity; only a still-mismatched
    // or pending bound path blocks the write.
    return storedBoundPath(graph) !== currentPath ||
      Boolean(peekGraphSession(graph)?.identityPending);
  }
  if (currentPath && !bound && !peekGraphSession(graph)?.unsavedProof) {
    registerGraphWithForkCheck(graph, currentPath);
    return Boolean(peekGraphSession(graph)?.identityPending || _boundChecksInFlight.has(graph));
  }
  return Boolean(peekGraphSession(graph)?.identityPending);
}

// --- Checkpoint & Snapshot Section Persistence ---

// The name code is cosmetic and the backend resolves by identity, so the
// stored path is always the actual file the server wrote, never preferred.
function commitSnapshotPath(targetNode, nextId, actualPath = "") {
  const extra = ensureGraphExtra(targetNode);
  const newPath = String(actualPath || nextId?.file_path || "").trim();
  if (extra && newPath) extra[HUB_LAST_SNAPSHOT_PATH_KEY] = newPath;
}

export async function requestCheckpointStore(action, snapshot = null, wfMeta = null) {
  const meta = wfMeta && typeof wfMeta === "object" ? wfMeta : {};
  const id = {
    workflow_uid: String(meta.workflow_uid || "").trim(),
    queuer_id: String(meta.queuer_id || "").trim(),
    workflow_name: String(meta.workflow_name || "").trim(),
    name_code: String(meta.name_code || meta.checksum || "").trim(),
    file_path: String(meta.file_path || "").trim(),
    workflow_path: normalizeBoundPath(meta.bound_path || meta.workflow_path || ""),
  };
  if (!id.workflow_uid || !id.queuer_id) return null;
  const run = async () => {
    if (action !== "get") await ensureVersionKnown(id);
    if (action === "save" && snapshot) {
      _snapshotHealCache.recordCheckpoint(
        snapshotVersionKey(id), snapshot, normalizeMembers(meta.members));
    }
    if (action === "clear") _snapshotHealCache.recordCheckpoint(snapshotVersionKey(id), null);
    const result = await postSnapshot(HUB_CKPT_ENDPOINT, {
      action,
      ...identityMeta(id),
      ...(action !== "get" ? { expected_version: expectedSnapshotVersion(id) } : {}),
      ...(meta.members ? { members: normalizeMembers(meta.members) } : {}),
      ...(action === "save" && snapshot ? { checkpoint: snapshot } : {}),
    });
    if (action === "get") {
      if (!result.ok) return null;
      rememberSnapshotVersion(id, result.data?.version ?? result.data?.doc?.version ?? 0);
      const ckpt = checkpointCompatView(result.data?.checkpoint || result.data?.doc?.checkpoint);
      if (!ckpt) return null;
      return {
        ...ckpt,
        sections: result.data?.doc?.sections || {},
        members: result.data?.doc?.members || ckpt.members,
        version: result.data?.version ?? result.data?.doc?.version ?? 0,
      };
    }
    if (!handleWriteResult(id, result, { expectedVersion: expectedSnapshotVersion(id) })) return null;
    const ckpt = checkpointCompatView(result.data?.checkpoint);
    return ckpt
      ? { ...ckpt, sections: result.data?.doc?.sections || {}, version: result.data?.version,
          file_path: result.data?.file_path || "" }
      : { checkpoint: null, version: result.data?.version, file_path: result.data?.file_path || "" };
  };
  return action === "get" ? run() : _snapshotWriteQueue.enqueue(run);
}

export async function loadCheckpointSnapshot({ node = null, explicitUid = "" } = {}) {
  if (!node?.graph || !canReadSnapshotForNode(node)) return null;
  await waitForSnapshotIdentity(node);
  if (identityPending(node)) return null;
  const id = resolveWorkflowIdentity(node, { createIfMissing: false });
  const explicit = sanitizeUidSegment(explicitUid || "", "");
  if (explicit && explicit !== id.workflow_uid) return null;
  if (!id.workflow_uid || !id.queuer_id) return null;
  const context = captureIdentityContext(node.graph, node);
  // The shared document read serves every member restore in the same burst.
  const doc = await fetchFullSnapshotDocument(node, explicitUid);
  if (!validateIdentityContext(node.graph, context, node)) return null;
  const ckpt = doc?.checkpoint || null;
  if (!ckpt || !String(ckpt.checkpoint_id || "").trim()) return null;
  return {
    ...ckpt,
    sections: doc.sections || {},
    workflow_uid: id.workflow_uid,
    queuer_id: id.queuer_id,
    queuer_uid: id.queuer_id,
    name_code: id.name_code,
    checksum: id.name_code,
    file_name: id.file_name,
    file_path: id.file_path,
    workflow_path: id.workflow_path || "",
    workflow_name: id.workflow_name || "",
    is_saved: id.is_saved,
  };
}

export async function saveCheckpointSnapshot(snapshot, queuerNode = null) {
  if (!snapshot || typeof snapshot !== "object") return null;
  if (!canQueuerWriteSnapshot(queuerNode) || isWorkflowGraphSwitching(queuerNode)) return null;
  await waitForSnapshotIdentity(queuerNode);
  if (computeMembers(queuerNode.graph, queuerNode).memberNodeUids.size === 0) return null;
  const id = resolveWorkflowIdentity(queuerNode, { createIfMissing: true });
  if (!id.workflow_uid || !id.queuer_id || identityPending(queuerNode) || identityWriteBlocked(queuerNode.graph)) return null;
  const checkpoint = buildV2Checkpoint(snapshot, queuerNode);
  if (!checkpoint) return null;
  // Freeze each member's current parameters with the checkpoint; later live
  // edits write the live section only and never touch this copy.
  const freezeParams = (entry, memberNode, section) => {
    if (!entry || typeof entry !== "object" || !memberNode) return;
    const collected = collectMemberParams(memberNode, section);
    if (Object.keys(collected).length) entry.params = collected;
  };
  freezeParams(checkpoint.queuer, queuerNode, HUB_SECTIONS.QUEUER);
  const freezeMembers = computeMembers(queuerNode.graph, queuerNode);
  const freezeGroups = [
    [HUB_SECTIONS.LOADER, freezeMembers.loaderNodes, checkpoint.loader],
    [HUB_SECTIONS.VIEWER, freezeMembers.viewerNodes, checkpoint.viewers],
    [HUB_SECTIONS.SAVER, freezeMembers.saverNodes, checkpoint.savers],
    [HUB_SECTIONS.TIMER, freezeMembers.timerNodes, checkpoint.timers],
  ];
  for (const [section, nodes, bucket] of freezeGroups) {
    for (const memberNode of nodes) {
      freezeParams(bucket?.[readNodeUid(memberNode, section)], memberNode, section);
    }
  }
  const context = captureIdentityContext(queuerNode.graph, queuerNode);
  const persisted = await requestCheckpointStore("save", checkpoint, {
    ...identityMeta(id),
    members: checkpoint.members,
  });
  if (!validateIdentityContext(queuerNode.graph, context, queuerNode)) return null;
  if (!persisted || !persisted.checkpoint_id) return null;
  // A saved checkpoint is meaningful content, so the deleted-file guard lifts.
  _deletedSnapshotGuard.clear(snapshotVersionKey(id));
  commitSnapshotPath(queuerNode, id, persisted.file_path);
  return {
    ...persisted,
    workflow_uid: id.workflow_uid,
    queuer_id: id.queuer_id,
    queuer_uid: id.queuer_id,
    name_code: id.name_code,
    checksum: id.name_code,
    file_name: id.file_name,
    file_path: persisted.file_path || id.file_path,
    workflow_path: id.workflow_path,
    workflow_name: id.workflow_name,
    is_saved: id.is_saved,
  };
}

// Clears only the frozen checkpoint; live sections stay.
export async function clearCheckpointSnapshot(queuerNode = null, { explicit = true } = {}) {
  if (!explicit || !canQueuerWriteSnapshot(queuerNode)) return false;
  if (isWorkflowGraphSwitching(queuerNode)) return false;
  await waitForSnapshotIdentity(queuerNode);
  const id = resolveWorkflowIdentity(queuerNode, { createIfMissing: false });
  if (!id.workflow_uid || !id.queuer_id || identityPending(queuerNode) || identityWriteBlocked(queuerNode.graph)) return false;
  // Clearing an already deleted file would recreate it, so it is a no-op success.
  if (!_deletedSnapshotGuard.allowClear(snapshotVersionKey(id))) return true;
  const result = await requestCheckpointStore("clear", null, {
    ...identityMeta(id),
    members: membersPayload(queuerNode),
  });
  _fullSnapshotMemoryCache.delete(`${id.workflow_uid}:${id.queuer_id}`);
  return result !== null;
}

// Deletes the snapshot file bound to this workflow, keeping node identity intact.
export async function deleteWorkflowSnapshotFile(queuerNode = null, { force = false } = {}) {
  if (
    !queuerNode ||
    !isQueuerNodeInstance(queuerNode) ||
    queuerNode._iseqRejectedDuplicate ||
    queuerNode._iseqBlockedDuplicate
  ) {
    return false;
  }
  if (!force && (_pageUnloadingFlag || queuerNode._iseqPageUnloading || isWorkflowGraphSwitching(queuerNode))) {
    return false;
  }
  await waitForSnapshotIdentity(queuerNode);
  const id = resolveWorkflowIdentity(queuerNode, { createIfMissing: false });
  if (!id.workflow_uid || !id.queuer_id || identityPending(queuerNode) || identityWriteBlocked(queuerNode.graph)) return false;
  // Reset returns parameter authority to the widgets; pending param writes
  // must not resurrect the deleted snapshot.
  for (const graphNode of queuerNode.graph?._nodes || []) {
    const role = nodeRole(graphNode);
    if (role) forgetMemberParams(graphNode, role);
  }
  return _snapshotWriteQueue.enqueue(async () => {
    const result = await postSnapshot(HUB_SNAPSHOT_STATE_ENDPOINT, {
      action: "delete_file",
      // Whole-identity deletion also removes name-code orphans from workflow renames.
      delete_all_identity_files: true,
      ...identityMeta(id),
    });
    if (!result.ok) return false;
    // Only a confirmed deletion arms the guard against empty-write recreation.
    _deletedSnapshotGuard.markDeleted(snapshotVersionKey(id));
    _snapshotHealCache.forget(snapshotVersionKey(id));
    _snapshotVersions.delete(snapshotVersionKey(id));
    _fullSnapshotMemoryCache.delete(`${id.workflow_uid}:${id.queuer_id}`);
    purgeStorageKeysByPrefix(HUB_FULL_SNAPSHOT_CACHE_PREFIX);
    return true;
  });
}

// Exact scoped cache deletion; identity is workflowUid plus viewerUids, never paths.
export async function clearViewerCacheEndpoint({ workflowUid = "", viewerUids = [] } = {}) {
  const cleanUid = String(workflowUid || "").trim();
  const cleanViewers = [...new Set((viewerUids || []).map((v) => String(v || "").trim()).filter(Boolean))];
  if (!cleanUid || cleanViewers.length === 0) {
    return { ok: false, removed: 0, error: "This Viewer's cache could not be identified, so nothing was deleted." };
  }
  const data = await cacheClear({ workflow_uid: cleanUid, viewer_uids: cleanViewers });
  return { ...data, ok: Boolean(data?.ok), removed: Number(data?.removed || 0) };
}

// Upload deletion is identity-scoped only; failure is toasted, never silent.
export function notifyUploadCleanupFailure(result = {}, summary = "ImageSeq Loader uploads") {
  const detail = uploadCleanupFailureDetail(result);
  if (app?.extensionManager?.toast?.add) {
    app.extensionManager.toast.add({ severity: "warn", summary, detail, life: 6000 });
  } else {
    console.warn(`[${summary}] ${detail}`);
  }
  return detail;
}

const _clearScopeInFlight = new Map();

export async function clearLoaderUploadScopeEndpoint({
  workflowUid = "",
  loaderUid = "",
  summary = "ImageSeq Loader uploads",
  reason = "clear_scope",
  gate = null,
  node = null,
} = {}) {
  const workflow = String(workflowUid || "").trim();
  const loader = String(loaderUid || "").trim();
  // Identity is revalidated at deletion time, not only when the click began.
  if (gate && node && !validateDestructiveGate(node, gate)) {
    const result = {
      ok: false,
      deleted: 0,
      failed: [],
      error: "Workflow identity changed before deletion; nothing was deleted.",
    };
    notifyUploadCleanupFailure(result, summary);
    return result;
  }
  if (!workflow || !loader) {
    const result = {
      ok: false,
      deleted: 0,
      failed: [],
      error: "Upload cleanup needs workflow and Loader identity; nothing was deleted.",
    };
    notifyUploadCleanupFailure(result, summary);
    return result;
  }
  // Concurrent identical cleanups share one request and one backend log line.
  const flightKey = `${workflow}|${loader}|${reason}`;
  let flight = _clearScopeInFlight.get(flightKey);
  if (!flight) {
    flight = deleteUploadScope({ workflow_uid: workflow, node_uid: loader, reason });
    _clearScopeInFlight.set(flightKey, flight);
    flight.then(
      () => _clearScopeInFlight.delete(flightKey),
      () => _clearScopeInFlight.delete(flightKey),
    );
  }
  const data = await flight;
  const result = {
    ...data,
    ok: Boolean(data?.ok) && !(Array.isArray(data?.failed) && data.failed.length > 0),
    deleted: Number(data?.deleted || 0),
    reason,
  };
  console.info(
    `[ImageSequencer] delete upload scope reason=${reason} workflow=${workflow} loader=${loader} deleted=${result.deleted} ok=${result.ok}`,
  );
  if (!result.ok) notifyUploadCleanupFailure(result, summary);
  return result;
}

// --- Destructive Action Gate ---

// Clear, Reset, and upload replacement settle identity first or delete nothing.
export async function ensureDestructiveIdentitySettled(
  node = null,
  { reason = "destructive", timeoutMs = 10000, allowDisposed = false } = {},
) {
  const graph = node?.graph || null;
  const fail = (failReason, detail) => {
    const message =
      detail ||
      "Workflow identity or restore has not settled yet, so nothing was deleted. " +
        "Wait a moment and try again.";
    console.warn(`[ImageSequencer] destructive gate blocked reason=${reason} cause=${failReason}`);
    try {
      app?.extensionManager?.toast?.add?.({
        severity: "warn",
        summary: "ImageSequencer",
        detail: message,
        life: 6000,
      });
    } catch (_) {}
    return { ok: false, reason: failReason, detail: message, graph, node };
  };
  if (!graph) return fail("no_graph");
  if (!allowDisposed && node?._iseqDisposed) return fail("disposed");
  reconcileGraphIdentity(graph);
  let adoption = { action: "none", reason: "settled" };
  try {
    adoption = await Promise.race([
      waitForSnapshotIdentity(node),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("identity_settle_timeout")), timeoutMs),
      ),
    ]);
  } catch (_) {
    return fail("timeout");
  }
  const session = peekGraphSession(graph);
  const decision = decideIdentitySettlement({
    identityPending: Boolean(session?.identityPending),
    adoptionAction: adoption?.action || "",
    boundVerified: !session?.boundUnverified && !_boundChecksInFlight.has(graph),
    hasGraph: true,
  });
  if (!decision.ok) return fail(decision.reason);
  if (identityWriteBlocked(graph)) return fail("path_changed");
  const workflowUid = readWorkflowUid(graph);
  if (!workflowUid) return fail("no_workflow_uid");
  return {
    ok: true,
    reason,
    graph,
    node,
    workflowUid,
    nodeUid: readNodeUid(node),
    boundPath: inspectSavedWorkflowInfo({ graph }).workflow_path,
    context: captureIdentityContext(graph, node),
  };
}

export function validateDestructiveGate(node = null, gate = null) {
  if (!gate?.ok || !node?.graph || node.graph !== gate.graph) return false;
  if (peekGraphSession(node.graph)?.identityPending) return false;
  if (readWorkflowUid(node.graph) !== gate.workflowUid) return false;
  if (gate.nodeUid && readNodeUid(node) !== gate.nodeUid) return false;
  if (inspectSavedWorkflowInfo({ graph: node.graph }).workflow_path !== gate.boundPath) {
    return false;
  }
  return validateIdentityContext(node.graph, gate.context, node);
}

export async function getViewerCacheStats() {
  return cacheStats();
}

export async function clearAllViewerCacheEndpoint() {
  const data = await cacheClear({ scope: "all", confirm: true });
  return { ...data, ok: Boolean(data?.ok), removed: Number(data?.removed || 0) };
}

export async function syncViewerCacheRefs({ workflowUid = "", viewerUid = "", referenced = [], flagged = [], member = null } = {}) {
  if (!workflowUid || !viewerUid) return false;
  return cacheRefs({
    workflow_uid: workflowUid,
    viewer_uid: viewerUid,
    referenced,
    flagged,
    ...(typeof member === "boolean" ? { member } : {}),
  });
}

// --- Member Parameters (#8) ---
// Member params are snapshot-authoritative: a user edit debounce-writes the
// live section, reopen applies the live section, and the flag applies the
// frozen checkpoint copy. General nodes never write or read params.

const _paramEditScheduler = new ParamEditScheduler();
const _lastSectionStates = new Map();

function memberParamsKey(node, section, uid) {
  const wf = resolveWorkflowIdentity(node, { createIfMissing: false }).workflow_uid || "";
  return `${wf}:${section}:${uid}`;
}

function rememberSectionState(node, section, uid, state) {
  if (!uid || !state || typeof state !== "object") return;
  _lastSectionStates.set(memberParamsKey(node, section, uid), state);
}

function isParamsMember(node, section) {
  if (!node || nodeRole(node) !== section) return false;
  return section === HUB_SECTIONS.QUEUER ? isQueuerNodeInstance(node) : isMemberNode(node);
}

function afterMemberParamsApplied(node, section, applied) {
  if (!applied.length) return;
  try {
    node._iseqOnMemberParamsApplied?.(section, applied);
  } catch (_) {}
}

// Live section params win over the widget on reopen; keys the snapshot does
// not carry yet seed from the widget and are written back once. A node whose
// checkpoint params were just applied keeps the frozen values until the user
// edits a parameter again.
function applyLiveMemberParams(node, section, state, authority = "snapshot") {
  if (!state || typeof state !== "object" || !isParamsMember(node, section)) return;
  if (node._iseqParamsCheckpointId) return;
  const uid = readNodeUid(node, section);
  const widgetParams = collectMemberParams(node, section);
  const resolved = resolveMemberParams(section, {
    live: state.params,
    widget: widgetParams,
    authority,
  });
  const params = { ...resolved.params };
  const { missingKeys } = resolved;
  // A pending/permanent prompt clear outranks a workflow widget folder.
  if (section === HUB_SECTIONS.LOADER &&
      (state.prompt_pending_clear || state.prompt_cleared)) {
    params.prompt_directory = "";
  }
  node._iseqParamsSynced = true;
  node._iseqParamsWasMember = true;
  afterMemberParamsApplied(node, section, applyMemberParams(node, section, params));
  // A manual reconnect also writes the current values back, so the stale
  // live section cannot flip them again on the next sync or reopen.
  const liveParams = normalizeMemberParams(section, state.params);
  const staleLive = authority === "widget" &&
    Object.keys(params).some((key) => liveParams[key] !== params[key]);
  if ((missingKeys.length || staleLive) && uid && (sectionHasSnapshotContent(section, state) || Object.keys(liveParams).length)) {
    const key = memberParamsKey(node, section, uid);
    _paramEditScheduler.schedule(`seed:${key}`, () => {
      if (!isParamsMember(node, section) || node._iseqParamsCheckpointId) return;
      const latest = _lastSectionStates.get(key) || state;
      const merged = {
        ...normalizeMemberParams(section, latest.params),
        ...collectMemberParams(node, section),
      };
      const queuer = section === HUB_SECTIONS.QUEUER ? node : findActiveQueuerNode(node);
      if (queuer) {
        void writeSnapshotSectionState(queuer, section, uid, { ...latest, params: merged }, node);
      }
    });
  }
}

// Frozen checkpoint params for one node entry; used by the flag load and by
// fallbacks that restore from the checkpoint because no live section exists.
export function applyCheckpointMemberParamsToNode(node, section, entry, checkpointId = "") {
  if (!node || !entry || typeof entry !== "object" || nodeRole(node) !== section) return [];
  const resolved = resolveMemberParams(section, {
    checkpoint: entry.params,
    widget: collectMemberParams(node, section),
  });
  const params = { ...resolved.params };
  // A permanent prompt clear outranks the frozen folder; a pending clear
  // is restored by the flag path itself, so frozen params may still load.
  if (section === HUB_SECTIONS.LOADER && node._iseqPromptCleared &&
      !node._iseqPromptPending) {
    params.prompt_directory = "";
  }
  node._iseqParamsSynced = true;
  node._iseqParamsCheckpointId = String(checkpointId || entry.checkpoint_id || "checkpoint");
  const applied = applyMemberParams(node, section, params);
  afterMemberParamsApplied(node, section, applied);
  return applied;
}

// The flag load applies every member's frozen params before members restore
// their progress, so the whole resumed batch keeps the frozen settings.
export function applyCheckpointMemberParams(queuerNode, ckpt) {
  if (!queuerNode?.graph || !ckpt || typeof ckpt !== "object") return;
  const checkpointId = String(ckpt.checkpoint_id || "");
  applyCheckpointMemberParamsToNode(queuerNode, HUB_SECTIONS.QUEUER, ckpt.queuer, checkpointId);
  const members = computeMembers(queuerNode.graph, queuerNode);
  const groups = [
    [HUB_SECTIONS.LOADER, members.loaderNodes],
    [HUB_SECTIONS.VIEWER, members.viewerNodes],
    [HUB_SECTIONS.SAVER, members.saverNodes],
    [HUB_SECTIONS.TIMER, members.timerNodes],
  ];
  for (const [section, nodes] of groups) {
    for (const memberNode of nodes) {
      const uid = readNodeUid(memberNode, section);
      const entry = extractNodeSectionFromCheckpoint(ckpt, section, memberNode.id, uid);
      if (entry) applyCheckpointMemberParamsToNode(memberNode, section, entry, checkpointId);
    }
  }
}

// A user parameter edit writes the live section only; a frozen checkpoint
// keeps its copy until the next checkpoint save. Running edits behave the
// same, so a resumed batch never sees half-edited settings.
export function notifyMemberParamEdit(node, section) {
  if (!node || node._iseqApplyingMemberParams || nodeRole(node) !== section) return;
  // Widget callbacks also fire while the host configures a loaded workflow;
  // those values come from the workflow file, not a user edit, and must not
  // clear a frozen checkpoint or schedule a live-section write.
  if (app?.configuringGraph || node.graph?._iseqLoadingWorkflow || node.graph?._iseqSwitchingWorkflow) return;
  if (!isParamsMember(node, section)) {
    // A manual edit while general must survive the reconnect that follows:
    // mark the transition so sync keeps the widget values over the stale
    // live section instead of flipping them back (output_method included).
    node._iseqParamsWasMember = false;
    node._iseqParamsCheckpointId = "";
    return;
  }
  node._iseqParamsSynced = true;
  node._iseqParamsCheckpointId = "";
  const uid = readNodeUid(node, section);
  if (!uid) return;
  const key = memberParamsKey(node, section, uid);
  _paramEditScheduler.schedule(`edit:${key}`, async () => {
    if (!isParamsMember(node, section)) return;
    const queuer = section === HUB_SECTIONS.QUEUER ? node : findActiveQueuerNode(node);
    if (!queuer) return;
    let latest = _lastSectionStates.get(key);
    if (!latest) latest = await readSnapshotSectionState(node, section, uid).catch(() => null);
    if (!isParamsMember(node, section)) return;
    const base = latest && typeof latest === "object" ? latest : {};
    await writeSnapshotSectionState(
      queuer, section, uid,
      { ...base, params: collectMemberParams(node, section) },
      node,
    );
  });
}

// Wraps each parameter widget callback once, chaining the node's own handler.
export function attachMemberParamWatchers(node, section) {
  if (!node || !Array.isArray(node.widgets)) return;
  // Watchers attach at node creation, before any link: a member-capable
  // node starts general, so its first manual connection is a
  // general-to-member transition (the Queuer itself is always a member).
  // Restore-time links are guarded by the configuring check.
  if (node._iseqParamsWasMember === undefined) {
    node._iseqParamsWasMember = isParamsMember(node, section);
  }
  for (const name of memberParamKeys(section)) {
    const widget = node.widgets.find((w) => w && w.name === name);
    if (!widget || widget._iseqParamWatched) continue;
    widget._iseqParamWatched = true;
    const origCallback = widget.callback;
    widget.callback = function () {
      const result = origCallback ? origCallback.apply(this, arguments) : undefined;
      notifyMemberParamEdit(node, section);
      return result;
    };
  }
}

// A Clear writes the authoritative section itself; a debounced parameter
// write queued just before it would only rewrite the whole snapshot again
// (and could resurrect the cleared directory/prompt folder), so cancel it.
export function cancelPendingMemberParamWrites(node, section) {
  if (!node) return;
  const uid = readNodeUid(node, section);
  if (!uid) return;
  const key = memberParamsKey(node, section, uid);
  _paramEditScheduler.cancel(`edit:${key}`);
  _paramEditScheduler.cancel(`seed:${key}`);
}

// Reset and section clears return authority to the widget values: pending
// param writes are cancelled and the next section write re-seeds from them.
export function forgetMemberParams(node, section) {
  if (!node) return;
  node._iseqParamsSynced = false;
  node._iseqParamsCheckpointId = "";
  const uid = readNodeUid(node, section);
  if (uid) {
    const key = memberParamsKey(node, section, uid);
    _paramEditScheduler.cancel(`edit:${key}`);
    _paramEditScheduler.cancel(`seed:${key}`);
    _lastSectionStates.delete(key);
  }
}


export async function readSnapshotSectionState(node, section, nodeKey = "", opts = {}) {
  if (!section || !node?.graph) return null;
  await waitForSnapshotIdentity(node);
  if (identityPending(node)) return null;
  const sec = String(section || "").trim().toLowerCase();
  if (!canReadSnapshotForNode(node, sec)) return null;
  if (sec !== HUB_SECTIONS.QUEUER && nodeRole(node) === sec && !isMemberNode(node)) return null;
  const id = resolveWorkflowIdentity(node, { createIfMissing: false });
  if (!id.workflow_uid || !id.queuer_id) return null;
  // The node's current UID wins; a key captured before adoption is stale.
  const uid = readNodeUid(node, sec) || normalizeSectionStateKey(sec, nodeKey);
  if (!uid) return null;
  const context = captureIdentityContext(node.graph, node);
  const doc = await fetchFullSnapshotDocument(node);
  if (!validateIdentityContext(node.graph, context, node)) return null;
  if (!doc) return null;
  rememberSnapshotVersion(id, doc.version ?? 0);
  let state = doc.sections?.[sec]?.[uid];
  if (state && typeof state === "object") {
    // A live section clobbered by a prompt-less entry recovers its folder.
    if (sec === HUB_SECTIONS.LOADER) state = rescueLoaderPromptDirectory(state, doc, uid);
    rememberSectionState(node, sec, uid, state);
    applyLiveMemberParams(node, sec, state, opts.paramsAuthority || "snapshot");
    return { ...state, node_uid: uid };
  }
  return null;
}

function snapshotWriteAllowed(activeQueuer, section, targetNode) {
  if (!activeQueuer?.graph) return false;
  if (targetNode && targetNode.graph !== activeQueuer.graph) return false;
  const members = computeMembers(activeQueuer.graph, activeQueuer);
  return canWriteSnapshotSection(members, section, activeQueuer, targetNode);
}

export async function writeSnapshotSectionState(
  queuerNode,
  section,
  nodeKey = "",
  statePayload = {},
  targetNode = null,
) {
  if (!section || !statePayload || typeof statePayload !== "object") return false;
  const activeQueuer =
    queuerNode && isQueuerNodeInstance(queuerNode)
      ? queuerNode
      : findActiveQueuerNode(targetNode || queuerNode);
  if (!canQueuerWriteSnapshot(activeQueuer)) return false;
  if (isWorkflowGraphSwitching(activeQueuer || targetNode)) return false;
  await waitForSnapshotIdentity(activeQueuer);
  const sec = String(section || "").trim().toLowerCase();
  const effectiveTarget = targetNode || activeQueuer;
  if (!snapshotWriteAllowed(activeQueuer, sec, effectiveTarget)) return false;
  const id = resolveWorkflowIdentity(activeQueuer, { createIfMissing: true });
  if (!id.workflow_uid || !id.queuer_id || identityPending(activeQueuer) || identityWriteBlocked(activeQueuer.graph)) return false;
  // The target node's current UID wins over a pre-adoption key.
  const uid = readNodeUid(effectiveTarget, sec) || normalizeSectionStateKey(sec, nodeKey);
  if (!uid) return false;
  // Empty state is a legal write; clearing must reach disk. Explicit empty
  // params clear the stored member params with the section.
  let payload = statePayload;
  // Omitted confirmation/tab fields keep their stored values; an explicit
  // null in the payload is the only way a progress write clears them.
  if (Object.keys(payload).length > 0) {
    const last = _lastSectionStates.get(memberParamsKey(effectiveTarget, sec, uid));
    if (last && typeof last === "object") {
      for (const field of ["checkpoint_confirm", "active_tab"]) {
        if (payload[field] === undefined && last[field]) {
          payload = { ...payload, [field]: last[field] };
        }
      }
    }
  }
  if (
    Object.keys(payload).length > 0 &&
    payload.params === undefined &&
    effectiveTarget._iseqParamsSynced &&
    isParamsMember(effectiveTarget, sec)
  ) {
    const collected = collectMemberParams(effectiveTarget, sec);
    if (Object.keys(collected).length) payload = { ...payload, params: collected };
  }
  // Empty never clobbers a loaded prompt folder or a pending prompt clear;
  // only an explicit pending/permanent clear write may empty the active side.
  if (sec === HUB_SECTIONS.LOADER && Object.keys(payload).length > 0 &&
      !payload.prompt_cleared && !payload.prompt_pending_clear) {
    const last = _lastSectionStates.get(memberParamsKey(effectiveTarget, sec, uid)) || {};
    const widgetDir = collectMemberParams(effectiveTarget, sec).prompt_directory || "";
    const promptDir = payload.prompt_directory || widgetDir ||
      last.prompt_directory || last.params?.prompt_directory || "";
    // A stale empty write keeps pending pending: no refill, no dropped copy.
    if (!payload.prompt_directory && last.prompt_pending_clear &&
        !(Array.isArray(payload.prompt_items) && payload.prompt_items.length)) {
      payload = {
        ...payload,
        prompt_directory: "",
        prompt_file: "",
        prompt_items: [],
        prompt_pending_clear: true,
        pending_prompt_directory: last.pending_prompt_directory || "",
        pending_prompt_file: last.pending_prompt_file || "",
        pending_prompt_items: last.pending_prompt_items || [],
        ...(payload.params
          ? { params: { ...payload.params, prompt_directory: "" } }
          : {}),
      };
    } else if (promptDir && (!payload.prompt_directory || payload.params?.prompt_directory === "")) {
      payload = {
        ...payload,
        prompt_directory: promptDir,
        prompt_file: payload.prompt_file || last.prompt_file || "",
        ...(Array.isArray(payload.prompt_items) && payload.prompt_items.length
          ? {}
          : Array.isArray(last.prompt_items) && last.prompt_items.length
            ? { prompt_items: last.prompt_items }
            : {}),
        ...(payload.params
          ? { params: { ...payload.params, prompt_directory: payload.params.prompt_directory || promptDir } }
          : {}),
      };
    }
  }
  const state = Object.keys(statePayload).length === 0
    ? { ...emptySection(sec), params: {}, node_uid: uid }
    : normalizeSectionPayload(sec, payload, effectiveTarget, uid);
  rememberSectionState(effectiveTarget, sec, uid, state);
  const context = captureIdentityContext(activeQueuer.graph, activeQueuer);
  return _snapshotWriteQueue.enqueue(async () => {
    // The guard is read at execution time so writes queued behind a deletion stay deleted.
    if (_deletedSnapshotGuard.suppressesEmptyWrite(snapshotVersionKey(id), sec, state)) {
      return true;
    }
    await ensureVersionKnown(id);
    const members = membersPayload(activeQueuer);
    // Record before posting so a file-loss heal replays this newest state.
    _snapshotHealCache.recordSection(snapshotVersionKey(id), sec, uid, state, members);
    const expectedVersion = expectedSnapshotVersion(id);
    const result = await postSnapshot(HUB_SNAPSHOT_STATE_ENDPOINT, {
      action: "save",
      section: sec,
      node_key: uid,
      ...identityMeta(id),
      expected_version: expectedVersion,
      members,
      state,
    });
    // Record the response version first: the server already applied this
    // write, so skipping it on a context change makes the next queued
    // section write conflict with our own bump during a run.
    if (!handleWriteResult(id, result, { expectedVersion })) return false;
    if (!validateIdentityContext(activeQueuer.graph, context, activeQueuer)) return false;
    // Meaningful content recreates the file on purpose, so the guard lifts.
    _deletedSnapshotGuard.clear(snapshotVersionKey(id));
    commitSnapshotPath(activeQueuer, id, result.data?.file_path);
    return true;
  });
}

// Disconnecting keeps the last value. A manual reconnect keeps the current
// widget values (edited while general, they are never flipped back by the
// stale live section) and writes them into the section; restore-time
// connection events keep snapshot authority for unsaved-reopen recovery.
export async function syncMemberParams(node, section) {
  const member = isParamsMember(node, section);
  const configuring = Boolean(
    app?.configuringGraph || node?.graph?._iseqLoadingWorkflow ||
    node?.graph?._iseqSwitchingWorkflow,
  );
  const authority = memberParamsAuthority({
    wasMember: node?._iseqParamsWasMember,
    isMember: member,
    configuring,
  });
  if (node) node._iseqParamsWasMember = member;
  if (!member) return null;
  if (authority === "widget") node._iseqParamsSynced = true;
  return readSnapshotSectionState(node, section, readNodeUid(node, section), {
    paramsAuthority: authority,
  });
}

// --- Per-Section Read/Write Convenience Helpers ---

export function readLoaderSectionState(node, nodeKey = "", opts = {}) {
  return readSnapshotSectionState(node, HUB_SECTIONS.LOADER, nodeKey, opts);
}

export function writeLoaderSectionState(queuerNode, nodeKey = "", payload = {}, targetNode = null) {
  return writeSnapshotSectionState(queuerNode, HUB_SECTIONS.LOADER, nodeKey, payload, targetNode);
}

export function readQueuerSectionState(node, nodeKey = "", opts = {}) {
  return readSnapshotSectionState(node, HUB_SECTIONS.QUEUER, nodeKey, opts);
}

export function writeQueuerSectionState(queuerNode, nodeKey = "", payload = {}, targetNode = null) {
  return writeSnapshotSectionState(
    queuerNode,
    HUB_SECTIONS.QUEUER,
    nodeKey,
    payload,
    targetNode || queuerNode,
  );
}

export function readTimerSectionState(node, nodeKey = "", opts = {}) {
  return readSnapshotSectionState(node, HUB_SECTIONS.TIMER, nodeKey, opts);
}

export function writeTimerSectionState(queuerNode, nodeKey = "", payload = {}, targetNode = null) {
  return writeSnapshotSectionState(queuerNode, HUB_SECTIONS.TIMER, nodeKey, payload, targetNode);
}

export function readViewerSectionState(node, nodeKey = "", opts = {}) {
  return readSnapshotSectionState(node, HUB_SECTIONS.VIEWER, nodeKey, opts);
}

export function writeViewerSectionState(queuerNode, nodeKey = "", payload = {}, targetNode = null) {
  return writeSnapshotSectionState(queuerNode, HUB_SECTIONS.VIEWER, nodeKey, payload, targetNode);
}

export function readSaverSectionState(node, nodeKey = "", opts = {}) {
  return readSnapshotSectionState(node, HUB_SECTIONS.SAVER, nodeKey, opts);
}

export function writeSaverSectionState(queuerNode, nodeKey = "", payload = {}, targetNode = null) {
  return writeSnapshotSectionState(queuerNode, HUB_SECTIONS.SAVER, nodeKey, payload, targetNode);
}

// --- Section Cleanup & Checkpoint Extraction ---

export async function clearSnapshotSectionState(
  queuerNode,
  section,
  nodeKey = "",
  { clearAll = false } = {},
) {
  if (!section) return false;
  const activeQueuer =
    queuerNode && isQueuerNodeInstance(queuerNode)
      ? queuerNode
      : findActiveQueuerNode(queuerNode);
  if (!canQueuerWriteSnapshot(activeQueuer)) return false;
  if (isWorkflowGraphSwitching(activeQueuer)) return false;
  await waitForSnapshotIdentity(activeQueuer);
  const sec = String(section || "").trim().toLowerCase();
  const id = resolveWorkflowIdentity(activeQueuer, { createIfMissing: false });
  if (!id.workflow_uid || !id.queuer_id || identityPending(activeQueuer) || identityWriteBlocked(activeQueuer.graph)) return false;
  if (!clearAll && nodeKey) {
    // Clearing one member writes its empty section so the clear lands on disk.
    let uid = normalizeSectionStateKey(sec, nodeKey);
    if (!uid) return false;
    let target = (activeQueuer.graph?._nodes || []).find((n) => readNodeUid(n) === uid) || null;
    if (!target) {
      // A pre-adoption key resolves to the sole current member of that role.
      const members = computeMembers(activeQueuer.graph, activeQueuer);
      const roleNodes = {
        loader: members.loaderNodes, viewer: members.viewerNodes,
        saver: members.saverNodes, timer: members.timerNodes,
      }[sec] || [];
      if (roleNodes.length === 1) {
        target = roleNodes[0];
        uid = readNodeUid(target, sec) || uid;
      }
    }
    if (target) {
      forgetMemberParams(target, sec);
      return writeSnapshotSectionState(activeQueuer, sec, uid, {}, target);
    }
    return _snapshotWriteQueue.enqueue(async () => {
      if (!_deletedSnapshotGuard.allowClear(snapshotVersionKey(id))) return true;
      await ensureVersionKnown(id);
      const result = await postSnapshot(HUB_SNAPSHOT_STATE_ENDPOINT, {
        action: "save",
        section: sec,
        node_key: uid,
        ...identityMeta(id),
        expected_version: expectedSnapshotVersion(id),
        members: membersPayload(activeQueuer),
        state: { ...emptySection(sec), params: {}, node_uid: uid },
      });
      _snapshotHealCache.forgetSection(snapshotVersionKey(id), sec, uid);
      return handleWriteResult(id, result, { expectedVersion: expectedSnapshotVersion(id) });
    });
  }
  return _snapshotWriteQueue.enqueue(async () => {
    if (!_deletedSnapshotGuard.allowClear(snapshotVersionKey(id))) return true;
    await ensureVersionKnown(id);
    const result = await postSnapshot(HUB_SNAPSHOT_STATE_ENDPOINT, {
      action: "clear",
      section: sec,
      node_key: "",
      clear_section: true,
      ...identityMeta(id),
      expected_version: expectedSnapshotVersion(id),
      members: membersPayload(activeQueuer),
    });
    _snapshotHealCache.forgetSection(snapshotVersionKey(id), sec);
    return handleWriteResult(id, result, { expectedVersion: expectedSnapshotVersion(id) });
  });
}

// Reset clears every member section plus the checkpoint in one snapshot
// mutation; per-member writes each rewrote the whole file serially and made
// multi-node Reset take seconds. A stale backend falls back to the old path.
export async function clearSnapshotSectionsState(queuerNode, entries = [], { clearCheckpoint = false } = {}) {
  const activeQueuer = queuerNode && isQueuerNodeInstance(queuerNode)
    ? queuerNode : findActiveQueuerNode(queuerNode);
  if (!canQueuerWriteSnapshot(activeQueuer) || isWorkflowGraphSwitching(activeQueuer)) return false;
  await waitForSnapshotIdentity(activeQueuer);
  const id = resolveWorkflowIdentity(activeQueuer, { createIfMissing: false });
  if (!id.workflow_uid || !id.queuer_id || identityPending(activeQueuer) || identityWriteBlocked(activeQueuer.graph)) return false;
  const clears = [];
  const seen = new Set();
  for (const entry of entries || []) {
    const sec = String(entry?.section || "").trim().toLowerCase();
    const uid = normalizeSectionStateKey(sec, entry?.nodeKey || entry?.uid || "");
    const key = `${sec}:${uid}`;
    if (!sec || !uid || seen.has(key)) continue;
    seen.add(key);
    clears.push({ section: sec, node_key: uid });
    const target = (activeQueuer.graph?._nodes || []).find((n) => readNodeUid(n) === uid);
    if (target) forgetMemberParams(target, sec);
  }
  if (!clears.length && !clearCheckpoint) return true;
  const result = await _snapshotWriteQueue.enqueue(async () => {
    if (!_deletedSnapshotGuard.allowClear(snapshotVersionKey(id))) return { ok: true };
    await ensureVersionKnown(id);
    const expectedVersion = expectedSnapshotVersion(id);
    const posted = await postSnapshot(HUB_SNAPSHOT_STATE_ENDPOINT, {
      action: "clear_sections",
      clears,
      clear_checkpoint: Boolean(clearCheckpoint),
      ...identityMeta(id),
      expected_version: expectedVersion,
      members: membersPayload(activeQueuer),
    });
    if (posted.status === 400) return posted;
    if (!handleWriteResult(id, posted, { expectedVersion })) return { ok: false };
    for (const c of clears) {
      _snapshotHealCache.forgetSection(snapshotVersionKey(id), c.section, c.node_key);
    }
    if (clearCheckpoint) _snapshotHealCache.recordCheckpoint(snapshotVersionKey(id), null, null);
    invalidateSnapshotDocCache(id);
    return { ok: true };
  });
  if (result?.status !== 400) return Boolean(result?.ok);
  // Stale backend without clear_sections: old serial path, still correct.
  let ok = true;
  for (const c of clears) {
    ok = (await clearSnapshotSectionState(activeQueuer, c.section, c.node_key)) && ok;
  }
  if (clearCheckpoint) ok = (await clearCheckpointSnapshot(activeQueuer, { explicit: true })) && ok;
  return ok;
}

export async function clearNodeSnapshotKeys(queuerNode, section = "saver", keys = []) {
  const sec = String(section || "").trim().toLowerCase();
  const uids = [...new Set((Array.isArray(keys) ? keys : [])
    .map((k) => normalizeSectionStateKey(sec, k))
    .filter(Boolean))];
  if (!sec || uids.length === 0) return false;
  let ok = false;
  for (const uid of uids) {
    ok = (await clearSnapshotSectionState(queuerNode, sec, uid)) || ok;
  }
  return ok;
}

export async function cleanupRemovedNodeSnapshot(queuerNode, targetNode, section = "", _extraKeys = []) {
  if (!targetNode || !section) return false;
  if (isWorkflowGraphSwitching(targetNode) && !targetNode._iseqExplicitUserRemove) return false;
  const activeQueuer = queuerNode || findActiveQueuerNode(targetNode);
  if (!canQueuerWriteSnapshot(activeQueuer)) return false;
  const uid = readNodeUid(targetNode);
  if (!uid) return false;
  return clearSnapshotSectionState(activeQueuer, section, uid);
}

export function extractNodeSectionFromCheckpoint(ckpt, sectionName, _nodeId = null, nodeKey = "") {
  if (!ckpt || typeof ckpt !== "object" || !sectionName) return null;
  const sec = String(sectionName).trim().toLowerCase();
  const uid = normalizeSectionStateKey(sec, nodeKey);
  if (sec === HUB_SECTIONS.QUEUER) return ckpt.queuer || null;
  if (!uid) return null;
  const frozen = readCheckpointEntry(normalizeCheckpoint(ckpt), sec, uid);
  if (frozen) return entryWithUid(uid, frozen);
  const listName = { loader: "loaders", viewer: "viewers", saver: "savers", timer: "timers" }[sec];
  const list = ckpt[sec]?.[listName];
  if (Array.isArray(list)) {
    const hit = list.find((item) => item && canonicalNodeUid(item.node_uid || item.nodeUid, sec) === uid);
    if (hit) return hit;
  }
  return null;
}

export async function loadNodeCheckpointState(node, sectionName, explicitUid = "", nodeKey = "") {
  const ckpt = await loadCheckpointSnapshot({ node, explicitUid });
  if (!ckpt || typeof ckpt !== "object") return null;
  const uid = nodeKey || readNodeUid(node);
  return {
    checkpoint: ckpt,
    entry: extractNodeSectionFromCheckpoint(ckpt, sectionName, node?.id ?? null, uid),
  };
}

// --- Exported Hub Facade ---

export const checkpointHub = Object.freeze({
  sections: HUB_SECTIONS,
  events: HUB_EVENTS,
  restoreModes: HUB_RESTORE_MODES,

  dispatch: dispatchHubEvent,
  dispatchToMembers,
  unwrap: unwrapEnvelope,
  subscribe: subscribeHubEvents,
  promptClaims,
  registerPromptClaim,
  lookupPromptEntry,
  promptBelongsToNode,
  computeMembers,
  isReloadSession: isPageReloadSession,
  getRestoreMode: getWorkflowRestoreMode,
  markExplicitResume: markExplicitCheckpointResume,
  hasExplicitResume: hasExplicitCheckpointResume,
  consumeExplicitResume: consumeExplicitCheckpointResume,
  writeReloadState: writeReloadTransientState,
  readReloadState: readReloadTransientState,
  clearReloadState: clearReloadTransientState,
  clearReloadStateByWorkflow,
  captureSavedView: captureSavedWorkflowViewState,
  restoreSavedView: restoreSavedWorkflowViewState,
  clearSavedView: clearSavedWorkflowViewState,

  isQueuerNode: isQueuerNodeInstance,
  hasQueuerNode: hasActiveQueuerNode,
  findQueuerNode: findActiveQueuerNode,
  enforceSingleQueuer: enforceSingleQueuerConstraint,
  canQueuerWrite: canQueuerWriteSnapshot,
  canReadSnapshot: canReadSnapshotForNode,
  canCoordinate: canCoordinateSnapshot,
  hasImageSeqNodes: hasImageSeqWorkflowNodes,

  inspectWorkflow: inspectSavedWorkflowInfo,
  resolveWorkflow: resolveWorkflowIdentity,
  resolveSaverWorkflowMeta: resolveWorkflowMetaForSaver,
  clearUnsavedWorkflow: clearUnsavedWorkflowIdentity,
  ensureNodeUid: ensureNodeInstanceUid,
  ensureCanonicalNodeUid: ensureNodeUid,
  readNodeUid,
  readWorkflowUid,
  reconcileGraph: reconcileGraphIdentity,
  scheduleReconcile: scheduleGraphIdentityReconcile,
  captureContext: captureIdentityContext,
  validateContext: validateIdentityContext,
  ensureQueuerId,
  clearNodeIdentity: clearNodeIdentityMetadata,
  computeNameCode: computeWorkflowNameCode,
  buildBoundFileName: buildBoundSnapshotFileName,
  formatFileName: formatSnapshotFileName,
  formatFilePath: formatSnapshotRelativePath,
  getScopeName: getWorkflowScopeName,
  normalizeKey: normalizeSectionStateKey,
  buildNodeKey: buildNodeStateKey,

  normalizeSection: normalizeSectionPayload,
  requestStore: requestCheckpointStore,
  loadCheckpoint: loadCheckpointSnapshot,
  loadNodeCheckpoint: loadNodeCheckpointState,
  saveCheckpoint: saveCheckpointSnapshot,
  clearCheckpoint: clearCheckpointSnapshot,
  deleteSnapshotFile: deleteWorkflowSnapshotFile,
  clearViewerCache: clearViewerCacheEndpoint,
  clearLoaderUploadScope: clearLoaderUploadScopeEndpoint,
  notifyUploadCleanupFailure,
  clearAllViewerCache: clearAllViewerCacheEndpoint,
  getViewerCacheStats,
  syncViewerCacheRefs,
  fetchFullSnapshot: fetchFullSnapshotDocument,
  ensureAdoption: ensureSnapshotAdoption,
  waitIdentity: waitForSnapshotIdentity,
  ensureDestructiveSettled: ensureDestructiveIdentitySettled,
  validateDestructiveGate,

  readSection: readSnapshotSectionState,
  writeSection: writeSnapshotSectionState,
  readLoaderSection: readLoaderSectionState,
  writeLoaderSection: writeLoaderSectionState,
  readQueuerSection: readQueuerSectionState,
  writeQueuerSection: writeQueuerSectionState,
  readTimerSection: readTimerSectionState,
  writeTimerSection: writeTimerSectionState,
  readViewerSection: readViewerSectionState,
  writeViewerSection: writeViewerSectionState,
  readSaverSection: readSaverSectionState,
  writeSaverSection: writeSaverSectionState,

  attachParamWatchers: attachMemberParamWatchers,
  notifyParamEdit: notifyMemberParamEdit,
  applyCheckpointParams: applyCheckpointMemberParams,
  forgetParams: forgetMemberParams,
  syncParams: syncMemberParams,
  clearSection: clearSnapshotSectionState,
  clearNodeKeys: clearNodeSnapshotKeys,
  cleanupRemovedNode: cleanupRemovedNodeSnapshot,
  extractSection: extractNodeSectionFromCheckpoint,
});
