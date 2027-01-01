// © 2027 Herman Kwan | Released under the MIT License
// web/js/core/membership.js
// Pure topology membership: connected nodes are Queuer members, others are generic.
// @layer core
// @version v1.1.1.20261228.1 | @date 2026-12-28 | Timer membership reads total_counts, legacy name honoured

import { nodeRole, readNodeUid, readWorkflowUid } from "./identity.js";

// --- Queuer Mixed Slot Names ---

// One mixed slot per position: internal name sequence_image_N, display
// label sequence / image_N. Either a sequence list or an image batch
// may feed it; the payload kind is classified from the wired source.
export function queuerSlotInputName(slot) {
  return `sequence_image_${slot}`;
}

export function queuerSlotInputLabel(slot) {
  return `sequence / image_${slot}`;
}

// Display labels live on the input rows; internal names never change.
export function applyQueuerSlotLabels(node) {
  let changed = false;
  for (const input of Array.isArray(node?.inputs) ? node.inputs : []) {
    const match = /^sequence_image_([1-5])$/.exec(String(input?.name || ""));
    if (!match) continue;
    const label = queuerSlotInputLabel(match[1]);
    if (input.label !== label) { input.label = label; changed = true; }
    if (input.localized_name !== label) { input.localized_name = label; changed = true; }
  }
  return changed;
}

// Classify one wired mixed slot from its source. An own Loader is read by
// the connected output name, falling back to output_method while the
// output rows are still restoring. A third-party source is read by its
// declared output type; anything but IMAGE/STRING is unsupported. An
// undeclared or ANY type stays unknown: no warning, count by fallback.
export function classifyQueuerSlotSource({
  ownLoader = false,
  outputName = "",
  outputType = "",
  outputMethod = "",
} = {}) {
  const name = String(outputName || "").toUpperCase();
  const type = String(outputType || "").toUpperCase();
  if (ownLoader) {
    if (name === "SEQUENCE") return { kind: "sequence", unsupportedType: "" };
    if (name === "IMAGE") return { kind: "image", unsupportedType: "" };
    if (name) return { kind: "unsupported", unsupportedType: type || name };
    const method = String(outputMethod || "sequence").toLowerCase();
    return { kind: method === "image" ? "image" : "sequence", unsupportedType: "" };
  }
  if (type === "IMAGE") return { kind: "image", unsupportedType: "" };
  if (type === "STRING") return { kind: "sequence", unsupportedType: "" };
  if (!type || type === "*") return { kind: "unknown", unsupportedType: "" };
  return { kind: "unsupported", unsupportedType: type };
}

// --- Graph Access Helpers ---

export function graphNodes(graph) {
  if (!graph || typeof graph !== "object") return [];
  if (Array.isArray(graph._nodes)) return graph._nodes;
  if (Array.isArray(graph.nodes)) return graph.nodes;
  return [];
}

export function nodeById(graph, id) {
  if (id == null) return null;
  if (typeof graph?.getNodeById === "function") {
    try {
      const found = graph.getNodeById(id);
      if (found) return found;
    } catch (_) {}
  }
  return graphNodes(graph).find((n) => n && String(n.id) === String(id)) || null;
}

export function linkById(graph, linkId) {
  if (!graph || linkId == null) return null;
  const links = graph.links;
  if (!links) return null;
  if (typeof links.get === "function") {
    return links.get(linkId) || links.get(String(linkId)) || null;
  }
  if (Array.isArray(links)) {
    return links.find((l) => l && String(l.id) === String(linkId)) || null;
  }
  return links[linkId] || links[String(linkId)] || null;
}

function linkOriginId(link) {
  return link?.origin_id ?? link?.originId ?? link?.from_id ?? null;
}

function linkOriginSlot(link) {
  const raw = link?.origin_slot ?? link?.originSlot ?? link?.from_slot;
  return Number.isFinite(Number(raw)) ? Math.floor(Number(raw)) : -1;
}

function linkTargetId(link) {
  return link?.target_id ?? link?.targetId ?? link?.to_id ?? null;
}

