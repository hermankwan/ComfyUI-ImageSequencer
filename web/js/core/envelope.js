// © 2026 Herman Kwan | Released under the MIT License
// web/js/core/envelope.js
// Pure event envelope and prompt-claim logic shared by all ImageSequencer nodes.
// @layer core
// @version v1.0.5.20261222.1 | @date 2026-12-22 | Queuer run session registry survives workflow switch; five mixed slots

import { generateUid, peekGraphSession, readNodeUid, readWorkflowUid } from "./identity.js";

// --- Event Names ---

export const HUB_EVENTS = Object.freeze({
  CHECKPOINT_SAVE: "iseq:checkpoint-save",
  CHECKPOINT_RESUME: "iseq:checkpoint-resume",
  CHECKPOINT_CLEAR: "iseq:checkpoint-clear",
  QUEUE_START: "iseq:queue-start",
  QUEUE_TICK: "iseq:queue-tick",
  QUEUE_END: "iseq:queue-end",
  QUEUE_INTERRUPT: "iseq:queue-interrupt",
  HOLD_CHANGE: "iseq:hold-change",
  HOLD_RERUN: "iseq:hold-rerun",
  SEQUENCE_CHANGED: "iseq:sequence-changed",
  RESTORE_SNAPSHOT_STATE: "iseq:restore-snapshot-state",
  PROMPT_CLAIMED: "iseq:prompt-claimed",
  WORKFLOW_FORKED: "iseq:workflow-forked",
});

const KNOWN_EVENT_NAMES = new Set(Object.values(HUB_EVENTS));
let envelopeSeq = 0;
const warnedKeys = new Set();

function warnOnce(key, message) {
  if (warnedKeys.has(key)) return;
  warnedKeys.add(key);
  if (warnedKeys.size > 64) warnedKeys.clear();
  console.warn(message);
}

// --- Envelope Creation and Validation ---

function deepCopy(value) {
  if (value == null || typeof value !== "object") return value;
  try {
    return structuredClone(value);
  } catch (_) {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (_) {
      return Array.isArray(value) ? [...value] : { ...value };
    }
  }
}

export function createEnvelope(type, payload = {}, options = {}) {
  const graph = options.graph || options.sourceNode?.graph || null;
  const session = graph ? peekGraphSession(graph) : null;
  envelopeSeq += 1;
  const envelope = {
    version: 2,
    eventId: generateUid(),
    type: String(type || ""),
    workflowUid: String(options.workflowUid || readWorkflowUid(graph) || ""),
    sessionId: String(options.sessionId || session?.sessionId || ""),
    sourceNodeUid: String(
      options.sourceNodeUid ||
        (options.sourceNode ? readNodeUid(options.sourceNode) : "") ||
        "",
    ),
    targetNodeUids: [...new Set((options.targetNodeUids || []).map(String).filter(Boolean))],
    runId: options.runId ? String(options.runId) : "",
    promptId: options.promptId ? String(options.promptId) : "",
    seq: envelopeSeq,
    payload: deepCopy(payload && typeof payload === "object" ? payload : {}),
  };
  Object.freeze(envelope.targetNodeUids);
  return Object.freeze(envelope);
}

export function isKnownHubEvent(type) {
  return KNOWN_EVENT_NAMES.has(String(type || ""));
}

// Returns the payload when the envelope is addressed to this node, else null.
export function unwrapEnvelope(eventOrDetail, node, { warn = true } = {}) {
  const detail = eventOrDetail?.detail ?? eventOrDetail;
  const reject = (reason) => {
    if (warn) {
      warnOnce(
        `${detail?.type || "?"}:${reason}`,
        `[ImageSequencer] dropped hub event (${reason}): ${detail?.type || "unknown"}`,
      );
    }
    return null;
  };
  if (!detail || typeof detail !== "object" || detail.version !== 2) {
    return reject("missing-envelope");
  }
  if (!isKnownHubEvent(detail.type)) return reject("unknown-type");
  if (!node?.graph) return reject("no-graph");
  const workflowUid = readWorkflowUid(node.graph);
  if (!workflowUid || detail.workflowUid !== workflowUid) return reject("workflow-mismatch");
  const session = peekGraphSession(node.graph);
  if (!session || !detail.sessionId || detail.sessionId !== session.sessionId) {
    return reject("session-mismatch");
  }
  const nodeUid = readNodeUid(node);
  if (!nodeUid || !Array.isArray(detail.targetNodeUids) || !detail.targetNodeUids.includes(nodeUid)) {
    return reject("not-a-target");
  }
  if (!detail.payload || typeof detail.payload !== "object") return reject("missing-payload");
  return detail.payload;
}

