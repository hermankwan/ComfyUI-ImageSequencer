// © 2027 Herman Kwan | Released under the MIT License
// web/js/nodes/saver_logic.js
// State merge, widget sync, field config, and member snapshot restore for ImageSeqSaver.
// @layer engine+controller
// @version v1.1.3.20261231.1 | @date 2026-12-31 | Every widget carries its own tooltip

import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";
import {
  HUB_EVENTS,
  HUB_RESTORE_MODES,
  HUB_SECTIONS,
  buildNodeStateKey,
  captureSavedWorkflowViewState,
  clearReloadTransientState,
  clearSavedWorkflowViewState,
  clearSnapshotSectionState,
  consumeExplicitCheckpointResume,
  ensureNodeInstanceUid,
  findActiveQueuerNode,
  getWorkflowRestoreMode,
  loadCheckpointSnapshot,
  applyCheckpointMemberParamsToNode,
  attachMemberParamWatchers,
  loadNodeCheckpointState,
  markExecutedConsumed,
  promptBelongsToNode,
  takeBufferedExecuted,
  promptClaims,
  unwrapEnvelope,
  readSnapshotSectionState,
  syncMemberParams,
  resolveWorkflowIdentity,
  scheduleGraphIdentityReconcile,
  restoreSavedWorkflowViewState,
  writeReloadTransientState,
  writeSaverSectionState,
} from "../core/hub.js";
import { readNodeUid, readWorkflowUid } from "../core/identity.js";
import { isMemberNode } from "../core/membership.js";
import {
  migrateLegacyInterface,
  migrateSaverWidgetValues,
} from "../core/interface_migration.js";
import {
  lookupPromptEntryFast,
  promptEntryBelongsToNode,
  promptIdFromEvent,
} from "../core/envelope.js";
import { apiPost, comfyGetJson, saverExists, saverInfofields, saverOpenFolder } from "../core/api.js";
import {
  EMBED_TEXT_TOOLTIP,
  SAVER_TAB_PROPERTY,
  effectiveSaverCounterNext,
  lastSavedFilename,
  normalizeSaverTab,
  resolveSaverTabRestore,
  setupSaverUI,
} from "./saver_ui.js";

// --- Constants & Field Definitions ---

const SAVER_SNAP_STORAGE_PREFIX = "iseq_saver_snap_v1:";
const SAVER_RESTART_FALLBACK_PREFIX = "iseq_saver_restart_v1:";
const DEFAULT_UNSAVED_WORKFLOW_NAME = "Unsaved Workflow";
const HISTORY_LIMIT = 300;
const DEFAULT_PREFIX = "images/%date/%source_folder";
const SOURCE_LABEL_PROPERTY = "iseq_source_label";
const HOLD_PROPERTY = "iseq_saver_hold";

const ALL_IMAGE_DEFS = [
  { key: "file_name", label: "Name" },
  { key: "file_type", label: "Type" },
  { key: "location", label: "Location" },
  { key: "full_path", label: "Full Path" },
  { key: "resolution", label: "Resolution" },
  { key: "file_size", label: "Size" },
  { key: "created", label: "Created" },
  { key: "color_mode", label: "Color Mode" },
];

const ALL_STATUS_DEFS = [
  { key: "status_text", label: "Last" },
  { key: "saved_count", label: "Saved" },
  { key: "skipped_count", label: "Skipped" },
  { key: "completed_count", label: "Completed" },
  { key: "completed_text", label: "Progress" },
  { key: "index", label: "Index" },
  { key: "counter", label: "Counter" },
  { key: "total_text", label: "Total" },
  { key: "overwrite_mode", label: "Mode" },
  { key: "format", label: "Format" },
  { key: "quality", label: "Quality" },
  { key: "save_workflow", label: "Workflow" },
  { key: "extra_info", label: "Extra" },
];

const DEFAULT_ENABLED_MAP = {
  file_name: true,
  file_type: true,
  location: true,
  full_path: false,
  resolution: true,
  file_size: true,
  created: true,
  color_mode: false,
  status_text: true,
  saved_count: true,
  skipped_count: true,
  completed_count: false,
  completed_text: true,
  index: false,
  counter: true,
  total_text: false,
  overwrite_mode: false,
  format: false,
  quality: false,
  save_workflow: false,
  extra_info: false,
};

// --- Formatting & Payload Helpers ---

function clampCompleted(count, total) {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  const safeTotal = Math.max(0, Math.floor(Number(total) || 0));
  return safeTotal > 0 ? Math.min(safeTotal, safeCount) : safeCount;
}

function normalizePathText(raw) {
  const s = String(raw || "").trim().replace(/\\/g, "/");
  return typeof s.normalize === "function" ? s.normalize("NFC") : s;
}

// Illegal filename characters become underscores so the preview matches the saved name.
function sanitizePathSegment(raw) {
  return String(raw ?? "").replace(/[<>:"|?*\r\n]/g, "_").trim();
}

function historyEntryKey(entry) {
  return `${Math.max(1, Math.floor(Number(entry?.step) || 1))}:${Math.max(0, Math.floor(Number(entry?.sub) || 0))}`;
}

// History entries are canonical step plus sub-index records capped at the newest limit.
function normalizeHistoryEntry(raw, fallbackStep = 1) {
  if (!raw || typeof raw !== "object") return null;
  const fullPath = normalizePathText(raw.fullPath || raw.full_path || raw.path || "");
  const fileName = String(raw.fileName || raw.file_name || raw.filename || raw.name || "").trim()
    || (fullPath ? fullPath.split("/").pop() : "");
  if (!fileName && !fullPath) return null;
  const step = Math.max(1, Math.floor(Number(raw.step ?? raw.step_index ?? raw.stepIndex ?? fallbackStep) || fallbackStep));
  const sub = Math.max(0, Math.floor(Number(raw.sub ?? raw.sub_index ?? raw.subIndex ?? 0) || 0));
  const location = normalizePathText(raw.location || raw.dir || raw.output_dir || "")
    || (fullPath.includes("/") ? fullPath.slice(0, fullPath.lastIndexOf("/")) : "");
  const savedAtRaw = Number(raw.savedAt ?? raw.saved_at ?? raw.timestamp ?? raw.time_ms ?? 0) || 0;
  const savedAt = savedAtRaw > 0
    ? Math.floor(savedAtRaw)
    : Math.max(0, Date.parse(String(raw.saved_at || raw.created || "")) || 0);
  return {
    seq: Math.max(0, Math.floor(Number(raw.seq) || 0)),
    step,
    sub,
    fileName,
    filename: fileName,
    fileType: String(raw.fileType || raw.file_type || "").trim() || inferFileTypeFromName(fileName, ""),
    location,
    fullPath,
    path: fullPath,
    resolution: String(raw.resolution || (raw.width && raw.height ? `${raw.width} x ${raw.height} pixels` : "")).trim(),
    fileSize: String(raw.fileSize || raw.file_size || (raw.size_bytes ? `${raw.size_bytes} bytes` : "")).trim(),
    created: String(raw.created || "").trim(),
    colorMode: String(raw.colorMode || raw.color_mode || "").trim(),
    status: String(raw.status || "saved").trim().toLowerCase() === "skipped" ? "skipped" : "saved",
    savedAt,
    missing: raw.missing === true,
  };
}

function normalizeHistoryList(raw) {
  const list = Array.isArray(raw)
    ? raw.map((entry, i) => normalizeHistoryEntry(entry, i + 1))
    : raw && typeof raw === "object"
      ? Object.entries(raw).map(([key, entry]) => normalizeHistoryEntry(entry, Number(key) || 1))
      : [];
  const byKey = new Map();
  for (const entry of list.filter(Boolean)) byKey.set(historyEntryKey(entry), entry);
  const sorted = [...byKey.values()].sort((a, b) => a.step - b.step || a.sub - b.sub);
  // Legacy entries take their position; stored seq values stay authoritative
  // unless a merge produced duplicates, which renumber in step order.
  const seqs = sorted.map((entry) => entry.seq).filter(Boolean);
  if (new Set(seqs).size !== seqs.length) {
    sorted.forEach((entry, i) => { entry.seq = i + 1; });
  } else {
    let nextSeq = 1;
    for (const entry of sorted) {
      if (!entry.seq) entry.seq = nextSeq;
      nextSeq = Math.max(nextSeq, entry.seq + 1);
    }
  }
  return sorted.slice(-HISTORY_LIMIT);
}

// The legacy per-step map keeps the last sub-frame of each step for checkpoint collectors.
function historyByIndexFromList(history) {
  const map = {};
  for (const entry of normalizeHistoryList(history)) map[String(entry.step)] = entry;
  return map;
}

const PREVIEW_TOOLTIP = [
  "Example save path (relative to the ComfyUI output folder).",
  "%source_folder = source folder label (checkpoint label on resume)",
  "%filename = source file stem, %suffix = suffix widget",
  "%index = Queuer step, %counter / %counter<N> = auto counter (0 disables it)",
  "%date / %time = save date and time; illegal characters become _",
].join("\n");

function pad2(n) { return String(n).padStart(2, "0"); }

// The preview mirrors backend template rules with placeholders for unknown source values.
function buildPathPreview(widgets = {}, state = {}) {
  const now = new Date();
  const sysDate = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const time = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  // %date is always today; the prefix decides whether a date layer
  // exists (images/%date/%source_folder) or not (videos/%source_folder).
  const date = sysDate;
  const sourceName = String(state.sourceName || "").trim();
  const sourceStem = sourceName ? sourceName.replace(/\.[^.]+$/, "") : "filename";
  const sourceExt = sourceName.includes(".") ? sourceName.split(".").pop().toLowerCase() : "";
  const sourceFolder = sanitizePathSegment(state.sourceLabel || state.sourceFolder || "") ||
    (state.sourceLabelKnown ? "" : "source_folder");
  const index = Math.max(0, Math.floor(Number(widgets.index ?? state.index) || 0));
  const counter = Math.max(0, Math.floor(Number(widgets.counter ?? state.counter) || 0));
  let suffix = sanitizePathSegment(widgets.suffix || "");
  if (suffix && !suffix.startsWith("_") && !suffix.startsWith("-")) suffix = `_${suffix}`;
  const expand = (text) => String(text || "")
    .replaceAll("%source_folder", sourceFolder)
    .replaceAll("%filename", sanitizePathSegment(sourceStem) || "filename")
    .replaceAll("%suffix", suffix)
    .replaceAll("%index", String(index))
    .replaceAll("%date", date)
    .replaceAll("%time", time)
    .replace(/%counter(?:<(\d+)>)?/g, (_, pad) => (counter > 0 ? String(counter).padStart(Number(pad) || 0, "0") : ""));
  const prefixParts = expand(widgets.prefix ?? DEFAULT_PREFIX)
    .replace(/\\/g, "/").split("/")
    .map((part) => sanitizePathSegment(part))
    .filter((part) => part && part !== "." && part !== "..");
  const template = String(widgets.filename_template || "%filename%suffix").trim() || "%filename%suffix";
  const hasCounterToken = /%counter(?:<\d+>)?/.test(template);
  let stem = sanitizePathSegment(expand(template).replace(/\\/g, "/").split("/").pop());
  stem = stem || "output";
  if (counter > 0 && !hasCounterToken) stem = `${stem}_${String(counter).padStart(4, "0")}`;
  const format = String(widgets.format || "original").trim().toLowerCase();
  const ext = format !== "original" ? format : (["png", "jpg", "jpeg", "webp"].includes(sourceExt) ? sourceExt : "png");
  const root = normalizePathText(state.outputRoot || "").replace(/\/+$/, "");
  const relative = [...prefixParts, `${stem}.${ext}`].join("/");
  return {
    path: root ? `${root}/${relative}` : `output/${relative}`,
    tooltip: PREVIEW_TOOLTIP,
    ext,
  };
}

function formatFileCountOrNA(count, naText = "n/a") {
  const num = Number(count);
  if (!Number.isFinite(num) || num <= 0) return naText;
  const n = Math.floor(num);
  return n === 1 ? "1 file" : `${n} files`;
}


function inferFileTypeFromName(name, naText = "n/a") {
  const clean = String(name || "").trim();
  const dotIdx = clean.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx >= clean.length - 1) return naText;
  const ext = clean.slice(dotIdx).toLowerCase();
  const label = ext === ".jpg" ? "JPEG" : ext.slice(1).toUpperCase();
  return `${label} File (${ext})`;
}

function extractImageMetaFromDetail(detail = {}, targetIndex = 0, naText = "n/a") {
  const idx = Math.max(0, Math.floor(Number(targetIndex) || 0));
  const files = Array.isArray(detail?.files) ? detail.files : null;
  const item = files && files[idx] && typeof files[idx] === "object" ? files[idx] : null;

  const rawPath = normalizePathText(
    detail?.image_path ||
      detail?.imagePath ||
      detail?.full_path ||
      detail?.fullPath ||
      item?.full_path ||
      item?.fullPath ||
      item?.path ||
      item?.image_path ||
      (typeof item === "string" ? item : "") ||
      "",
  );

  const rawName = String(
    detail?.file_name ||
      detail?.fileName ||
      item?.file_name ||
      item?.fileName ||
      item?.filename ||
      item?.name ||
      (rawPath ? rawPath.split("/").pop() : "") ||
      "",
  ).trim();

  const rawLoc = normalizePathText(
    detail?.location ||
      detail?.output_dir ||
      detail?.outputDir ||
      item?.location ||
      item?.dir ||
      (rawPath && rawPath.includes("/") ? rawPath.slice(0, rawPath.lastIndexOf("/")) : "") ||
      "",
  );

  if (!rawName && !rawPath && !rawLoc) return null;

  const fileName = rawName || naText;
  return {
    fileName,
    fileType:
      String(
        detail?.file_type || detail?.fileType || item?.file_type || item?.fileType || "",
      ).trim() ||
      (rawName ? inferFileTypeFromName(rawName, naText) : naText),
    location: rawLoc || naText,
    fullPath: rawPath || naText,
    lastPath: rawPath || "",
    resolution: String(detail?.resolution || item?.resolution || naText).trim() || naText,
    fileSize:
      String(
        detail?.file_size || detail?.fileSize || item?.file_size || item?.fileSize || naText,
      ).trim() || naText,
    created: String(detail?.created || item?.created || naText).trim() || naText,
    colorMode:
      String(
        detail?.color_mode || detail?.colorMode || item?.color_mode || item?.colorMode || naText,
      ).trim() || naText,
  };
}

function unwrapSnapshotRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const nested =
    raw.snapshot && typeof raw.snapshot === "object"
      ? raw.snapshot
      : raw.state && typeof raw.state === "object"
        ? raw.state
        : null;
  if (!nested) return { ...raw };
  return {
    ...raw,
    ...nested,
    lastImage: nested.lastImage || nested.last_image || raw.lastImage || raw.last_image,
    last_image: nested.last_image || nested.lastImage || raw.last_image || raw.lastImage,
    batchStats: nested.batchStats || nested.batch_stats || raw.batchStats || raw.batch_stats,
    batch_stats: nested.batch_stats || nested.batchStats || raw.batch_stats || raw.batchStats,
    historyByIndex:
      nested.historyByIndex || nested.history_by_index || raw.historyByIndex || raw.history_by_index,
    history_by_index:
      nested.history_by_index || nested.historyByIndex || raw.history_by_index || raw.historyByIndex,
  };
}

