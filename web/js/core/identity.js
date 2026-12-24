// © 2026 Herman Kwan | Released under the MIT License
// web/js/core/identity.js
// Pure identity layer: workflow/node UIDs, runtime sessions, fork detection, async context checks.
// @layer core
// @version v1.0.5.20261222.1 | @date 2026-12-22 | Unsaved Workflow placeholder path is never saved

// --- Constants ---

export const WORKFLOW_UID_KEY = "iseq_workflow_uid";
export const BOUND_PATH_KEY = "iseq_bound_workflow_path";
export const NODE_UID_KEY = "iseq_node_uid";
export const NODE_OWNER_WORKFLOW_KEY = "iseq_owner_workflow_uid";
export const LEGACY_QUEUER_UID_KEY = "iseq_queuer_uid";
export const LEGACY_INSTANCE_UID_KEY = "iseq_instance_uid";

const ROLE_BY_CLASS = Object.freeze({
  ImageSeqLoader: "loader",
  ImageSeqQueuer: "queuer",
  ImageSeqViewer: "viewer",
  ImageSeqTimer: "timer",
  ImageSeqSaver: "saver",
});
const KNOWN_ROLES = Object.freeze(Object.values(ROLE_BY_CLASS));
const RANDOM_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const RANDOM_LENGTH = 12;

// State properties cleared when a duplicated node receives a fresh UID.
export const NODE_STATE_PROPERTY_KEYS = Object.freeze([
  "iseq_loader_sequence",
  "iseq_pending_clear_sequence",
  "iseq_uploaded_files",
  "iseq_saver_snapshot",
  "iseq_queuer_snapshot",
  "iseq_last_snapshot",
  "saverStateKey",
  "viewerStateKey",
  "timerStateKey",
  "stateKey",
  "checkpointId",
  "checkpoint_id",
]);

// Config properties kept on a duplicated node, listed for documentation and tests.
export const NODE_CONFIG_PROPERTY_KEYS = Object.freeze([
  "displayMode",
  "activeColor",
  "compareMode",
  "splitRatio",
  "userLocked",
  "iseq_saver_config",
]);

// --- UID Generation and Parsing ---

function defaultRandom() {
  const cryptoObj = typeof globalThis !== "undefined" ? globalThis.crypto : null;
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    const buf = new Uint32Array(1);
    cryptoObj.getRandomValues(buf);
    return buf[0] / 4294967296;
  }
  return Math.random();
}

export function generateUid({ now = Date.now(), random = defaultRandom } = {}) {
  const stamp = Math.max(0, Math.floor(Number(now) || 0)).toString(36);
  let rand = "";
  for (let i = 0; i < RANDOM_LENGTH; i += 1) {
    const idx = Math.min(
      RANDOM_ALPHABET.length - 1,
      Math.max(0, Math.floor(Number(random()) * RANDOM_ALPHABET.length) || 0),
    );
    rand += RANDOM_ALPHABET[idx];
  }
  return `${stamp}${rand}`;
}

export function sanitizeUidSegment(raw, fallback = "") {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^(wf|q|node)_/i, "")
    .replace(/[^a-zA-Z0-9]+/g, "");
  return cleaned || fallback;
}

export function canonicalNodeUid(raw, role = "") {
  let text = String(raw || "").trim();
  if (!text) return "";
  const roles = role ? [String(role).toLowerCase(), ...KNOWN_ROLES] : KNOWN_ROLES;
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of roles) {
      const re = new RegExp(`^${r}[:_]`, "i");
      if (re.test(text)) {
        text = text.replace(re, "");
        changed = true;
      }
    }
  }
  return sanitizeUidSegment(text, "");
}

// Host placeholder for a never-saved workflow, e.g. workflows/Unsaved Workflow.json.
export function isUnsavedPlaceholderPath(raw) {
  const base = String(raw || "").trim().replace(/\\/g, "/").replace(/\/+$/g, "")
    .split("/").pop().trim().replace(/^\*+|\*+$/g, "").trim().replace(/\.json$/i, "").trim();
  return /^unsaved workflow(?: \(\d+\))?$/i.test(base);
}

export function normalizeBoundPath(raw) {
  let text = String(raw || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/g, "");
  const marker = "/user/default/workflows/";
  const idx = text.toLowerCase().indexOf(marker);
  if (idx >= 0) text = `workflows/${text.slice(idx + marker.length)}`;
  if (isUnsavedPlaceholderPath(text)) return "";
  return text;
}

