// © 2027 Herman Kwan | Released under the MIT License
// web/js/core/snapshot.js
// Pure snapshot schema v2 logic: normalization, v1 migration, matching, and write coordination.
// @layer core
// @version v1.1.2.20261229.3 | @date 2026-12-29 | Prompt-only pending mirrors image pending

import { canonicalNodeUid, isUnsavedPlaceholderPath, normalizeBoundPath } from "./identity.js";
import { normalizeMemberParams } from "./member_params.js";

export const SNAPSHOT_SCHEMA = 2;
export const SNAPSHOT_SECTIONS = Object.freeze(["queuer", "loader", "viewer", "saver", "timer"]);

// --- Name code: UTF-8 FNV-1a, identical to routes.py ---

export function normalizeWorkflowName(raw = "") {
  let text = String(raw || "").trim().replace(/^\*+|\*+$/g, "").trim();
  text = text.replace(/\\/g, "/").split("/").pop() || "";
  text = text.replace(/\.json$/i, "").trim();
  if (!text || ["undefined", "null", "workflow"].includes(text.toLowerCase())) {
    return "Unsaved Workflow";
  }
  return text.normalize("NFC");
}

export function fnv1aUtf8(text = "") {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(String(text))) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function computeNameCode(workflowName = "") {
  return fnv1aUtf8(normalizeWorkflowName(workflowName));
}

// --- Small coercion helpers ---

const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const int = (v, fallback = 0) => Math.floor(num(v, fallback));
const str = (v) => String(v ?? "").trim();
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
// Member params ride inside each section; absent in old snapshots, which
// stay compatible because the key is only emitted when values exist.
const paramsField = (section, base, fallback = {}) => {
  const params = {
    ...normalizeMemberParams(section, fallback),
    ...normalizeMemberParams(section, base?.params),
  };
  return Object.keys(params).length ? { params } : {};
};
// saved_at is epoch milliseconds; legacy date strings parse back to ms so
// History time formatting never falls back to a locale date string.
const savedAtMs = (v) => {
  const n = Number(v?.saved_at ?? v?.savedAt ?? v?.timestamp);
  if (Number.isFinite(n) && n > 0) return String(Math.floor(n));
  const parsed = Date.parse(String(v?.saved_at || v?.savedAt || v?.created || ""));
  return Number.isFinite(parsed) && parsed > 0 ? String(parsed) : "";
};

export function normalizePath(raw = "") {
  return str(raw).replace(/\\/g, "/").replace(/\/+$/g, "").normalize("NFC");
}

// Pure txt2img source label: the prompt folder leaf, except the shared
// prompts root, which is not a project name and yields no label.
export function promptSourceLabelFor(promptDirectory = "") {
  const leaf = normalizePath(promptDirectory).split("/").filter(Boolean).pop() || "";
  return leaf.toLowerCase() === "prompts" ? "" : leaf;
}

// Files picked without a folder land in a synthetic scoped segment named
// "upload"; that storage detail is not a source folder, so %source_folder
// stays empty instead of inventing an upload output folder.
export function isSyntheticUploadPath(rawPath = "") {
  const parts = normalizePath(rawPath).split("/").filter(Boolean);
  const idx = parts.indexOf("iseq");
  if (idx >= 0 && parts.length - idx >= 3) {
    // Folder-less files sit directly in the node scope (or legacy upload/).
    const rest = parts.slice(idx + 3);
    return rest.length === 0 || rest[0] === "upload" ||
      (rest.length === 1 && /\.[a-z0-9]+$/i.test(rest[0]));
  }
  return parts[0] === "iseq" && /^n\d+$/.test(parts[1] || "") &&
    (parts.length === 2 || parts[2] === "upload" ||
      (parts.length === 3 && /\.[a-z0-9]+$/i.test(parts[2])));
}

export function sourceLabelFor(directory = "", files = []) {
  const dir = normalizePath(directory);
  if (dir) return isSyntheticUploadPath(dir) ? "" : dir.split("/").filter(Boolean).pop() || "";
  const first = normalizePath(files?.[0]?.rel || files?.[0]?.path || files?.[0] || "");
  if (isSyntheticUploadPath(first)) return "";
  const parts = first.split("/").filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2] : "";
}

// --- Loader file list ---

export function normalizeFileEntry(raw, directory = "") {
  const dir = normalizePath(directory);
  let path = "";
  let rel = "";
  let size = null;
  let mtime = null;
  if (typeof raw === "string") {
    path = normalizePath(raw);
  } else if (raw && typeof raw === "object") {
    path = normalizePath(raw.path || raw.fullPath || raw.full_path || "");
    rel = normalizePath(raw.rel || raw.relativePath || raw.relative_path || "");
    size = raw.size ?? raw.size_bytes ?? raw.sizeBytes;
    mtime = raw.mtime ?? raw.modified ?? null;
    if (!path && !rel && raw.filename) rel = normalizePath(raw.filename);
    if (!path && rel && dir) path = `${dir}/${rel}`;
  }
  if (!rel && path) {
    rel = dir && path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : path.split("/").pop() || path;
  }
  if (!rel) return null;
  const entry = {
    rel,
    size: size == null || !Number.isFinite(Number(size)) ? null : Math.max(0, int(size)),
    mtime: mtime == null || !Number.isFinite(Number(mtime)) ? null : num(mtime),
  };
  // Keep the absolute path only when directory + rel cannot rebuild it.
  if (path && dir && path !== `${dir}/${rel}`) entry.path = path;
  if (path && !dir) entry.path = path;
  return entry;
}

export function normalizeFiles(rawFiles, directory = "") {
  const list = Array.isArray(rawFiles) ? rawFiles : [];
  return list.map((f) => normalizeFileEntry(f, directory)).filter(Boolean);
}

export function sequenceSignature(files = []) {
  const normalized = normalizeFiles(files);
  if (normalized.length === 0) return "";
  return fnv1aUtf8(normalized.map((f) => `${f.rel}|${f.size ?? ""}`).join("\n"));
}

// Prompt items keep only name/prompt; blank prompts never count.
export function normalizePromptItems(raw) {
  return (Array.isArray(raw) ? raw : [])
    .filter((e) => e && typeof e === "object" && str(e.prompt).trim())
    .map((e) => ({ name: str(e.name), prompt: str(e.prompt) }));
}

// A pending prompt clear keeps folder/file/items beside the empty active fields.
export function pendingPromptFromSection(section = {}) {
  const s = obj(section);
  if (!s.prompt_pending_clear || s.prompt_cleared) return null;
  const directory = normalizePath(s.pending_prompt_directory || "");
  const items = normalizePromptItems(s.pending_prompt_items);
  if (!directory && items.length === 0) return null;
  return { directory, file: str(s.pending_prompt_file || ""), items };
}

// First prompt Clear parks loaded prompts as pending; Clear again is permanent.
export function planPromptClear({ directory = "", file = "", items = [], pending = null } = {}) {
  const dir = normalizePath(directory);
  const loaded = normalizePromptItems(items);
  if (dir || loaded.length > 0) {
    return { action: "pending", pending: { directory: dir, file: str(file), items: loaded } };
  }
  if (pending?.directory || (pending?.items || []).length > 0) {
    return { action: "permanent", pending: null };
  }
  return { action: "noop", pending: null };
}

// Prompt Reload re-reads disk while loaded and restores pending while empty.
export function planPromptReload({ directory = "", items = [], pending = null } = {}) {
  if (normalizePath(directory) || normalizePromptItems(items).length > 0) {
    return { action: "refresh", pending: null };
  }
  if (pending?.directory || (pending?.items || []).length > 0) {
    return { action: "restore", pending };
  }
  return { action: "noop", pending: null };
}

function loaderSource(payload, seq) {
  const pendingRaw = payload.pending_clear ?? payload.pendingClear ?? null;
  const pendingSeq = obj(pendingRaw?.sequence || pendingRaw);
  const isPending = Boolean(
    payload.pending ?? pendingRaw?.markedForDelete ?? pendingRaw?.marked_for_delete ??
      (pendingRaw && Object.keys(pendingSeq).length > 0),
  );
  const active = isPending && Object.keys(pendingSeq).length > 0 ? pendingSeq : seq;
  return { active, isPending };
}