function hasMeaningfulSnapshotData(raw) {
  if (!raw || typeof raw !== "object") return false;
  const snap = unwrapSnapshotRecord(raw);
  if (!snap) return false;
  const last = snap.lastImage || snap.last_image || {};
  const hasLast = Boolean(
    String(
      last.filename ||
        last.fileName ||
        last.file_name ||
        last.fullPath ||
        last.full_path ||
        last.path ||
        "",
    ).trim(),
  );
  const hist = snap.historyByIndex || snap.history_by_index || snap.history || {};
  const hasHist = Object.values(hist).some(
    (rec) =>
      rec &&
      typeof rec === "object" &&
      String(rec.fileName || rec.file_name || rec.filename || rec.fullPath || rec.full_path || "").trim(),
  );
  if (hasLast || hasHist) return true;

  const batch = snap.batchStats || snap.batch_stats || snap.stats || {};
  const hasBatchProgress =
    Number(batch.completedCount ?? batch.completed_count ?? 0) > 0 ||
    Number(batch.savedCount ?? batch.saved_count ?? 0) > 0 ||
    Number(batch.currentIndex ?? batch.current_index ?? batch.index ?? 0) > 0 ||
    Number(batch.totalCount ?? batch.total_count ?? 0) > 0;
  if (hasBatchProgress) return true;

  const hasMetaFields = Boolean(
    String(
      snap.fileName ||
        snap.file_name ||
        snap.fullPath ||
        snap.full_path ||
        snap.lastPath ||
        "",
    ).trim(),
  );
  if (hasMetaFields) return true;

  return (
    Number(snap.completedCount ?? snap.completed_count ?? 0) > 0 ||
    Number(snap.index ?? 0) > 0 ||
    Number(snap.totalCount ?? snap.total_count ?? snap.totalBatchCount ?? snap.total ?? 0) > 0
  );
}

// --- Saver State Engine ---

export class SaverStateEngine {
  unwrapPayload(message) {
    if (!message || typeof message !== "object") return {};
    return message.output && typeof message.output === "object"
      ? { ...message.output, ...message }
      : message;
  }

  readText(src, key) {
    const val = src?.[key];
    if (Array.isArray(val) && val.length > 0) return String(val[0] ?? "").trim();
    return typeof val === "string" ? val.trim() : "";
  }

  readCount(src, key, fallback = 0) {
    const raw = Array.isArray(src?.[key]) ? src[key][0] : src?.[key];
    const num = Number(raw);
    return Number.isFinite(num) && num >= 0 ? Math.floor(num) : fallback;
  }

  buildItemsFromConfig(fieldCfg, stateValues, naText) {
    const enabledMap =
      fieldCfg?.fields && typeof fieldCfg.fields === "object"
        ? { ...DEFAULT_ENABLED_MAP, ...fieldCfg.fields }
        : DEFAULT_ENABLED_MAP;

    const pickList = (defs) => {
      const filtered = defs
        .filter((d) => enabledMap[d.key] === true)
        .map((d) => ({
          key: d.key,
          label: d.label,
          value: stateValues[d.key] ?? naText,
        }));
      return filtered.length > 0
        ? filtered
        : [{ key: defs[0].key, label: defs[0].label, value: stateValues[defs[0].key] ?? naText }];
    };

    return {
      imageItems: pickList(ALL_IMAGE_DEFS),
      statusItems: pickList(ALL_STATUS_DEFS),
    };
  }

  stateToFieldValues(state, naText) {
    const s = state || {};
    const totalBatchCount = Math.max(0, Math.floor(Number(s.totalBatchCount ?? 0) || 0));
    const completedCount = clampCompleted(
      s.completedCount ?? s.index ?? s.totalSaved ?? 0,
      totalBatchCount,
    );
    const effectiveTotal = totalBatchCount > 0 ? totalBatchCount : completedCount;

    return {
      file_name: s.fileName || naText,
      file_type: s.fileType || naText,
      location: s.location || naText,
      full_path: s.fullPath || s.lastPath || naText,
      resolution: s.resolution || naText,
      file_size: s.fileSize || naText,
      created: s.created || naText,
      color_mode: s.colorMode || naText,
      status_text: s.statusText && s.statusText !== naText ? s.statusText : naText,
      saved_count: String(Math.max(0, Math.floor(Number(s.savedCount) || 0))),
      skipped_count: String(Math.max(0, Math.floor(Number(s.skippedCount) || 0))),
      completed_count: String(completedCount),
      index: String(Math.max(0, Math.floor(Number(s.index) || 0))),
      counter: String(Math.max(0, Math.floor(Number(s.counter) || 0))),
      completed_text:
        totalBatchCount > 0
          ? `${completedCount} / ${totalBatchCount}`
          : formatFileCountOrNA(completedCount, naText),
      total_text:
        totalBatchCount > 0
          ? `${totalBatchCount} files`
          : s.totalText || formatFileCountOrNA(effectiveTotal, naText),
      overwrite_mode: s.overwriteMode || "unique",
      format: s.format || naText,
      quality: s.quality !== undefined && s.quality !== null ? String(s.quality) : "95",
      save_workflow: s.saveWorkflow || "Disabled",
      extra_info: s.extraInfo || naText,
    };
  }

  withItems(state, fieldCfg = null) {
    const naText = fieldCfg?.na_text || state?.naText || "n/a";
    const totalBatchCount = Math.max(0, Math.floor(Number(state?.totalBatchCount ?? 0) || 0));
    const clampedCompleted = clampCompleted(
      state?.completedCount ?? state?.index ?? state?.totalSaved ?? 0,
      totalBatchCount,
    );
    const history = normalizeHistoryList(
      Array.isArray(state?.history) && state.history.length
        ? state.history
        : state?.historyByIndex,
    );
    const normalizedState = {
      ...state,
      // Last derives from the History tail so a restored Status tab shows
      // the last saved file instead of a dropped transient status string.
      statusText: lastSavedFilename(history) || naText,
      history,
      historyByIndex: historyByIndexFromList(history),
      totalBatchCount,
      completedCount: clampedCompleted,
      totalSaved: clampedCompleted,
    };
    const fieldValues = this.stateToFieldValues(normalizedState, naText);
    const { imageItems, statusItems } = this.buildItemsFromConfig(
      fieldCfg,
      fieldValues,
      naText,
    );
    return { ...normalizedState, naText, imageItems, statusItems };
  }

  reapplyFieldConfig(prevState, fieldCfg) {
    return this.withItems(prevState || this.initialState(fieldCfg), fieldCfg);
  }

  initialState(fieldCfg = null) {
    const cfgObj =
      fieldCfg &&
      typeof fieldCfg === "object" &&
      !("na_text" in fieldCfg) &&
      !("fields" in fieldCfg)
        ? null
        : fieldCfg;
    const naText = typeof fieldCfg === "string" ? fieldCfg : cfgObj?.na_text || "n/a";

    return this.withItems(
      {
        naText,
        stateKey: "",
        checkpointId: "",
        isCheckpointResume: false,
        statusText: naText,
        savedCount: 0,
        completedCount: 0,
        totalBatchCount: 0,
        totalSaved: 0,
        fileName: naText,
        fileType: naText,
        location: naText,
        fullPath: naText,
        lastPath: "",
        resolution: naText,
        fileSize: naText,
        created: naText,
        colorMode: naText,
        history: [],
        historyByIndex: {},
        index: 0,
        counter: 0,
        skippedCount: 0,
        sourceName: "",
        sourceFolder: "",
        sourceLabel: "",
        sourceLabelKnown: false,
        outputRoot: "",
        holdActive: false,
        totalText: naText,
        overwriteMode: "unique",
        format: naText,
        quality: 95,
        saveWorkflow: "Disabled",
        extraInfo: "",
        updatedAt: 0,
      },
      cfgObj,
    );
  }

  selectHistoryEntryMeta(entry, naText = "n/a") {
    const rec = normalizeHistoryEntry(entry, entry?.step || 1);
    if (!rec) {
      return {
        fileName: naText, fileType: naText, location: naText, fullPath: naText,
        lastPath: "", resolution: naText, fileSize: naText, created: naText, colorMode: naText,
      };
    }
    return {
      fileName: rec.fileName || naText,
      fileType: rec.fileType || inferFileTypeFromName(rec.fileName, naText),
      location: rec.location || naText,
      fullPath: rec.fullPath || naText,
      lastPath: rec.fullPath || "",
      resolution: rec.resolution || naText,
      fileSize: rec.fileSize || naText,
      created: rec.created || naText,
      colorMode: rec.colorMode || naText,
    };
  }

  selectImageMetaForIndex(state, targetIndex, naText = "n/a") {
    const step = Math.max(1, Math.floor(Number(targetIndex) || 1));
    const history = normalizeHistoryList(
      Array.isArray(state?.history) && state.history.length ? state.history : state?.historyByIndex,
    );
    const rec = [...history].reverse().find((entry) => entry.step === step) || null;
    return this.selectHistoryEntryMeta(rec, naText);
  }

  // The persisted section is canonical v2 plus counter and source label for resume.
  toPersistedSnapshot(state, extra = {}) {
    const s = state || this.initialState();
    const totalBatchCount = Math.max(0, Math.floor(Number(s.totalBatchCount ?? 0) || 0));
    const currentIndex = Math.max(0, Math.floor(Number(s.index ?? 0) || 0));
    const completedCount = clampCompleted(s.completedCount ?? currentIndex, totalBatchCount);
    const savedCount = Math.max(0, Math.floor(Number(s.savedCount ?? 0) || 0));
    const skippedCount = Math.max(0, Math.floor(Number(s.skippedCount ?? 0) || 0));
    const counter = Math.max(0, Math.floor(Number(s.counter ?? 0) || 0));
    const fullPath = s.lastPath || (s.fullPath && s.fullPath !== s.naText ? s.fullPath : "");
    const dir = s.location && s.location !== s.naText ? s.location : "";
    const fileName = s.fileName && s.fileName !== s.naText ? s.fileName : "";
    const history = normalizeHistoryList(
      Array.isArray(s.history) && s.history.length ? s.history : s.historyByIndex,
    ).map((entry) => ({
      seq: entry.seq,
      step: entry.step,
      sub: entry.sub,
      filename: entry.fileName,
      path: entry.fullPath,
      full_path: entry.fullPath,
      status: entry.status,
      resolution: entry.resolution,
      file_size: entry.fileSize,
      created: entry.created,
      saved_at: entry.savedAt,
    }));
    const stats = {
      completed: completedCount,
      saved: savedCount,
      skipped: skippedCount,
      completed_count: completedCount,
      saved_count: savedCount,
      skipped_count: skippedCount,
      current_index: currentIndex,
      total_count: totalBatchCount,
      counter,
      overwrite_mode: s.overwriteMode || "unique",
      format: s.format || "n/a",
      quality: Number(s.quality ?? 95) || 95,
      status: extra.status || "idle",
    };
    return {
      stateKey: extra.stateKey || s.stateKey || "",
      checkpointId: extra.checkpointId || s.checkpointId || "",
      isCheckpointResume: Boolean(extra.isCheckpointResume ?? s.isCheckpointResume),
      active_tab: normalizeSaverTab(extra.activeTab || s.activeTab),
      output_dir: dir,
      outputDir: dir,
      source_label: s.sourceLabel || s.sourceFolder || "",
      counter,
      stats,
      history,
      history_by_index: historyByIndexFromList(history),
      historyByIndex: historyByIndexFromList(history),
      last_image: {
        filename: fileName,
        fileName,
        full_path: fullPath,
        fullPath,
        path: fullPath,
        location: dir,
        resolution: s.resolution && s.resolution !== s.naText ? s.resolution : "",
        file_size: s.fileSize && s.fileSize !== s.naText ? s.fileSize : "",
        fileSize: s.fileSize && s.fileSize !== s.naText ? s.fileSize : "",
        created: s.created && s.created !== s.naText ? s.created : "",
        step_index: currentIndex,
      },
      batchStats: {
        totalCount: totalBatchCount,
        completedCount,
        savedCount,
        skippedCount,
        currentIndex,
        counter,
        statusText: s.statusText || "n/a",
        overwriteMode: s.overwriteMode || "unique",
        format: s.format || "n/a",
        quality: Number(s.quality ?? 95) || 95,
        saveWorkflow: s.saveWorkflow || "Disabled",
        extraInfo: s.extraInfo || "",
        status: extra.status || "idle",
      },
      updatedAt: Number(s.updatedAt) || Date.now(),
    };
  }