// --- Node Role ---

export function nodeRole(node) {
  if (!node) return "";
  const cls = String(node.comfyClass || node.type || "");
  if (ROLE_BY_CLASS[cls]) return ROLE_BY_CLASS[cls];
  for (const [name, role] of Object.entries(ROLE_BY_CLASS)) {
    if (cls.includes(name)) return role;
  }
  return "";
}

export function isImageSeqNode(node) {
  return Boolean(node && !node._iseqDisposed && nodeRole(node));
}

// --- Workflow UID ---

export function readWorkflowUid(graph) {
  if (!graph || typeof graph !== "object") return "";
  return sanitizeUidSegment(graph.extra?.[WORKFLOW_UID_KEY] || "", "");
}

export function ensureWorkflowUid(graph, options = {}) {
  if (!graph || typeof graph !== "object") return "";
  const existing = readWorkflowUid(graph);
  if (existing) return existing;
  graph.extra = graph.extra && typeof graph.extra === "object" ? graph.extra : {};
  const created = generateUid(options);
  graph.extra[WORKFLOW_UID_KEY] = created;
  return created;
}

// --- Node UID ---

export function readNodeUid(node, role = "") {
  if (!node || typeof node !== "object") return "";
  const props = node.properties && typeof node.properties === "object" ? node.properties : {};
  const r = role || nodeRole(node);
  return (
    canonicalNodeUid(props[NODE_UID_KEY], r) ||
    canonicalNodeUid(props[LEGACY_QUEUER_UID_KEY], r) ||
    canonicalNodeUid(props[LEGACY_INSTANCE_UID_KEY], r)
  );
}

export function ensureNodeUid(node, role = "", { forceNew = false, ...genOptions } = {}) {
  if (!node || typeof node !== "object") return "";
  node.properties =
    node.properties && typeof node.properties === "object" ? node.properties : {};
  const r = role || nodeRole(node);
  const uid = forceNew ? generateUid(genOptions) : readNodeUid(node, r) || generateUid(genOptions);
  node.properties[NODE_UID_KEY] = uid;
  // Legacy UID fields are read once for migration, then deleted; never mirrored.
  delete node.properties[LEGACY_QUEUER_UID_KEY];
  delete node.properties[LEGACY_INSTANCE_UID_KEY];
  return uid;
}

export function readNodeOwnerWorkflowUid(node) {
  const props = node?.properties && typeof node.properties === "object" ? node.properties : {};
  return sanitizeUidSegment(props[NODE_OWNER_WORKFLOW_KEY] || "", "");
}

export function stampNodeOwnerWorkflow(node, workflowUid) {
  if (!node || typeof node !== "object" || !workflowUid) return;
  node.properties =
    node.properties && typeof node.properties === "object" ? node.properties : {};
  node.properties[NODE_OWNER_WORKFLOW_KEY] = workflowUid;
}

export function clearNodeStateProperties(node) {
  if (!node?.properties || typeof node.properties !== "object") return [];
  const removed = [];
  for (const key of NODE_STATE_PROPERTY_KEYS) {
    if (key in node.properties) {
      delete node.properties[key];
      removed.push(key);
    }
  }
  return removed;
}

// --- Graph Reconciliation ---

export function reconcileGraphIdentity(graph, options = {}) {
  const result = { workflowUid: "", assigned: [], renewed: [] };
  if (!graph || typeof graph !== "object" || !Array.isArray(graph._nodes)) return result;
  const nodes = graph._nodes.filter((n) => isImageSeqNode(n));
  if (nodes.length === 0) return result;
  result.workflowUid = ensureWorkflowUid(graph, options);
  const seen = new Map();
  for (const node of nodes) {
    const role = nodeRole(node);
    const before = readNodeUid(node, role);
    const owner = readNodeOwnerWorkflowUid(node);
    if (before && owner && owner !== result.workflowUid) {
      clearNodeStateProperties(node);
      const uid = ensureNodeUid(node, role, { forceNew: true, ...options });
      stampNodeOwnerWorkflow(node, result.workflowUid);
      seen.set(uid, node);
      result.renewed.push({ node, role, oldUid: before, newUid: uid, foreignOwner: owner });
    } else if (before && seen.has(before)) {
      clearNodeStateProperties(node);
      const uid = ensureNodeUid(node, role, { forceNew: true, ...options });
      stampNodeOwnerWorkflow(node, result.workflowUid);
      seen.set(uid, node);
      result.renewed.push({ node, role, oldUid: before, newUid: uid });
    } else {
      const uid = ensureNodeUid(node, role, options);
      stampNodeOwnerWorkflow(node, result.workflowUid);
      seen.set(uid, node);
      if (!before) result.assigned.push({ node, role, newUid: uid });
    }
  }
  return result;
}