export function normalizeLoaderSection(payload = {}) {
  const base = obj(payload);
  const seq = obj(base.sequence);
  const { active, isPending } = loaderSource(base, seq);
  const directory = normalizePath(active.directory ?? base.directory ?? "");
  const rawFiles = active.files || active.items || base.files || base.items ||
    active.uploadedFiles || active.uploaded_files || [];
  const files = normalizeFiles(rawFiles, directory);
  // An explicit prompt clear is recorded so a checkpoint cannot resurrect
  // the folder; a merely empty field is stale data and falls back to params.
  const prompt_cleared = Boolean(active.prompt_cleared ?? base.prompt_cleared);
  // Pending prompts ride beside empty active fields; a permanent clear or
  // an explicitly loaded folder drops them, so they never refill active.
  const pendingPrompt = pendingPromptFromSection({
    prompt_pending_clear: Boolean(active.prompt_pending_clear ?? base.prompt_pending_clear),
    prompt_cleared,
    pending_prompt_directory: active.pending_prompt_directory || base.pending_prompt_directory || "",
    pending_prompt_file: active.pending_prompt_file || base.pending_prompt_file || "",
    pending_prompt_items: active.pending_prompt_items || base.pending_prompt_items || [],
  });
  // A params-only folder must not undo the pending clear either.
  const activePromptDir = normalizePath(active.prompt_directory || base.prompt_directory || "");
  const activePromptItems = normalizePromptItems(
    active.prompt_items || base.prompt_items || base.promptItems || []);
  const livePendingPrompt = pendingPrompt && !activePromptDir && activePromptItems.length === 0
    ? pendingPrompt : null;
  const prompt_items = prompt_cleared || livePendingPrompt ? [] : activePromptItems;
  // A stored section carries source_kind at the top level; dropping it turned
  // restored uploads into references with no uploaded file list to delete.
  const sourceKindRaw = str(
    active.source_kind || active.sourceKind || active.sourceType ||
      base.source_kind || base.sourceKind || base.sourceType,
  );
  const source_kind = sourceKindRaw === "upload" || sourceKindRaw === "uploaded" ? "upload" : "reference";
  // A cleared Loader keeps no counts; stale total/index must not look like a sequence.
  const prompt_directory = prompt_cleared || livePendingPrompt
    ? ""
    : activePromptDir || normalizePath(base.params?.prompt_directory || "");
  const prompt_file = prompt_cleared || livePendingPrompt
    ? "" : str(active.prompt_file || base.prompt_file || "");
  // Pending alone still counts as section content while it is recoverable.
  const hasSequence = Boolean(directory || files.length > 0 || prompt_items.length > 0 ||
    prompt_directory || livePendingPrompt);
  const storedLabel = str(active.source_label || active.sourceLabel || base.source_label);
  const explicitLabel = source_kind === "upload" &&
    ["upload", "iseq"].includes(storedLabel) &&
    isSyntheticUploadPath(directory) ? "" : storedLabel;
  const params = paramsField("loader", base, hasSequence ? {
    directory,
    include_subfolders: Boolean(active.include_subfolders ?? active.includeSubfolders ?? base.include_subfolders ?? false),
    file_types: str(active.file_types || active.fileTypes || base.file_types || "all") || "all",
    sort_order: str(active.sort_order || active.sortOrder || base.sort_order || "natural") || "natural",
    output_method: str(active.output_method || active.outputMethod || base.output_method || "sequence") || "sequence",
    prompt_directory,
  } : {});
  // A stale params copy must not undo a prompt clear, pending or permanent.
  if ((prompt_cleared || livePendingPrompt) && params.params) params.params.prompt_directory = "";
  return {
    directory,
    include_subfolders: Boolean(active.include_subfolders ?? active.includeSubfolders ?? base.include_subfolders ?? false),
    file_types: str(active.file_types || active.fileTypes || base.file_types || "all") || "all",
    sort_order: str(active.sort_order || active.sortOrder || base.sort_order || "natural") || "natural",
    output_method: ["sequence", "image"].includes(str(active.output_method || active.outputMethod || base.output_method)) ? str(active.output_method || active.outputMethod || base.output_method) : "sequence",
    prompt_directory,
    prompt_file,
    prompt_items,
    prompt_total: prompt_items.length,
    source_kind,
    source_label: files.length > 0
      ? explicitLabel || sourceLabelFor(directory, files)
      : prompt_items.length > 0
        ? promptSourceLabelFor(prompt_directory)
        : explicitLabel || sourceLabelFor(directory, files),
    files,
    signature: sequenceSignature(files),
    pending: isPending && files.length > 0,
    total: files.length > 0
      ? files.length
      : directory || prompt_directory || prompt_items.length > 0
        ? Math.max(0, int(active.total ?? base.total))
        : 0,
    current_index: hasSequence
      ? Math.max(0, int(base.current_index ?? base.currentIndex ?? active.current_index))
      : 0,
    cleared_count: Math.max(0, int(base.cleared_count ?? base.clearedCount)),
    ...(prompt_cleared ? { prompt_cleared: true } : {}),
    ...(livePendingPrompt
      ? {
          prompt_pending_clear: true,
          pending_prompt_directory: livePendingPrompt.directory,
          pending_prompt_file: livePendingPrompt.file,
          pending_prompt_items: livePendingPrompt.items,
          pending_prompt_total: livePendingPrompt.items.length,
        }
      : {}),
    ...params,
    updated_at: int(base.updated_at ?? base.updatedAt, Date.now()) || Date.now(),
  };
}

// Uploaded files keep the input-relative iseq/... canonical form everywhere.
export function canonicalUploadedPath(rawPath = "", directory = "") {
  const path = normalizePath(rawPath);
  const dir = normalizePath(directory);
  const fromIseq = (value) => {
    const parts = value.split("/").filter(Boolean);
    const idx = parts.indexOf("iseq");
    return idx >= 0 && parts.length - idx >= 4 ? parts.slice(idx).join("/") : "";
  };
  const direct = fromIseq(path);
  if (direct) return direct;
  const dirPrefix = fromIseq(dir);
  if (dirPrefix && path && !path.includes("/")) return `${dirPrefix}/${path}`;
  if (dirPrefix && dir && path.startsWith(`${dir}/`)) {
    return `${dirPrefix}/${path.slice(dir.length + 1)}`;
  }
  return path;
}

// Parse input/iseq/<workflowUid>/<loaderUid>/<source>/... from any path form.
export function parseUploadScope(rawPath = "") {
  const parts = normalizePath(rawPath).split("/").filter(Boolean);
  const idx = parts.indexOf("iseq");
  if (idx < 0 || parts.length - idx < 3) return null;
  const rest = parts.slice(idx + 3);
  const sourceFolder = rest.length === 0 || rest[0] === "upload" ||
    (rest.length === 1 && /\.[a-z0-9]+$/i.test(rest[0])) ? "" : rest[0];
  return {
    workflowUid: parts[idx + 1],
    loaderUid: parts[idx + 2],
    sourceFolder,
  };
}

// Rebuild a runtime sequence record from a v2 loader section.
export function loaderSectionToSequence(section = {}) {
  const s = normalizeLoaderSection(section);
  const items = s.files.map((f, index) => {
    const path = f.path || (s.directory ? `${s.directory}/${f.rel}` : f.rel);
    return {
      index,
      path,
      filename: f.rel.split("/").pop() || f.rel,
      source_dir: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : s.directory,
      source_type: s.source_kind === "upload" ? "uploaded" : "local_path",
      size_bytes: f.size,
    };
  });
  return {
    directory: s.directory,
    includeSubfolders: s.include_subfolders,
    include_subfolders: s.include_subfolders,
    fileTypes: s.file_types,
    file_types: s.file_types,
    sortOrder: s.sort_order,
    sort_order: s.sort_order,
    outputMethod: s.output_method,
    prompt_directory: s.prompt_directory,
    prompt_file: s.prompt_file,
    prompt_items: s.prompt_items,
    prompt_cleared: Boolean(s.prompt_cleared),
    prompt_pending_clear: Boolean(s.prompt_pending_clear),
    pending_prompt_directory: s.pending_prompt_directory || "",
    pending_prompt_file: s.pending_prompt_file || "",
    pending_prompt_items: s.pending_prompt_items || [],
    sourceType: s.source_kind === "upload" ? "uploaded" : "local_path",
    source_label: s.source_label,
    total: items.length,
    items,
    files: items.map((it) => it.path),
    uploadedFiles:
      s.source_kind === "upload"
        ? items.map((it) => canonicalUploadedPath(it.path, s.directory))
        : [],
    sequenceSignature: s.signature,
    seq_signature: s.signature,
    pending: s.pending,
    updatedAt: s.updated_at,
  };
}

// Reopen rescue for live sections clobbered by Queuer-built entries that
// once omitted prompt fields: the frozen checkpoint folder is the live one
// whenever the user never cleared the prompts, pending or permanent.
export function rescueLoaderPromptDirectory(state, doc, uid) {
  if (!state || typeof state !== "object" || state.prompt_cleared ||
      state.prompt_pending_clear) return state;
  if (normalizePath(state.prompt_directory || state.params?.prompt_directory || "")) return state;
  const checkpoint = obj(doc?.checkpoint);
  const candidates = [];
  const collect = (raw) => {
    if (Array.isArray(raw)) candidates.push(...raw);
    else if (raw && typeof raw === "object") {
      if (raw[uid]) candidates.push({ ...obj(raw[uid]), node_uid: uid });
      candidates.push(raw);
    }
  };
  collect(checkpoint.loaders);
  collect(checkpoint.loader);
  collect(obj(checkpoint.loader).loaders);
  collect(obj(checkpoint.members).loaders);
  collect(obj(checkpoint.members).loader);
  const entry = candidates.find((e) => e && typeof e === "object" &&
    (e.node_uid === uid || e.nodeUid === uid) &&
    normalizePath(e.prompt_directory || e.params?.prompt_directory || ""))
    || candidates.find((e) => e && typeof e === "object" && !e.node_uid && !e.nodeUid &&
      normalizePath(e.prompt_directory || e.params?.prompt_directory || ""));
  if (!entry || entry.prompt_cleared) return state;
  const dir = normalizePath(entry.prompt_directory || entry.params?.prompt_directory || "");
  if (!dir) return state;
  const items = Array.isArray(entry.prompt_items) ? entry.prompt_items : [];
  return {
    ...state,
    prompt_directory: dir,
    prompt_file: state.prompt_file || entry.prompt_file || "",
    ...(items.length && !(state.prompt_items || []).length
      ? { prompt_items: items, prompt_total: items.length }
      : {}),
    params: { ...obj(state.params), prompt_directory: dir },
  };
}