function slotLinks(slot) {
  if (!slot) return [];
  // Host slots may carry both shapes at once (an empty links array beside
  // the singular input link); union them so a wired slot never reads empty.
  const raw = [
    ...(Array.isArray(slot.links) ? slot.links : slot.links != null ? [slot.links] : []),
    ...(slot.link != null ? [slot.link] : []),
  ];
  return [...new Set(raw.filter((v) => v != null))];
}

function isDisposed(node) {
  return Boolean(node?._iseqDisposed || node?._iseqTimerDisposed || node?._iseqViewerDisposed || node?._iseqSaverDisposed);
}

function isReroute(node) {
  const cls = String(node?.comfyClass || node?.type || "");
  return /reroute/i.test(cls);
}

// A passthrough node forwards its passthrough input unchanged, so a Loader
// wired through one (e.g. Universal Timer) still feeds the Queuer slot.
function passthroughInputName(node, link) {
  const outSlot = (node?.outputs || [])[linkOriginSlot(link)];
  if (String(outSlot?.name || "").toUpperCase() !== "PASSTHROUGH") return "";
  const input = (node.inputs || []).find(
    (s) => String(s?.name || "").toLowerCase() === "passthrough",
  );
  return input?.name || "";
}

// Resolve the node feeding one input slot, following reroutes and
// passthrough chains.
export function upstreamThroughReroutes(graph, node, inputName) {
  const seen = new Set();
  let current = node;
  let slotName = inputName;
  while (current && !seen.has(current)) {
    seen.add(current);
    const slot = (current.inputs || []).find((s) => s && s.name === slotName);
    const linkId = slotLinks(slot)[0];
    if (linkId == null) return null;
    const link = linkById(graph, linkId);
    if (!link) return null;
    const origin = nodeById(graph, linkOriginId(link));
    if (!origin || origin.graph && origin.graph !== graph) return null;
    if (!isReroute(origin)) {
      const passInput = passthroughInputName(origin, link);
      if (!passInput) return { node: origin, link };
      current = origin;
      slotName = passInput;
      continue;
    }
    current = origin;
    slotName = (origin.inputs || [])[0]?.name;
    if (!slotName) return null;
  }
  return null;
}

// --- Membership Computation ---

function emptyMembers(graph, queuerNode) {
  return {
    graph: graph || null,
    queuerNode: queuerNode || null,
    workflowUid: readWorkflowUid(graph),
    queuerNodeUid: queuerNode ? readNodeUid(queuerNode, "queuer") : "",
    loaders: new Map(),
    loaderNodes: [],
    promptLoader: null,
    viewers: new Set(),
    viewerNodes: [],
    savers: new Set(),
    saverNodes: [],
    timers: new Set(),
    timerNodes: [],
    memberNodeUids: new Set(),
    memberNodes: [],
    byUid: new Map(),
  };
}