// --- Bound-Path Snapshot Adoption ---

// Member UIDs recorded in one snapshot candidate, flattened across roles.
export function candidateMemberUids(candidate) {
  const members = candidate?.members && typeof candidate.members === "object" ? candidate.members : {};
  const uids = [];
  for (const entry of Array.isArray(members.loaders) ? members.loaders : []) {
    uids.push(canonicalNodeUid(typeof entry === "object" ? entry?.node_uid : entry, "loader"));
  }
  for (const role of ["viewers", "savers", "timers"]) {
    for (const entry of Array.isArray(members[role]) ? members[role] : []) {
      uids.push(canonicalNodeUid(typeof entry === "object" ? entry?.node_uid : entry, role.slice(0, -1)));
    }
  }
  return [...new Set(uids.filter(Boolean))];
}

// Decide whether an opened workflow file may adopt an existing snapshot identity.
// Same bound_path means same file; a copy at another path never matches a candidate.
export function decideSnapshotAdoption({
  boundPath = "",
  currentWorkflowUid = "",
  currentQueuerUid = "",
  currentMemberUids = [],
  candidates = [],
  exactExists = false,
} = {}) {
  const path = normalizeBoundPath(boundPath);
  if (!path) return { action: "none", reason: "no_bound_path", candidate: null };
  if (exactExists) return { action: "none", reason: "exact_identity", candidate: null };
  const pool = (Array.isArray(candidates) ? candidates : []).filter(
    (c) => c && normalizeBoundPath(c.bound_path || c.boundPath || "") === path &&
      sanitizeUidSegment(c.workflow_uid || "", "") && sanitizeUidSegment(c.queuer_uid || "", ""),
  );
  if (pool.length === 0) return { action: "none", reason: "no_candidate", candidate: null };
  const exact = pool.find(
    (c) => c.workflow_uid === currentWorkflowUid && c.queuer_uid === currentQueuerUid,
  );
  if (exact) return { action: "none", reason: "exact_identity", candidate: exact };
  // Identity already present in the file narrows the pool before any other signal.
  let narrowed = pool;
  const byWorkflow = pool.filter((c) => currentWorkflowUid && c.workflow_uid === currentWorkflowUid);
  if (byWorkflow.length > 0) narrowed = byWorkflow;
  else {
    const mine = new Set((currentMemberUids || []).filter(Boolean));
    const byMember = pool.filter((c) => candidateMemberUids(c).some((uid) => mine.has(uid)));
    if (byMember.length > 0) narrowed = byMember;
  }
  if (narrowed.length === 1) return { action: "adopt", reason: "unique_candidate", candidate: narrowed[0] };
  // Orphans left by identity drift are empty; real progress outranks an empty reopen.
  const withProgress = narrowed.filter((c) => c.has_progress === true);
  if (withProgress.length === 1) {
    return { action: "adopt", reason: "unique_progress_candidate", candidate: withProgress[0] };
  }
  if (withProgress.length === 0) {
    const withContent = narrowed.filter((c) => c.has_content === true);
    if (withContent.length === 1) {
      return { action: "adopt", reason: "unique_content_candidate", candidate: withContent[0] };
    }
    if (withContent.length === 0) {
      // Every candidate is empty, so the newest empty state is the file state.
      const newest = [...narrowed].sort(
        (a, b) => (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0),
      )[0];
      return { action: "adopt", reason: "newest_empty_candidate", candidate: newest };
    }
  }
  return { action: "ambiguous", reason: "multiple_candidates", candidate: null, candidates: narrowed };
}