// --- Other sections ---

export function normalizeQueuerSection(payload = {}) {
  const base = obj(payload);
  const index = Math.max(0, int(base.index ?? base.current_index ?? base.currentIndex));
  // Completed is a fact of its own; a missing value never borrows the cursor index.
  const completed = Math.max(0, int(base.completed ?? base.completed_count ?? base.completedCount));
  const slotCounts = Array.isArray(base.slot_counts || base.slotCounts)
    ? [0, 1, 2, 3, 4].map((i) => Math.max(0, int((base.slot_counts || base.slotCounts)[i])))
    : [Math.max(0, int(base.total)), 0, 0];
  const holdMode = str(base.hold_mode || base.holdMode);
  return {
    index,
    completed,
    completed_count: completed,
    total: Math.max(0, int(base.total)),
    slot_counts: slotCounts,
    status: str(base.status) || "IDLE",
    hold: Boolean(base.hold ?? holdMode),
    ...(holdMode ? { hold_mode: holdMode } : {}),
    ...(base.checkpoint_id || base.checkpointId
      ? { checkpoint_id: str(base.checkpoint_id || base.checkpointId) }
      : {}),
    snapshot_step: Math.max(0, int(base.snapshot_step ?? base.snapshotStep)),
    // Live run identity lets a recreated Queuer re-adopt its in-flight
    // prompt after a workflow switch, even without the in-memory session.
    ...(str(base.active_prompt_id || base.activePromptId)
      ? { active_prompt_id: str(base.active_prompt_id || base.activePromptId) }
      : {}),
    ...(str(base.run_id || base.runId) ? { run_id: str(base.run_id || base.runId) } : {}),
    // Persisted graded-match confirmation survives refresh and reopen.
    ...(str(obj(base.checkpoint_confirm || base.checkpointConfirm).checkpoint_id ||
        obj(base.checkpoint_confirm || base.checkpointConfirm).checkpointId) &&
      str(obj(base.checkpoint_confirm || base.checkpointConfirm).signature)
      ? {
          checkpoint_confirm: {
            checkpoint_id: str(
              obj(base.checkpoint_confirm || base.checkpointConfirm).checkpoint_id ||
              obj(base.checkpoint_confirm || base.checkpointConfirm).checkpointId,
            ),
            signature: str(obj(base.checkpoint_confirm || base.checkpointConfirm).signature),
          },
        }
      : {}),
    ...paramsField("queuer", base),
    updated_at: int(base.updated_at ?? base.updatedAt, Date.now()) || Date.now(),
  };
}

export function normalizeViewerSection(payload = {}) {
  const base = obj(payload);
  const rawFrames = Array.isArray(base.frames) ? base.frames : Array.isArray(base.images) ? base.images : [];
  const frames = rawFrames.filter((f) => f && typeof f === "object").map((f, i) => ({
    step: Math.max(1, int(f.step ?? f.step_index ?? f.stepIndex, i + 1)),
    sub: Math.max(0, int(f.sub ?? f.sub_index ?? f.subIndex)),
    source_name: str(f.source_name || f.sourceName || f.filename || f.name),
    flag: str(f.flag) || "none",
    a_cache: f.a_cache ?? f.aCache ?? null,
    a_source: f.a_source ?? f.aSource ?? null,
    b_source: f.b_source ?? f.bSource ?? null,
    b_cache: f.b_cache ?? f.bCache ?? null,
    evicted: Boolean(f.evicted),
    url: str(f.url || f.fullPath || f.full_path),
    compare_url: str(f.compare_url || f.compareUrl || f.comparePath || f.compare_path),
    filename: str(f.filename || f.source_name || f.sourceName),
    width: f.width ?? null,
    height: f.height ?? null,
    size_bytes: f.size_bytes ?? f.sizeBytes ?? null,
    ...(f.compare_width ?? f.compareWidth ? { compare_width: f.compare_width ?? f.compareWidth } : {}),
    ...(f.compare_height ?? f.compareHeight ? { compare_height: f.compare_height ?? f.compareHeight } : {}),
  }));
  const current = Math.max(0, int(base.current_index ?? base.currentIndex));
  return {
    // Viewer current_index is a 0-based gallery index; all other counts are 1-based.
    current_index: frames.length ? Math.min(current, frames.length - 1) : 0,
    completed: Math.max(0, int(base.completed ?? base.completed_count ?? base.completedCount, frames.length)),
    completed_count: Math.max(0, int(base.completed ?? base.completed_count ?? base.completedCount, frames.length)),
    total: Math.max(0, int(base.total, frames.length)),
    compare_mode: str(base.compare_mode || base.compareMode) || "off",
    split: Number.isFinite(Number(base.split ?? base.split_ratio ?? base.splitRatio))
      ? Number(base.split ?? base.split_ratio ?? base.splitRatio)
      : 0.5,
    split_ratio: Number.isFinite(Number(base.split ?? base.split_ratio ?? base.splitRatio))
      ? Number(base.split ?? base.split_ratio ?? base.splitRatio)
      : 0.5,
    follow: base.follow != null ? Boolean(base.follow) : !Boolean(base.user_locked ?? base.userLocked),
    user_locked: base.user_locked != null || base.userLocked != null
      ? Boolean(base.user_locked ?? base.userLocked)
      : !Boolean(base.follow ?? true),
    frames,
    images: frames,
    ...paramsField("viewer", base, ["wipe", "toggle"].includes(str(base.compare_mode || base.compareMode))
      ? { compare_mode: str(base.compare_mode || base.compareMode) }
      : {}),
    ...(base.checkpoint_id || base.checkpointId
      ? { checkpoint_id: str(base.checkpoint_id || base.checkpointId) }
      : {}),
    updated_at: int(base.updated_at ?? base.updatedAt, Date.now()) || Date.now(),
  };
}

export function normalizeSaverSection(payload = {}) {
  const base = obj(payload);
  const snap = Object.keys(obj(base.snapshot)).length ? obj(base.snapshot) : base;
  const rawHist = snap.history ?? snap.historyByIndex ?? snap.history_by_index ?? [];
  const entries = Array.isArray(rawHist)
    ? rawHist.map((v, i) => [v?.step ?? i + 1, v])
    : Object.entries(obj(rawHist));
  const history = [];
  const historyByIndex = {};
  for (const [key, v] of entries) {
    if (!v || typeof v !== "object") continue;
    const path = str(v.path || v.full_path || v.fullPath);
    const filename = str(v.filename || v.fileName || v.file_name) || (path ? path.split("/").pop() : "");
    if (!filename && !path) continue;
    const step = Math.max(1, int(v.step ?? key, history.length + 1));
    const entry = {
      step,
      sub: Math.max(0, int(v.sub ?? v.sub_index)),
      path,
      filename,
      full_path: path,
      status: str(v.status) || "saved",
      resolution: str(v.resolution),
      file_size: v.file_size ?? v.fileSize ?? "",
      created: str(v.created),
      saved_at: savedAtMs(v),
    };
    history.push(entry);
    historyByIndex[String(step)] = entry;
  }
  history.sort((a, b) => a.step - b.step || a.sub - b.sub);
  const rawStats = obj(snap.stats || snap.batchStats || snap.batch_stats);
  const completed = Math.max(0, int(rawStats.completed ?? rawStats.completed_count ?? rawStats.completedCount));
  const saved = Math.max(0, int(rawStats.saved ?? rawStats.saved_count ?? rawStats.savedCount));
  const skipped = Math.max(0, int(rawStats.skipped ?? rawStats.skipped_count ?? rawStats.skippedCount));
  const currentIndex = Math.max(0, int(rawStats.current_index ?? rawStats.currentIndex));
  const counter = Math.max(0, int(rawStats.counter ?? snap.counter ?? base.counter));
  const rawLast = obj(snap.last_image || snap.lastImage);
  return {
    counter,
    output_dir: str(snap.output_dir || snap.outputDir),
    source_label: str(snap.source_label || snap.sourceLabel || base.source_label),
    stats: {
      completed,
      saved,
      skipped,
      completed_count: completed,
      saved_count: saved,
      skipped_count: skipped,
      counter,
      current_index: currentIndex,
      total_count: Math.max(0, int(rawStats.total_count ?? rawStats.totalCount)),
      overwrite_mode: str(rawStats.overwrite_mode || rawStats.overwriteMode) || "unique",
      format: str(rawStats.format) || "JPG",
      quality: int(rawStats.quality, 95) || 95,
      status: str(rawStats.status) || "idle",
    },
    history,
    history_by_index: historyByIndex,
    last_image: {
      filename: str(rawLast.filename || rawLast.fileName || rawLast.file_name),
      full_path: str(rawLast.full_path || rawLast.fullPath || rawLast.path),
      resolution: str(rawLast.resolution),
      file_size: rawLast.file_size ?? rawLast.fileSize ?? "",
      created: str(rawLast.created),
      step_index: Math.max(0, int(rawLast.step_index ?? rawLast.stepIndex)),
    },
    ...(base.checkpoint_id || base.checkpointId
      ? { checkpoint_id: str(base.checkpoint_id || base.checkpointId) }
      : {}),
    ...(["image", "status", "history"].includes(str(base.active_tab || base.activeTab || snap.active_tab))
      ? { active_tab: str(base.active_tab || base.activeTab || snap.active_tab) }
      : {}),
    ...paramsField("saver", Object.keys(obj(base.params)).length ? base : snap),
    updated_at: int(base.updated_at ?? base.updatedAt, Date.now()) || Date.now(),
  };
}