export function computeMembers(graph, queuerNode) {
  const result = emptyMembers(graph, queuerNode);
  const nodes = graphNodes(graph);
  // Fail closed when identity or topology cannot be proven.
  if (!graph || !queuerNode || !nodes.includes(queuerNode)) return result;
  if (nodeRole(queuerNode) !== "queuer" || isDisposed(queuerNode)) return result;
  if (!result.workflowUid || !result.queuerNodeUid) return result;
  if (queuerNode.graph && queuerNode.graph !== graph) return result;

  const addMember = (node, role) => {
    const uid = readNodeUid(node, role);
    if (!uid || isDisposed(node)) return "";
    if (node.graph && node.graph !== graph) return "";
    if (!result.byUid.has(uid)) {
      result.byUid.set(uid, { node, role, nodeUid: uid });
      result.memberNodeUids.add(uid);
      result.memberNodes.push(node);
    }
    return uid;
  };

  // Loaders feeding a Queuer slot input are members, keyed by slot number.
  for (let slot = 1; slot <= 5; slot += 1) {
    const inputName = queuerSlotInputName(slot);
    const upstream = upstreamThroughReroutes(graph, queuerNode, inputName);
    if (!upstream || nodeRole(upstream.node) !== "loader") continue;
    const uid = addMember(upstream.node, "loader");
    if (!uid) continue;
    if (!result.loaders.has(slot)) {
      result.loaders.set(slot, { node: upstream.node, nodeUid: uid, slot, inputName });
    }
    if (!result.loaderNodes.includes(upstream.node)) result.loaderNodes.push(upstream.node);
  }

  // A Loader feeding the prompt slot is a member too (txt2img).
  // prompts is current; prompt_sequence is the pre-rename serialized name.
  const promptInputName = (queuerNode.inputs || []).some((i) => i?.name === "prompts")
    ? "prompts" : "prompt_sequence";
  const promptUpstream = upstreamThroughReroutes(graph, queuerNode, promptInputName);
  if (promptUpstream && nodeRole(promptUpstream.node) === "loader") {
    const uid = addMember(promptUpstream.node, "loader");
    if (uid) {
      result.promptLoader = { node: promptUpstream.node, nodeUid: uid, inputName: promptInputName };
      if (!result.loaderNodes.includes(promptUpstream.node)) result.loaderNodes.push(promptUpstream.node);
    }
  }

  // Timers fed by the Queuer MAX_TOTAL output are members.
  for (const node of nodes) {
    if (nodeRole(node) !== "timer") continue;
    // total_counts is current; total_images is the pre-1.1.1 serialized
    // name, still honoured until configure renames the row.
    const upstream = upstreamThroughReroutes(graph, node, "total_counts") ||
      upstreamThroughReroutes(graph, node, "total_images");
    if (!upstream || upstream.node !== queuerNode) continue;
    const outSlot = (queuerNode.outputs || [])[linkOriginSlot(upstream.link)];
    if (String(outSlot?.name || "").toUpperCase() !== "MAX_TOTAL") continue;
    const uid = addMember(node, "timer");
    if (!uid) continue;
    result.timers.add(uid);
    result.timerNodes.push(node);
  }

  // Viewers and savers reachable downstream from any Queuer output are members.
  const reachable = new Set([queuerNode]);
  const queue = [queuerNode];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const slot of current.outputs || []) {
      for (const linkId of slotLinks(slot)) {
        const link = linkById(graph, linkId);
        const target = link ? nodeById(graph, linkTargetId(link)) : null;
        if (!target || reachable.has(target)) continue;
        if (target.graph && target.graph !== graph) continue;
        reachable.add(target);
        queue.push(target);
      }
    }
  }
  for (const node of reachable) {
    const role = nodeRole(node);
    if (role !== "viewer" && role !== "saver") continue;
    const uid = addMember(node, role);
    if (!uid) continue;
    if (role === "viewer") {
      result.viewers.add(uid);
      result.viewerNodes.push(node);
    } else {
      result.savers.add(uid);
      result.saverNodes.push(node);
    }
  }

  return result;
}

export function findQueuerNode(graph) {
  return (
    graphNodes(graph).find(
      (n) => n && !isDisposed(n) && !n._iseqRejectedDuplicate && nodeRole(n) === "queuer",
    ) || null
  );
}

export function membersForNode(node) {
  const graph = node?.graph || null;
  if (!graph) return emptyMembers(null, null);
  // Membership is relative to the Queuer a node is wired to, matching
  // dispatchToMembers; the first Queuer in the graph is not authoritative
  // when another Queuer drives this node.
  const queuers = graphNodes(graph).filter(
    (n) => n && !isDisposed(n) && !n._iseqRejectedDuplicate && nodeRole(n) === "queuer",
  );
  let fallback = null;
  for (const queuer of queuers) {
    const members = computeMembers(graph, queuer);
    if (!fallback) fallback = members;
    const uid = readNodeUid(node);
    if (uid && members.memberNodeUids.has(uid) && members.byUid.get(uid)?.node === node) {
      return members;
    }
  }
  return fallback || emptyMembers(graph, null);
}

export function isMemberNode(node, members = null) {
  const uid = node ? readNodeUid(node) : "";
  if (!uid) return false;
  const set = members || membersForNode(node);
  return set.memberNodeUids.has(uid) && set.byUid.get(uid)?.node === node;
}