// Map current member nodes to candidate UIDs; exact UID matches keep their node.
export function planAdoptedNodeUids(currentByRole = {}, candidate = null) {
  const plan = new Map();
  if (!candidate) return plan;
  const members = candidate.members && typeof candidate.members === "object" ? candidate.members : {};
  const candidateByRole = {
    loader: (Array.isArray(members.loaders) ? members.loaders : []).map((entry) => ({
      uid: canonicalNodeUid(typeof entry === "object" ? entry?.node_uid : entry, "loader"),
      slot: Math.max(1, Math.floor(Number(typeof entry === "object" ? entry?.slot : 1) || 1)),
    })).filter((e) => e.uid),
    viewer: (Array.isArray(members.viewers) ? members.viewers : [])
      .map((uid) => ({ uid: canonicalNodeUid(uid, "viewer") })).filter((e) => e.uid),
    saver: (Array.isArray(members.savers) ? members.savers : [])
      .map((uid) => ({ uid: canonicalNodeUid(uid, "saver") })).filter((e) => e.uid),
    timer: (Array.isArray(members.timers) ? members.timers : [])
      .map((uid) => ({ uid: canonicalNodeUid(uid, "timer") })).filter((e) => e.uid),
  };
  for (const role of Object.keys(candidateByRole)) {
    const nodes = Array.isArray(currentByRole[role]) ? currentByRole[role] : [];
    const entries = [...candidateByRole[role]];
    const unmapped = [];
    for (const item of nodes) {
      const node = item?.node || item;
      const slot = Math.max(1, Math.floor(Number(item?.slot) || 0));
      const currentUid = readNodeUid(node, role);
      let idx = entries.findIndex((e) => e.uid === currentUid);
      if (idx < 0 && role === "loader" && slot > 0) idx = entries.findIndex((e) => e.slot === slot);
      if (idx >= 0) {
        plan.set(node, entries[idx].uid);
        entries.splice(idx, 1);
      } else {
        unmapped.push(node);
      }
    }
    // Remaining nodes pair with remaining candidate UIDs in recorded order.
    for (const node of unmapped) {
      const entry = entries.shift();
      if (entry) plan.set(node, entry.uid);
    }
  }
  return plan;
}

// Destructive work needs a settled, verified identity; anything else fails closed.
export function decideIdentitySettlement({
  identityPending = false,
  adoptionAction = "",
  boundVerified = true,
  hasGraph = true,
} = {}) {
  if (!hasGraph) return { ok: false, reason: "no_graph" };
  if (identityPending) return { ok: false, reason: "identity_pending" };
  if (!boundVerified) return { ok: false, reason: "bound_unverified" };
  if (adoptionAction === "pending" || adoptionAction === "unavailable") {
    return { ok: false, reason: `adoption_${adoptionAction}` };
  }
  return { ok: true, reason: "settled" };
}

// --- Runtime Sessions and Fork Detection ---

export class IdentityRegistry {
  constructor(options = {}) {
    this._genOptions = options;
    this._byGraph = new WeakMap();
    this._records = new Set();
  }

  _prune() {
    for (const rec of this._records) {
      if (rec.ref && !rec.ref.deref()) this._records.delete(rec);
    }
  }

  peekSession(graph) {
    if (!graph || typeof graph !== "object") return null;
    return this._byGraph.get(graph) || null;
  }

  sessionFor(graph) {
    if (!graph || typeof graph !== "object") return null;
    let session = this._byGraph.get(graph);
    if (session) return session;
    session = {
      sessionId: generateUid(this._genOptions),
      epoch: 0,
      workflowUid: readWorkflowUid(graph),
      boundPath: normalizeBoundPath(graph.extra?.[BOUND_PATH_KEY] || ""),
      identityPending: false,
      seenUnsaved: false,
      seenSavedPath: "",
    };
    this._byGraph.set(graph, session);
    const ref = typeof WeakRef === "function" ? new WeakRef(graph) : null;
    this._records.add({ ref, graph: ref ? null : graph, session });
    return session;
  }

  bumpEpoch(graph) {
    const session = this.sessionFor(graph);
    if (!session) return -1;
    session.epoch += 1;
    return session.epoch;
  }

  captureContext(graph, node = null) {
    const session = this.sessionFor(graph);
    const workflowUid = readWorkflowUid(graph);
    if (!session || !workflowUid) return null;
    return Object.freeze({
      sessionId: session.sessionId,
      workflowUid,
      nodeUid: node ? readNodeUid(node) : "",
      epoch: session.epoch,
    });
  }

  validateContext(graph, context, node = null) {
    if (!graph || !context || typeof context !== "object") return false;
    const session = this.peekSession(graph);
    if (!session || session.sessionId !== context.sessionId) return false;
    if (session.epoch !== context.epoch) return false;
    if (!context.workflowUid || readWorkflowUid(graph) !== context.workflowUid) return false;
    if (context.nodeUid) {
      if (!node || readNodeUid(node) !== context.nodeUid) return false;
    }
    return true;
  }