export function normalizeTimerSection(payload = {}) {
  const base = obj(payload);
  const current = Math.max(0, int(base.current ?? base.progress?.current ?? base.index));
  const completed = Math.max(
    0,
    int(base.completed ?? base.completed_steps ?? base.completedSteps ?? base.progress?.completedSteps, current),
  );
  return {
    status: str(base.status || base.progress?.status) || "READY",
    current,
    completed,
    completed_steps: completed,
    total: Math.max(0, int(base.total ?? base.progress?.total)),
    compute_ms: Math.max(0, num(base.compute_ms ?? base.computeMs ?? base.compute?.accumulatedMs)),
    total_ms: Math.max(0, num(base.total_ms ?? base.totalMs ?? base.totalClock?.accumulatedMs)),
    eta_ms: Math.max(0, num(base.eta_ms ?? base.etaMs ?? base.eta?.accumulatedMs)),
    ...(base.checkpoint_id || base.checkpointId
      ? { checkpoint_id: str(base.checkpoint_id || base.checkpointId) }
      : {}),
    ...(str(base.run_id || base.runId) ? { run_id: str(base.run_id || base.runId) } : {}),
    ...(Array.isArray(base.active_prompt_ids) && base.active_prompt_ids.length
      ? { active_prompt_ids: base.active_prompt_ids.map((id) => str(id)).filter(Boolean) }
      : {}),
    ...paramsField("timer", base),
    updated_at: int(base.updated_at ?? base.updatedAt, Date.now()) || Date.now(),
  };
}

const NORMALIZERS = {
  queuer: normalizeQueuerSection,
  loader: normalizeLoaderSection,
  viewer: normalizeViewerSection,
  saver: normalizeSaverSection,
  timer: normalizeTimerSection,
};

export function normalizeSection(section, payload = {}) {
  const fn = NORMALIZERS[str(section).toLowerCase()];
  return fn ? fn(payload) : {};
}

// Empty state is a legal write; clearing must reach disk.
export function emptySection(section) {
  return normalizeSection(section, {});
}

// --- Reset snapshot deletion decision ---

// Loaded reads the active snapshot only; pending directory and files never count as loaded.
export function loaderPresence({
  checkpointState = null,
  snapshot = null,
  clearedPermanently = false,
  reloading = false,
  pendingHint = false,
  directory = "",
  uploadedCount = 0,
  inUploadScope = false,
  checkpointReferenced = false,
  restoreSettled = true,
} = {}) {
  const ckpt = obj(checkpointState);
  const snap = obj(snapshot);
  const cleared = Boolean(clearedPermanently || ckpt.isClearedPermanently);
  // Directory, upload-scope, and unsettled checkpoint references are presence;
  // not finding a hydrated sequence is never proof that the Loader is empty.
  const loaded = Boolean(
    !cleared &&
      (ckpt.hasActiveSequence ||
        str(snap.directory) ||
        str(directory) ||
        (str(ckpt.directory) && !ckpt.canReload) ||
        Math.max(0, int(uploadedCount)) > 0 ||
        inUploadScope ||
        (checkpointReferenced && !restoreSettled) ||
        (Array.isArray(snap.items) && snap.items.length > 0) ||
        (Array.isArray(snap.files) && snap.files.length > 0) ||
        (Array.isArray(ckpt.files) && ckpt.files.length > 0 && !ckpt.canReload)),
  );
  const pending = Boolean(!cleared && !reloading &&
    (ckpt.canReload || pendingHint || ckpt.promptPendingClear));
  return { loaded, pending };
}

// A saved loader section with a sequence is authoritative even before restore hydrates it.
// Files, directory, and pending decide; a residual total alone is not a sequence.
export function loaderSectionHasSequence(section) {
  if (!section || typeof section !== "object") return false;
  const normalized = normalizeLoaderSection(section);
  return Boolean(normalized.directory || normalized.files.length > 0 || normalized.pending ||
    normalized.prompt_pending_clear);
}

// Any member loader sequence or pending list keeps the file; a saved-only sequence blocks deletion.
export function decideResetSnapshotAction(presences = []) {
  const list = Array.isArray(presences) ? presences : [];
  if (list.some((p) => p?.loaded || p?.pending)) {
    return { action: "keep", keepLoaderSequence: true, deleteSnapshot: false };
  }
  if (list.some((p) => p?.sectionHasSequence)) {
    return { action: "blocked", keepLoaderSequence: false, deleteSnapshot: false };
  }
  return { action: "delete", keepLoaderSequence: false, deleteSnapshot: true };
}

// --- Scoped upload cleanup plans ---

// True only when a directory is this Loader's own input/iseq upload scope.
export function directoryInUploadScope(directory = "", workflowUid = "", loaderUid = "") {
  const wf = str(workflowUid);
  const loader = str(loaderUid);
  if (!wf || !loader) return false;
  const parts = normalizePath(directory).split("/").filter(Boolean);
  return parts.some(
    (part, index) => part === "iseq" && parts[index + 1] === wf && parts[index + 2] === loader,
  );
}

// First Clear keeps uploads for Reload; thorough Clear removes the whole scope.
export function planLoaderClearUploadCleanup({
  hasPayload = false,
  hasPending = false,
  currentIsUpload = false,
  pendingIsUpload = false,
  currentInOwnScope = false,
  foreignUploadScope = false,
} = {}) {
  // A forked copy references the original scope; clearing it deletes no files there.
  if (foreignUploadScope) return { clearScope: false, reason: "foreign_scope_kept" };
  if (!hasPayload) {
    return { clearScope: true, reason: hasPending ? "second_clear" : "residual_clear" };
  }
  // A superseded pending upload is unreachable once a reference sequence is
  // pending instead, unless that reference reads from this scope itself.
  if (hasPending && pendingIsUpload && !currentIsUpload && !currentInOwnScope) {
    return { clearScope: true, reason: "pending_superseded" };
  }
  return { clearScope: false, reason: "pending_kept" };
}

// Unreferenced scoped uploads: only files inside this Loader's own scope
// and absent from every referenced list may be deleted on reload.
export function planUnreferencedUploadCleanup({ allFiles = [], referencedFiles = [], workflowUid = "", loaderUid = "" } = {}) {
  const norm = (f) => String(f || "").trim().replace(/\\/g, "/");
  const referenced = new Set((Array.isArray(referencedFiles) ? referencedFiles : []).map((f) => norm(f).toLowerCase()).filter(Boolean));
  return (Array.isArray(allFiles) ? allFiles : [])
    .map(norm)
    .filter((f) => f && !referenced.has(f.toLowerCase()) && directoryInUploadScope(f, workflowUid, loaderUid));
}

// Reset cleans residual uploads only on the proven-empty delete path.
export function planResetUploadCleanup({ action = "", loaders = [] } = {}) {
  if (action !== "delete") return [];
  return (Array.isArray(loaders) ? loaders : [])
    .filter((loader) => loader?.uid && !loader.loaded && !loader.pending && !loader.sectionHasSequence)
    .map((loader) => str(loader.uid));
}

// One shared failure sentence so Clear and Reset never fail silently.
export function uploadCleanupFailureDetail(result = {}) {
  const failed = Array.isArray(result?.failed) ? result.failed.length : 0;
  const rejected = Array.isArray(result?.rejected) ? result.rejected.length : 0;
  if (result?.error) return str(result.error);
  if (failed || rejected) {
    return `Could not delete ${failed + rejected} uploaded file(s); they remain in the Loader upload folder.`;
  }
  return "Uploaded files could not be deleted; they remain in the Loader upload folder.";
}

// Content means state worth recreating a deleted snapshot file for.
export function sectionHasSnapshotContent(section, payload = {}) {
  const sec = str(section).toLowerCase();
  if (!NORMALIZERS[sec]) return true;
  const s = normalizeSection(sec, obj(payload));
  if (sec === "loader") {
    return Boolean(s.directory || s.files.length > 0 || s.pending);
  }
  if (sec === "queuer") {
    return Boolean(
      s.index > 0 || s.completed > 0 || s.total > 0 || s.hold ||
        s.snapshot_step > 0 || s.checkpoint_id ||
        s.slot_counts.some((count) => count > 0),
    );
  }
  if (sec === "viewer") {
    return Boolean(s.frames.length > 0 || s.completed > 0 || s.total > 0 || s.checkpoint_id);
  }
  if (sec === "saver") {
    return Boolean(
      s.history.length > 0 || s.last_image.filename || s.last_image.full_path ||
        s.checkpoint_id || s.stats.completed > 0 || s.stats.saved > 0 ||
        s.stats.skipped > 0 || s.stats.current_index > 0 || s.stats.total_count > 0,
    );
  }
  return Boolean(
    s.current > 0 || s.completed > 0 || s.total > 0 || s.compute_ms > 0 ||
      s.total_ms > 0 || s.eta_ms > 0 || s.checkpoint_id ||
      !["READY", "IDLE"].includes(s.status),
  );
}