export function envelopeMeta(eventOrDetail) {
  const detail = eventOrDetail?.detail ?? eventOrDetail;
  if (!detail || detail.version !== 2) return null;
  return {
    eventId: detail.eventId || "",
    type: detail.type || "",
    workflowUid: detail.workflowUid || "",
    sourceNodeUid: detail.sourceNodeUid || "",
    runId: detail.runId || "",
    promptId: detail.promptId || "",
    seq: detail.seq || 0,
  };
}

// --- Prompt Identity ---

export function extractPromptId(result) {
  if (typeof result === "string" && result.trim()) return result.trim();
  if (!result || typeof result !== "object") return "";
  for (const candidate of [
    result.prompt_id,
    result.promptId,
    result.id,
    result.data?.prompt_id,
    result.data?.promptId,
    result.response?.prompt_id,
  ]) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    if (typeof candidate === "number" && candidate > 0) return String(candidate);
  }
  return "";
}

export function promptIdFromEvent(eventOrDetail) {
  const detail = eventOrDetail?.detail ?? eventOrDetail;
  if (!detail || typeof detail !== "object") return "";
  return extractPromptId(detail) || String(detail.prompt_id || detail.promptId || "").trim();
}

// Prompt bodies map node id to {class_type, inputs}; queue entries wrap that map.
export function promptBodyOf(entry) {
  if (!entry || typeof entry !== "object") return null;
  if (Array.isArray(entry)) {
    const body = entry[2];
    return body && typeof body === "object" ? body : null;
  }
  // History entries wrap the queue tuple as entry.prompt: [number, id, body, extra, outputs].
  if (Array.isArray(entry.prompt)) {
    const body = entry.prompt[2];
    return body && typeof body === "object" ? body : null;
  }
  if (entry.prompt?.output && typeof entry.prompt.output === "object") {
    return entry.prompt.output;
  }
  if (entry.output && typeof entry.output === "object" && !Array.isArray(entry.output)) {
    const values = Object.values(entry.output);
    if (values.some((v) => v && typeof v === "object" && "class_type" in v)) {
      return entry.output;
    }
  }
  if (entry.prompt && typeof entry.prompt === "object" && !Array.isArray(entry.prompt)) {
    return entry.prompt;
  }
  const values = Object.values(entry);
  const looksLikeBody = values.some(
    (v) => v && typeof v === "object" && ("class_type" in v || "inputs" in v),
  );
  return looksLikeBody ? entry : null;
}

export function promptExtraOf(entry) {
  if (Array.isArray(entry)) return entry[3] && typeof entry[3] === "object" ? entry[3] : {};
  if (Array.isArray(entry?.prompt)) {
    return entry.prompt[3] && typeof entry.prompt[3] === "object" ? entry.prompt[3] : {};
  }
  if (entry?.extra_data && typeof entry.extra_data === "object") return entry.extra_data;
  const workflow = entry?.prompt?.workflow || entry?.workflow;
  return workflow ? { extra_pnginfo: { workflow } } : {};
}

export function promptWorkflowUid(entry) {
  const extra = promptExtraOf(entry);
  const workflow = extra?.extra_pnginfo?.workflow || extra?.workflow || null;
  return String(workflow?.extra?.iseq_workflow_uid || "").trim();
}

export function promptContainsNode(entry, nodeId, classType = "") {
  const body = promptBodyOf(entry);
  if (!body || nodeId == null) return false;
  const nodeEntry = body[String(nodeId)];
  if (!nodeEntry || typeof nodeEntry !== "object") return false;
  if (classType && String(nodeEntry.class_type || "") !== classType) return false;
  return true;
}

export function promptNodeInput(entry, nodeId, inputName) {
  const body = promptBodyOf(entry);
  const value = body?.[String(nodeId)]?.inputs?.[inputName];
  return value === undefined ? null : value;
}

// --- Fast Prompt Lookup ---

// Queue and history are read in parallel so a terminal node whose prompt has
// already left the queue is proven from history without serial retry delays.
export async function lookupPromptEntryFast(promptId, fetchJson, { retryMs = 200 } = {}) {
  const id = String(promptId || "").trim();
  if (!id || typeof fetchJson !== "function") return null;
  const readOnce = async () => {
    const [queue, history] = await Promise.all([
      Promise.resolve(fetchJson("/queue")).catch(() => null),
      Promise.resolve(fetchJson(`/history/${encodeURIComponent(id)}`)).catch(() => null),
    ]);
    for (const list of [queue?.queue_running, queue?.queue_pending]) {
      if (!Array.isArray(list)) continue;
      const hit = list.find((entry) => Array.isArray(entry) && String(entry[1]) === id);
      if (hit) return hit;
    }
    return history?.[id] || null;
  };
  const first = await readOnce();
  if (first) return first;
  if (retryMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, retryMs));
    return readOnce();
  }
  return null;
}

