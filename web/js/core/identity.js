// © 2026 Herman Kwan | Released under the MIT License
// web/js/core/identity.js
// Pure identity layer: workflow/node UIDs, runtime sessions, fork detection, async context checks.
// @layer core
// @version v1.1.0.20261227.4 | @date 2026-12-27 | Subgraph graphs share root identity, never fork

// --- Constants ---

export const WORKFLOW_UID_KEY = "iseq_workflow_uid";
export const BOUND_PATH_KEY = "iseq_bound_workflow_path";
export const NODE_UID_KEY = "iseq_node_uid";
export const NODE_OWNER_WORKFLOW_KEY = "iseq_owner_workflow_uid";
// Bound path is mirrored into node properties: properties always serialize,
// while graph.extra can be stripped or learned only after the save finished.
export const NODE_BOUND_PATH_KEY = "iseq_bound_workflow_path";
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
    .replace(/^\/+/, "")
    .replace(/\/+$/g, "");
  const lower = text.toLowerCase();
  const marker = "/user/default/workflows/";
  const idx = lower.indexOf(marker);
  if (idx >= 0) text = `workflows/${text.slice(idx + marker.length)}`;
  else if (lower.startsWith("user/default/workflows/")) text = text.slice("user/default/".length);
  else if (lower.startsWith("default/workflows/")) text = text.slice("default/".length);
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

// A subgraph is its own LGraph inside the root workflow graph. It must
// never register as a second workflow: its ImageSeq nodes (e.g. a Saver
// inside an upscaler subgraph) belong to the root workflow identity.
// Host builds expose this as isSubgraph / isRootGraph / rootGraph.
export function isSubgraphGraph(graph) {
  if (!graph || typeof graph !== "object") return false;
  if (graph.isSubgraph === true || graph.isRootGraph === false) return true;
  const root = graph.rootGraph || graph.parentGraph || null;
  return Boolean(root && root !== graph);
}