// After a confirmed file deletion, empty section writes must not recreate the file.
export class DeletedSnapshotGuard {
  constructor() {
    this._deletedKeys = new Set();
  }

  markDeleted(key) {
    if (key) this._deletedKeys.add(String(key));
  }

  isDeleted(key) {
    return Boolean(key) && this._deletedKeys.has(String(key));
  }

  clear(key) {
    if (key) this._deletedKeys.delete(String(key));
  }

  suppressesEmptyWrite(key, section, payload) {
    return this.isDeleted(key) && !sectionHasSnapshotContent(section, payload);
  }

  allowClear(key) {
    return !this.isDeleted(key);
  }
}

// Last in-memory writes per identity, replayed only when the file vanished.
// A 409 with server version 0 after a known version means the file is gone,
// not that another tab wrote; replaying restores sections and checkpoint.
export class SnapshotHealCache {
  constructor() {
    this._byKey = new Map();
  }

  _entry(key) {
    const k = String(key || "");
    if (!k) return null;
    if (!this._byKey.has(k)) this._byKey.set(k, { sections: new Map(), checkpoint: null });
    return this._byKey.get(k);
  }

  recordSection(key, section, nodeKey, state, members) {
    const entry = this._entry(key);
    if (!entry || !section || !nodeKey) return;
    entry.sections.set(`${section}:${nodeKey}`, {
      section, node_key: nodeKey, state, members,
    });
  }

  forgetSection(key, section, nodeKey = "") {
    const entry = this._byKey.get(String(key || ""));
    if (!entry) return;
    if (nodeKey) entry.sections.delete(`${section}:${nodeKey}`);
    else for (const k of [...entry.sections.keys()]) {
      if (k.startsWith(`${section}:`)) entry.sections.delete(k);
    }
  }

  recordCheckpoint(key, checkpoint, members) {
    const entry = this._entry(key);
    if (entry) entry.checkpoint = checkpoint ? { checkpoint, members } : null;
  }

  forget(key) {
    this._byKey.delete(String(key || ""));
  }

  // Replay plan for a refused write, or null for a true other-tab conflict.
  plan(key, { status = 0, serverVersion = null, expectedVersion = null } = {}) {
    if (status !== 409 || Number(serverVersion) !== 0) return null;
    if (!(Number(expectedVersion) > 0)) return null;
    const entry = this._byKey.get(String(key || ""));
    if (!entry || (entry.sections.size === 0 && !entry.checkpoint)) return null;
    return {
      sections: [...entry.sections.values()],
      checkpoint: entry.checkpoint,
    };
  }
}

export function normalizeMembers(raw = {}) {
  const base = obj(raw);
  const uidList = (list) => [...new Set((Array.isArray(list) ? list : [])
    .map((v) => canonicalNodeUid(typeof v === "object" ? v?.node_uid || v?.nodeUid : v))
    .filter(Boolean))];
  const loaders = (Array.isArray(base.loaders) ? base.loaders : [])
    .map((e) => ({
      node_uid: canonicalNodeUid(typeof e === "object" ? e?.node_uid || e?.nodeUid : e),
      slot: Math.max(1, int(typeof e === "object" ? e?.slot : 1, 1)),
    }))
    .filter((e) => e.node_uid);
  return {
    loaders,
    viewers: uidList(base.viewers),
    savers: uidList(base.savers),
    timers: uidList(base.timers),
  };
}

// --- Legacy key parsing for v1 migration only ---

export function parseLegacySectionKey(section, rawKey, { queuerUid = "" } = {}) {
  const sec = str(section).toLowerCase();
  const raw = str(rawKey);
  if (!sec || !raw || raw === "default" || raw === "latest") return "";
  if (/^wf:[^:]+:/i.test(raw)) return "";
  const segment = raw.replace(new RegExp(`^(?:${sec}:)+`, "i"), "");
  const uid = canonicalNodeUid(segment, sec);
  if (!uid || uid === "default" || uid === "latest" || /^\d+$/.test(uid)) return "";
  // A timer entry keyed by the Queuer UID is identity pollution; drop it.
  if (sec === "timer" && queuerUid && uid === queuerUid) return "";
  return uid;
}

function migrateSectionBucket(section, bucket, queuerUid, dropped) {
  const out = {};
  for (const [key, value] of Object.entries(obj(bucket))) {
    if (!value || typeof value !== "object") continue;
    const uid = parseLegacySectionKey(section, key, { queuerUid }) ||
      (canonicalNodeUid(value.node_uid || value.nodeUid, section) !== queuerUid || section === "queuer"
        ? canonicalNodeUid(value.node_uid || value.nodeUid, section)
        : "");
    if (!uid) {
      dropped.push(`${section}:${key}`);
      continue;
    }
    out[uid] = normalizeSection(section, value);
  }
  return out;
}

function migrateCheckpoint(raw, queuerUid, dropped) {
  if (!raw || typeof raw !== "object") return null;
  const loaders = {};
  const loaderRaw = obj(raw.loader);
  const loaderIsMap = Object.keys(loaderRaw).length > 0 &&
    !loaderRaw.directory && !loaderRaw.files && !Array.isArray(loaderRaw.loaders) &&
    Object.values(loaderRaw).every((v) => v && typeof v === "object");
  if (loaderIsMap) {
    for (const [key, entry] of Object.entries(loaderRaw)) {
      const uid = parseLegacySectionKey("loader", key, { queuerUid }) ||
        canonicalNodeUid(entry.node_uid || entry.nodeUid, "loader");
      if (uid) loaders[uid] = normalizeLoaderSection(entry);
      else dropped.push(`checkpoint:loader:${key}`);
    }
  }
  const loaderList = loaderIsMap ? [] : Array.isArray(loaderRaw.loaders) ? loaderRaw.loaders : [loaderRaw];
  for (const entry of loaderList) {
    if (!entry || typeof entry !== "object" || Object.keys(entry).length === 0) continue;
    const uid = parseLegacySectionKey("loader", entry.state_key || entry.stateKey, { queuerUid }) ||
      canonicalNodeUid(entry.node_uid || entry.nodeUid, "loader");
    if (!uid) { dropped.push("checkpoint:loader"); continue; }
    loaders[uid] = normalizeLoaderSection(entry);
  }
  const collect = (section, listRaw, mapRaw) => {
    const out = {};
    if (mapRaw && typeof mapRaw === "object" && !Array.isArray(mapRaw)) {
      for (const [key, value] of Object.entries(mapRaw)) {
        const uid = parseLegacySectionKey(section, key, { queuerUid }) ||
          canonicalNodeUid(value?.node_uid || value?.nodeUid, section);
        if (uid && value && typeof value === "object") out[uid] = normalizeSection(section, value);
        else dropped.push(`checkpoint:${section}:${key}`);
      }
    }
    for (const entry of Array.isArray(listRaw) ? listRaw : []) {
      if (!entry || typeof entry !== "object") continue;
      const uid = parseLegacySectionKey(section, entry.state_key || entry.stateKey, { queuerUid }) ||
        canonicalNodeUid(entry.node_uid || entry.nodeUid, section);
      if (!uid) { dropped.push(`checkpoint:${section}`); continue; }
      out[uid] = normalizeSection(section, entry);
    }
    return out;
  };
  const viewers = collect("viewer", raw.viewer?.viewers, raw.viewers);
  const savers = collect("saver", raw.saver?.savers, raw.savers);
  const timers = collect("timer", null, raw.timers);
  if (Object.keys(timers).length === 0 && raw.timer && typeof raw.timer === "object") {
    const uid = parseLegacySectionKey("timer", raw.timer.state_key || raw.timer.stateKey, { queuerUid }) ||
      canonicalNodeUid(raw.timer.node_uid || raw.timer.nodeUid, "timer");
    if (uid) timers[uid] = normalizeTimerSection(raw.timer);
    else dropped.push("checkpoint:timer");
  }
  const members = normalizeMembers(raw.members || {
    loaders: Object.keys(loaders).map((node_uid, i) => ({ node_uid, slot: i + 1 })),
    viewers: Object.keys(viewers),
    savers: Object.keys(savers),
    timers: Object.keys(timers),
  });
  const sourceLabels = {};
  for (const [uid, entry] of Object.entries(loaders)) {
    if (entry.source_label) sourceLabels[uid] = entry.source_label;
  }
  // A frozen synthetic "upload" label must not resurrect on resume.
  for (const [uid, label] of Object.entries(obj(raw.source_labels))) {
    if (label && !(["upload", "iseq"].includes(label) && isSyntheticUploadPath(loaders[uid]?.directory))) {
      sourceLabels[uid] = label;
    }
  }
  if (Object.values(loaders).some((entry) => isSyntheticUploadPath(entry.directory))) {
    for (const saver of Object.values(savers)) {
      if (["upload", "iseq"].includes(saver.source_label)) saver.source_label = "";
    }
  }
  return {
    checkpoint_id: str(raw.checkpoint_id || raw.checkpointId),
    snapshot_step: Math.max(0, int(raw.snapshot_step ?? raw.snapshotStep ?? raw.index)),
    index: Math.max(0, int(raw.index)),
    completed: Math.max(0, int(raw.completed ?? raw.completed_count ?? raw.completedCount)),
    completed_count: Math.max(0, int(raw.completed ?? raw.completed_count ?? raw.completedCount)),
    total: Math.max(0, int(raw.total)),
    slot_counts: [0, 1, 2, 3, 4].map((i) => Math.max(0, int((raw.slot_counts || raw.slotCounts || [])[i]))),
    members,
    source_labels: sourceLabels,
    loader: loaders,
    queuer: normalizeQueuerSection(obj(raw.queuer)),
    viewers,
    savers,
    timers,
    updated_at: int(raw.updated_at ?? raw.updatedAt, Date.now()) || Date.now(),
  };
}