// Ownership proof from one queue or history entry; isolation checks stay strict.
export function promptEntryBelongsToNode(entry, node, { classType = "" } = {}) {
  if (!entry || !node?.graph) return false;
  const entryWorkflowUid = promptWorkflowUid(entry);
  if (entryWorkflowUid && entryWorkflowUid !== readWorkflowUid(node.graph)) return false;
  return promptContainsNode(entry, node.id, classType);
}

// --- Prompt Claim Registry ---

export class PromptClaimRegistry {
  constructor() {
    this._byPromptId = new Map();
    this._runs = new Map();
  }

  beginRun(runId, meta = {}) {
    const id = String(runId || generateUid());
    this._runs.set(id, { runId: id, promptIds: new Set(), ...meta });
    return id;
  }

  register(promptId, runId, meta = {}) {
    const id = String(promptId || "").trim();
    if (!id) return false;
    const run = runId ? String(runId) : "";
    if (run && !this._runs.has(run)) this.beginRun(run);
    if (run) this._runs.get(run).promptIds.add(id);
    this._byPromptId.set(id, {
      promptId: id,
      runId: run,
      state: meta.state || "pending",
      workflowUid: meta.workflowUid || "",
      sourceNodeUid: meta.sourceNodeUid || "",
      memberNodeUids: new Set(meta.memberNodeUids || []),
      index: meta.index ?? null,
      registeredAt: Date.now(),
    });
    return true;
  }

  claimOf(promptId) {
    return this._byPromptId.get(String(promptId || "")) || null;
  }

  owns(promptId, runId = "") {
    const claim = this.claimOf(promptId);
    if (!claim) return false;
    return !runId || claim.runId === String(runId);
  }

  markState(promptId, state) {
    const claim = this.claimOf(promptId);
    if (claim) claim.state = state;
    return Boolean(claim);
  }

  finish(promptId) {
    const claim = this.claimOf(promptId);
    if (claim) claim.state = "finished";
    return claim;
  }

  pendingPromptIds(runId = "") {
    const ids = [];
    for (const claim of this._byPromptId.values()) {
      if (runId && claim.runId !== String(runId)) continue;
      if (claim.state === "pending") ids.push(claim.promptId);
    }
    return ids;
  }

  runPromptIds(runId) {
    return [...(this._runs.get(String(runId))?.promptIds || [])];
  }

  clearRun(runId) {
    const run = this._runs.get(String(runId));
    if (run) {
      for (const id of run.promptIds) this._byPromptId.delete(id);
      this._runs.delete(String(runId));
    }
  }

  prune(maxAgeMs = 30 * 60 * 1000) {
    const cutoff = Date.now() - maxAgeMs;
    for (const [id, claim] of this._byPromptId) {
      if (claim.state === "finished" && claim.registeredAt < cutoff) {
        this._byPromptId.delete(id);
      }
    }
  }
}

// --- Queuer Run Sessions (workflow-switch survival) ---
// A workflow switch destroys and recreates every node, so the live Queue All
// run cannot live only in a node closure. This module-level registry keeps
// the run keyed by workflow plus Queuer identity; the recreated Queuer
// adopts it and continues dispatching. Terminal events that arrive while
// the workflow is switched away are buffered here by the hub listener.

export function queuerRunSessionKey(workflowUid, queuerUid) {
  const wf = String(workflowUid || "").trim();
  const q = String(queuerUid || "").trim();
  return wf && q ? `${wf}:${q}` : "";
}

export class QueuerRunSessionRegistry {
  constructor() {
    this._byKey = new Map();
    this._byPromptId = new Map();
  }

  begin(session = {}) {
    const key = queuerRunSessionKey(session.workflowUid, session.queuerUid);
    if (!key) return null;
    const now = Number(session.updatedAt) || Date.now();
    const record = {
      key,
      workflowUid: String(session.workflowUid),
      queuerUid: String(session.queuerUid),
      runId: String(session.runId || ""),
      mode: String(session.mode || "AUTO_RUNNING"),
      total: Math.max(0, Math.floor(Number(session.total) || 0)),
      slotCounts: Array.isArray(session.slotCounts)
        ? [0, 1, 2, 3, 4].map((i) => Math.max(0, Math.floor(Number(session.slotCounts[i]) || 0)))
        : [0, 0, 0, 0, 0],
      index: Math.max(0, Math.floor(Number(session.index) || 0)),
      completed: Math.max(0, Math.floor(Number(session.completed) || 0)),
      activePromptId: "",
      activeIndex: 0,
      promptState: "",
      promptStartedAt: 0,
      terminalType: "",
      terminalAt: 0,
      pendingDispatch: session.pendingDispatch === true,
      checkpoint: session.checkpoint || null,
      snapshotMarkerStep: Math.max(0, Math.floor(Number(session.snapshotMarkerStep) || 0)),
      updatedAt: now,
    };
    this._byKey.set(key, record);
    return record;
  }