export function memberTargetUids(members, roles = null) {
  if (!members) return [];
  const wanted = roles ? new Set(roles) : null;
  const uids = [];
  for (const entry of members.byUid.values()) {
    if (wanted && !wanted.has(entry.role)) continue;
    uids.push(entry.nodeUid);
  }
  return uids;
}

// Serializable member list for snapshots and diagnostics.
export function describeMembers(members) {
  if (!members) return { loaders: [], viewers: [], savers: [], timers: [] };
  return {
    loaders: [...members.loaders.values()].map((e) => ({ node_uid: e.nodeUid, slot: e.slot })),
    prompt_loader: members.promptLoader ? members.promptLoader.nodeUid : null,
    viewers: [...members.viewers],
    savers: [...members.savers],
    timers: [...members.timers],
  };
}

// Topology-only slot lookup: identity is not required, so a Loader added
// after creation (UID not yet reconciled) still counts as connected.
export function connectedLoaderSlot(graph, queuerNode, loaderNode) {
  if (!graph || !queuerNode || !loaderNode) return null;
  if (nodeRole(loaderNode) !== "loader" || isDisposed(loaderNode)) return null;
  for (let slot = 1; slot <= 5; slot += 1) {
    const inputName = queuerSlotInputName(slot);
    const upstream = upstreamThroughReroutes(graph, queuerNode, inputName);
    if (upstream?.node === loaderNode) return { slot, inputName };
  }
  for (const inputName of ["prompts", "prompt_sequence"]) {
    const promptUpstream = upstreamThroughReroutes(graph, queuerNode, inputName);
    if (promptUpstream?.node === loaderNode) return { slot: 0, inputName };
  }
  return null;
}

// Loader IMAGE/SEQUENCE outputs are mutually exclusive by output_method:
// the inactive output is greyed and refuses new links. An already-connected
// inactive output stays enabled so the user can disconnect it; switching
// the method never disconnects a restored or existing link by itself.
export function loaderOutputDisabledState(outputs, outputMethod = "sequence") {
  const list = Array.isArray(outputs) ? outputs : [];
  const method = String(outputMethod || "sequence").toLowerCase();
  const active = method === "image" ? "IMAGE" : "SEQUENCE";
  const state = {};
  for (const name of ["IMAGE", "SEQUENCE"]) {
    const slot = list.find((s) => String(s?.name || "").toUpperCase() === name);
    const connected = Boolean(
      slot && ((Array.isArray(slot.links) && slot.links.length > 0) || slot.link != null),
    );
    state[name] = name !== active && !connected;
  }
  return state;
}

export function canConnectLoaderOutput(outputs, targetName, outputMethod = "sequence", { configuring = false } = {}) {
  if (configuring) return true;
  const name = String(targetName || "").toUpperCase();
  if (name !== "IMAGE" && name !== "SEQUENCE") return true;
  const method = String(outputMethod || "sequence").toLowerCase();
  const active = method === "image" ? "IMAGE" : "SEQUENCE";
  return name === active;
}

// Snapshot sections exist only for member state; universal nodes never write.
export function canWriteSnapshotSection(members, section, queuerNode, targetNode) {
  if (!members || members.memberNodeUids.size === 0) return false;
  if (section === "queuer") return Boolean(queuerNode) && targetNode === queuerNode;
  if (!targetNode) return false;
  return isMemberNode(targetNode, members);
}

// Host slot DOM may carry the slot name on both a row and a nested dot;
// pick the outermost matching element so grey/pointer-events land once.
export function selectLoaderSlotRow(rows, name) {
  const target = String(name || "").toUpperCase();
  const matches = (Array.isArray(rows) ? rows : []).filter((row) => {
    const declared = row?.dataset?.slotName || row?.getAttribute?.("data-slot-name");
    if (declared) return String(declared).toUpperCase() === target;
    return new RegExp(`(^|[^a-z0-9_])${target}([^a-z0-9_]|$)`).test(
      String(row?.textContent || ""),
    );
  });
  if (!matches.length) return null;
  return matches.find((row) => !matches.some((other) => other !== row && other.contains?.(row))) || matches[0];
}