export function normalizeCheckpoint(raw, queuerUid = "") {
  if (!raw || typeof raw !== "object") return null;
  const dropped = [];
  const ckpt = migrateCheckpoint(raw, queuerUid, dropped);
  return ckpt;
}

export function emptySnapshotDoc({ workflowUid = "", queuerUid = "", workflowName = "", boundPath = "", fileName = "", filePath = "" } = {}) {
  return {
    schema: SNAPSHOT_SCHEMA,
    workflow_uid: workflowUid,
    queuer_uid: queuerUid,
    workflow_name: workflowName,
    bound_path: normalizeBoundPath(boundPath),
    ever_saved: Boolean(normalizeBoundPath(boundPath)),
    version: 0,
    updated_at: Date.now(),
    members: normalizeMembers(),
    sections: { queuer: {}, loader: {}, viewer: {}, saver: {}, timer: {} },
    checkpoint: null,
    ...(fileName ? { file_name: fileName } : {}),
    ...(filePath ? { file_path: filePath } : {}),
  };
}

// Read-only v1 migration: returns a v2 doc in memory; the old file is untouched until a write.
export function migrateSnapshotDoc(raw, { workflowUid = "", queuerUid = "", workflowName = "", boundPath = "", fileName = "", filePath = "" } = {}) {
  const doc = emptySnapshotDoc({ workflowUid, queuerUid, workflowName, boundPath, fileName, filePath });
  const dropped = [];
  if (!raw || typeof raw !== "object") return { doc, dropped, migrated: false };
  const rawWf = str(raw.workflow_uid || raw.workflowUid);
  const rawQ = str(raw.queuer_uid || raw.queuer_id || raw.queuerId || raw.checkpoint?.queuer_id);
  if ((workflowUid && rawWf && rawWf !== workflowUid) || (queuerUid && rawQ && rawQ !== queuerUid)) {
    return { doc, dropped: ["identity_mismatch"], migrated: false, rejected: true };
  }
  doc.workflow_uid = workflowUid || rawWf;
  doc.queuer_uid = queuerUid || rawQ;
  doc.workflow_name = workflowName || str(raw.workflow_name);
  doc.bound_path = normalizeBoundPath(boundPath) || normalizeBoundPath(raw.bound_path);
  // A placeholder bound path proves never-saved, even if an older build
  // wrongly stamped ever_saved from it; a real bound path proves saved.
  const placeholderBound = isUnsavedPlaceholderPath(boundPath) || isUnsavedPlaceholderPath(raw.bound_path);
  doc.ever_saved = Boolean(doc.bound_path || (raw.ever_saved && !placeholderBound));
  doc.version = Math.max(0, int(raw.version));
  doc.updated_at = int(raw.updated_at, Date.now()) || Date.now();
  doc.members = normalizeMembers(raw.members);
  const rawSections = obj(raw.sections);
  for (const sec of SNAPSHOT_SECTIONS) {
    doc.sections[sec] = migrateSectionBucket(sec, rawSections[sec], doc.queuer_uid, dropped);
  }
  doc.checkpoint = migrateCheckpoint(raw.checkpoint, doc.queuer_uid, dropped);
  if (doc.checkpoint && doc.members.loaders.length === 0) doc.members = doc.checkpoint.members;
  return { doc, dropped, migrated: raw.schema !== SNAPSHOT_SCHEMA };
}

// Exact lookup only; never fall back to the first or latest entry.
export function readSectionEntry(doc, section, nodeUid) {
  const uid = canonicalNodeUid(nodeUid, section);
  if (!uid || !doc?.sections) return null;
  const entry = doc.sections[section]?.[uid];
  return entry && typeof entry === "object" ? entry : null;
}

export function readCheckpointEntry(checkpoint, section, nodeUid) {
  if (!checkpoint || typeof checkpoint !== "object") return null;
  const uid = canonicalNodeUid(nodeUid, section);
  if (!uid) return null;
  const mapName = { loader: "loader", viewer: "viewers", saver: "savers", timer: "timers" }[section];
  if (section === "queuer") return checkpoint.queuer || null;
  const entry = mapName ? checkpoint[mapName]?.[uid] : null;
  return entry && typeof entry === "object" ? entry : null;
}

// Frozen checkpoint values win over live section values.
export function resolveRestoreEntry(doc, section, nodeUid, { explicitCheckpoint = false } = {}) {
  if (explicitCheckpoint) {
    const frozen = readCheckpointEntry(doc?.checkpoint, section, nodeUid);
    if (frozen) return { entry: frozen, source: "checkpoint" };
  }
  const live = readSectionEntry(doc, section, nodeUid);
  return live ? { entry: live, source: "sections" } : { entry: null, source: "" };
}

// --- Graded sequence matching ---

export function gradedMatch(expectedRaw, currentRaw) {
  const expected = normalizeLoaderSection(expectedRaw || {});
  const current = normalizeLoaderSection(currentRaw || {});
  const expCount = expected.files.length || expected.total;
  const curCount = current.files.length || current.total;
  const expectedMissing = !expected.directory && expected.files.length === 0;
  const currentMissing = !current.directory && current.files.length === 0;
  if (expectedMissing || currentMissing || expCount === 0 || curCount === 0) {
    return { level: "missing", ok: false, needsConfirm: false, reason: "Sequence is missing." };
  }
  if (expCount !== curCount) {
    return {
      level: "count_mismatch",
      ok: false,
      needsConfirm: false,
      reason: `Image count changed (${expCount} -> ${curCount}); checkpoint cannot resume. Reset or reload the matching sequence.`,
    };
  }
  const relEqual = expected.files.length === current.files.length &&
    expected.files.every((f, i) => f.rel === current.files[i].rel);
  const sizeEqual = expected.files.every((f, i) =>
    f.size == null || current.files[i]?.size == null || f.size === current.files[i].size);
  const sameList = relEqual && sizeEqual;
  const sameDir = normalizePath(expected.directory).toLowerCase() ===
    normalizePath(current.directory).toLowerCase();
  if (sameList && sameDir) return { level: "exact", ok: true, needsConfirm: false, reason: "" };
  if (sameList && !sameDir) {
    return {
      level: "moved",
      ok: true,
      needsConfirm: true,
      reason: "Sequence folder moved but the file list matches; resume and keep the original source folder name?",
    };
  }
  if (sameDir) {
    return {
      level: "changed",
      ok: true,
      needsConfirm: true,
      reason: "Files in the sequence folder changed since the checkpoint; resume anyway?",
    };
  }
  return {
    level: "changed",
    ok: true,
    needsConfirm: true,
    reason: "Sequence folder and file list both changed since the checkpoint; resume anyway?",
  };
}

// --- Checkpoint Loader restore plan ---

export const CHECKPOINT_SEQUENCE_NOT_FOUND =
  "Matching sequence not found. Reload the matching sequence, or Reset to clear the checkpoint.";

// Mirror of the image count-mismatch refusal, for the prompt sequence.
export const CHECKPOINT_PROMPTS_CLEARED =
  "Prompts cleared permanently; checkpoint cannot resume. Reset or reload the matching prompts.";

// Resolve one frozen Loader entry by node UID across stored and compat shapes.
export function checkpointLoaderEntry(checkpoint, nodeUid) {
  const ckpt = obj(checkpoint);
  const uid = str(nodeUid);
  if (!uid) return null;
  const fromMap = (map) => {
    const entry = obj(map)[uid];
    return entry && typeof entry === "object" && !Array.isArray(entry)
      ? { ...entry, node_uid: uid }
      : null;
  };
  const mapped = fromMap(ckpt.loaders) || fromMap(ckpt.loader);
  if (mapped) return mapped;
  const loader = obj(ckpt.loader);
  const listed = (Array.isArray(loader.loaders) ? loader.loaders : []).find(
    (entry) => entry && typeof entry === "object" && str(entry.node_uid || entry.nodeUid) === uid,
  );
  if (listed) return { ...listed, node_uid: uid };
  const memberUids = (Array.isArray(ckpt.members?.loaders) ? ckpt.members.loaders : [])
    .map((member) => str(member?.node_uid || member?.nodeUid || member))
    .filter(Boolean);
  const primaryUid = str(loader.node_uid || loader.nodeUid);
  const primaryIsOwn = primaryUid
    ? primaryUid === uid
    : memberUids.length === 0 || (memberUids.length === 1 && memberUids[0] === uid);
  if (primaryIsOwn && (loader.directory || loader.files || loader.items)) {
    return { ...loader, node_uid: uid };
  }
  return null;
}