  fromPersistedSnapshot(snapshot, prevState = null, fieldCfg = null) {
    if (!snapshot || typeof snapshot !== "object") return null;
    const unwrapped = unwrapSnapshotRecord(snapshot);
    if (!unwrapped) return null;

    const base = prevState || this.initialState(fieldCfg);
    const naText = fieldCfg?.na_text || base.naText || "n/a";
    const lastImg =
      unwrapped.lastImage && typeof unwrapped.lastImage === "object"
        ? unwrapped.lastImage
        : unwrapped.last_image && typeof unwrapped.last_image === "object"
          ? unwrapped.last_image
          : {};
    const batch =
      unwrapped.batchStats && typeof unwrapped.batchStats === "object"
        ? unwrapped.batchStats
        : unwrapped.batch_stats && typeof unwrapped.batch_stats === "object"
          ? unwrapped.batch_stats
          : unwrapped.stats && typeof unwrapped.stats === "object"
            ? unwrapped.stats
            : {};

    const totalBatchCount = Math.max(
      0,
      Math.floor(
        Number(
          batch.totalCount ??
            batch.total_count ??
            unwrapped.totalBatchCount ??
            unwrapped.totalCount ??
            unwrapped.total_count ??
            unwrapped.total ??
            base.totalBatchCount ??
            0,
        ) || 0,
      ),
    );

    const targetIndex = Math.max(
      0,
      Math.floor(
        Number(
          unwrapped.index ??
            batch.currentIndex ??
            batch.current_index ??
            batch.index ??
            lastImg.stepIndex ??
            lastImg.step_index ??
            base.index ??
            0,
        ) || 0,
      ),
    );

    const rawCompleted =
      batch.completedCount ??
      batch.completed_count ??
      unwrapped.completedCount ??
      unwrapped.completed_count ??
      targetIndex;
    const completedCount = clampCompleted(rawCompleted, totalBatchCount);

    // Snapshot entries win per step key (frozen checkpoint values stay
    // authoritative), but live-only entries survive a restore race instead
    // of being silently dropped.
    const rawHistory = Array.isArray(unwrapped.history)
      ? unwrapped.history
      : unwrapped.historyByIndex || unwrapped.history_by_index || unwrapped.history || null;
    let history = rawHistory
      ? normalizeHistoryList([
          ...normalizeHistoryList(base.history),
          ...normalizeHistoryList(rawHistory),
        ])
      : normalizeHistoryList(base.history);
    const fullPath = normalizePathText(
      lastImg.fullPath ||
        lastImg.full_path ||
        lastImg.path ||
        unwrapped.fullPath ||
        unwrapped.full_path ||
        unwrapped.path ||
        "",
    );
    const rawName = String(
      lastImg.filename ||
        lastImg.fileName ||
        lastImg.file_name ||
        unwrapped.fileName ||
        unwrapped.file_name ||
        (fullPath ? fullPath.split("/").pop() : "") ||
        "",
    ).trim();
    const rawType = String(
      lastImg.fileType ||
        lastImg.file_type ||
        unwrapped.fileType ||
        unwrapped.file_type ||
        inferFileTypeFromName(rawName, "") ||
        "",
    ).trim();
    const rawLoc = normalizePathText(
      lastImg.dir ||
        lastImg.location ||
        unwrapped.outputDir ||
        unwrapped.output_dir ||
        unwrapped.location ||
        (fullPath && fullPath.includes("/") ? fullPath.slice(0, fullPath.lastIndexOf("/")) : "") ||
        "",
    );
    const rawRes = String(
      lastImg.resolution || unwrapped.resolution || "",
    ).trim();
    const rawSize = String(
      lastImg.fileSize || lastImg.file_size || unwrapped.fileSize || unwrapped.file_size || "",
    ).trim();
    const rawCreated = String(lastImg.created || unwrapped.created || "").trim();
    const rawColorMode = String(
      lastImg.colorMode ||
        lastImg.color_mode ||
        unwrapped.colorMode ||
        unwrapped.color_mode ||
        "",
    ).trim();

    // Legacy snapshots without any history synthesize one entry from
    // last_image; a non-empty history missing the target step means that
    // step simply was not saved here, never fabricate a duplicate record.
    if ((rawName || fullPath) && history.length === 0) {
      const lastEntry = normalizeHistoryEntry({
        step: Math.max(1, targetIndex), fileName: rawName, fileType: rawType,
        location: rawLoc, fullPath, resolution: rawRes, fileSize: rawSize,
        created: rawCreated, colorMode: rawColorMode,
      }, Math.max(1, targetIndex));
      if (lastEntry) history = normalizeHistoryList([...history, lastEntry]);
    }
    const historyByIndex = historyByIndexFromList(history);

    const histMeta = history.length
      ? this.selectImageMetaForIndex({ ...base, history }, Math.max(1, targetIndex), naText)
      : null;

    const hasValidHistMeta = Boolean(
      histMeta && (histMeta.fileName !== naText || histMeta.fullPath !== naText),
    );

    const stepMeta = hasValidHistMeta
      ? histMeta
      : {
          fileName:
            rawName || (base.fileName && base.fileName !== naText ? base.fileName : naText),
          fileType:
            rawType || (rawName ? inferFileTypeFromName(rawName, naText) : base.fileType || naText),
          location:
            rawLoc || (base.location && base.location !== naText ? base.location : naText),
          fullPath:
            fullPath || (base.fullPath && base.fullPath !== naText ? base.fullPath : naText),
          lastPath: fullPath || base.lastPath || "",
          resolution:
            rawRes || (base.resolution && base.resolution !== naText ? base.resolution : naText),
          fileSize:
            rawSize || (base.fileSize && base.fileSize !== naText ? base.fileSize : naText),
          created:
            rawCreated || (base.created && base.created !== naText ? base.created : naText),
          colorMode:
            rawColorMode ||
            (base.colorMode && base.colorMode !== naText ? base.colorMode : naText),
        };

    const nextCkptId = String(
      unwrapped.checkpointId || unwrapped.checkpoint_id || base.checkpointId || "",
    );

    return this.withItems(
      {
        ...base,
        naText,
        history,
        historyByIndex,
        sourceLabel: String(unwrapped.source_label || unwrapped.sourceLabel || base.sourceLabel || ""),
        sourceFolder: String(unwrapped.source_label || unwrapped.sourceLabel || base.sourceFolder || ""),
        stateKey: String(
          unwrapped.stateKey || unwrapped.state_key || unwrapped.saverStateKey || base.stateKey || "",
        ),
        checkpointId: nextCkptId,
        isCheckpointResume: Boolean(
          unwrapped.isCheckpointResume ??
            unwrapped.checkpoint_resumed ??
            unwrapped.checkpointResumed ??
            base.isCheckpointResume,
        ),
        statusText:
          String(
            batch.statusText ||
              batch.status_text ||
              unwrapped.statusText ||
              unwrapped.status_text ||
              "",
          ).trim() || naText,
        savedCount: Math.max(
          0,
          Math.floor(
            Number(
              batch.savedCount ??
                batch.saved_count ??
                batch.saved ??
                completedCount ??
                base.savedCount ??
                0,
            ) || 0,
          ),
        ),
        completedCount,
        totalBatchCount,
        totalSaved: completedCount,
        ...stepMeta,
        index: targetIndex,
        counter: Math.max(0, Math.floor(Number(batch.counter ?? unwrapped.counter ?? base.counter ?? 0) || 0)),
        skippedCount: Math.max(
          0,
          Math.floor(
            Number(batch.skippedCount ?? batch.skipped_count ?? batch.skipped ?? base.skippedCount ?? 0) || 0,
          ),
        ),
        totalText:
          totalBatchCount > 0
            ? `${totalBatchCount} files`
            : formatFileCountOrNA(completedCount, naText),
        overwriteMode: String(
          batch.overwriteMode || batch.overwrite_mode || base.overwriteMode || "unique",
        ),
        format: String(batch.format || base.format || naText),
        quality: Number(batch.quality ?? base.quality ?? 95) || 95,
        saveWorkflow: String(
          batch.saveWorkflow || batch.save_workflow || base.saveWorkflow || "Disabled",
        ),
        extraInfo: String(batch.extraInfo ?? batch.extra_info ?? base.extraInfo ?? "").trim(),
        updatedAt: Number(unwrapped.updatedAt ?? unwrapped.updated_at) || Date.now(),
      },
      fieldCfg,
    );
  }

  applyBatchContext(prevState, detail = {}, { isResume = false } = {}, fieldCfg = null) {
    const base = prevState || this.initialState(fieldCfg);
    const naText = fieldCfg?.na_text || base.naText || "n/a";
    const incomingTotal = Math.max(
      0,
      Math.floor(
        Number(
          detail.totalCount ??
            detail.total_count ??
            detail.total ??
            (Array.isArray(detail.files) ? detail.files.length : 0),
        ) || 0,
      ),
    );
    const hasExplicitIdx =
      detail.index !== undefined ||
      detail.startIndex !== undefined ||
      detail.resumeIndex !== undefined ||
      detail.startStep !== undefined;
    const rawIdx =
      detail.index ?? detail.startIndex ?? detail.resumeIndex ?? detail.startStep ?? 0;
    const startIdx = Math.max(0, Math.floor(Number(rawIdx) || 0));
    const nextKey = String(detail.stateKey || detail.state_key || base.stateKey || "");
    const nextCkpt = String(
      detail.checkpointId || detail.checkpoint_id || base.checkpointId || "",
    );

    if (isResume) {
      const resumedTotal =
        incomingTotal > 0
          ? incomingTotal
          : Math.max(0, Math.floor(Number(base.totalBatchCount || 0)));
      const hasExplicitCompleted =
        detail.completedCount !== undefined || detail.completed_count !== undefined;
      const explicitCompletedRaw = Number(
        detail.completedCount !== undefined ? detail.completedCount : detail.completed_count,
      );
      const hasStartStepOnly =
        detail.index === undefined &&
        detail.startIndex === undefined &&
        detail.resumeIndex === undefined &&
        detail.startStep !== undefined &&
        Number.isFinite(Number(detail.startStep)) &&
        Number(detail.startStep) >= 1;

      const nextIdx = hasExplicitIdx
        ? hasStartStepOnly
          ? Math.max(0, Math.floor(Number(detail.startStep)) - 1)
          : startIdx
        : Math.max(0, Math.floor(Number(base.index || 0)));

      const fallbackCompleted =
        hasStartStepOnly && !hasExplicitCompleted
          ? Math.max(0, Math.floor(Number(detail.startStep)) - 1)
          : nextIdx;

      const resumedCompleted = clampCompleted(
        hasExplicitCompleted && Number.isFinite(explicitCompletedRaw) && explicitCompletedRaw >= 0
          ? explicitCompletedRaw
          : fallbackCompleted,
        resumedTotal,
      );

      const history = normalizeHistoryList(base.history).filter((entry) => entry.step <= Math.max(1, nextIdx));
      const histForIdx = [...history].reverse().find((entry) => entry.step === Math.max(1, nextIdx)) || null;
      const extractedMeta = extractImageMetaFromDetail(detail, nextIdx, naText);
      const selectedHist = histForIdx
        ? this.selectImageMetaForIndex({ ...base, history }, Math.max(1, nextIdx), naText)
        : null;
      const hasValidSelectedHist = Boolean(
        selectedHist && (selectedHist.fileName !== naText || selectedHist.fullPath !== naText),
      );
      const hasValidExtracted = Boolean(
        extractedMeta && (extractedMeta.fileName !== naText || extractedMeta.fullPath !== naText),
      );

      const stepMeta = hasValidSelectedHist
        ? selectedHist
        : hasValidExtracted
          ? extractedMeta
          : {
              fileName: base.fileName || naText,
              fileType: base.fileType || naText,
              location: base.location || naText,
              fullPath: base.fullPath || naText,
              lastPath: base.lastPath || "",
              resolution: base.resolution || naText,
              fileSize: base.fileSize || naText,
              created: base.created || naText,
              colorMode: base.colorMode || naText,
            };

      return this.withItems(
        {
          ...base,
          naText,
          history,
          stateKey: nextKey,
          checkpointId: nextCkpt,
          isCheckpointResume: true,
          totalBatchCount: resumedTotal,
          completedCount: resumedCompleted,
          totalSaved: resumedCompleted,
          ...stepMeta,
          index: nextIdx,
          updatedAt: Date.now(),
        },
        fieldCfg,
      );
    }

    const isRepeatedParamRun =
      detail.hold === true ||
      detail.holdType === "last" || detail.holdType === "next" ||
      detail.holdMode === "last" ||
      detail.hold_mode === "last" ||
      detail.holdLast === true ||
      detail.isRepeatRun === true;
    const history = isRepeatedParamRun ? normalizeHistoryList(base.history) : [];
    const stepMeta =
      extractImageMetaFromDetail(detail, startIdx, naText) ||
      this.selectImageMetaForIndex({ ...base, history }, Math.max(1, startIdx), naText);

    const nextCompleted = isRepeatedParamRun
      ? clampCompleted(base.completedCount ?? startIdx, incomingTotal || base.totalBatchCount)
      : clampCompleted(startIdx, incomingTotal);

    return this.withItems(
      {
        ...this.initialState(fieldCfg),
        naText,
        history,
        savedCount: isRepeatedParamRun ? base.savedCount : 0,
        skippedCount: isRepeatedParamRun ? base.skippedCount : 0,
        counter: base.counter,
        sourceLabel: base.sourceLabel,
        sourceFolder: base.sourceFolder,
        stateKey: nextKey,
        checkpointId: nextCkpt,
        isCheckpointResume: false,
        totalBatchCount:
          incomingTotal > 0 ? incomingTotal : isRepeatedParamRun ? base.totalBatchCount : 0,
        completedCount: nextCompleted,
        totalSaved: nextCompleted,
        ...stepMeta,
        index: startIdx,
        overwriteMode: base.overwriteMode,
        format: base.format,
        quality: base.quality,
        saveWorkflow: base.saveWorkflow,
        updatedAt: Date.now(),
      },
      fieldCfg,
    );
  }