export function rootGraphFor(graph) {
  let current = graph || null;
  const seen = new Set();
  while (current && isSubgraphGraph(current) && !seen.has(current)) {
    seen.add(current);
    const root = current.rootGraph || current.parentGraph || null;
    if (!root || root === current) break;
    current = root;
  }
  return current;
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

export function readNodeBoundPath(node) {
  const props = node?.properties && typeof node.properties === "object" ? node.properties : {};
  return normalizeBoundPath(props[NODE_BOUND_PATH_KEY] || "");
}

// Returns true when the persisted stamp actually changed.
export function stampNodeBoundPath(node, boundPath) {
  if (!node || typeof node !== "object") return false;
  node.properties =
    node.properties && typeof node.properties === "object" ? node.properties : {};
  const next = normalizeBoundPath(boundPath);
  if (readNodeBoundPath(node) === next && (next || !(NODE_BOUND_PATH_KEY in node.properties))) {
    return false;
  }
  if (next) node.properties[NODE_BOUND_PATH_KEY] = next;
  else delete node.properties[NODE_BOUND_PATH_KEY];
  return true;
}

function imageSeqNodes(graph) {
  return Array.isArray(graph?._nodes) ? graph._nodes.filter((n) => isImageSeqNode(n)) : [];
}

// The one owner UID every stamped node agrees on, or "" when they disagree.
export function unanimousNodeOwnerUid(graph) {
  const owners = new Set(imageSeqNodes(graph).map(readNodeOwnerWorkflowUid).filter(Boolean));
  return owners.size === 1 ? [...owners][0] : "";
}

// Bound path stamped on nodes owned by this workflow; foreign stamps are
// paste evidence for the source workflow, never this workflow's bound path.
export function readGraphNodeBoundPath(graph, workflowUid = readWorkflowUid(graph)) {
  if (!workflowUid) return "";
  const paths = new Set(
    imageSeqNodes(graph)
      .filter((n) => readNodeOwnerWorkflowUid(n) === workflowUid)
      .map(readNodeBoundPath)
      .filter(Boolean),
  );
  return paths.size === 1 ? [...paths][0] : "";
}

// Persisted bound claim: graph.extra first, node-property mirror as fallback.
// Session memory is deliberately excluded; it can belong to another workflow
// that previously occupied this graph object.
export function readGraphBoundPath(graph) {
  return (
    normalizeBoundPath(graph?.extra?.[BOUND_PATH_KEY] || "") ||
    readGraphNodeBoundPath(graph)
  );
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
  const result = { workflowUid: "", assigned: [], renewed: [], persistChanged: false };
  if (!graph || typeof graph !== "object" || !Array.isArray(graph._nodes)) return result;
  const nodes = graph._nodes.filter((n) => isImageSeqNode(n));
  if (nodes.length === 0) return result;
  if (isSubgraphGraph(graph)) {
    // Strip any identity a subgraph definition carried (older saves put a
    // workflow UID in the subgraph extra); the root graph owns identity.
    if (graph.extra && typeof graph.extra === "object") {
      for (const key of [WORKFLOW_UID_KEY, BOUND_PATH_KEY]) {
        if (key in graph.extra) { delete graph.extra[key]; result.persistChanged = true; }
      }
    }
    const root = rootGraphFor(graph);
    const rootUid = root && root !== graph ? readWorkflowUid(root) : "";
    const ownerUid = rootUid || unanimousNodeOwnerUid(graph);
    result.workflowUid = ownerUid;
    result.subgraph = true;
    const boundStamp = root && root !== graph ? readGraphBoundPath(root) : "";
    const seenSub = new Set();
    for (const node of nodes) {
      const role = nodeRole(node);
      const before = readNodeUid(node, role);
      if (!before || seenSub.has(before)) {
        const uid = ensureNodeUid(node, role, { forceNew: Boolean(before), ...options });
        seenSub.add(uid);
        (before ? result.renewed : result.assigned).push({ node, role, oldUid: before, newUid: uid });
      } else {
        seenSub.add(before);
      }
      if (ownerUid && readNodeOwnerWorkflowUid(node) !== ownerUid) {
        stampNodeOwnerWorkflow(node, ownerUid);
        result.persistChanged = true;
      }
      if (boundStamp && stampNodeBoundPath(node, boundStamp)) result.persistChanged = true;
    }
    return result;
  }
  // Extra stripped but node stamps survived: restore the saved identity from
  // properties instead of minting a new one on every open. A bound stamp is
  // required proof, so pre-mirror pasted nodes still get a fresh identity.
  if (!readWorkflowUid(graph)) {
    const owner = unanimousNodeOwnerUid(graph);
    if (owner && readGraphNodeBoundPath(graph, owner)) {
      graph.extra = graph.extra && typeof graph.extra === "object" ? graph.extra : {};
      graph.extra[WORKFLOW_UID_KEY] = owner;
      result.persistChanged = true;
    }
  }
  result.workflowUid = ensureWorkflowUid(graph, options);
  // Restore a stripped extra bound path from the node-property mirror.
  const extraBound = normalizeBoundPath(graph.extra?.[BOUND_PATH_KEY] || "");
  const nodeBound = readGraphNodeBoundPath(graph, result.workflowUid);
  if (!extraBound && nodeBound) {
    graph.extra[BOUND_PATH_KEY] = nodeBound;
    result.persistChanged = true;
  }
  const boundStamp = extraBound || nodeBound;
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
    if (stampNodeBoundPath(node, boundStamp)) result.persistChanged = true;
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
  savedWorkflowUid = "",
  savedBoundPath = "",
} = {}) {
  const path = normalizeBoundPath(boundPath);
  if (!path) return { action: "none", reason: "no_bound_path", candidate: null };
  if (exactExists) return { action: "none", reason: "exact_identity", candidate: null };
  const pool = (Array.isArray(candidates) ? candidates : []).filter(
    (c) => c && normalizeBoundPath(c.bound_path || c.boundPath || "") === path &&
      sanitizeUidSegment(c.workflow_uid || "", "") && sanitizeUidSegment(c.queuer_uid || "", ""),
  );
  if (pool.length === 0) return { action: "none", reason: "no_candidate", candidate: null };
  // A file that already carries a complete identity bound to this path keeps
  // it; adoption must not resurrect an older identity after a fork was saved.
  const savedUid = sanitizeUidSegment(savedWorkflowUid || "", "");
  if (savedUid && normalizeBoundPath(savedBoundPath) === path) {
    const mine = new Set((currentMemberUids || []).filter(Boolean));
    const related = pool.some(
      (c) => c.workflow_uid === savedUid || candidateMemberUids(c).some((uid) => mine.has(uid)),
    );
    if (!related) return { action: "none", reason: "complete_saved_identity", candidate: null };
  }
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
    graph = rootGraphFor(graph);
    const session = this._byGraph.get(graph) || null;
    return session ? this._syncSession(graph, session) : null;
  }

  _newSession(graph) {
    return {
      sessionId: generateUid(this._genOptions),
      epoch: 0,
      workflowUid: readWorkflowUid(graph),
      boundPath: readGraphBoundPath(graph),
      boundForUid: readWorkflowUid(graph),
      identityPending: false,
      seenUnsaved: false,
      unsavedProof: false,
      seenSavedPath: "",
      forked: false,
      initialWorkflowUid: readWorkflowUid(graph),
      initialBoundPath: readGraphBoundPath(graph),
    };
  }

  // The host reuses graph objects across workflow switches, blank
  // workflows, and paste targets. An externally changed workflow UID
  // means a different workflow now occupies this graph, so session flags
  // from the previous occupant must not leak into it. Our own
  // fork/adoption updates session.workflowUid first, so it never trips
  // this reset.
  _syncSession(graph, session) {
    const uid = readWorkflowUid(graph);
    if (!uid || !session.workflowUid || uid === session.workflowUid) return session;
    const fresh = this._newSession(graph);
    fresh.epoch = session.epoch + 1;
    this._byGraph.set(graph, fresh);
    for (const rec of this._records) {
      const other = rec.ref ? rec.ref.deref() : rec.graph;
      if (other === graph) rec.session = fresh;
    }
    return fresh;
  }

  sessionFor(graph) {
    if (!graph || typeof graph !== "object") return null;
    graph = rootGraphFor(graph);
    let session = this._byGraph.get(graph);
    if (session) return this._syncSession(graph, session);
    session = this._newSession(graph);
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
      if (!other || other === graph || isSubgraphGraph(other)) continue;
      // A graph the host cleared or switched away from keeps no nodes; a
      // stale registry entry like that is not a simultaneous duplicate.
      if (
        rec.session.workflowUid === workflowUid &&
        readWorkflowUid(other) === workflowUid &&
        imageSeqNodes(other).length > 0
      ) {
        return rec.session;
      }
    }
    return null;
  }

  _fork(graph, session, boundPath, reason, onFork, silent = false) {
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
    session.boundForUid = newUid;
    session.identityPending = false;
    for (const node of imageSeqNodes(graph)) stampNodeBoundPath(node, boundPath);
    // A forked copy must never re-adopt the identity it was split from.
    session.forked = true;
    session.epoch += 1;
    const decision = { action: "fork", reason, oldUid, workflowUid: newUid, boundPath, session, silent, persistChanged: true };
    if (typeof onFork === "function") onFork(decision);
    return decision;
  }

  // Bind this identity to currentPath in extra and node properties alike.
  // persistChanged tells the hub to mark the workflow modified, so a bound
  // path learned after a save is written by the next save instead of being
  // rediscovered (and warned about) on every open.
  _bind(graph, session, workflowUid, currentPath, action, reason) {
    graph.extra = graph.extra && typeof graph.extra === "object" ? graph.extra : {};
    let persistChanged = normalizeBoundPath(graph.extra[BOUND_PATH_KEY] || "") !== currentPath;
    if (currentPath) graph.extra[BOUND_PATH_KEY] = currentPath;
    else delete graph.extra[BOUND_PATH_KEY];
    for (const node of imageSeqNodes(graph)) {
      if (readNodeOwnerWorkflowUid(node) === workflowUid || !readNodeOwnerWorkflowUid(node)) {
        if (stampNodeBoundPath(node, currentPath)) persistChanged = true;
      }
    }
    session.workflowUid = workflowUid;
    session.boundPath = currentPath;
    session.boundForUid = workflowUid;
    session.identityPending = false;
    return { action, reason, workflowUid, boundPath: currentPath, session, persistChanged };
  }

  registerGraph(graph, { boundPath = "", snapshotBoundPath = "", pathExists = null, boundPathIdentityUid = "", onFork = null, unsavedWorkflow = false } = {}) {
    if (isSubgraphGraph(graph)) {
      const root = rootGraphFor(graph);
      if (!root || root === graph) {
        return { action: "ok", reason: "subgraph_ignored", workflowUid: "", session: null, persistChanged: false };
      }
      graph = root;
    }
    if (!graph || typeof graph !== "object") {
      return { action: "rejected", reason: "no_graph", workflowUid: "", session: null };
    }
    const session = this.sessionFor(graph);
    const workflowUid = ensureWorkflowUid(graph, this._genOptions);
    if (!session.workflowUid) {
      session.workflowUid = workflowUid;
      session.initialWorkflowUid = session.initialWorkflowUid || workflowUid;
    }
    const currentPath = normalizeBoundPath(boundPath);
    // First-save versus Save As needs proof this session began unsaved; a
    // saved file whose host path is merely not known yet must not count,
    // or a true copy would fork silently instead of warning.
    const beganUnsaved = session.unsavedProof && !session.seenSavedPath;
    if (currentPath) session.seenSavedPath = currentPath;
    else {
      session.seenUnsaved = true;
      if (unsavedWorkflow) session.unsavedProof = true;
    }
    const snapshotBound = normalizeBoundPath(snapshotBoundPath);
    // Persisted claim first; the snapshot bound is evidence, and session
    // memory only counts when it was established for this same identity.
    const bound =
      readGraphBoundPath(graph) ||
      (session.boundForUid === workflowUid ? session.boundPath : "") ||
      snapshotBound;
    // Nodes pasted into a blank unsaved workflow can carry the source graph
    // identity in extra; that is a fresh workflow, not a copied file, so it
    // forks silently before its first save and never inherits a checkpoint.
    if ((beganUnsaved || unsavedWorkflow) && bound && bound !== currentPath) {
      return this._fork(graph, session, currentPath, "pasted_into_unsaved", onFork, true);
    }
    if (this._otherLiveSession(graph, workflowUid)) {
      return this._fork(graph, session, currentPath, "double_open", onFork);
    }
    if (currentPath && bound && currentPath !== bound) {
      // Already-forked migration: the snapshot already belongs to this
      // path, or the file at the stale bound path carries a different
      // identity, so this workflow is already distinct. Rebind silently
      // and persist it; only a bound file sharing this identity (a true
      // copy) forks with a warning.
      if (snapshotBound && snapshotBound === currentPath) {
        return this._bind(graph, session, workflowUid, currentPath, "rebind", "snapshot_bound_here");
      }
      const boundUid = sanitizeUidSegment(boundPathIdentityUid || "", "");
      if (boundUid && boundUid !== workflowUid) {
        return this._bind(graph, session, workflowUid, currentPath, "rebind", "bound_identity_differs");
      }
      const exists = typeof pathExists === "function" ? pathExists(bound) : pathExists;
      if (exists === true) return this._fork(graph, session, currentPath, "bound_path_exists", onFork);
      if (exists === null || exists === undefined) {
        session.identityPending = true;
        return { action: "pending", reason: "bound_path_unchecked", workflowUid, boundPath: bound, session };
      }
      return this._bind(graph, session, workflowUid, currentPath, "rename", "bound_path_gone");
    }
    if (currentPath) {
      return this._bind(graph, session, workflowUid, currentPath, "ok", "bound");
    }
    session.identityPending = false;
    return { action: "ok", reason: "bound", workflowUid, boundPath: bound, session, persistChanged: false };
  }

  hasOtherLiveWorkflow(graph, workflowUid) {
    return Boolean(workflowUid && this._otherLiveSession(rootGraphFor(graph), workflowUid));
  }

  // Drop records for graphs the host no longer lists as open workflows.
  // A discarded graph object can stay reachable (and keep its nodes) long
  // after its tab closed; it must not fork the workflow opened later.
  retainGraphs(openGraphs) {
    if (!Array.isArray(openGraphs) || openGraphs.length === 0) return;
    const open = new Set(openGraphs.filter(Boolean));
    for (const rec of [...this._records]) {
      const other = rec.ref ? rec.ref.deref() : rec.graph;
      if (other && !open.has(other)) {
        this._records.delete(rec);
        this._byGraph.delete(other);
      }
    }
  }

  unregisterGraph(graph) {
    if (!graph || typeof graph !== "object" || isSubgraphGraph(graph)) return false;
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