// Image payload is a directory or a file list, never a bare total: a
// prompt-only Loader entry carries the Queuer total (the prompt count) in
// its total field, and grading that as an image sequence made pending
// prompts read as a missing sequence instead of a pending restore.
export function loaderEntryHasImagePayload(section) {
  if (!section || typeof section !== "object") return false;
  const normalized = normalizeLoaderSection(section);
  return Boolean(normalized.directory || normalized.files.length > 0);
}

function loaderSectionHasPayload(section) {
  return loaderEntryHasImagePayload(section);
}

// A candidate list needs files or a directory; residual counts never qualify.
function loaderCandidateHasPayload(section) {
  if (!section || typeof section !== "object") return false;
  const normalized = normalizeLoaderSection(section);
  return Boolean(normalized.directory || normalized.files.length > 0);
}

// Prompt payload of a frozen entry: loaded items only, never a pending
// copy (a checkpoint saved while prompts were pending excluded them).
function checkpointPromptCount(section) {
  if (!section || typeof section !== "object") return 0;
  const normalized = normalizeLoaderSection(section);
  return normalized.prompt_items.length ||
    Math.max(0, int(section.prompt_total ?? section.promptTotal));
}

// Current prompt state beside the image state: loaded, pending (first
// Clear, flag/Reload restores), cleared (second Clear, permanent), or
// none (never loaded, or a folder with no usable prompts right now).
function currentPromptSource(state) {
  const raw = state?.prompt && typeof state.prompt === "object"
    ? state.prompt
    : state?.active && typeof state.active === "object"
      ? state.active
      : state?.pending && typeof state.pending === "object"
        ? state.pending
        : null;
  if (!raw) return "none";
  const normalized = normalizeLoaderSection(raw);
  if (normalized.prompt_items.length > 0) return "active";
  if (pendingPromptFromSection(normalized)) return "pending";
  if (normalized.prompt_cleared) return "cleared";
  return "none";
}

// Grade every member Loader before any reload so one mismatch reloads nothing.
// Images and prompts grade side by side: a checkpoint saved with prompts
// whose prompts were then cleared permanently blocks exactly like a
// permanently cleared sequence, while pending prompts plan a flag restore.
export function planCheckpointLoaderRestore(checkpoint, loaderStates = []) {
  const decisions = (Array.isArray(loaderStates) ? loaderStates : []).map((state) => {
    const nodeUid = str(state?.nodeUid || state?.node_uid);
    const expected = checkpointLoaderEntry(checkpoint, nodeUid);
    const promptCount = checkpointPromptCount(expected);
    const promptSource = promptCount > 0 ? currentPromptSource(state) : "none";
    const promptFields = { promptSource, promptCount };
    if (!expected || (!loaderSectionHasPayload(expected) && promptCount === 0)) {
      return {
        nodeUid, source: "none", level: "exact", ok: true,
        needsConfirm: false, reason: "", ...promptFields,
      };
    }
    // A permanently cleared prompt sequence can never resume promptless,
    // even when the image slot alone still matches the checkpoint total.
    if (promptSource === "cleared") {
      return {
        nodeUid,
        source: loaderCandidateHasPayload(state?.active)
          ? "active"
          : loaderCandidateHasPayload(state?.pending) ? "pending" : "missing",
        level: "prompt_cleared",
        ok: false,
        needsConfirm: false,
        reason: CHECKPOINT_PROMPTS_CLEARED,
        ...promptFields,
      };
    }
    if (!loaderSectionHasPayload(expected)) {
      // Prompt-only checkpoint: pending prompts restore, loaded prompts pass.
      return {
        nodeUid, source: "none", level: "exact", ok: true,
        needsConfirm: false, reason: "", ...promptFields,
      };
    }
    const source = loaderCandidateHasPayload(state?.active)
      ? "active"
      : loaderCandidateHasPayload(state?.pending)
        ? "pending"
        : "missing";
    if (source === "missing") {
      return {
        nodeUid,
        source,
        level: "missing",
        ok: false,
        needsConfirm: false,
        reason: CHECKPOINT_SEQUENCE_NOT_FOUND,
        ...promptFields,
      };
    }
    const match = gradedMatch(expected, state[source]);
    return { nodeUid, source, ...match, ...promptFields };
  });
  const blocked = decisions.find((decision) => !decision.ok);
  const confirmations = decisions.filter((decision) => decision.ok && decision.needsConfirm);
  return {
    action: blocked ? "blocked" : confirmations.length > 0 ? "confirm" : "proceed",
    level: blocked?.level || confirmations[0]?.level || "exact",
    reason: blocked?.reason || confirmations.map((decision) => decision.reason).join("\n"),
    reloadNodeUids: blocked
      ? []
      : decisions
          .filter((decision) => decision.ok && decision.source === "pending")
          .map((decision) => decision.nodeUid),
    promptReloadNodeUids: blocked
      ? []
      : decisions
          .filter((decision) => decision.ok && decision.promptSource === "pending")
          .map((decision) => decision.nodeUid),
    decisions,
  };
}

// Toggling include_subfolders off on a root-empty folder empties the active
// list while the directory and checkpoint manifest remain. After the user
// confirms resume, the frozen manifest is the sequence to restore; a pending
// clear or a permanent clear must never be resurrected this way.
export function checkpointLoaderNeedsManifestRestore(expectedRaw, currentRaw, {
  hasPending = false,
  clearedCount = 0,
} = {}) {
  if (hasPending || Number(clearedCount) > 0) return false;
  const expected = normalizeLoaderSection(expectedRaw || {});
  const current = normalizeLoaderSection(currentRaw || {});
  if (expected.files.length === 0 || current.files.length > 0) return false;
  const expectedDir = normalizePath(expected.directory).toLowerCase();
  const currentDir = normalizePath(current.directory).toLowerCase();
  return Boolean(expectedDir && (!currentDir || currentDir === expectedDir));
}

// Display notice only, decided per member Loader from the restore plan
// decisions, never from the effective total: clearing any Loader once leaves
// a pending list the flag can reload, so it hints the same whether that slot
// set the max total or not. The caller's validate result is only a fallback
// when every Loader matches but the run bounds still reject the checkpoint
// (for example a total cap). Execution gating stays with validate.
export function checkpointDisplayNotice({ check, plan, checkpoint, confirmed = false } = {}) {
  const decisions = Array.isArray(plan?.decisions) ? plan.decisions : [];
  const blocked = decisions.find((decision) => !decision.ok);
  if (blocked) return { mismatchMessage: blocked.reason || "", checkpointHint: "" };
  const confirmations = decisions.filter((decision) => decision.ok && decision.needsConfirm);
  if (confirmations.length > 0 && !confirmed) {
    return {
      mismatchMessage: "",
      checkpointHint: confirmations.some((decision) => decision.source === "pending")
        ? "Sequence pending, changed since checkpoint. Click 🚩 to review."
        : "Sequence changed since checkpoint. Click 🚩 to review.",
    };
  }
  const sequencePending = decisions.some(
    (decision) => decision.ok && decision.source === "pending");
  const promptsPending = decisions.some(
    (decision) => decision.ok && decision.promptSource === "pending");
  if (sequencePending || promptsPending) {
    const total = Math.max(0, int(checkpoint?.total));
    const step = Math.max(0, Math.min(total,
      int(checkpoint?.completed_count ?? checkpoint?.completedCount ?? checkpoint?.index)));
    const what = sequencePending && promptsPending
      ? "Sequence and prompts pending"
      : promptsPending ? "Prompts pending" : "Sequence pending";
    return {
      mismatchMessage: "",
      checkpointHint:
        `${what} (cleared). Click 🚩 to reload and resume checkpoint [${step}/${total}].`,
    };
  }
  if (check && !check.valid && !(check.needsConfirm && confirmed)) {
    return { mismatchMessage: check.reason || "", checkpointHint: "" };
  }
  return { mismatchMessage: "", checkpointHint: "" };
}

// --- Checkpoint protocol ---

export function canSaveCheckpoint({
  mode = "IDLE",
  interrupted = false,
  finished = false,
  manualStepped = false,
  hasCheckpoint = false,
  promptInFlight = false,
  hold = false,
  total = 0,
  completed = 0,
} = {}) {
  if (hasCheckpoint) return { ok: false, reason: "A checkpoint already exists; load it or Reset first." };
  if (mode !== "IDLE" || promptInFlight) return { ok: false, reason: "Wait for the current run to stop before saving a checkpoint." };
  if (hold) return { ok: false, reason: "Release Hold before saving a checkpoint." };
  if (Math.max(0, int(total)) <= 0) return { ok: false, reason: "Load a sequence before saving a checkpoint." };
  if (manualStepped) {
    return { ok: false, reason: "Manual Prev/Next positioning cannot be saved as a checkpoint; run the queue and Interrupt, or finish the batch." };
  }
  const done = Boolean(finished) || (int(total) > 0 && int(completed) >= int(total));
  if (!interrupted && !done) {
    return { ok: false, reason: "Checkpoints can only be saved after Interrupt or after the batch finishes." };
  }
  return { ok: true, reason: "" };
}