  // Executed payloads carry per-file entries; legacy payloads fall back to one primary entry.
  reduceExecutedState(prevState, message, fieldCfg = null, context = {}) {
    const base = prevState || this.initialState(fieldCfg);
    const src = this.unwrapPayload(message);
    const naText = fieldCfg?.na_text || this.readText(src, "na_text") || base.naText || "n/a";
    const member = context.member === true;
    const hold = context.hold === true || this.readText(src, "hold") === "true"
      || (Array.isArray(src.hold) && src.hold[0] === true);
    const rawIndex = this.readCount(src, "index", base.index ?? 0);
    const incomingTotal = this.readCount(src, "total_count", this.readCount(src, "batch_total", base.totalBatchCount || 0));
    const totalBatchCount = incomingTotal > 0 ? incomingTotal : Math.max(0, Math.floor(Number(base.totalBatchCount || 0)));
    const savedDelta = this.readCount(src, "delta_saved", this.readCount(src, "saved_delta", this.readCount(src, "saved_count", -1)));
    const skippedDelta = this.readCount(src, "delta_skipped", this.readCount(src, "skipped_delta", this.readCount(src, "skipped_count", 0)));
    // The prompt claim carries the dispatched Queuer step; tick tracking in
    // base.index is only a fallback, so a missed tick or a mid-run state
    // restore can never collapse distinct frames onto one history key.
    const claimStep = Math.floor(Number(context.step) || 0);
    const step = claimStep >= 1
      ? claimStep
      : member || hold
        ? Math.max(1, rawIndex || base.index || 1)
        : Math.max(1, Math.floor(Number(base.completedCount) || 0) + 1);
    const now = Date.now();
    const nestedItems = Array.isArray(src.history_items) && Array.isArray(src.history_items[0])
      ? src.history_items[0]
      : Array.isArray(src.history_items) ? src.history_items : [];
    const rawFiles = (Array.isArray(src.files) && src.files.length ? src.files : nestedItems)
      .filter((f) => f && typeof f === "object");
    let entries = rawFiles.map((file, sub) => normalizeHistoryEntry({
      ...file,
      step: claimStep >= 1 ? claimStep : (Number(file.step) > 0 ? file.step : step),
      sub: file.sub ?? file.sub_index ?? sub,
      savedAt: file.saved_at ?? file.savedAt ?? now,
      created: file.created || this.readText(src, "created"),
    }, step)).filter(Boolean);
    if (!entries.length) {
      const savedPath = normalizePathText(this.readText(src, "image_path") || this.readText(src, "text"));
      const fileName = this.readText(src, "file_name")
        || (savedPath ? savedPath.split("/").pop() : "");
      const onlySkipped = savedDelta === 0 && skippedDelta > 0;
      const entry = normalizeHistoryEntry({
        step,
        sub: 0,
        fileName,
        fileType: this.readText(src, "file_type"),
        location: this.readText(src, "location"),
        fullPath: this.readText(src, "full_path") || savedPath,
        resolution: this.readText(src, "resolution"),
        fileSize: this.readText(src, "file_size"),
        created: this.readText(src, "created"),
        colorMode: this.readText(src, "color_mode"),
        status: onlySkipped ? "skipped" : "saved",
        savedAt: now,
      }, step);
      if (entry && entry.fileName !== naText) entries = [entry];
    }
    const historyByKey = new Map(normalizeHistoryList(base.history).map((e) => [historyEntryKey(e), e]));
    let savedCount = Math.max(0, Math.floor(Number(base.savedCount) || 0));
    let skippedCount = Math.max(0, Math.floor(Number(base.skippedCount) || 0));
    // Global sequence numbers continue across runs; replacements keep theirs.
    let maxSeq = Math.max(0, ...[...historyByKey.values()].map((e) => e.seq || 0));
    for (const entry of entries) {
      const key = historyEntryKey(entry);
      const previous = historyByKey.get(key);
      entry.seq = previous?.seq || (maxSeq += 1);
      if (previous) {
        if (previous.status !== entry.status) {
          if (entry.status === "skipped") { savedCount = Math.max(0, savedCount - 1); skippedCount += 1; }
          else { skippedCount = Math.max(0, skippedCount - 1); savedCount += 1; }
        }
      } else if (entry.status === "skipped") skippedCount += 1;
      else savedCount += 1;
      historyByKey.set(key, entry);
    }
    // Without per-file entries, trust backend deltas for counts beyond the primary file.
    if (!rawFiles.length && entries.length === 1) {
      const extraSaved = Math.max(0, (savedDelta < 0 ? 1 : savedDelta) - (entries[0].status === "saved" ? 1 : 0));
      const extraSkipped = Math.max(0, skippedDelta - (entries[0].status === "skipped" ? 1 : 0));
      savedCount += extraSaved;
      skippedCount += extraSkipped;
    }
    const history = normalizeHistoryList([...historyByKey.values()]);
    const last = entries[entries.length - 1] || null;
    const meta = last ? this.selectHistoryEntryMeta(last, naText) : {
      fileName: base.fileName, fileType: base.fileType, location: base.location,
      fullPath: base.fullPath, lastPath: base.lastPath, resolution: base.resolution,
      fileSize: base.fileSize, created: base.created, colorMode: base.colorMode,
    };
    // Hold reruns replace the held frame without advancing batch progress.
    const completedCount = hold
      ? Math.floor(Number(base.completedCount) || 0)
      : member
        ? clampCompleted(Math.max(Math.floor(Number(base.completedCount) || 0), step), totalBatchCount)
        : Math.floor(Number(base.completedCount) || 0) + Math.max(1, entries.length);
    const counterUsed = this.readCount(src, "counter_used", this.readCount(src, "counter", base.counter ?? 0));
    const counterNext = this.readCount(src, "next_counter", this.readCount(src, "counter_next", -1));
    // The counter advances once per batch item when the backend does not report the next value.
    const counter = hold
      ? counterUsed
      : counterNext >= 0
        ? counterNext
        : counterUsed > 0 ? counterUsed + Math.max(1, entries.length) : 0;
    const sourceFolder = this.readText(src, "source_folder") || this.readText(src, "source_label") || base.sourceFolder || "";
    // Last is derived from the History tail in withItems, not status text.
    return this.withItems({
      ...base,
      naText,
      history,
      savedCount,
      skippedCount,
      completedCount,
      totalBatchCount,
      totalSaved: completedCount,
      ...meta,
      index: member || hold ? step : rawIndex,
      counter,
      counterUsed,
      holdActive: hold,
      sourceFolder,
      sourceLabel: this.readText(src, "source_label") || base.sourceLabel || sourceFolder,
      sourceName: this.readText(src, "source_name") || base.sourceName || "",
      outputRoot: this.readText(src, "output_root") || base.outputRoot || "",
      totalText: totalBatchCount > 0 ? `${totalBatchCount} files` : formatFileCountOrNA(completedCount, naText),
      overwriteMode: context.userOverwriteMode || this.readText(src, "overwrite_mode") || base.overwriteMode || "unique",
      format: this.readText(src, "format") || base.format || naText,
      quality: this.readCount(src, "quality", base.quality ?? 95),
      saveWorkflow: this.readText(src, "save_workflow") || base.saveWorkflow || "Disabled",
      extraInfo: this.readText(src, "extra_info") || base.extraInfo || "",
      updatedAt: now,
    }, fieldCfg);
  }
}

// --- Key Resolvers, Storage & Field Config ---

const saverEngine = new SaverStateEngine();

function getResolvedNodeId(node) {
  if (!node || node.id === undefined || node.id === null) return null;
  const raw = String(node.id).trim();
  if (!raw || raw === "-1") return null;
  const num = Number(raw);
  return Number.isFinite(num) && num < 0 ? null : raw;
}

function getExistingInstanceUid(node) {
  return readNodeUid(node, "saver");
}

function cacheSnapshotWorkflowName(node, docOrDetail) {
  if (!node || !docOrDetail || typeof docOrDetail !== "object") return "";
  const wfName = String(
    docOrDetail.workflow_name ||
      docOrDetail.workflowName ||
      docOrDetail.checkpoint?.workflow_name ||
      "",
  ).trim();
  if (wfName) {
    node._iseqSnapshotWorkflowName = wfName;
  }
  return wfName;
}

function resolveSaverWorkflowContext(node) {
  try {
    const wf =
      typeof resolveWorkflowIdentity === "function"
        ? resolveWorkflowIdentity(node, { createIfMissing: false }) || {}
        : {};
    const directName = String(wf.workflow_name || "").trim();
    const snapName = String(node?._iseqSnapshotWorkflowName || "").trim();
    return {
      workflow_name: directName || snapName || DEFAULT_UNSAVED_WORKFLOW_NAME,
      workflow_uid: String(wf.workflow_uid || "").trim(),
    };
  } catch (_) {
    return {
      workflow_name:
        String(node?._iseqSnapshotWorkflowName || "").trim() || DEFAULT_UNSAVED_WORKFLOW_NAME,
      workflow_uid: "",
    };
  }
}

function getSaverStateKey(node, explicitKey = "", { createUidIfMissing = true } = {}) {
  const uid = getExistingInstanceUid(node);
  if (uid) return uid;
  if (createUidIfMissing && node && !node._iseqSaverDisposed) {
    return ensureNodeInstanceUid(node, "saver", { forceNew: false }) || "";
  }
  return "";
}

function clearLocalSaverSnapshot() {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    const keys = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && (k.startsWith(SAVER_SNAP_STORAGE_PREFIX) || k.startsWith(SAVER_RESTART_FALLBACK_PREFIX))) {
        keys.push(k);
      }
    }
    for (const k of keys) window.localStorage.removeItem(k);
  } catch (_) {}
}

function getSaverFieldConfigKey(node, { createUidIfMissing = true } = {}) {
  const existingUid = getExistingInstanceUid(node);
  if (existingUid) return buildNodeStateKey(node, HUB_SECTIONS.SAVER, existingUid);
  if (createUidIfMissing && node && !node._iseqSaverDisposed) {
    const uid = ensureNodeInstanceUid(node, "saver", { forceNew: false });
    if (uid) return buildNodeStateKey(node, HUB_SECTIONS.SAVER, uid);
  }
  return "saver:default";
}

function buildSaverConfigMeta(node) {
  const wf = resolveSaverWorkflowContext(node);
  const resolvedId = getResolvedNodeId(node);
  return {
    workflow_name: wf.workflow_name,
    workflow_uid: wf.workflow_uid,
    node_id: resolvedId ? String(resolvedId) : "",
    node_title: String(node?.title || node?.type || "ImageSeq Saver").trim(),
  };
}

function collectOtherSaverNodes(node) {
  const graphNodes = Array.isArray(node?.graph?._nodes) ? node.graph._nodes : [];
  return graphNodes.filter((n) => {
    if (!n || n === node || n._iseqSaverDisposed) return false;
    const t = String(n.type || n.comfyClass || "");
    return t.includes("Saver") || typeof n.renderSaverUI === "function";
  });
}

// The global saver:default entry is only a template for nodes without their own config.
async function fetchSaverTemplateConfig(node) {
  const data = await saverInfofields({
    action: "ensure",
    node_key: "saver:default",
    meta: buildSaverConfigMeta(node),
  });
  return data?.ok && data.config && typeof data.config === "object" ? data.config : null;
}

async function saveSaverTemplateConfig(node, fieldsMap) {
  const data = await saverInfofields({
    action: "save_default",
    node_key: "saver:default",
    fields: { ...DEFAULT_ENABLED_MAP, ...(fieldsMap || {}) },
    meta: buildSaverConfigMeta(node),
    save_as_default: true,
  });
  return data?.ok && data.config && typeof data.config === "object" ? data.config : null;
}

function normalizeSaverFieldConfig(node, raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    node_key: getSaverFieldConfigKey(node, { createUidIfMissing: true }),
    na_text: typeof raw.na_text === "string" && raw.na_text.trim() ? raw.na_text.trim() : "n/a",
    resolution_unit: typeof raw.resolution_unit === "string" && raw.resolution_unit.trim()
      ? raw.resolution_unit.trim() : "pixels",
    fields: { ...DEFAULT_ENABLED_MAP, ...(raw.fields && typeof raw.fields === "object" ? raw.fields : {}) },
  };
}

// --- Snapshot & Graph Topology Helpers ---

function normalizeCandidateSnapshotObject(raw, ckpt = null) {
  if (!raw || typeof raw !== "object") return null;
  const unwrapped = unwrapSnapshotRecord(raw);
  if (!unwrapped) return null;
  return {
    ...unwrapped,
    index: unwrapped.index ?? ckpt?.index,
    completedCount:
      unwrapped.completedCount ??
      unwrapped.completed_count ??
      ckpt?.completed_count ??
      ckpt?.completedCount,
    totalCount:
      unwrapped.totalCount ??
      unwrapped.total_count ??
      unwrapped.total ??
      ckpt?.total,
    checkpointId: String(
      unwrapped.checkpointId ||
        unwrapped.checkpoint_id ||
        ckpt?.checkpoint_id ||
        ckpt?.checkpointId ||
        "",
    ),
  };
}

async function readHubSaverSnapshot(node, stateKey = "") {
  if (!node || node._iseqSaverDisposed) return null;
  const resolvedKey = getSaverStateKey(node, stateKey, { createUidIfMissing: false });
  if (!resolvedKey) return null;
  try {
    const section = await readSnapshotSectionState(node, HUB_SECTIONS.SAVER, resolvedKey);
    if (!section || typeof section !== "object") return null;
    cacheSnapshotWorkflowName(node, section);
    if (!hasMeaningfulSnapshotData(section)) {
      // A tab-only section still carries the focused tab.
      return { _iseqEmptySection: true, active_tab: section.active_tab || section.activeTab || "" };
    }
    return normalizeCandidateSnapshotObject(section);
  } catch (_) {
    return null;
  }
}

function getEventBus() {
  return app?.api || api || null;
}

function isResumeDetail(detail = {}) {
  if (detail.resetSaver === true || detail.freshBatch === true) return false;
  if (detail.isCheckpointResume === true || detail.resumeFromCheckpoint === true) return true;
  const startStep = Number(
    detail.startStep ?? detail.startIndex ?? detail.resumeIndex ?? detail.checkpointStep ?? 0,
  );
  return Number.isFinite(startStep) && startStep > 0;
}

function extractSaverEntryFromDetail(node, detail = {}) {
  const targetUid = readNodeUid(node, "saver");
  if (!targetUid) return null;
  const frozen = detail?.checkpoint?.savers?.[targetUid] || detail?.savers?.[targetUid];
  if (frozen && typeof frozen === "object") return frozen;
  const savers = detail?.saver?.savers;
  if (Array.isArray(savers)) {
    return savers.find(
      (entry) => entry && String(entry.node_uid ?? entry.nodeUid ?? "") === targetUid,
    ) || null;
  }
  return null;
}

// --- Node Controller & Lifecycle ---