  update(key, patch = {}) {
    const record = this._byKey.get(String(key || ""));
    if (!record) return null;
    for (const field of ["runId", "mode"]) {
      if (patch[field] != null) record[field] = String(patch[field]);
    }
    for (const field of ["total", "index", "completed", "snapshotMarkerStep"]) {
      if (patch[field] != null && Number.isFinite(Number(patch[field]))) {
        record[field] = Math.max(0, Math.floor(Number(patch[field])));
      }
    }
    if (Array.isArray(patch.slotCounts)) {
      record.slotCounts = [0, 1, 2, 3, 4].map((i) =>
        Math.max(0, Math.floor(Number(patch.slotCounts[i]) || 0)),
      );
    }
    if (patch.pendingDispatch != null) record.pendingDispatch = patch.pendingDispatch === true;
    if ("checkpoint" in patch) record.checkpoint = patch.checkpoint || null;
    record.updatedAt = Number(patch.updatedAt) || Date.now();
    return record;
  }

  get(workflowUid, queuerUid) {
    return this._byKey.get(queuerRunSessionKey(workflowUid, queuerUid)) || null;
  }

  getByKey(key) {
    return this._byKey.get(String(key || "")) || null;
  }

  getByPrompt(promptId) {
    const key = this._byPromptId.get(String(promptId || ""));
    return key ? this._byKey.get(key) || null : null;
  }

  noteSubmitted(key, promptId, { index = 0, at = Date.now() } = {}) {
    const record = this._byKey.get(String(key || ""));
    const id = String(promptId || "").trim();
    if (!record || !id) return null;
    record.activePromptId = id;
    record.activeIndex = Math.max(0, Math.floor(Number(index) || record.index || 0));
    record.promptState = "submitted";
    record.promptStartedAt = 0;
    record.terminalType = "";
    record.terminalAt = 0;
    record.pendingDispatch = false;
    record.updatedAt = at;
    this._byPromptId.set(id, record.key);
    return record;
  }

  noteStarted(promptId, at = Date.now()) {
    const record = this.getByPrompt(promptId);
    if (!record || record.activePromptId !== String(promptId)) return null;
    if (record.promptState !== "finished") {
      record.promptState = "running";
      if (!record.promptStartedAt) record.promptStartedAt = at;
      record.updatedAt = at;
    }
    return record;
  }

  // First terminal wins; a duplicate terminal never re-commits a step.
  noteTerminal(promptId, type, at = Date.now()) {
    const record = this.getByPrompt(promptId);
    if (!record || record.activePromptId !== String(promptId)) return null;
    if (record.terminalType) return record;
    record.terminalType = String(type || "");
    record.terminalAt = at;
    record.promptState = "finished";
    record.updatedAt = at;
    return record;
  }

  // The step committed; the next prompt is not dispatched yet.
  noteStepCommitted(key, { index = 0, completed = 0, at = Date.now() } = {}) {
    const record = this._byKey.get(String(key || ""));
    if (!record) return null;
    if (record.activePromptId) this._byPromptId.delete(record.activePromptId);
    record.activePromptId = "";
    record.activeIndex = 0;
    record.promptState = "";
    record.promptStartedAt = 0;
    record.terminalType = "";
    record.terminalAt = 0;
    record.index = Math.max(0, Math.floor(Number(index) || record.index || 0));
    record.completed = Math.max(0, Math.floor(Number(completed) || 0));
    record.pendingDispatch = record.completed < record.total;
    record.updatedAt = at;
    return record;
  }

  end(key) {
    const record = this._byKey.get(String(key || ""));
    if (!record) return false;
    if (record.activePromptId) this._byPromptId.delete(record.activePromptId);
    this._byKey.delete(record.key);
    return true;
  }

  get size() {
    return this._byKey.size;
  }
}

// What a recreated Queuer must do with an adopted session right now.
export function planRunSessionAdoption(session) {
  if (!session || typeof session !== "object") return { action: "none" };
  const mode = String(session.mode || "");
  if (mode !== "AUTO_RUNNING" && mode !== "STOPPING") return { action: "none" };
  if (session.activePromptId && session.terminalType) {
    return session.terminalType === "execution_success"
      ? { action: "commit", promptId: session.activePromptId }
      : { action: "interrupt", promptId: session.activePromptId, type: session.terminalType };
  }
  if (session.activePromptId) return { action: "wait", promptId: session.activePromptId };
  if (session.pendingDispatch && session.completed < session.total) {
    return { action: "dispatch" };
  }
  if (session.completed >= session.total && session.total > 0) return { action: "finish" };
  return { action: "dispatch" };
}

// One live registry for the page; node recreation never clears it.
export const queuerRunSessions = new QueuerRunSessionRegistry();