export function resumeStartIndex(checkpoint, total = 0) {
  const safeTotal = Math.max(0, int(total || checkpoint?.total));
  const index = Math.max(0, int(checkpoint?.index));
  if (safeTotal <= 0) return { startIndex: 0, done: true };
  if (index >= safeTotal) return { startIndex: safeTotal, done: true };
  return { startIndex: index + 1, done: false };
}

const checkpointIdOf = (checkpoint) =>
  str(checkpoint?.checkpoint_id || checkpoint?.checkpointId);

// Manifest identity for confirm memory: per-Loader directory + file signature.
export function checkpointManifestSignature(seqState = {}) {
  const sections = Array.isArray(seqState?.loaderSections) ? seqState.loaderSections : [];
  const parts = sections.length > 0
    ? sections.map((section) => [
        str(section?.node_uid || section?.nodeUid),
        normalizePath(section?.directory || ""),
        str(section?.signature) || sequenceSignature(section?.files || []),
      ].join("|"))
    : [sequenceSignature(seqState?.files || [])];
  return parts.join("\n");
}

// A user-confirmed graded match stays confirmed for that exact manifest;
// a later sequence change produces a new signature and warns again.
export class CheckpointConfirmMemory {
  constructor() {
    this.checkpointId = "";
    this.signature = "";
  }

  record(checkpoint, seqState) {
    this.checkpointId = checkpointIdOf(checkpoint);
    this.signature = checkpointManifestSignature(seqState);
    return Boolean(this.checkpointId && this.signature);
  }

  isConfirmed(checkpoint, seqState) {
    return Boolean(
      this.checkpointId &&
      this.signature &&
      this.checkpointId === checkpointIdOf(checkpoint) &&
      this.signature === checkpointManifestSignature(seqState),
    );
  }

  clear() {
    this.checkpointId = "";
    this.signature = "";
  }

  // Snapshot form; empty when nothing was confirmed.
  serialize() {
    return this.checkpointId && this.signature
      ? { checkpoint_id: this.checkpointId, signature: this.signature }
      : null;
  }

  restore(saved) {
    const confirm = obj(saved);
    this.checkpointId = str(confirm.checkpoint_id || confirm.checkpointId);
    this.signature = str(confirm.signature);
    return Boolean(this.checkpointId && this.signature);
  }
}

// One-shot resume authorization for one Queuer; the flag, a fresh save, or a reopen restore arms it.
export class CheckpointResumeArm {
  constructor() {
    this.checkpointId = "";
    this.armed = false;
    this.epoch = 0;
    this.loadSeq = 0;
  }

  // Arming bumps the epoch so restore loads started earlier can never disarm it.
  arm(checkpoint) {
    this.checkpointId = checkpointIdOf(checkpoint);
    this.armed = true;
    this.epoch += 1;
    return this.epoch;
  }

  // Disarming keeps the checkpoint unless cleared, so the flag can arm it again.
  disarm({ clearCheckpoint = false } = {}) {
    this.armed = false;
    if (clearCheckpoint) this.checkpointId = "";
    this.epoch += 1;
    return this.epoch;
  }

  // A reopen or switch restore shows the checkpoint and arms Queue All to resume it directly.
  noteRestoreLoaded(checkpoint) {
    this.arm(checkpoint);
  }

  // The arm only ever applies to the exact checkpoint it was armed for.
  isArmedFor(checkpoint) {
    return Boolean(
      checkpoint && this.armed && this.checkpointId === checkpointIdOf(checkpoint),
    );
  }

  // Queue All consumes the arm once; the next run needs the flag again.
  consumeForQueueStart(checkpoint, total = 0) {
    const resume = this.isArmedFor(checkpoint);
    const plan = resume
      ? resumeStartIndex(checkpoint, total)
      : { startIndex: 1, done: false };
    const completed = resume
      ? Math.max(
          0,
          Math.min(
            Math.max(0, int(total || checkpoint?.total)),
            int(checkpoint?.completed ?? checkpoint?.completed_count),
          ),
        )
      : 0;
    // Even a fresh start invalidates restore loads begun before the click.
    this.disarm();
    return { resume, startIndex: plan.startIndex, done: plan.done, completed };
  }

  // Each restore load captures the epoch; explicit user actions invalidate it.
  beginRestoreLoad() {
    this.loadSeq += 1;
    return { seq: this.loadSeq, epoch: this.epoch };
  }

  // Only the latest load from the current epoch may apply its result.
  restoreLoadIsCurrent(token) {
    return Boolean(
      token && token.seq === this.loadSeq && token.epoch === this.epoch,
    );
  }
}

// Restore display decision: a checkpoint arms resume, interrupted progress only shows, else fresh.
export function queuerRestorePlan({ checkpoint = null, interrupted = null } = {}) {
  if (checkpoint && typeof checkpoint === "object") {
    const total = Math.max(0, int(checkpoint.total));
    // Index zero is a real restored cursor and survives the round trip.
    const index = Math.max(0, Math.min(total || int(checkpoint.index), int(checkpoint.index)));
    const completed = Math.max(
      0,
      Math.min(total || index, int(checkpoint.completed ?? checkpoint.completed_count)),
    );
    return { source: "checkpoint", index, completed, total, hasCheckpoint: true, armed: true };
  }
  const view = obj(interrupted);
  const total = Math.max(0, int(view.total));
  const index = Math.max(0, Math.min(total || int(view.index), int(view.index)));
  if (total > 0 || index > 0) {
    const completed = Math.max(
      0,
      Math.min(total || index, int(view.completedCount ?? view.completed_count ?? view.completed)),
    );
    return { source: "interrupted", index, completed, total, hasCheckpoint: false, armed: false };
  }
  return { source: "fresh", index: 0, completed: 0, total: 0, hasCheckpoint: false, armed: false };
}

// Non-empty Queuer progress already on the node: completed or interrupted
// work, a held frame, a checkpoint, or a restored cursor past the start.
export function queuerProgressIsNonEmpty(state = {}) {
  const view = obj(state);
  return Boolean(
    int(view.completedCount ?? view.completed_count ?? view.completed) > 0 ||
      int(view.index) > 0 ||
      view.interrupted === true ||
      view.isFinished === true ||
      view.is_finished === true ||
      view.hold === true ||
      (view.checkpoint && typeof view.checkpoint === "object"),
  );
}

// A restore re-read (remount, configure refire, wheel zoom rebuilding the
// node DOM) must never regress live or interrupted progress: a section or
// checkpoint miss, or an older checkpoint behind the current cursor,
// leaves the existing state untouched. Explicit flag restore and Reset
// do not pass through here.
export function queuerRestoreWouldRegress(existing = {}, incoming = null) {
  if (!queuerProgressIsNonEmpty(existing)) return false;
  if (!incoming || typeof incoming !== "object") return true;
  const view = obj(existing);
  const next = obj(incoming);
  const existingCompleted = int(view.completedCount ?? view.completed_count ?? view.completed);
  const incomingCompleted = int(next.completedCount ?? next.completed_count ?? next.completed);
  const existingIndex = int(view.index);
  const incomingIndex = int(next.index);
  const existingTotal = int(view.total);
  const incomingTotal = int(next.total);
  if (incomingTotal <= 0 && incomingIndex <= 0 && incomingCompleted <= 0) return true;
  return (
    incomingCompleted < existingCompleted ||
    (incomingIndex > 0 && incomingIndex < existingIndex && incomingCompleted <= existingCompleted) ||
    (existingTotal > 0 && incomingTotal > 0 && incomingTotal < existingTotal &&
      incomingCompleted <= existingCompleted)
  );
}

// Rescan only calibrates queue bounds; it never loads a checkpoint.
export function calibrateRescan({ slotCounts = [0, 0, 0, 0, 0], total = 0, index = 0, completed = 0 } = {}) {
  const slots = [0, 1, 2, 3, 4].map((i) => Math.max(0, int(slotCounts[i])));
  const safeTotal = Math.max(0, int(total)) || Math.max(0, ...slots);
  return {
    slotCounts: slots,
    total: safeTotal,
    index: safeTotal > 0 ? Math.max(0, Math.min(int(index), safeTotal)) : 0,
    completed: safeTotal > 0 ? Math.max(0, Math.min(int(completed), safeTotal)) : 0,
  };
}

// --- Version lock and write queue ---

export function checkExpectedVersion(doc, expectedVersion) {
  if (expectedVersion == null) return { ok: true, version: Math.max(0, int(doc?.version)) };
  const current = Math.max(0, int(doc?.version));
  return int(expectedVersion, -1) === current
    ? { ok: true, version: current }
    : { ok: false, version: current, reason: "Snapshot changed in another tab or window." };
}

export class WriteQueue {
  constructor() {
    this._tail = Promise.resolve();
    this._pending = 0;
  }

  enqueue(task) {
    this._pending += 1;
    const run = this._tail.then(() => task(), () => task());
    this._tail = run.then(() => { this._pending -= 1; }, () => { this._pending -= 1; });
    return run;
  }

  get pending() {
    return this._pending;
  }
}