export function registerSaverLogic(nodeType) {
  if (!nodeType || !nodeType.prototype) return;
  if (!nodeType.prototype._iseqSaverUiHooked) {
    nodeType.prototype._iseqSaverUiHooked = true;
    setupSaverUI(nodeType);
  }

  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnConfigure = nodeType.prototype.onConfigure;
  const origGetExtraMenuOptions = nodeType.prototype.getExtraMenuOptions;
  const origOnExecuted = nodeType.prototype.onExecuted;
  const origOnConnectionsChange = nodeType.prototype.onConnectionsChange;
  const origOnRemoved = nodeType.prototype.onRemoved;


  const flushRemoteSaverSnapshot = (node, key, snap) => {
    if (node?._iseqSaverWriteTimer) {
      clearTimeout(node._iseqSaverWriteTimer);
      node._iseqSaverWriteTimer = null;
    }
    if (!node || node._iseqSaverDisposed || !snap) return;
    const queuerNode = findActiveQueuerNode(node);
    if (!queuerNode) return;
    const cleanKey = getSaverStateKey(node, key, { createUidIfMissing: true });
    writeSaverSectionState(queuerNode, cleanKey, snap, node).catch(() => {});
  };

  const scheduleRemoteSaverSnapshot = (node, key, snap, { immediate = false } = {}) => {
    if (!node || node._iseqSaverDisposed || !snap) return;
    const cleanKey = getSaverStateKey(node, key, { createUidIfMissing: true });
    if (immediate) {
      flushRemoteSaverSnapshot(node, cleanKey, snap);
      return;
    }
    if (node._iseqSaverWriteTimer) clearTimeout(node._iseqSaverWriteTimer);
    node._iseqSaverWriteTimer = setTimeout(() => {
      node._iseqSaverWriteTimer = null;
      flushRemoteSaverSnapshot(node, cleanKey, snap);
    }, 200);
  };

  // --- Widget, Hold, Prefix, and History Helpers ---

  const widgetOf = (node, name) => (node?.widgets || []).find((w) => w && w.name === name) || null;
  const widgetValues = (node) => Object.fromEntries(
    (node?.widgets || []).filter((w) => w?.name).map((w) => [w.name, w.value]),
  );
  // Parameter widgets are user property; program code never rewrites them.
  const widgetLinked = (node, name) => widgetOf(node, name)?.link != null
    || (node?.inputs || []).some((input) => input?.name === name && input.link != null);

  const captureSourceLabel = (node, detail = {}, { clearExplicitEmpty = false } = {}) => {
    const labels = detail.source_labels || detail.sourceLabels || detail.checkpoint?.source_labels || {};
    const label = String(
      detail.source_label || detail.sourceLabel
      || (labels && typeof labels === "object" ? Object.values(labels)[0] : "")
      || "",
    ).trim();
    if (label && node._saverState) {
      node._saverState.sourceLabel = label;
      node._saverState.sourceFolder = label;
      node._saverState.sourceLabelKnown = true;
    }
    if (label) {
      node.properties = node.properties || {};
      node.properties[SOURCE_LABEL_PROPERTY] = label;
    }
    // Sequence-changed carries the Loader's current label explicitly: an
    // empty one (prompts root, cleared) must not leave a stale project label.
    if (!label && clearExplicitEmpty &&
        (Object.hasOwn(detail, "source_label") || Object.hasOwn(detail, "sourceLabel"))) {
      const had = Boolean(node._saverState?.sourceLabel || node.properties?.[SOURCE_LABEL_PROPERTY]);
      if (node._saverState) {
        node._saverState.sourceLabel = "";
        node._saverState.sourceFolder = "";
        node._saverState.sourceLabelKnown = true;
      }
      if (node.properties) delete node.properties[SOURCE_LABEL_PROPERTY];
      return had ? "" : label;
    }
    return label;
  };

  // An uninitialized internal counter falls back to the seed, never the reverse.
  const internalCounterNext = (node) => effectiveSaverCounterNext(
    node._saverState?.counter,
    widgetOf(node, "counter")?.value,
  );

  // Backend rendering reads per-node config from properties and the state_json widget.
  const syncBackendProperties = (node) => {
    if (!node || node._iseqSaverDisposed) return;
    node.properties = node.properties || {};
    const fields = node._iseqSaverFieldCfg?.fields || { ...DEFAULT_ENABLED_MAP };
    const state = node._saverState || {};
    const payload = {
      source_label: state.sourceLabel || state.sourceFolder || node.properties[SOURCE_LABEL_PROPERTY] || "",
      fields,
      na_text: node._iseqSaverFieldCfg?.na_text || "n/a",
      resolution_unit: node._iseqSaverFieldCfg?.resolution_unit || "pixels",
      total: Math.max(0, Math.floor(Number(state.totalBatchCount) || 0)),
      // Internal counter next and Hold overwrite travel here, never in widgets.
      counter_next: widgetLinked(node, "counter")
        ? null
        : node._iseqSaverHoldActive && node._iseqSaverHoldCounter > 0
          ? node._iseqSaverHoldCounter
          : internalCounterNext(node),
      overwrite_mode_override: node._iseqSaverHoldActive ? "overwrite" : "",
      history: normalizeHistoryList(state.history).map((entry) => ({
        seq: entry.seq,
        step: entry.step,
        sub: entry.sub,
        filename: entry.fileName,
        path: entry.fullPath,
        status: entry.status,
        timestamp: entry.savedAt,
      })),
      base: {
        saved: Math.max(0, Math.floor(Number(state.savedCount) || 0)),
        skipped: Math.max(0, Math.floor(Number(state.skippedCount) || 0)),
        completed: Math.max(0, Math.floor(Number(state.completedCount) || 0)),
      },
    };
    node.properties.iseq_saver_fields = fields;
    node.properties.iseq_saver_state = payload;
    const stateWidget = widgetOf(node, "state_json");
    if (stateWidget) {
      stateWidget.hidden = true;
      const text = JSON.stringify(payload);
      if (stateWidget.value !== text) stateWidget.value = text;
    }
  };

  // Hold forces overwrite for the rerun while remembering the user mode to restore later.
  const setHoldActive = (node, active, heldIndex = null) => {
    const wasActive = node._iseqSaverHoldActive === true;
    node._iseqSaverHoldActive = active === true;
    node.properties = node.properties || {};
    if (active) node.properties[HOLD_PROPERTY] = true;
    else delete node.properties[HOLD_PROPERTY];
    if (node._saverState) node._saverState.holdActive = node._iseqSaverHoldActive;
    if (active && !wasActive) {
      node._iseqSaverUserOverwriteMode = String(widgetOf(node, "overwrite_mode")?.value || node._saverState?.overwriteMode || "unique");
      node._iseqSaverHoldRan = false;
      // Reuse the held frame counter so the rerun lands on the same file name.
      const heldStep = heldIndex != null ? Math.floor(Number(heldIndex) || 0) : node._saverState?.index;
      const usedCounter = Math.max(0, Math.floor(Number(node._saverState?.counterUsed) || 0));
      node._iseqSaverHoldCounter = usedCounter > 0 && heldStep === node._saverState?.index
        ? usedCounter
        : Math.max(0, Math.floor(Number(node._saverState?.counter) || 0));
    } else if (!active && wasActive) {
      node._iseqSaverUserOverwriteMode = "";
      if (node._iseqSaverHoldRan && !widgetLinked(node, "counter")
        && node._iseqSaverHoldCounter > 0 && node._saverState) {
        node._saverState.counter = node._iseqSaverHoldCounter + 1;
      }
      node._iseqSaverHoldRan = false;
    }
    syncBackendProperties(node);
  };

  // Existence checks are lightweight, per-node debounced, and never delete history records.
  const checkHistoryExistence = (node, { immediate = false } = {}) => {
    if (!node || node._iseqSaverDisposed) return;
    if (node._iseqSaverExistsTimer) clearTimeout(node._iseqSaverExistsTimer);
    const run = async () => {
      node._iseqSaverExistsTimer = null;
      const history = normalizeHistoryList(node._saverState?.history);
      const paths = [...new Set(history.map((e) => e.fullPath).filter(Boolean))].slice(0, HISTORY_LIMIT);
      if (!paths.length) return;
      try {
        const data = await saverExists(paths);
        if (!data?.ok) return;
        const existsMap = data?.exists && typeof data.exists === "object" ? data.exists : null;
        const results = Array.isArray(data?.results) ? data.results : null;
        if (!existsMap && !results) return;
        let changed = false;
        const nextHistory = history.map((entry) => {
          const exists = existsMap ? existsMap[entry.fullPath] : results[paths.indexOf(entry.fullPath)];
          if (typeof exists !== "boolean") return entry;
          const missing = !exists;
          if (missing !== entry.missing) changed = true;
          return { ...entry, missing };
        });
        if (changed && !node._iseqSaverDisposed) {
          node._saverState = saverEngine.withItems(
            { ...node._saverState, history: nextHistory }, node._iseqSaverFieldCfg,
          );
          renderNodeState(node);
        }
      } catch (_) {}
    };
    if (immediate) run();
    else node._iseqSaverExistsTimer = setTimeout(run, 250);
  };

  const openHistoryFile = async (node, entry) => {
    const path = normalizePathText(entry?.fullPath || entry?.path || "");
    if (!path || entry?.missing) return;
    const data = await apiPost("/saver/open_file", { path }, { soft: true }).catch(() => null);
    if (data?.ok) return;
    // Remote or gated failures fall back to copying the path for the user.
    try { await navigator.clipboard?.writeText(path); } catch (_) {}
  };

  const openHistoryFolder = async (node, entry) => {
    const path = normalizePathText(entry?.fullPath || entry?.path || "");
    if (!path) return;
    const data = await saverOpenFolder(path);
    if (data?.ok) return;
    // Without a backend folder opener, copying the path is the honest fallback.
    try { await navigator.clipboard?.writeText(path); } catch (_) {}
  };

  // Focused tab survives an unsaved reopen: member Savers carry it in the
  // snapshot section, general Savers in browser storage keyed by workflow
  // and node identity. Properties remain the saved-workflow copy.
  const saverTabStorageKey = (node) => {
    const workflowUid = resolveWorkflowIdentity(node, { createIfMissing: false }).workflow_uid;
    const saverUid = readNodeUid(node, "saver");
    return workflowUid && saverUid ? `iseq_saver_tab_v1:${workflowUid}:${saverUid}` : "";
  };
  const readStoredSaverTab = (node) => {
    try {
      const key = saverTabStorageKey(node);
      const raw = key && typeof window !== "undefined"
        ? window.localStorage?.getItem(key)
        : "";
      return raw ? normalizeSaverTab(raw) : "";
    } catch (_) {
      return "";
    }
  };
  const writeStoredSaverTab = (node, tab) => {
    try {
      const key = saverTabStorageKey(node);
      if (key && typeof window !== "undefined") {
        window.localStorage?.setItem(key, normalizeSaverTab(tab));
      }
    } catch (_) {}
  };
  // liveTab is only ever the live section tab; checkpoint callers pass
  // nothing, so storage/property decide and the frozen tab is ignored.
  // The resolved tab is written back to storage so every later restore
  // path (checkpoint event, section read, reopen) agrees on one value.
  const applyStoredSaverTab = (node, liveTab = "") => {
    const next = resolveSaverTabRestore({
      liveTab,
      storedTab: readStoredSaverTab(node),
      propertyTab: node.properties?.[SAVER_TAB_PROPERTY],
    });
    node.properties = node.properties || {};
    node.properties[SAVER_TAB_PROPERTY] = next;
    writeStoredSaverTab(node, next);
    node._iseqSaverApplyTab?.(next);
    return next;
  };

  const persistViewCaches = (node, { immediateRemote = false } = {}) => {
    if (!node || node._iseqSaverDisposed || !node._saverState) return;
    if (!hasMeaningfulSnapshotData(node._saverState)) return;
    const key = getSaverStateKey(
      node,
      node.properties?.saverStateKey || node._saverState.stateKey || "",
      { createUidIfMissing: false },
    );
    const snap = saverEngine.toPersistedSnapshot(node._saverState, {
      stateKey: key,
      checkpointId: node.properties?.checkpointId || node._saverState.checkpointId || "",
      isCheckpointResume: Boolean(node._saverState.isCheckpointResume),
      activeTab: node.properties?.[SAVER_TAB_PROPERTY],
    });
    if (!isMemberNode(node)) {
      if (node.properties) {
        delete node.properties.iseq_saver_snapshot;
        delete node.properties.saverStateKey;
        delete node.properties.checkpointId;
      }
      return;
    }
    if (node.properties) {
      delete node.properties.iseq_saver_snapshot;
      delete node.properties.saverStateKey;
    }
    writeReloadTransientState(node, HUB_SECTIONS.SAVER, snap, key);
    captureSavedWorkflowViewState(node, HUB_SECTIONS.SAVER, snap);
    scheduleRemoteSaverSnapshot(node, key, snap, { immediate: immediateRemote });
  };

  const renderNodeState = (node, { activeTab = "" } = {}) => {
    if (!node || node._iseqSaverDisposed || !node._saverState) return;
    const values = widgetValues(node);
    if (!widgetLinked(node, "counter")) {
      values.counter = node._iseqSaverHoldActive && node._iseqSaverHoldCounter > 0
        ? node._iseqSaverHoldCounter
        : internalCounterNext(node);
    }
    syncBackendProperties(node);
    const preview = buildPathPreview(values, node._saverState);
    // Status Counter is the effective next value, matching the preview and
    // the next save, even when the stored internal next is still 0.
    const displayState = !widgetLinked(node, "counter") &&
        values.counter !== node._saverState.counter
      ? saverEngine.withItems(
        { ...node._saverState, counter: values.counter },
        node._iseqSaverFieldCfg,
      )
      : node._saverState;
    node.renderSaverUI?.({
      ...displayState,
      history: normalizeHistoryList(node._saverState.history),
      previewPath: preview.path,
      previewTooltip: preview.tooltip,
      holdActive: node._iseqSaverHoldActive === true,
      ...(activeTab ? { activeTab } : {}),
      isCheckpointResume: Boolean(node._saverState.isCheckpointResume),
      checkpointId: node._saverState.checkpointId || node.properties?.checkpointId || "",
    });
    persistViewCaches(node, { immediateRemote: false });
  };

  const updateLocalSaverCache = (node, { immediateRemote = true } = {}) => {
    if (!node || node._iseqSaverDisposed || !node._saverState) return;
    const key = getSaverStateKey(
      node,
      node.properties?.saverStateKey || node._saverState.stateKey || "",
      { createUidIfMissing: true },
    );
    const snap = saverEngine.toPersistedSnapshot(node._saverState, {
      stateKey: key,
      checkpointId: node.properties?.checkpointId || node._saverState.checkpointId || "",
      isCheckpointResume: Boolean(node._saverState.isCheckpointResume),
      activeTab: node.properties?.[SAVER_TAB_PROPERTY],
    });
    node._saverState = saverEngine.withItems(
      { ...node._saverState, stateKey: key, history: snap.history, historyByIndex: snap.historyByIndex },
      node._iseqSaverFieldCfg,
    );
    if (!isMemberNode(node)) {
      if (node.properties) {
        delete node.properties.iseq_saver_snapshot;
        delete node.properties.saverStateKey;
        delete node.properties.checkpointId;
      }
      return;
    }
    if (node.properties) {
      delete node.properties.iseq_saver_snapshot;
      delete node.properties.saverStateKey;
    }
    writeReloadTransientState(node, HUB_SECTIONS.SAVER, snap, key);
    captureSavedWorkflowViewState(node, HUB_SECTIONS.SAVER, snap);
    scheduleRemoteSaverSnapshot(node, key, snap, { immediate: immediateRemote });
  };

  const applyLocalFieldConfig = (targetNode, nextFields, { markDirty = true } = {}) => {
    if (!targetNode || targetNode._iseqSaverDisposed) return;
    const cfgKey = getSaverFieldConfigKey(targetNode, { createUidIfMissing: true });
    const baseCfg = targetNode._iseqSaverFieldCfg || {
      node_key: cfgKey,
      na_text: targetNode._saverState?.naText || "n/a",
      resolution_unit: "pixels",
      fields: { ...DEFAULT_ENABLED_MAP },
    };
    const nextCfg = {
      ...baseCfg,
      node_key: cfgKey,
      fields: { ...DEFAULT_ENABLED_MAP, ...(baseCfg.fields || {}), ...(nextFields || {}) },
    };
    targetNode._iseqSaverFieldCfg = nextCfg;
    targetNode.properties = targetNode.properties || {};
    targetNode.properties.iseq_saver_config = nextCfg;
    targetNode._saverState = saverEngine.reapplyFieldConfig(targetNode._saverState, nextCfg);
    renderNodeState(targetNode);
    if (markDirty) targetNode._iseqSaverCfgDirty = true;
  };

  // Only an explicit save-as-default touches the server; per-node config lives in properties.
  const flushSaverFieldConfig = async (targetNode, opts = {}) => {
    if (!targetNode || targetNode._iseqSaverDisposed) return;
    targetNode._iseqSaverCfgDirty = false;
    if (opts.applyToWorkflow) {
      const fields = targetNode._iseqSaverFieldCfg?.fields;
      if (fields) {
        for (const peer of collectOtherSaverNodes(targetNode)) {
          if (typeof peer.onSaverApplyFieldConfig === "function") peer.onSaverApplyFieldConfig(fields);
        }
      }
    }
    if (!opts.saveAsDefault) return;
    try {
      await saveSaverTemplateConfig(targetNode, targetNode._iseqSaverFieldCfg?.fields || {});
    } catch (_) {}
  };

  const syncSaverFieldConfig = async (node, { preserveState = true } = {}) => {
    if (!node || node._iseqSaverDisposed) return null;
    const ownCfg = normalizeSaverFieldConfig(node, node.properties?.iseq_saver_config);
    if (ownCfg) {
      node._iseqSaverFieldCfg = ownCfg;
      node.properties = node.properties || {};
      node.properties.iseq_saver_config = ownCfg;
      node._saverState = preserveState
        ? saverEngine.reapplyFieldConfig(node._saverState, ownCfg)
        : saverEngine.initialState(ownCfg);
      renderNodeState(node);
      return ownCfg;
    }
    // A node without its own config copies the global template exactly once.
    let template = null;
    try { template = await fetchSaverTemplateConfig(node); } catch (_) {}
    if (node._iseqSaverDisposed) return null;
    const cfg = normalizeSaverFieldConfig(node, template)
      || normalizeSaverFieldConfig(node, { fields: { ...DEFAULT_ENABLED_MAP } });
    node._iseqSaverFieldCfg = cfg;
    node.properties = node.properties || {};
    node.properties.iseq_saver_config = cfg;
    node._saverState = preserveState
      ? saverEngine.reapplyFieldConfig(node._saverState, cfg)
      : saverEngine.initialState(cfg);
    renderNodeState(node);
    return cfg;
  };

  const applySnapshotObject = (node, snapObj, { isCheckpointResume = false, applyTab = true } = {}) => {
    if (!snapObj || typeof snapObj !== "object") return false;
    cacheSnapshotWorkflowName(node, snapObj);
    const fromSnap = saverEngine.fromPersistedSnapshot(
      snapObj,
      node._saverState,
      node._iseqSaverFieldCfg,
    );
    if (!fromSnap) return false;
    const normalizedKey = getSaverStateKey(
      node,
      fromSnap.stateKey || node.properties?.saverStateKey || "",
      { createUidIfMissing: false },
    );
    node._saverState = {
      ...fromSnap,
      stateKey: normalizedKey || fromSnap.stateKey,
      isCheckpointResume: Boolean(isCheckpointResume || fromSnap.isCheckpointResume),
    };
    if (node.properties) {
      delete node.properties.checkpointId;
      delete node.properties.saverStateKey;
      delete node.properties.iseq_saver_snapshot;
    }
    if (node._saverState.sourceLabel) {
      node.properties = node.properties || {};
      node.properties[SOURCE_LABEL_PROPERTY] = node._saverState.sourceLabel;
    }
    // Snapshot restore sets the internal next counter only; the seed widget
    // and its tracker stay exactly as the user saved them.
    node._iseqSaverCounterSeed = Math.max(
      0, Math.floor(Number(widgetOf(node, "counter")?.value) || 0),
    );
    // A checkpoint entry's active_tab froze at checkpoint save (and was
    // always "image" before getSaverSnapshot carried the tab); the live
    // section and browser storage own the tab, in either arrival order.
    applyStoredSaverTab(node, applyTab ? (snapObj.active_tab || snapObj.activeTab || "") : "");
    renderNodeState(node);
    checkHistoryExistence(node);
    return true;
  };

  const loadCheckpointFallbackSnapshot = async (node, epoch = 0) => {
    const ckptBundle = await loadNodeCheckpointState(node, HUB_SECTIONS.SAVER);
    if (node._iseqSaverDisposed || (epoch !== 0 && epoch !== node._iseqSaverEpoch)) return null;
    const ckpt = ckptBundle?.checkpoint || null;
    if (ckpt) cacheSnapshotWorkflowName(node, ckpt);
    const entry = ckptBundle?.entry || null;
    if (!ckpt || !entry) return null;
    applyCheckpointMemberParamsToNode(node, HUB_SECTIONS.SAVER, entry, ckpt.checkpoint_id);
    return normalizeCandidateSnapshotObject(
      {
        ...entry,
        index: ckpt.index ?? 0,
        completedCount: ckpt.completed ?? ckpt.completed_count ?? ckpt.index ?? 0,
        totalCount: ckpt.total ?? 0,
      },
      ckpt,
    );
  };

  const restoreSaverStateByMode = async (node, overrideKey = "", epoch = 0) => {
    if (!node || node._iseqSaverDisposed) return false;
    await syncSaverFieldConfig(node, { preserveState: true });
    if (node._iseqSaverDisposed || (epoch !== 0 && epoch !== node._iseqSaverEpoch)) return false;
    if (node.properties) {
      delete node.properties.iseq_saver_snapshot;
      delete node.properties.saverStateKey;
      delete node.properties.checkpointId;
    }
    if (!isMemberNode(node)) {
      node._saverState = saverEngine.initialState(node._iseqSaverFieldCfg);
      syncFromWidgets(node, { preserveIndex: true });
      applyStoredSaverTab(node);
      renderNodeState(node);
      return false;
    }
    const mode = getWorkflowRestoreMode(node);
    if (mode === HUB_RESTORE_MODES.FRESH) {
      node._saverState = saverEngine.initialState(node._iseqSaverFieldCfg);
      applyStoredSaverTab(node);
      renderNodeState(node);
      return false;
    }
    const key = getSaverStateKey(node, overrideKey, { createUidIfMissing: false });
    const hubSnap = await readHubSaverSnapshot(node, key);
    if (node._iseqSaverDisposed || (epoch !== 0 && epoch !== node._iseqSaverEpoch)) return false;
    if (hubSnap?._iseqEmptySection) {
      node._saverState = saverEngine.initialState(node._iseqSaverFieldCfg);
      applyStoredSaverTab(node, hubSnap.active_tab || "");
      renderNodeState(node);
      return false;
    }
    const legacySnap = !hubSnap && node._iseqLegacySaverSnapshot &&
      hasMeaningfulSnapshotData(node._iseqLegacySaverSnapshot)
      ? normalizeCandidateSnapshotObject(node._iseqLegacySaverSnapshot)
      : null;
    node._iseqLegacySaverSnapshot = null;
    const chosenSnap = hubSnap || legacySnap;
    if (chosenSnap) {
      const applied = applySnapshotObject(node, chosenSnap, {
        isCheckpointResume: Boolean(chosenSnap.isCheckpointResume),
      });
      if (applied && legacySnap) {
        scheduleRemoteSaverSnapshot(node, key, chosenSnap, { immediate: true });
      }
      return applied;
    }
    // No section yet (tab clicked before any save): browser storage and
    // the property still restore the tab.
    node._saverState = saverEngine.initialState(node._iseqSaverFieldCfg);
    applyStoredSaverTab(node);
    renderNodeState(node);
    return false;
  };

  const restoreCheckpointStateOnExplicitResume = async (node, _overrideKey = "", epoch = 0) => {
    if (!node || node._iseqSaverDisposed) return false;
    // Frozen checkpoint values win over live section state.
    const ckptSnap = await loadCheckpointFallbackSnapshot(node, epoch);
    if (node._iseqSaverDisposed || (epoch !== 0 && epoch !== node._iseqSaverEpoch)) return false;
    if (ckptSnap && applySnapshotObject(node, ckptSnap, { isCheckpointResume: true, applyTab: false })) {
      return true;
    }
    return false;
  };

  const syncFromWidgets = (node, { preserveIndex = false } = {}) => {
    if (!node || node._iseqSaverDisposed || !Array.isArray(node.widgets)) return;
    if (!node._saverState) {
      node._saverState = saverEngine.initialState(node._iseqSaverFieldCfg);
    }

    const getWidget = (name) => node.widgets.find((item) => item && item.name === name);
    const getWidgetVal = (name, fallback) => {
      const w = getWidget(name);
      return w !== undefined ? w.value : fallback;
    };

    const rawQuality = Number(getWidgetVal("quality", node._saverState.quality ?? 95));
    const nextQuality = Number.isFinite(rawQuality)
      ? Math.max(1, Math.min(100, Math.floor(rawQuality)))
      : (node._saverState.quality ?? 95);

    const nextSaveWorkflow = Boolean(
      getWidgetVal("save_workflow", node._saverState.saveWorkflow === "Enabled"),
    )
      ? "Enabled"
      : "Disabled";

    // State keeps the user mode; Hold overwrite travels in state_json only.
    const nextOverwriteMode = String(
      getWidgetVal("overwrite_mode", node._saverState.overwriteMode || "unique"),
    );

    const indexWidget = getWidget("index");
    const indexLinked = Boolean(indexWidget?.link != null);
    const stateIndex = Math.max(0, Math.floor(Number(node._saverState.index ?? 0) || 0));
    const rawWidgetIndex = Number(getWidgetVal("index", stateIndex));
    const nextIndex =
      preserveIndex || indexLinked
        ? stateIndex
        : Number.isFinite(rawWidgetIndex) && rawWidgetIndex >= 0
          ? Math.floor(rawWidgetIndex)
          : stateIndex;

    // The counter widget is a seed: only a user seed edit resets the
    // internal next value; a linked counter is owned by the upstream node.
    const seed = Math.max(0, Math.floor(Number(getWidgetVal("counter", 0)) || 0));
    let nextCounter = Math.max(0, Math.floor(Number(node._saverState.counter) || 0));
    if (!widgetLinked(node, "counter") && node._iseqSaverCounterSeed !== seed) {
      node._iseqSaverCounterSeed = seed;
      nextCounter = seed;
    }

    const rawFmt = String(getWidgetVal("format", "")).trim().toLowerCase();
    const nextFormat =
      rawFmt && rawFmt !== "original"
        ? rawFmt.toUpperCase()
        : (node._saverState.format || "n/a");

    node._saverState = saverEngine.withItems(
      {
        ...node._saverState,
        quality: nextQuality,
        saveWorkflow: nextSaveWorkflow,
        overwriteMode: nextOverwriteMode,
        index: nextIndex,
        counter: nextCounter,
        format: nextFormat,
      },
      node._iseqSaverFieldCfg,
    );
    renderNodeState(node);
  };

  const WIDGET_TOOLTIPS = {
    directory: "Source folder: wire Loader DIRECTORY here for %source_folder.",
    index: "Current frame index: wire Queuer INDEX here.",
    suffix: "Text for %suffix in filename_template.",
    format: "original keeps the source format; or convert to png/jpg/webp.",
    quality: "JPG/WebP quality; ignored for PNG/original PNG.",
    state_json: "Internal saver state; managed by the node.",
    prefix: "Subfolder under output/. %source_folder %date %time %index %counter",
    filename_template: "File name. %filename %suffix %index %counter %counter<N> %date %time",
    counter: "Counter seed: edit to reset next | 0 = off | linked input wins",
    embed_text: EMBED_TEXT_TOOLTIP,
    save_workflow: "PNG: full workflow | JPG/WebP: backend-dependent",
    overwrite_mode: "unique: _1/_2 | overwrite: replace | skip: keep | Hold: overwrite",
  };

  const bindWidgetAutoSync = (node) => {
    if (!node || !Array.isArray(node.widgets)) return;
    for (const w of node.widgets) {
      if (!w || w._iseqSaverBound) continue;
      w._iseqSaverBound = true;
      if (w.name === "state_json") w.hidden = true;
      if (WIDGET_TOOLTIPS[w.name]) {
        // Unconditional: a tooltip-less string widget makes the host
        // fall back to showing its default value (e.g. the
        // filename_template default) as the hover text.
        w.options = w.options || {};
        w.tooltip = WIDGET_TOOLTIPS[w.name];
        w.options.tooltip = WIDGET_TOOLTIPS[w.name];
        if (w.element) w.element.title = WIDGET_TOOLTIPS[w.name];
      }
      const origCb = w.callback;
      w.callback = function () {
        const res = origCb ? origCb.apply(this, arguments) : undefined;
        if (w.name === "overwrite_mode" && node._iseqSaverHoldActive) {
          node._iseqSaverUserOverwriteMode = String(w.value || "unique");
        }
        syncFromWidgets(node);
        return res;
      };
    }
    syncFromWidgets(node, { preserveIndex: true });
  };

  // --- Node Init & Event Listeners ---
  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;

    if (node._iseqSaverLogicInitialized) return ret;
    node._iseqSaverLogicInitialized = true;
    node._iseqSaverDisposed = false;
    scheduleGraphIdentityReconcile(node);
    node._iseqSaverCfgDirty = false;
    node._iseqSaverEpoch = (node._iseqSaverEpoch || 0) + 1;

    node.properties = node.properties || {};
    ensureNodeInstanceUid(node, "saver", { forceNew: false });
    node._iseqLegacySaverSnapshot = node.properties.iseq_saver_snapshot || null;
    delete node.properties.iseq_saver_snapshot;
    delete node.properties.saverStateKey;
    delete node.properties.checkpointId;
    clearLocalSaverSnapshot();

    const cachedCfg = normalizeSaverFieldConfig(node, node.properties.iseq_saver_config);
    node._iseqSaverFieldCfg = cachedCfg;
    node._saverState = saverEngine.initialState(cachedCfg);
    node._iseqSaverHoldActive = false;
    delete node.properties[HOLD_PROPERTY];
    if (node.properties[SOURCE_LABEL_PROPERTY]) {
      node._saverState.sourceLabel = String(node.properties[SOURCE_LABEL_PROPERTY]);
      node._saverState.sourceFolder = node._saverState.sourceLabel;
    }

    // Member state restores from the snapshot; nothing is applied from local copies.

    node.refreshSaverConfig = async () => {
      await syncSaverFieldConfig(node, { preserveState: true });
      syncFromWidgets(node, { preserveIndex: true });
    };

    node.onSaverApplyFieldConfig = (fields) => {
      if (node._iseqSaverDisposed) return;
      applyLocalFieldConfig(node, { ...fields }, { markDirty: false });
    };

    // Reset clears state and history only; output images are user assets and stay on disk.
    node.resetSaverState = () => {
      if (node._iseqSaverDisposed) return;
      setHoldActive(node, false);
      const counter = Math.max(0, Math.floor(Number(widgetOf(node, "counter")?.value) || 0));
      node._iseqSaverCounterSeed = counter;
      node._saverState = saverEngine.initialState(node._iseqSaverFieldCfg);
      node._saverState.counter = counter;
      syncFromWidgets(node, { preserveIndex: false });
      renderNodeState(node);
    };

    node.getSaverSnapshot = () => saverEngine.toPersistedSnapshot(node._saverState, {
      stateKey: getSaverStateKey(node, "", { createUidIfMissing: false }),
      checkpointId: node._saverState?.checkpointId || "",
      isCheckpointResume: Boolean(node._saverState?.isCheckpointResume),
      activeTab: node.properties?.[SAVER_TAB_PROPERTY],
    });

    node.onSaverHistoryOpen = () => checkHistoryExistence(node, { immediate: true });

    // Tab changes persist beyond properties: browser storage always, and
    // the member snapshot section whenever it carries meaningful state.
    node._iseqSaverTabChanged = (tab) => {
      if (node._iseqSaverDisposed) return;
      const next = normalizeSaverTab(tab);
      writeStoredSaverTab(node, next);
      if (isMemberNode(node) && hasMeaningfulSnapshotData(node._saverState)) {
        updateLocalSaverCache(node, { immediateRemote: true });
      }
    };

    node.onSaverHistorySelect = (entry) => {
      if (node._iseqSaverDisposed || !entry) return;
      const meta = saverEngine.selectHistoryEntryMeta(entry, node._saverState.naText || "n/a");
      node._saverState = saverEngine.withItems(
        { ...node._saverState, ...meta, index: Math.max(1, Math.floor(Number(entry.step) || 1)) },
        node._iseqSaverFieldCfg,
      );
      renderNodeState(node, { activeTab: "image" });
      // The tab now shown is the tab a reopen restores.
      node._iseqSaverTabChanged?.("image");
    };

    node.onSaverHistoryOpenFolder = (entry) => openHistoryFolder(node, entry);
    node.onSaverHistoryOpenFile = (entry) => openHistoryFile(node, entry);

    node.onSaverFieldToggle = (fieldKey, checked) => {
      if (!fieldKey || node._iseqSaverDisposed) return;
      applyLocalFieldConfig(node, { [fieldKey]: Boolean(checked) }, { markDirty: true });
    };

    node.onSaverFieldsBulkAction = async (actionId, tabOptions = []) => {
      if (node._iseqSaverDisposed) return;
      const curFields = { ...DEFAULT_ENABLED_MAP, ...(node._iseqSaverFieldCfg?.fields || {}) };
      if (actionId === "select_tab") {
        for (const opt of tabOptions) {
          curFields[opt.key] = true;
        }
        applyLocalFieldConfig(node, curFields, { markDirty: false });
        await flushSaverFieldConfig(node);
      } else if (actionId === "reset_default") {
        applyLocalFieldConfig(node, { ...DEFAULT_ENABLED_MAP }, { markDirty: false });
        await flushSaverFieldConfig(node);
      } else if (actionId === "apply_workflow") {
        applyLocalFieldConfig(node, curFields, { markDirty: false });
        await flushSaverFieldConfig(node, { applyToWorkflow: true });
      } else if (actionId === "save_default") {
        applyLocalFieldConfig(node, curFields, { markDirty: false });
        await flushSaverFieldConfig(node, { saveAsDefault: true });
      }
    };

    node.onSaverFieldsPopupClose = () => {
      if (node._iseqSaverCfgDirty) {
        flushSaverFieldConfig(node);
      }
    };

    node.onSaverAction = (actionName) => {
      if (node._iseqSaverDisposed) return;
      if (actionName === "refresh_config") node.refreshSaverConfig();
      else renderNodeState(node);
    };

    const eventBus = getEventBus();
    if (eventBus?.addEventListener) {
      let lastResumeNonce = "";

      const onQueueStart = async (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqSaverDisposed) return;
        cacheSnapshotWorkflowName(node, detail);
        captureSourceLabel(node, detail);
        if (Array.isArray(detail.files) && detail.files.length) {
          const srcFile = detail.files[Math.max(0, Math.floor(Number(detail.index) || 1) - 1)] || detail.files[0];
          const srcName = String(srcFile?.filename || srcFile?.name || srcFile?.file_name || "").trim();
          if (srcName && node._saverState) node._saverState.sourceName = srcName;
        }

        // A late restore load must not overwrite this run's counts.
        const epoch = (node._iseqSaverEpoch = (node._iseqSaverEpoch || 0) + 1);
        const resume = isResumeDetail(detail);
        const saverEntry = extractSaverEntryFromDetail(node, detail);
        const key = getSaverStateKey(node, "", { createUidIfMissing: false });
        const ckptId = String(
          saverEntry?.checkpointId ||
            saverEntry?.checkpoint_id ||
            detail.checkpointId ||
            detail.checkpoint_id ||
            "",
        );

        if (resume) {
          await restoreCheckpointStateOnExplicitResume(node, key, epoch);
          if (node._iseqSaverDisposed || epoch !== node._iseqSaverEpoch) return;
        }

        const mergedStartDetail = resume
          ? {
              ...detail,
              stateKey: key,
              checkpointId: ckptId || node._saverState.checkpointId,
              totalCount:
                detail.totalCount ??
                detail.total_count ??
                detail.total ??
                node._saverState.totalBatchCount,
              index:
                detail.index ??
                detail.startIndex ??
                detail.resumeIndex ??
                (detail.startStep !== undefined && Number.isFinite(Number(detail.startStep))
                  ? Math.max(0, Math.floor(Number(detail.startStep)) - 1)
                  : node._saverState.index),
              completedCount:
                detail.completedCount ??
                detail.completed_count ??
                node._saverState.completedCount,
            }
          : { ...detail, stateKey: key, checkpointId: ckptId || node._saverState.checkpointId };

        node._saverState = saverEngine.applyBatchContext(
          node._saverState,
          mergedStartDetail,
          { isResume: resume },
          node._iseqSaverFieldCfg,
        );
        renderNodeState(node);
        updateLocalSaverCache(node, { immediateRemote: true });
      };

      const onQueueTick = (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqSaverDisposed) return;
        cacheSnapshotWorkflowName(node, detail);
        captureSourceLabel(node, detail);
        if (Array.isArray(detail.files) && detail.files.length) {
          const srcFile = detail.files[Math.max(0, Math.floor(Number(detail.index) || 1) - 1)] || detail.files[0];
          const srcName = String(srcFile?.filename || srcFile?.name || srcFile?.file_name || "").trim();
          if (srcName && node._saverState) node._saverState.sourceName = srcName;
        }

        const incomingTotal = Number(
          detail.totalCount ??
            detail.total_count ??
            detail.total ??
            (Array.isArray(detail.files) ? detail.files.length : 0),
        );
        const totalBatchCount =
          Number.isFinite(incomingTotal) && incomingTotal > 0
            ? Math.floor(incomingTotal)
            : Math.max(0, Math.floor(Number(node._saverState.totalBatchCount || 0)));

        const tickIdx = Number(detail.index ?? detail.current ?? detail.currentIndex ?? -1);
        const incomingCompleted = Number(detail.completedCount ?? detail.completed_count ?? -1);
        let changed = false;

        if (totalBatchCount > 0 && totalBatchCount !== node._saverState.totalBatchCount) {
          node._saverState.totalBatchCount = totalBatchCount;
          changed = true;
        }
        let activeIdx = Math.max(0, Math.floor(Number(node._saverState.index || 0)));
        if (Number.isFinite(tickIdx) && tickIdx >= 0 && Math.floor(tickIdx) !== activeIdx) {
          const nextIdx = Math.floor(tickIdx);
          activeIdx = nextIdx;
          node._saverState.index = nextIdx;
          const naText = node._saverState.naText || "n/a";
          const hasHistory = Boolean(
            node._saverState.historyByIndex?.[String(nextIdx)] ||
              node._saverState.historyByIndex?.[nextIdx],
          );
          const nextMeta = hasHistory
            ? saverEngine.selectImageMetaForIndex(node._saverState, nextIdx, naText)
            : extractImageMetaFromDetail(detail, nextIdx, naText);
          if (nextMeta) {
            Object.assign(node._saverState, nextMeta);
          }
          changed = true;
        }

        const candidateCompleted =
          Number.isFinite(incomingCompleted) && incomingCompleted >= 0
            ? incomingCompleted
            : activeIdx;
        const clampedCompleted = clampCompleted(candidateCompleted, totalBatchCount);
        if (clampedCompleted !== Number(node._saverState.completedCount || 0)) {
          node._saverState.completedCount = clampedCompleted;
          node._saverState.totalSaved = clampedCompleted;
          changed = true;
        }

        if (changed) {
          node._saverState = saverEngine.withItems(node._saverState, node._iseqSaverFieldCfg);
          renderNodeState(node);
          updateLocalSaverCache(node, { immediateRemote: true });
        }
      };

      const onQueueEnd = (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqSaverDisposed) return;
        cacheSnapshotWorkflowName(node, detail);
        captureSourceLabel(node, detail);
        const totalBatchCount = Math.max(
          0,
          Math.floor(
            Number(
              detail.totalCount ??
                detail.total_count ??
                detail.total ??
                node._saverState.totalBatchCount ??
                0,
            ) || 0,
          ),
        );
        if (totalBatchCount > 0) {
          node._saverState.totalBatchCount = totalBatchCount;
          node._saverState.completedCount = clampCompleted(totalBatchCount, totalBatchCount);
          node._saverState.totalSaved = node._saverState.completedCount;
          node._saverState = saverEngine.withItems(node._saverState, node._iseqSaverFieldCfg);
          renderNodeState(node);
          updateLocalSaverCache(node, { immediateRemote: true });
        }
      };

      const onQueueInterrupt = (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqSaverDisposed) return;
        cacheSnapshotWorkflowName(node, detail);
        captureSourceLabel(node, detail);
        renderNodeState(node);
        updateLocalSaverCache(node, { immediateRemote: true });
      };

      const onCheckpointSave = (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqSaverDisposed) return;
        cacheSnapshotWorkflowName(node, detail);
        captureSourceLabel(node, detail);
        const saverEntry = extractSaverEntryFromDetail(node, detail);
        const eventIdx =
          detail.index !== undefined && detail.index !== null && Number.isFinite(Number(detail.index))
            ? Math.max(0, Math.floor(Number(detail.index)))
            : null;
        if (eventIdx !== null) {
          node._saverState.index = eventIdx;
        }
        if (
          detail.total !== undefined &&
          detail.total !== null &&
          Number.isFinite(Number(detail.total))
        ) {
          node._saverState.totalBatchCount = Math.max(0, Math.floor(Number(detail.total)));
        }
        const effectiveIndex = Math.max(0, Math.floor(Number(node._saverState.index || 0)));
        if (
          detail.completedCount !== undefined &&
          detail.completedCount !== null &&
          Number.isFinite(Number(detail.completedCount))
        ) {
          node._saverState.completedCount = Math.max(
            0,
            Math.floor(Number(detail.completedCount)),
            effectiveIndex,
          );
        } else {
          node._saverState.completedCount = effectiveIndex;
        }
        syncFromWidgets(node, { preserveIndex: eventIdx !== null });
        const ckptId = String(
          saverEntry?.checkpointId ||
            saverEntry?.checkpoint_id ||
            detail.checkpointId ||
            detail.checkpoint_id ||
            "",
        );
        if (ckptId) node._saverState.checkpointId = ckptId;
        updateLocalSaverCache(node, { immediateRemote: true });
      };

      const onCheckpointResume = async (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqSaverDisposed) return;
        cacheSnapshotWorkflowName(node, detail);
        captureSourceLabel(node, detail);
        const queuerNode = findActiveQueuerNode(node);
        if (queuerNode) {
          consumeExplicitCheckpointResume(queuerNode);
        }
        const nonce = `${detail.checkpointId || detail.checkpoint_id || ""}|${detail.index ?? ""}|${detail.completedCount ?? ""}|${detail.total ?? ""}`;
        if (nonce && nonce === lastResumeNonce && Date.now() - (node._iseqLastResumeMs || 0) < 80) {
          return;
        }
        lastResumeNonce = nonce;
        node._iseqLastResumeMs = Date.now();

        const epoch = (node._iseqSaverEpoch = (node._iseqSaverEpoch || 0) + 1);
        const saverEntry = extractSaverEntryFromDetail(node, detail);
        const key = getSaverStateKey(node, "", { createUidIfMissing: false });
        const ckptId = String(
          saverEntry?.checkpointId ||
            saverEntry?.checkpoint_id ||
            detail.checkpointId ||
            detail.checkpoint_id ||
            "",
        );

        const ckptBundle = await loadNodeCheckpointState(node, HUB_SECTIONS.SAVER);
        if (node._iseqSaverDisposed || epoch !== node._iseqSaverEpoch) return;
        const activeCkpt = ckptBundle?.checkpoint || detail?.checkpoint || null;
        if (activeCkpt) cacheSnapshotWorkflowName(node, activeCkpt);
        const ckptSaverEntry =
          saverEntry ||
          ckptBundle?.entry ||
          null;

        let restored = false;
        const detailSnap =
          ckptSaverEntry?.snapshot ||
          ckptSaverEntry?.state ||
          detail.saverState ||
          detail.saver_state ||
          null;
        if (detailSnap && typeof detailSnap === "object" && hasMeaningfulSnapshotData(detailSnap)) {
          const fromDetail = saverEngine.fromPersistedSnapshot(
            detailSnap,
            saverEngine.initialState(node._iseqSaverFieldCfg),
            node._iseqSaverFieldCfg,
          );
          if (fromDetail) {
            node._saverState = { ...fromDetail, isCheckpointResume: true };
            // Frozen checkpoint tab never applies; resolve before the
            // render below persists the section again.
            applyStoredSaverTab(node);
            restored = true;
          }
        }
        if (!restored) {
          restored = await restoreCheckpointStateOnExplicitResume(node, key, epoch);
          if (node._iseqSaverDisposed || epoch !== node._iseqSaverEpoch) return;
        }

        const resolvedResumeTotal =
          detail.totalCount ??
          detail.total_count ??
          detail.total ??
          activeCkpt?.total ??
          ckptSaverEntry?.total ??
          node._saverState.totalBatchCount;

        const hasDetailIndex =
          (detail.index !== undefined &&
            detail.index !== null &&
            Number.isFinite(Number(detail.index))) ||
          (detail.startIndex !== undefined &&
            detail.startIndex !== null &&
            Number.isFinite(Number(detail.startIndex))) ||
          (detail.resumeIndex !== undefined &&
            detail.resumeIndex !== null &&
            Number.isFinite(Number(detail.resumeIndex))) ||
          (detail.startStep !== undefined &&
            detail.startStep !== null &&
            Number.isFinite(Number(detail.startStep)));

        const resolvedResumeIdx = hasDetailIndex
          ? detail.index !== undefined &&
            detail.index !== null &&
            Number.isFinite(Number(detail.index))
            ? Math.max(0, Math.floor(Number(detail.index)))
            : detail.startIndex !== undefined &&
                detail.startIndex !== null &&
                Number.isFinite(Number(detail.startIndex))
              ? Math.max(0, Math.floor(Number(detail.startIndex)))
              : detail.resumeIndex !== undefined &&
                  detail.resumeIndex !== null &&
                  Number.isFinite(Number(detail.resumeIndex))
                ? Math.max(0, Math.floor(Number(detail.resumeIndex)))
                : Math.max(0, Math.floor(Number(detail.startStep)) - 1)
          : activeCkpt && activeCkpt.index !== undefined && Number.isFinite(Number(activeCkpt.index))
            ? Math.max(0, Math.floor(Number(activeCkpt.index)))
            : node._saverState.index;

        const resolvedResumeCompleted =
          detail.completedCount !== undefined &&
          detail.completedCount !== null &&
          Number.isFinite(Number(detail.completedCount))
            ? Math.max(0, Math.floor(Number(detail.completedCount)))
            : detail.completed_count !== undefined &&
                detail.completed_count !== null &&
                Number.isFinite(Number(detail.completed_count))
              ? Math.max(0, Math.floor(Number(detail.completed_count)))
              : activeCkpt &&
                  (activeCkpt.completed_count ?? activeCkpt.completedCount) !== undefined &&
                  Number.isFinite(Number(activeCkpt.completed_count ?? activeCkpt.completedCount))
                ? Math.max(
                    0,
                    Math.floor(Number(activeCkpt.completed_count ?? activeCkpt.completedCount)),
                  )
                : resolvedResumeIdx;

        const mergedDetail = {
          ...detail,
          stateKey: key,
          checkpointId: ckptId || node._saverState.checkpointId || "",
          totalCount: resolvedResumeTotal,
          index: resolvedResumeIdx,
          completedCount: resolvedResumeCompleted,
        };
        if (
          restored &&
          node._saverState.fileName &&
          node._saverState.fileName !== (node._saverState.naText || "n/a")
        ) {
          const targetIdx = Math.max(1, resolvedResumeIdx);
          if (normalizeHistoryList(node._saverState.history).length === 0) {
            const entry = normalizeHistoryEntry({
              step: targetIdx,
              fileName: node._saverState.fileName,
              fileType: node._saverState.fileType,
              location: node._saverState.location,
              fullPath: node._saverState.fullPath,
              resolution: node._saverState.resolution,
              fileSize: node._saverState.fileSize,
              created: node._saverState.created,
              colorMode: node._saverState.colorMode,
            }, targetIdx);
            if (entry) {
              node._saverState.history = normalizeHistoryList([...(node._saverState.history || []), entry]);
            }
          }
        }

        node._saverState = saverEngine.applyBatchContext(
          node._saverState,
          mergedDetail,
          { isResume: true },
          node._iseqSaverFieldCfg,
        );
        renderNodeState(node);
        updateLocalSaverCache(node, { immediateRemote: true });
      };

      const onSequenceChanged = (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqSaverDisposed) return;
        // Preview label follows the loaded sequence before any run starts.
        const labelBefore = node._saverState?.sourceLabel || "";
        captureSourceLabel(node, detail, { clearExplicitEmpty: true });
        if ((node._saverState?.sourceLabel || "") !== labelBefore) {
          syncBackendProperties(node);
          renderNodeState(node);
        }
      };

      const onCheckpointClear = (e) => {
        if (!unwrapEnvelope(e, node) || node._iseqSaverDisposed) return;
        // A debounced pre-Reset write must not recreate a deleted snapshot.
        if (node._iseqSaverWriteTimer) {
          clearTimeout(node._iseqSaverWriteTimer);
          node._iseqSaverWriteTimer = null;
        }
        lastResumeNonce = "";
        node._iseqSaverEpoch = (node._iseqSaverEpoch || 0) + 1;
        const activeKey = getSaverStateKey(
          node,
          node.properties?.saverStateKey || node._saverState?.stateKey || "",
          { createUidIfMissing: false },
        );
        delete node.properties.checkpointId;
        delete node.properties.saverStateKey;
        delete node.properties.iseq_saver_snapshot;
        clearLocalSaverSnapshot(node, activeKey);
        clearReloadTransientState(node, HUB_SECTIONS.SAVER, activeKey);
        clearSavedWorkflowViewState(node, HUB_SECTIONS.SAVER);
        const queuerNode = findActiveQueuerNode(node);
        if (queuerNode) {
          clearSnapshotSectionState(queuerNode, HUB_SECTIONS.SAVER, activeKey).catch(() => {});
        }
        node.resetSaverState();
      };

      const onHoldChange = (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqSaverDisposed) return;
        captureSourceLabel(node, detail);
        setHoldActive(node, detail.hold === true || detail.holdType === "last" || detail.holdType === "next", detail.index);
        const nextIdx =
          detail.index !== undefined && Number.isFinite(Number(detail.index))
            ? Math.max(0, Math.floor(Number(detail.index)))
            : node._saverState.index;
        const naText = node._saverState.naText || "n/a";
        const stepMeta =
          extractImageMetaFromDetail(detail, nextIdx, naText) ||
          saverEngine.selectImageMetaForIndex(node._saverState, nextIdx, naText);
        node._saverState = saverEngine.withItems(
          {
            ...node._saverState,
            ...stepMeta,
            index: nextIdx,
            updatedAt: Date.now(),
          },
          node._iseqSaverFieldCfg,
        );
        renderNodeState(node);
        updateLocalSaverCache(node, { immediateRemote: true });
      };

      const onHoldRerun = (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqSaverDisposed) return;
        captureSourceLabel(node, detail);
        setHoldActive(node, true, detail.index);
        const heldIdx =
          detail.index !== undefined && Number.isFinite(Number(detail.index))
            ? Math.max(0, Math.floor(Number(detail.index)))
            : node._saverState.index;
        node._saverState = saverEngine.withItems(
          {
            ...node._saverState,
            index: heldIdx,
            updatedAt: Date.now(),
          },
          node._iseqSaverFieldCfg,
        );
        renderNodeState(node);
        updateLocalSaverCache(node, { immediateRemote: true });
      };

      const onPromptClaimed = (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqSaverDisposed) return;
        if (detail.kind === "hold") setHoldActive(node, true, detail.index);
        else if (detail.kind === "queue_all") setHoldActive(node, false);
        // Saves executed while switched away are buffered by the hub;
        // replay them when the Queuer commits that prompt.
        if (detail.phase === "finished" && detail.promptId) {
          const entries = takeBufferedExecuted({
            promptId: String(detail.promptId),
            nodeId: node.id,
            nodeUid: readNodeUid(node, "saver"),
            workflowUid: readWorkflowUid(node.graph),
          });
          for (const entry of entries) {
            node._saverState = saverEngine.reduceExecutedState(
              node._saverState,
              entry.output,
              node._iseqSaverFieldCfg,
              {
                member: isMemberNode(node),
                step: promptClaims.claimOf(detail.promptId)?.index,
                hold: detail.kind === "hold",
                userOverwriteMode: node._iseqSaverUserOverwriteMode || "",
              },
            );
          }
          if (entries.length > 0) {
            renderNodeState(node);
            updateLocalSaverCache(node, { immediateRemote: true });
          }
        }
      };

      const onBeforeUnload = () => {
        if (node._iseqSaverCfgDirty) {
          flushSaverFieldConfig(node);
        }
        persistViewCaches(node, { immediateRemote: true });
      };
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("beforeunload", onBeforeUnload);
      }

      const onGlobalExecuted = async (e) => {
        if (node._iseqSaverDisposed || !node.graph) return;
        const detail = e?.detail || {};
        if (String(detail.node) !== String(node.id) || !detail.output) return;
        const promptId = promptIdFromEvent(e);
        const owned = promptId
          ? promptClaims.claimOf(promptId)
            ? await promptBelongsToNode(promptId, node, { classType: "ImageSeqSaver" })
            : promptEntryBelongsToNode(
                await lookupPromptEntryFast(promptId, comfyGetJson),
                node,
                { classType: "ImageSeqSaver" },
              )
          : app?.graph === node.graph;
        if (!owned || node._iseqSaverDisposed) return;
        const hold = node._iseqSaverHoldActive === true;
        if (hold) node._iseqSaverHoldRan = true;
        node._saverState = saverEngine.reduceExecutedState(
          node._saverState,
          detail.output,
          node._iseqSaverFieldCfg,
          {
            member: isMemberNode(node),
            step: promptId ? promptClaims.claimOf(promptId)?.index : null,
            hold,
            userOverwriteMode: node._iseqSaverUserOverwriteMode || "",
          },
        );
        if (promptId) markExecutedConsumed(promptId, node.id);
        // The internal next counter advanced in state; the seed widget is untouched.
        renderNodeState(node);
        updateLocalSaverCache(node, { immediateRemote: true });
      };

      const listeners = [
        ["executed", onGlobalExecuted],
        [HUB_EVENTS.QUEUE_START, onQueueStart],
        [HUB_EVENTS.QUEUE_TICK, onQueueTick],
        [HUB_EVENTS.QUEUE_END, onQueueEnd],
        [HUB_EVENTS.QUEUE_INTERRUPT, onQueueInterrupt],
        [HUB_EVENTS.CHECKPOINT_SAVE, onCheckpointSave],
        [HUB_EVENTS.CHECKPOINT_RESUME, onCheckpointResume],
        [HUB_EVENTS.RESTORE_SNAPSHOT_STATE, onCheckpointResume],
        [HUB_EVENTS.CHECKPOINT_CLEAR, onCheckpointClear],
        [HUB_EVENTS.HOLD_CHANGE, onHoldChange],
        [HUB_EVENTS.HOLD_RERUN, onHoldRerun],
        [HUB_EVENTS.PROMPT_CLAIMED, onPromptClaimed],
        [HUB_EVENTS.SEQUENCE_CHANGED, onSequenceChanged],
      ];
      for (const [evt, fn] of listeners) eventBus.addEventListener(evt, fn);
      node._iseqSaverCleanup = () => {
        if (node._iseqSaverWriteTimer) {
          clearTimeout(node._iseqSaverWriteTimer);
          node._iseqSaverWriteTimer = null;
        }
        if (node._iseqSaverExistsTimer) {
          clearTimeout(node._iseqSaverExistsTimer);
          node._iseqSaverExistsTimer = null;
        }
        if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
          window.removeEventListener("beforeunload", onBeforeUnload);
        }
        for (const [evt, fn] of listeners) eventBus.removeEventListener(evt, fn);
      };
    }

    const initEpoch = node._iseqSaverEpoch;
    node._iseqOnMemberParamsApplied = () => {
      node._iseqSaverEmbedEditor?.syncFromHost?.();
      // A restored seed is not a user seed edit; keep the internal next.
      node._iseqSaverCounterSeed = Math.max(
        0, Math.floor(Number(widgetOf(node, "counter")?.value) || 0),
      );
      syncFromWidgets(node, { preserveIndex: true });
    };
    renderNodeState(node);
    bindWidgetAutoSync(node);
    attachMemberParamWatchers(node, HUB_SECTIONS.SAVER);

    queueMicrotask(() => {
      if (node._iseqSaverDisposed || initEpoch !== node._iseqSaverEpoch) return;
      bindWidgetAutoSync(node);
      restoreSaverStateByMode(node, "", initEpoch);
    });

    node._iseqSaverIdSyncTimer = setTimeout(() => {
      node._iseqSaverIdSyncTimer = null;
      if (node._iseqSaverDisposed || initEpoch !== node._iseqSaverEpoch) return;
      bindWidgetAutoSync(node);
      restoreSaverStateByMode(node, "", initEpoch);
    }, 80);

    return ret;
  };

  // --- Graph & Execution Hooks ---
  nodeType.prototype.getExtraMenuOptions = function (_canvas, options) {
    origGetExtraMenuOptions?.apply(this, arguments);
    if (Array.isArray(options)) {
      options.push({
        content: "Refresh Info Fields Config",
        callback: () => this.refreshSaverConfig?.(),
      });
    }
  };

  nodeType.prototype.onConfigure = function (info) {
    // Positional widget values remap by name before the host assigns
    // them: date_override drops, embed_text/overwrite_mode/format/
    // quality/save_workflow land in the 1.1.1 order with values kept.
    migrateSaverWidgetValues(info);
    const retCfg = origOnConfigure ? origOnConfigure.apply(this, arguments) : undefined;
    migrateLegacyInterface(this, "ImageSeqSaver", info);
    if (this._iseqSaverDisposed) return retCfg;
    ensureNodeInstanceUid(this, "saver", { forceNew: false });
    scheduleGraphIdentityReconcile(this);
    const normalizedCfgKey = getSaverStateKey(this, this.properties?.saverStateKey || "", {
      createUidIfMissing: false,
    });
    if (normalizedCfgKey && this.properties) {
      delete this.properties.saverStateKey;
    }
    this._iseqSaverConfigured = true;
    this._iseqSaverEpoch = (this._iseqSaverEpoch || 0) + 1;
    const cfgEpoch = this._iseqSaverEpoch;
    bindWidgetAutoSync(this);
    // Defer until links exist so membership reads true on workflow switch.
    setTimeout(() => {
      if (!this._iseqSaverDisposed && cfgEpoch === this._iseqSaverEpoch) {
        restoreSaverStateByMode(this, "", cfgEpoch);
      }
    }, 0);
    return retCfg;
  };

  nodeType.prototype.onConnectionsChange = function () {
    const ret = origOnConnectionsChange
      ? origOnConnectionsChange.apply(this, arguments)
      : undefined;
    if (!this._iseqSaverDisposed && this._iseqSaverLogicInitialized) {
      void syncMemberParams(this, HUB_SECTIONS.SAVER);
    }
    return ret;
  };

  nodeType.prototype.onExecuted = function (message) {
    const retExec = origOnExecuted ? origOnExecuted.apply(this, arguments) : undefined;
    // State intake runs through the prompt-checked global executed listener.
    void message;
    return retExec;
  };

  nodeType.prototype.onRemoved = function () {
    this._iseqSaverDisposed = true;
    this._iseqSaverEpoch = (this._iseqSaverEpoch || 0) + 1;
    if (this.properties) {
      delete this.properties.saverStateKey;
      delete this.properties.iseq_saver_snapshot;
      delete this.properties[HOLD_PROPERTY];
    }
    this._iseqSaverCleanup?.();
    this._iseqSaverCleanup = null;
    this._iseqSaverUiCleanup?.();
    this._iseqSaverUiCleanup = null;
    if (this._iseqSaverIdSyncTimer) {
      clearTimeout(this._iseqSaverIdSyncTimer);
      this._iseqSaverIdSyncTimer = null;
    }
    this._iseqUIDOMBox?.destroy?.();
    origOnRemoved?.apply(this, arguments);
  };
}

export const registerSaver = registerSaverLogic;