  _otherLiveSession(graph, workflowUid) {
    this._prune();
    for (const rec of this._records) {
      const other = rec.ref ? rec.ref.deref() : rec.graph;
      if (!other || other === graph) continue;
      if (rec.session.workflowUid === workflowUid && readWorkflowUid(other) === workflowUid) {
        return rec.session;
      }
    }
    return null;
  }

  _fork(graph, session, boundPath, reason, onFork) {
    const oldUid = readWorkflowUid(graph);
    graph.extra = graph.extra && typeof graph.extra === "object" ? graph.extra : {};
    const newUid = generateUid(this._genOptions);
    graph.extra[WORKFLOW_UID_KEY] = newUid;
    if (boundPath) graph.extra[BOUND_PATH_KEY] = boundPath;
    else delete graph.extra[BOUND_PATH_KEY];
    delete graph.extra.iseq_workflow_checksum;
    delete graph.extra.iseq_last_snapshot_path;
    session.workflowUid = newUid;
    session.boundPath = boundPath;
    session.identityPending = false;
    // A forked copy must never re-adopt the identity it was split from.
    session.forked = true;
    session.epoch += 1;
    const decision = { action: "fork", reason, oldUid, workflowUid: newUid, boundPath, session };
    if (typeof onFork === "function") onFork(decision);
    return decision;
  }

  registerGraph(graph, { boundPath = "", snapshotBoundPath = "", pathExists = null, onFork = null } = {}) {
    if (!graph || typeof graph !== "object") {
      return { action: "rejected", reason: "no_graph", workflowUid: "", session: null };
    }
    const workflowUid = ensureWorkflowUid(graph, this._genOptions);
    const session = this.sessionFor(graph);
    session.workflowUid = workflowUid;
    const currentPath = normalizeBoundPath(boundPath);
    // First-save versus Save As is decided by whether this session was ever unsaved.
    if (currentPath) session.seenSavedPath = currentPath;
    else session.seenUnsaved = true;
    if (this._otherLiveSession(graph, workflowUid)) {
      return this._fork(graph, session, currentPath, "double_open", onFork);
    }
    const bound =
      normalizeBoundPath(snapshotBoundPath) ||
      normalizeBoundPath(graph.extra?.[BOUND_PATH_KEY] || "") ||
      session.boundPath;
    if (currentPath && bound && currentPath !== bound) {
      const exists = typeof pathExists === "function" ? pathExists(bound) : pathExists;
      if (exists === true) return this._fork(graph, session, currentPath, "bound_path_exists", onFork);
      if (exists === null || exists === undefined) {
        session.identityPending = true;
        return { action: "pending", reason: "bound_path_unchecked", workflowUid, boundPath: bound, session };
      }
      graph.extra[BOUND_PATH_KEY] = currentPath;
      session.boundPath = currentPath;
      session.identityPending = false;
      return { action: "rename", reason: "bound_path_gone", workflowUid, boundPath: currentPath, session };
    }
    if (currentPath) {
      graph.extra = graph.extra && typeof graph.extra === "object" ? graph.extra : {};
      graph.extra[BOUND_PATH_KEY] = currentPath;
      session.boundPath = currentPath;
    }
    session.identityPending = false;
    return { action: "ok", reason: "bound", workflowUid, boundPath: session.boundPath, session };
  }

  hasOtherLiveWorkflow(graph, workflowUid) {
    return Boolean(workflowUid && this._otherLiveSession(graph, workflowUid));
  }

  unregisterGraph(graph) {
    if (!graph || typeof graph !== "object") return false;
    this._prune();
    for (const rec of this._records) {
      const other = rec.ref ? rec.ref.deref() : rec.graph;
      if (other === graph) this._records.delete(rec);
    }
    return this._byGraph.delete(graph);
  }
}

export const identityRegistry = new IdentityRegistry();

export function sessionFor(graph) {
  return identityRegistry.sessionFor(graph);
}

export function peekGraphSession(graph) {
  return identityRegistry.peekSession(graph);
}

export function bumpGraphEpoch(graph) {
  return identityRegistry.bumpEpoch(graph);
}

export function captureIdentityContext(graph, node = null) {
  return identityRegistry.captureContext(graph, node);
}

export function validateIdentityContext(graph, context, node = null) {
  return identityRegistry.validateContext(graph, context, node);
}

export function registerGraphIdentity(graph, options = {}) {
  return identityRegistry.registerGraph(graph, options);
}

