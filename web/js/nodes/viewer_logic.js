// © 2026 Herman Kwan | Released under the MIT License
// web/js/nodes/viewer_logic.js
// Engine and controller layer for ImageSeqViewer: playlist, A/B compare, member restore.
// @layer engine+controller
// @version v1.1.0.20261226.1 | @date 2026-12-26 | Plain Viewer cache clear messages

import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";
import {
  HUB_EVENTS,
  HUB_RESTORE_MODES,
  HUB_SECTIONS,
  buildNodeStateKey,
  captureSavedWorkflowViewState,
  clearAllViewerCacheEndpoint,
  clearSnapshotSectionState,
  clearViewerCacheEndpoint,
  consumeExplicitCheckpointResume,
  extractNodeSectionFromCheckpoint,
  promptBelongsToNode,
  promptClaims,
  unwrapEnvelope,
  findActiveQueuerNode,
  getViewerCacheStats,
  getWorkflowRestoreMode,
  applyCheckpointMemberParamsToNode,
  loadNodeCheckpointState,
  notifyMemberParamEdit,
  markExecutedConsumed,
  readReloadTransientState,
  takeBufferedExecuted,
  readViewerSectionState,
  restoreSavedWorkflowViewState,
  scheduleGraphIdentityReconcile,
  syncViewerCacheRefs,
  writeReloadTransientState,
  writeViewerSectionState,
} from "../core/hub.js";
import { readNodeUid, readWorkflowUid } from "../core/identity.js";
import { isMemberNode } from "../core/membership.js";
import { migrateLegacyInterface } from "../core/interface_migration.js";
import {
  lookupPromptEntryFast,
  promptEntryBelongsToNode,
  promptIdFromEvent,
} from "../core/envelope.js";
import { comfyGetJson, imageUrl, probeUrlBytes, thumbUrl } from "../core/api.js";
import { setupViewerUI } from "./viewer_ui.js";
import {
  hasBothABInputsConnected,
  pruneLegacyViewerInputs,
  resolveViewerExecutedStep,
} from "./viewer_inputs.js";

// --- Constants & Shared Config ---

export const FLAG_CYCLE = ["none", "keep", "rework", "reject"];
export const COMPARE_CYCLE = ["off", "wipe", "toggle"];
const VIEWER_STATE_PREFIX = "iseq_viewer_state_v3";
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 12;

// --- Legacy Local Copy Purge ---

function purgeLegacyViewerLocalState() {
  if (typeof localStorage === "undefined") return;
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(`${VIEWER_STATE_PREFIX}:`)) keys.push(key);
    }
    keys.forEach((key) => localStorage.removeItem(key));
  } catch (_) {}
}

// --- Playlist & Checkpoint Engine ---

export class ViewerPlaylistEngine {
  normalizePath(rawPath) {
    let s = String(rawPath || "").trim();
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      s = s.slice(1, -1).trim();
    }
    return s.replace(/\\/g, "/");
  }

  toThumbUrl(rawPath, size = 256) {
    const normalized = this.normalizePath(rawPath);
    if (!normalized) return "";
    if (/^(https?:\/\/|data:|blob:|\/view\?)/i.test(normalized)) {
      return normalized;
    }
    if (normalized.startsWith("/iseq/")) {
      return normalized;
    }
    return thumbUrl(normalized, size);
  }

  toHighResUrl(rawPath) {
    const normalized = this.normalizePath(rawPath);
    if (!normalized) return "";
    if (/^(https?:\/\/|data:|blob:)/i.test(normalized)) {
      return normalized;
    }
    if (normalized.startsWith("/view?") || normalized.startsWith("/iseq/image")) {
      return normalized;
    }
    if (normalized.startsWith("/iseq/thumb")) {
      try {
        const parsed = new URL(normalized, "http://localhost");
        const p = parsed.searchParams.get("path");
        if (p) {
          return imageUrl(p);
        }
      } catch (_) {}
      return normalized;
    }
    return imageUrl(normalized);
  }

  toFallbackHighResUrl(rawPath) {
    const normalized = this.normalizePath(rawPath);
    if (!normalized) return "";
    if (/^(https?:\/\/|data:|blob:|\/view\?)/i.test(normalized)) {
      return normalized;
    }
    if (normalized.startsWith("/iseq/")) {
      return normalized;
    }
    return thumbUrl(normalized, 4096);
  }

  buildComfyViewUrl(imgObj) {
    if (!imgObj || typeof imgObj !== "object") return "";
    if (imgObj.full_path) {
      return this.toHighResUrl(imgObj.full_path);
    }
    if (!imgObj.filename) return "";
    const params = new URLSearchParams();
    params.set("filename", String(imgObj.filename));
    if (imgObj.subfolder) {
      params.set("subfolder", String(imgObj.subfolder));
    }
    params.set("type", String(imgObj.type || "output"));
    return `/view?${params.toString()}`;
  }

  parseCacheBasename(baseName) {
    const raw = String(baseName || "").trim();
    if (!raw) return null;
    if (/^s\d{6}_\d+_[ab]_[0-9a-f]{12}\.jpg$/i.test(raw)) {
      return { label: "", isCache: true };
    }

    const compactLabeled = raw.match(
      /^[0-9a-zA-Z_-]{4,24}_[ab]_\d+x\d+_[0-9a-fA-F]{6,64}_(.+?)(?:\.png)?$/i,
    );
    if (compactLabeled && compactLabeled[1]) {
      const cleanedLabel = String(compactLabeled[1]).replace(/_+$/g, "").trim();
      if (cleanedLabel) {
        return { label: cleanedLabel, isCache: true };
      }
    }

    const compactUnlabeled = raw.match(
      /^[0-9a-zA-Z_-]{4,24}_[ab]_\d+x\d+_[0-9a-fA-F]{6,64}_*\.png$/i,
    );
    if (compactUnlabeled) {
      return { label: "", isCache: true };
    }

    const labeledMatch = raw.match(
      /^iseq_[ab]_\d+x\d+_[0-9a-fA-F]{6,32}_(.+?)(?:\.png)?$/i,
    );
    if (labeledMatch && labeledMatch[1]) {
      const cleanedLabel = String(labeledMatch[1]).replace(/_+$/g, "").trim();
      if (cleanedLabel) {
        return { label: cleanedLabel, isCache: true };
      }
    }

    const legacyLabeledMatch = raw.match(/^iseq_[ab]_\d+_\d+x\d+_\d+_(.+)$/i);
    if (legacyLabeledMatch && legacyLabeledMatch[1]) {
      const cleanedLabel = String(legacyLabeledMatch[1]).replace(/_+$/g, "").trim();
      if (cleanedLabel) {
        return { label: cleanedLabel, isCache: true };
      }
    }

    if (
      /^iseq_[ab]_\d+x\d+_[0-9a-fA-F]{6,32}\.png$/i.test(raw) ||
      /^iseq_[ab]_\d+_\d+x\d+_\d+\.png$/i.test(raw)
    ) {
      return { label: "", isCache: true };
    }

    return null;
  }

  isCorruptedOrBareCacheName(name) {
    const s = String(name || "").trim();
    if (!s) return true;
    if (/^Preview\(/i.test(s)) return true;
    if (/^[0-9_]+_?$/i.test(s) && !/\.[a-z0-9]{2,5}$/i.test(s)) return true;
    return false;
  }

  extractDisplayFilename(rawPath, displayName = "") {
    const cleanName = String(displayName || "").trim();
    if (cleanName) {
      const parts = cleanName.split("?")[0].replace(/\\/g, "/").split("/");
      const rawPart = (parts.pop() || cleanName).trim();
      const parsedCache = this.parseCacheBasename(rawPart);
      if (parsedCache) {
        return parsedCache.label || `Preview (${rawPart})`;
      }
      return rawPart.replace(/_+$/g, "").trim() || rawPart;
    }

    const normalized = this.normalizePath(rawPath);
    if (!normalized) return "";

    let candidateName = normalized;
    if (normalized.startsWith("/view?")) {
      try {
        const parsed = new URL(normalized, "http://localhost");
        candidateName = parsed.searchParams.get("filename") || normalized;
      } catch (_) {
        candidateName = normalized;
      }
    } else if (normalized.startsWith("/iseq/image") || normalized.startsWith("/iseq/thumb")) {
      try {
        const parsed = new URL(normalized, "http://localhost");
        const innerPath = parsed.searchParams.get("path");
        if (innerPath) candidateName = innerPath;
      } catch (_) {}
    }

    const baseName =
      (candidateName.split("?")[0].replace(/\\/g, "/").split("/").pop() || "").trim();
    if (!baseName) return "";

    const parsedCache = this.parseCacheBasename(baseName);
    if (parsedCache) {
      return parsedCache.label || `Preview (${baseName})`;
    }

    return baseName.replace(/_+$/g, "").trim() || baseName;
  }

  buildImageEntry(rawPathA, meta = {}) {
    const normalizedA = this.normalizePath(rawPathA);
    const isViewUrl = normalizedA.startsWith("/view?");
    const filePart = normalizedA
      ? this.extractDisplayFilename(
          normalizedA,
          meta.displayFilename || meta.sourceFilename || "",
        )
      : "";

    const dirPart =
      meta.sourcePath ||
      (isViewUrl
        ? ""
        : normalizedA.lastIndexOf("/") >= 0
          ? normalizedA.slice(0, normalizedA.lastIndexOf("/"))
          : "");

    const rawPathB = meta.comparePath || meta.compareUrl || "";
    const normalizedB = this.normalizePath(rawPathB);
    const filePartB = normalizedB
      ? this.extractDisplayFilename(
          normalizedB,
          meta.compareDisplayFilename || meta.compareFilename || "",
        )
      : "";

    return {
      step: Math.max(1, Math.floor(Number(meta.step) || 1)),
      sub: Math.max(0, Math.floor(Number(meta.sub) || 0)),
      sourceName: meta.sourceName || meta.source_name || filePart,
      source_name: meta.sourceName || meta.source_name || filePart,
      path: dirPart,
      filename: filePart,
      compareFilename: filePartB || null,
      fullPath: normalizedA,
      thumbUrl: normalizedA ? this.toThumbUrl(normalizedA, 256) : "",
      url: normalizedA ? this.toHighResUrl(normalizedA) : "",
      fallbackUrl: normalizedA ? this.toFallbackHighResUrl(normalizedA) : "",
      comparePath: normalizedB || null,
      compareThumbUrl: normalizedB ? this.toThumbUrl(normalizedB, 256) : null,
      compareUrl: normalizedB ? this.toHighResUrl(normalizedB) : null,
      compareFallbackUrl: normalizedB
        ? this.toFallbackHighResUrl(normalizedB)
        : null,
      width: meta.width ?? null,
      height: meta.height ?? null,
      compareWidth: meta.compareWidth ?? null,
      compareHeight: meta.compareHeight ?? null,
      sizeBytes: meta.sizeBytes ?? null,
      compareSizeBytes: meta.compareSizeBytes ?? null,
      flag: meta.flag || "none",
      aCache: meta.aCache || null,
      aCacheRel: meta.aCacheRel || null,
      bCache: meta.bCache || null,
      bCacheRel: meta.bCacheRel || null,
      aSource: meta.aSource || null,
      bSource: meta.bSource || null,
      evicted: Boolean(meta.evicted),
      cacheError: meta.cacheError || "",
      loadFailed: false,
      compareLoadFailed: false,
    };
  }

  // Evicted or cleared cache sides become placeholders; frame records stay.
  markCacheEvicted(images, names = null) {
    const wanted = names ? new Set(names) : null;
    let changed = false;
    const next = (Array.isArray(images) ? images : []).map((img) => {
      const dropA = img.aCache && (!wanted || wanted.has(img.aCache));
      const dropB = img.bCache && (!wanted || wanted.has(img.bCache));
      if (!dropA && !dropB) return img;
      changed = true;
      return {
        ...img,
        ...(dropA
          ? { aCache: null, aCacheRel: null, fullPath: "", thumbUrl: "", url: "", fallbackUrl: "" }
          : {}),
        ...(dropB
          ? {
              bCache: null,
              bCacheRel: null,
              comparePath: null,
              compareThumbUrl: null,
              compareUrl: null,
              compareFallbackUrl: null,
            }
          : {}),
        evicted: Boolean(img.evicted || (dropA && !img.aSource)),
      };
    });
    return { images: next, changed };
  }

  restoreImageEntry(rawItem) {
    if (!rawItem || typeof rawItem !== "object") return null;
    const cacheNameOf = (raw) => {
      const base = this.normalizePath(raw).split("/").pop() || "";
      return /^s\d{6}_\d+_[ab]_[0-9a-f]{12}\.jpg$/i.test(base) ? base : null;
    };
    const aCacheRel = this.normalizePath(rawItem.a_cache || rawItem.aCache || "");
    const bCacheRel = this.normalizePath(rawItem.b_cache || rawItem.bCache || "");
    const aCache = cacheNameOf(aCacheRel);
    const bCache = cacheNameOf(bCacheRel);
    const evicted = Boolean(rawItem.evicted);
    // Source frames read their file; cached frames read the scoped display copy.
    const aSource = this.normalizePath(rawItem.a_source || rawItem.aSource || "") || null;
    const rawBSource = this.normalizePath(rawItem.b_source || rawItem.bSource || "");
    const bSource = rawBSource && !rawBSource.includes(".iseq_cache/") ? rawBSource : null;
    const legacyUrlPath = (raw) => {
      const text = String(raw || "");
      const match = /[?&]path=([^&]+)/.exec(text);
      if (!match) return "";
      try { return this.normalizePath(decodeURIComponent(match[1])); } catch (_) { return ""; }
    };
    const legacyA = this.normalizePath(rawItem.fullPath || rawItem.full_path || "") ||
      legacyUrlPath(rawItem.url);
    const legacyB = this.normalizePath(rawItem.comparePath || rawItem.compare_path || "") ||
      legacyUrlPath(rawItem.compare_url || rawItem.compareUrl);
    const sourceKeyA = evicted ? "" : aSource || (aCache ? aCacheRel : legacyA);
    const sourceKeyB = bSource || (bCache ? bCacheRel : legacyB);
    const hasStep = rawItem.step != null || rawItem.step_index != null;
    if (!sourceKeyA && !sourceKeyB && !evicted && !hasStep) return null;

    const restoredNameA = this.isCorruptedOrBareCacheName(rawItem.filename)
      ? this.extractDisplayFilename(sourceKeyA)
      : this.extractDisplayFilename(sourceKeyA, rawItem.filename);
    const restoredNameB = this.isCorruptedOrBareCacheName(rawItem.compareFilename)
      ? this.extractDisplayFilename(sourceKeyB)
      : this.extractDisplayFilename(sourceKeyB, rawItem.compareFilename);

    return this.buildImageEntry(sourceKeyA, {
      step: rawItem.step ?? rawItem.step_index ?? rawItem.stepIndex,
      sub: rawItem.sub ?? rawItem.sub_index ?? rawItem.subIndex,
      sourceName: rawItem.source_name || rawItem.sourceName || rawItem.filename || "",
      sourcePath: rawItem.path || "",
      displayFilename: restoredNameA,
      comparePath: sourceKeyB,
      compareDisplayFilename: restoredNameB,
      width: rawItem.orig_width ?? rawItem.origWidth ?? rawItem.width ?? null,
      height: rawItem.orig_height ?? rawItem.origHeight ?? rawItem.height ?? null,
      compareWidth: rawItem.compare_orig_width ?? rawItem.compareWidth ?? rawItem.compare_width ?? null,
      compareHeight: rawItem.compare_orig_height ?? rawItem.compareHeight ?? rawItem.compare_height ?? null,
      // Cached frames stored display-copy bytes; only source frames keep a size.
      sizeBytes: aSource ? rawItem.sizeBytes ?? rawItem.size_bytes ?? null : null,
      compareSizeBytes: bSource ? rawItem.compareSizeBytes ?? rawItem.compare_size_bytes ?? null : null,
      flag: FLAG_CYCLE.includes(rawItem.flag) ? rawItem.flag : "none",
      aCache: evicted ? null : aCache,
      aCacheRel: evicted ? null : aCacheRel || null,
      bCache,
      bCacheRel: bCacheRel || null,
      aSource,
      bSource,
      evicted,
    });
  }

  buildCompareEntry(rawPath) {
    const normalized = this.normalizePath(rawPath);
    if (!normalized) return null;
    const filePart = this.extractDisplayFilename(normalized);
    return {
      fullPath: normalized,
      filename: filePart,
      thumbUrl: this.toThumbUrl(normalized, 256),
      url: this.toHighResUrl(normalized),
      fallbackUrl: this.toFallbackHighResUrl(normalized),
    };
  }

  clampIndex(index, length) {
    const safeLen = Math.max(0, Number(length) || 0);
    if (safeLen <= 0) return 0;
    const safeIdx = Number.isFinite(Number(index)) ? Math.floor(Number(index)) : 0;
    return Math.max(0, Math.min(safeIdx, safeLen - 1));
  }

  // Keep count is 1-based completed/step count so images beyond the checkpoint step are not shown.
  resolveCheckpointKeepCount(checkpointData = null, extra = {}) {
    const candidates = [
      extra.maxKeepCount,
      extra.anchorCompletedCount,
      checkpointData?.anchorCompletedCount,
      extra.completedCount,
      extra.completed_count,
      checkpointData?.completedCount,
      checkpointData?.completed_count,
      extra.snapshotStep,
      extra.snapshot_step,
      checkpointData?.snapshot_step,
      checkpointData?.snapshotStep,
    ];
    for (const raw of candidates) {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) {
        return Math.floor(n);
      }
    }

    const stepCandidates = [extra.startStep, extra.checkpointStep, extra.current];
    for (const rawStep of stepCandidates) {
      const s = Number(rawStep);
      if (Number.isFinite(s) && s >= 1) {
        return Math.floor(s);
      }
    }

    return null;
  }

  // Viewer snapshot current_index is already 0-based; Queuer step/completed_count are 1-based counts.
  resolveCheckpointZeroBasedIndex(checkpointData = null, extra = {}, maxLength = 0) {
    const safeLen = Math.max(0, Number(maxLength) || 0);
    if (safeLen <= 0) return 0;

    const directZeroBasedCandidates = [
      extra.currentIndex,
      extra.current_index,
      checkpointData?.currentIndex,
      checkpointData?.current_index,
      extra.anchorIndex,
      checkpointData?.anchorIndex,
    ];
    for (const raw of directZeroBasedCandidates) {
      if (raw === undefined || raw === null || raw === "") continue;
      const n = Number(raw);
      if (Number.isFinite(n) && n >= 0) {
        return this.clampIndex(Math.floor(n), safeLen);
      }
    }

    const oneBasedStepCandidates = [
      extra.snapshotStep,
      extra.snapshot_step,
      checkpointData?.snapshot_step,
      checkpointData?.snapshotStep,
      extra.current,
      extra.startStep,
      extra.checkpointStep,
      extra.completedCount,
      extra.completed_count,
      checkpointData?.completedCount,
      checkpointData?.completed_count,
    ];
    for (const raw of oneBasedStepCandidates) {
      if (raw === undefined || raw === null || raw === "") continue;
      const n = Number(raw);
      if (Number.isFinite(n) && n >= 1) {
        return this.clampIndex(Math.floor(n) - 1, safeLen);
      }
    }

    return this.clampIndex(safeLen - 1, safeLen);
  }

  truncateImagesToCheckpoint(images = [], checkpointData = null, extra = {}) {
    const list = Array.isArray(images) ? [...images] : [];
    const keepCount = this.resolveCheckpointKeepCount(checkpointData, extra);
    if (keepCount == null || keepCount <= 0) {
      return list;
    }
    if (list.some((img) => Number(img?.step) > 0)) {
      return list.filter((img) => Math.max(1, Math.floor(Number(img.step) || 1)) <= keepCount);
    }
    return list.slice(0, Math.min(list.length, keepCount));
  }

  clearForNewBatch() {
    return {
      images: [],
      compareImages: [],
      currentIndex: 0,
      hasUnseenNewFrame: false,
      isBatchRunning: true,
      toggleShowCompareB: false,
      isCheckpointResume: false,
      checkpointResumed: false,
      resumeStep: null,
      checkpointData: null,
      isCleared: false,
      completed: 0,
      total: 0,
      zoom: 1,
      panX: 0,
      panY: 0,
      isDividerHovered: false,
      isDividerDragging: false,
    };
  }

  clearEmptyState(isCleared = false) {
    return {
      images: [],
      compareImages: [],
      currentIndex: 0,
      hasUnseenNewFrame: false,
      isBatchRunning: false,
      toggleShowCompareB: false,
      isCheckpointResume: false,
      checkpointResumed: false,
      resumeStep: null,
      checkpointData: null,
      isCleared: Boolean(isCleared),
      completed: 0,
      total: 0,
      zoom: 1,
      panX: 0,
      panY: 0,
      isDividerHovered: false,
      isDividerDragging: false,
    };
  }

  prepareForResume({
    state,
    comparePaths = [],
    resumeStep = null,
    checkpointData = null,
    extraPayload = {},
  }) {
    const rawExisting = Array.isArray(state?.images) ? [...state.images] : [];
    const keepCount = this.resolveCheckpointKeepCount(checkpointData, {
      ...extraPayload,
      startStep: extraPayload.startStep ?? resumeStep,
    });
    const trimmedImages = this.truncateImagesToCheckpoint(rawExisting, checkpointData, {
      ...extraPayload,
      startStep: extraPayload.startStep ?? resumeStep,
    });

    const safeIdx = this.resolveCheckpointZeroBasedIndex(
      checkpointData,
      { ...extraPayload, startStep: extraPayload.startStep ?? resumeStep },
      trimmedImages.length,
    );
    const syncedCompare = this.syncCompareList({ state, comparePaths });

    return {
      images: trimmedImages,
      compareImages: syncedCompare,
      currentIndex: safeIdx,
      hasUnseenNewFrame: false,
      isBatchRunning: true,
      toggleShowCompareB: false,
      isCheckpointResume: true,
      checkpointResumed: true,
      resumeStep: keepCount ?? safeIdx + 1,
      checkpointData: checkpointData || state?.checkpointData || null,
      isCleared: false,
    };
  }

  syncCompareList({ state, comparePaths }) {
    const prevList = Array.isArray(state?.compareImages) ? state.compareImages : [];
    if (!Array.isArray(comparePaths) || comparePaths.length === 0) {
      return prevList;
    }
    const seen = new Set();
    const nextList = [];
    for (const p of comparePaths) {
      const entry = this.buildCompareEntry(p);
      if (!entry) continue;
      const key = entry.url || entry.fullPath;
      if (seen.has(key)) continue;
      seen.add(key);
      nextList.push(entry);
    }
    return nextList.length > 0 ? nextList : prevList;
  }

  appendSingleImage({ state, rawPathA, userLocked, meta = {} }) {
    const images = Array.isArray(state?.images) ? [...state.images] : [];
    const compareImages = Array.isArray(state?.compareImages) ? [...state.compareImages] : [];
    let currentIndex = this.clampIndex(state?.currentIndex ?? 0, images.length);
    let hasUnseenNewFrame = !!state?.hasUnseenNewFrame;

    const normalizedA = this.normalizePath(rawPathA);
    const normalizedB = this.normalizePath(
      meta.comparePath || meta.compareUrl || "",
    );
    if (!normalizedA && !normalizedB && !meta.cacheError && !meta.evicted) {
      return { images, compareImages, currentIndex, hasUnseenNewFrame, added: false };
    }

    const entry = this.buildImageEntry(normalizedA, { ...meta, comparePath: normalizedB });

    // A rerun of the same step and sub-index replaces that frame in place and keeps its flag.
    const existingIdx = images.findIndex(
      (img) =>
        Math.max(1, Math.floor(Number(img.step) || 1)) === entry.step &&
        Math.max(0, Math.floor(Number(img.sub) || 0)) === entry.sub,
    );

    if (existingIdx >= 0) {
      const prev = images[existingIdx];
      const nextFilename =
        entry.filename && !this.isCorruptedOrBareCacheName(entry.filename)
          ? entry.filename
          : !this.isCorruptedOrBareCacheName(prev.filename)
            ? prev.filename
            : entry.filename || prev.filename;
      const nextCompareFilename =
        entry.compareFilename && !this.isCorruptedOrBareCacheName(entry.compareFilename)
          ? entry.compareFilename
          : !this.isCorruptedOrBareCacheName(prev.compareFilename)
            ? prev.compareFilename
            : entry.compareFilename || prev.compareFilename || null;

      images[existingIdx] = {
        ...prev,
        ...entry,
        path: entry.path || prev.path || "",
        filename: nextFilename,
        compareFilename: nextCompareFilename,
        fullPath: entry.fullPath || prev.fullPath || "",
        thumbUrl: entry.thumbUrl || prev.thumbUrl || "",
        url: entry.url || prev.url || "",
        fallbackUrl: entry.fallbackUrl || prev.fallbackUrl || "",
        comparePath: entry.comparePath ?? prev.comparePath ?? null,
        compareThumbUrl: entry.compareThumbUrl ?? prev.compareThumbUrl ?? null,
        compareUrl: entry.compareUrl ?? prev.compareUrl ?? null,
        compareFallbackUrl: entry.compareFallbackUrl ?? prev.compareFallbackUrl ?? null,
        width: entry.width ?? prev.width ?? null,
        height: entry.height ?? prev.height ?? null,
        compareWidth: entry.compareWidth ?? prev.compareWidth ?? null,
        compareHeight: entry.compareHeight ?? prev.compareHeight ?? null,
        sizeBytes: entry.sizeBytes ?? prev.sizeBytes ?? null,
        compareSizeBytes: entry.compareSizeBytes ?? prev.compareSizeBytes ?? null,
        flag: prev.flag || entry.flag || "none",
        loadFailed: false,
        compareLoadFailed: false,
      };
      if (!userLocked) {
        currentIndex = existingIdx;
        hasUnseenNewFrame = false;
      } else if (existingIdx !== currentIndex) {
        hasUnseenNewFrame = true;
      }
      return { images, compareImages, currentIndex, hasUnseenNewFrame, added: false };
    }

    const insertIdx = images.findIndex(
      (img) =>
        Math.max(1, Math.floor(Number(img.step) || 1)) > entry.step ||
        (Math.max(1, Math.floor(Number(img.step) || 1)) === entry.step &&
          Math.max(0, Math.floor(Number(img.sub) || 0)) > entry.sub),
    );
    if (insertIdx >= 0) images.splice(insertIdx, 0, entry);
    else images.push(entry);
    const latestIdx = insertIdx >= 0 ? insertIdx : images.length - 1;
    if (!userLocked) {
      currentIndex = latestIdx;
      hasUnseenNewFrame = false;
    } else {
      currentIndex = this.clampIndex(currentIndex, images.length);
      hasUnseenNewFrame = latestIdx !== currentIndex;
    }

    return { images, compareImages, currentIndex, hasUnseenNewFrame, added: true };
  }

  assignCompareToImage({
    state,
    index,
    rawComparePath,
    compareWidth = null,
    compareHeight = null,
    compareSizeBytes = null,
  }) {
    const images = Array.isArray(state?.images) ? [...state.images] : [];
    const safeIdx = this.clampIndex(index, images.length);
    if (images.length === 0) return { images, changed: false };

    const normalized = this.normalizePath(rawComparePath);
    const nextPath = normalized || null;
    const nextFilename = normalized ? this.extractDisplayFilename(normalized) : null;
    const nextUrl = normalized ? this.toHighResUrl(normalized) : null;
    const nextThumbUrl = normalized ? this.toThumbUrl(normalized, 256) : null;
    const nextFallbackUrl = normalized ? this.toFallbackHighResUrl(normalized) : null;
    const prev = images[safeIdx];
    const nextW = compareWidth ?? prev.compareWidth ?? null;
    const nextH = compareHeight ?? prev.compareHeight ?? null;
    const nextSize = compareSizeBytes ?? prev.compareSizeBytes ?? null;

    if (
      prev.comparePath === nextPath &&
      prev.compareFilename === nextFilename &&
      prev.compareUrl === nextUrl &&
      prev.compareWidth === nextW &&
      prev.compareHeight === nextH &&
      prev.compareSizeBytes === nextSize
    ) {
      return { images, changed: false };
    }

    images[safeIdx] = {
      ...prev,
      comparePath: nextPath,
      compareFilename: nextFilename,
      compareThumbUrl: nextThumbUrl,
      compareUrl: nextUrl,
      compareFallbackUrl: nextFallbackUrl,
      compareWidth: nextW,
      compareHeight: nextH,
      compareSizeBytes: nextSize,
      compareLoadFailed: false,
    };
    return { images, changed: true };
  }

  applyImageMeta({ state, index, meta = {} }) {
    const images = Array.isArray(state?.images) ? [...state.images] : [];
    if (index < 0 || index >= images.length) {
      return { images, changed: false };
    }

    const prev = images[index];
    const nextWidth = meta.width ?? prev.width ?? null;
    const nextHeight = meta.height ?? prev.height ?? null;
    const nextCompareWidth = meta.compareWidth ?? prev.compareWidth ?? null;
    const nextCompareHeight = meta.compareHeight ?? prev.compareHeight ?? null;
    const nextSizeBytes = meta.sizeBytes ?? prev.sizeBytes ?? null;
    const nextCompareSizeBytes = meta.compareSizeBytes ?? prev.compareSizeBytes ?? null;
    const nextFilename =
      meta.displayFilename && !this.isCorruptedOrBareCacheName(meta.displayFilename)
        ? String(meta.displayFilename)
        : prev.filename;
    const nextCompareFilename =
      meta.compareDisplayFilename &&
      !this.isCorruptedOrBareCacheName(meta.compareDisplayFilename)
        ? String(meta.compareDisplayFilename)
        : prev.compareFilename || null;
    const nextPath = meta.sourcePath || prev.path || "";

    const changed =
      nextWidth !== prev.width ||
      nextHeight !== prev.height ||
      nextCompareWidth !== prev.compareWidth ||
      nextCompareHeight !== prev.compareHeight ||
      nextSizeBytes !== prev.sizeBytes ||
      nextCompareSizeBytes !== prev.compareSizeBytes ||
      nextFilename !== prev.filename ||
      nextCompareFilename !== prev.compareFilename ||
      nextPath !== prev.path;

    if (!changed) {
      return { images, changed: false };
    }

    images[index] = {
      ...prev,
      width: nextWidth,
      height: nextHeight,
      compareWidth: nextCompareWidth,
      compareHeight: nextCompareHeight,
      sizeBytes: nextSizeBytes,
      compareSizeBytes: nextCompareSizeBytes,
      filename: nextFilename,
      compareFilename: nextCompareFilename,
      path: nextPath,
    };

    return { images, changed: true };
  }

  cycleImageFlag({ state, index }) {
    const images = Array.isArray(state?.images) ? [...state.images] : [];
    const safeIdx = this.clampIndex(index, images.length);
    if (images.length === 0) return { images, changed: false, flag: "none" };

    const currFlag = images[safeIdx].flag || "none";
    const pos = FLAG_CYCLE.indexOf(currFlag);
    const nextFlag = FLAG_CYCLE[(pos + 1) % FLAG_CYCLE.length];

    images[safeIdx] = {
      ...images[safeIdx],
      flag: nextFlag,
    };

    return { images, changed: true, flag: nextFlag };
  }

  cycleCompareMode(currentMode) {
    const idx = COMPARE_CYCLE.indexOf(currentMode);
    return COMPARE_CYCLE[(idx + 1) % COMPARE_CYCLE.length];
  }

  selectIndex({ state, targetIndex }) {
    const images = Array.isArray(state?.images) ? state.images : [];
    if (images.length === 0) return { changed: false, currentIndex: 0 };
    const clamped = this.clampIndex(targetIndex, images.length);
    return { changed: clamped !== state.currentIndex, currentIndex: clamped };
  }

  stepPrev({ state }) {
    const images = Array.isArray(state?.images) ? state.images : [];
    if (images.length === 0 || state.currentIndex <= 0) {
      return { changed: false, currentIndex: state?.currentIndex ?? 0 };
    }
    return {
      changed: true,
      currentIndex: this.clampIndex(state.currentIndex - 1, images.length),
    };
  }

  stepNext({ state }) {
    const images = Array.isArray(state?.images) ? state.images : [];
    if (images.length === 0 || state.currentIndex >= images.length - 1) {
      return { changed: false, currentIndex: state?.currentIndex ?? 0 };
    }
    return {
      changed: true,
      currentIndex: this.clampIndex(state.currentIndex + 1, images.length),
    };
  }

  jumpToLatest({ state }) {
    const images = Array.isArray(state?.images) ? state.images : [];
    if (images.length === 0) {
      return { currentIndex: 0, hasUnseenNewFrame: false };
    }
    return {
      currentIndex: images.length - 1,
      hasUnseenNewFrame: false,
    };
  }

  extractPathA(message) {
    if (!message || typeof message !== "object") return null;
    for (const key of ["image_a_preview_path", "image_path", "saved_path"]) {
      const val = message[key];
      if (Array.isArray(val) && val.length > 0 && val[0]) return val[0];
      if (typeof val === "string" && val.trim()) return val;
    }
    for (const key of ["iseq_preview", "images"]) {
      const arr = message[key];
      if (Array.isArray(arr) && arr.length > 0) {
        const first = arr[0];
        if (typeof first === "string") return first;
        if (first && typeof first === "object") return this.buildComfyViewUrl(first);
      }
    }
    return null;
  }

  extractPathB(message) {
    if (!message || typeof message !== "object") return null;
    const raw = message.compare_path ?? message.image_b;
    const candidate = Array.isArray(raw) ? raw[0] : raw;
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    if (candidate && typeof candidate === "object") return this.buildComfyViewUrl(candidate);

    for (const key of ["iseq_compare", "image_b_preview"]) {
      const arr = message[key];
      if (Array.isArray(arr) && arr.length > 0) {
        const first = arr[0];
        if (typeof first === "string") return first;
        if (first && typeof first === "object") return this.buildComfyViewUrl(first);
      }
    }
    return null;
  }

  extractFrames(message) {
    if (!message || typeof message !== "object") return [];
    const unwrapList = (value) =>
      Array.isArray(value) && Array.isArray(value[0]) ? value[0] : Array.isArray(value) ? value : [];
    const listA = unwrapList(message.iseq_previews).length
      ? unwrapList(message.iseq_previews)
      : unwrapList(message.iseq_preview).length
        ? unwrapList(message.iseq_preview)
        : unwrapList(message.frames).length
          ? unwrapList(message.frames)
          : unwrapList(message.images);
    const listB = unwrapList(message.iseq_compares).length
      ? unwrapList(message.iseq_compares)
      : unwrapList(message.iseq_compare).length
        ? unwrapList(message.iseq_compare)
        : unwrapList(message.image_b_preview);
    const entryPath = (entry) => {
      if (typeof entry === "string") return entry;
      if (!entry || typeof entry !== "object") return "";
      return (
        entry.full_path || entry.fullPath || entry.path || entry.url ||
        this.buildComfyViewUrl(entry) || ""
      );
    };
    const entryNum = (entry, keys) => {
      for (const key of keys) {
        const value = Number(entry?.[key]);
        if (Number.isFinite(value) && value > 0) return value;
      }
      return null;
    };
    const scalarA = listA.length ? "" : this.extractPathA(message) || "";
    const scalarB = listB.length ? "" : this.extractPathB(message) || "";
    const count = Math.max(listA.length, listB.length, scalarA || scalarB ? 1 : 0);
    const frames = [];
    for (let sub = 0; sub < count; sub += 1) {
      const a = listA[sub] || null;
      const b = listB[sub] || null;
      const pathA = a ? entryPath(a) : sub === 0 ? scalarA : "";
      const pathB = b ? entryPath(b) : sub === 0 ? scalarB : "";
      const cacheError = a?.cache_error || b?.cache_error || "";
      if (!pathA && !pathB && !cacheError) continue;
      frames.push({
        pathA,
        pathB,
        aCache: a?.cache_name || null,
        aCacheRel: a?.cache_rel || null,
        bCache: b?.cache_name || null,
        bCacheRel: b?.cache_rel || null,
        aSource: a?.source_path || null,
        bSource: b?.source_path || null,
        cacheError,
        step: entryNum(a, ["step", "step_index", "stepIndex"]) ||
          entryNum(b, ["step", "step_index", "stepIndex"]) ||
          null,
        sub: entryNum(a, ["sub", "sub_index", "subIndex"]) != null
          ? Math.max(0, Math.floor(Number(a.sub ?? a.sub_index ?? a.subIndex)))
          : entryNum(b, ["sub", "sub_index", "subIndex"]) != null
            ? Math.max(0, Math.floor(Number(b.sub ?? b.sub_index ?? b.subIndex)))
            : sub,
        width: entryNum(a, ["orig_width", "width"]),
        height: entryNum(a, ["orig_height", "height"]),
        compareWidth: entryNum(b, ["orig_width", "width"]),
        compareHeight: entryNum(b, ["orig_height", "height"]),
        sizeBytes: entryNum(a, ["orig_size_bytes"]) ??
          (a?.source_path || a?.type === "source" ? entryNum(a, ["size_bytes", "sizeBytes"]) : null),
        compareSizeBytes: entryNum(b, ["orig_size_bytes"]) ??
          (b?.source_path || b?.type === "source" ? entryNum(b, ["size_bytes", "sizeBytes"]) : null),
        displayFilename: a?.display_name || a?.source_filename || "",
        compareDisplayFilename: b?.display_name || b?.source_filename || "",
      });
    }
    return frames;
  }

  extractEvictedNames(message, workflowUid = "", viewerUid = "") {
    const raw = Array.isArray(message?.cache_evicted)
      ? Array.isArray(message.cache_evicted[0])
        ? message.cache_evicted[0]
        : message.cache_evicted
      : [];
    return raw
      .filter(
        (item) =>
          item &&
          typeof item === "object" &&
          (!workflowUid || item.workflow_uid === workflowUid) &&
          (!viewerUid || item.viewer_uid === viewerUid),
      )
      .map((item) => String(item.name || ""))
      .filter(Boolean);
  }

  extractSingleMeta(message) {
    if (!message || typeof message !== "object") return {};
    const meta = {};

    const pickNum = (val) => {
      const raw = Array.isArray(val) ? val[0] : val;
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? n : null;
    };

    const pickStr = (val) => {
      const raw = Array.isArray(val) ? val[0] : val;
      return typeof raw === "string" && raw.trim() ? raw.trim() : "";
    };

    const previewObj =
      Array.isArray(message.iseq_preview) &&
      message.iseq_preview[0] &&
      typeof message.iseq_preview[0] === "object"
        ? message.iseq_preview[0]
        : null;

    const compareObj =
      Array.isArray(message.iseq_compare) &&
      message.iseq_compare[0] &&
      typeof message.iseq_compare[0] === "object"
        ? message.iseq_compare[0]
        : null;

    meta.width =
      pickNum(message.image_a_width ?? message.image_width ?? message.width) ??
      pickNum(previewObj?.orig_width);
    meta.height =
      pickNum(message.image_a_height ?? message.image_height ?? message.height) ??
      pickNum(previewObj?.orig_height);
    meta.compareWidth =
      pickNum(message.image_b_width ?? message.compare_width) ??
      pickNum(compareObj?.orig_width);
    meta.compareHeight =
      pickNum(message.image_b_height ?? message.compare_height) ??
      pickNum(compareObj?.orig_height);
    // Scalar sizes are source sizes only; a cached preview has no file size.
    meta.sizeBytes = previewObj
      ? pickNum(previewObj.orig_size_bytes) ??
        (previewObj.source_path || previewObj.type === "source"
          ? pickNum(message.image_a_size_bytes ?? message.size_bytes)
          : null)
      : pickNum(
          message.image_a_size_bytes ?? message.size_bytes ?? message.file_size ?? message.size,
        );
    meta.compareSizeBytes = compareObj
      ? pickNum(compareObj.orig_size_bytes) ??
        (compareObj.source_path || compareObj.type === "source"
          ? pickNum(message.image_b_size_bytes ?? message.compare_size_bytes)
          : null)
      : pickNum(
          message.image_b_size_bytes ?? message.compare_size_bytes ?? message.image_b_file_size,
        );
    meta.comparePath = this.extractPathB(message);
    meta.promptName = pickStr(message.prompt_name);
    meta.promptText = pickStr(message.prompt_text);

    const directDir = pickStr(
      message.source_dir ?? message.directory ?? message.dir ?? message.subfolder,
    );
    const fullSrc = pickStr(
      message.source_path ?? message.file_path ?? message.filepath ?? message.image_path,
    );

    if (directDir) meta.sourcePath = this.normalizePath(directDir);
    if (fullSrc) {
      const normFull = this.normalizePath(fullSrc);
      if (!normFull.startsWith("/view?")) {
        const slashIdx = normFull.lastIndexOf("/");
        if (slashIdx > 0 && !meta.sourcePath) meta.sourcePath = normFull.slice(0, slashIdx);
      }
      const extractedA = this.extractDisplayFilename(normFull);
      if (extractedA && !this.isCorruptedOrBareCacheName(extractedA)) {
        meta.displayFilename = extractedA;
      }
    }

    const explicitNameA = pickStr(
      message.image_a_filename ?? message.source_filename ?? message.display_filename,
    );
    if (explicitNameA && !this.isCorruptedOrBareCacheName(explicitNameA)) {
      meta.displayFilename = this.extractDisplayFilename("", explicitNameA);
    }

    if (meta.comparePath) {
      const extractedB = this.extractDisplayFilename(meta.comparePath);
      if (extractedB && !this.isCorruptedOrBareCacheName(extractedB)) {
        meta.compareDisplayFilename = extractedB;
      }
    }

    const explicitNameB = pickStr(message.image_b_filename ?? message.compare_filename);
    if (explicitNameB && !this.isCorruptedOrBareCacheName(explicitNameB)) {
      meta.compareDisplayFilename = this.extractDisplayFilename("", explicitNameB);
    }

    return meta;
  }
}

// --- Key Resolvers & Checkpoint Hydration ---


function getWorkflowUidFromNode(node) {
  return readWorkflowUid(node?.graph);
}

function purgeViewerSavedAndSessionState(node, section = HUB_SECTIONS.VIEWER) {
  try {
    const extra = node?.graph?.extra || null;
    if (extra?.iseq_saved_view_state_v1 && typeof extra.iseq_saved_view_state_v1 === "object") {
      delete extra.iseq_saved_view_state_v1[section];
    }
  } catch (_) {}

  const nodeIdStr = node?.id != null ? String(node.id) : "";
  const wfUid = getWorkflowUidFromNode(node);

  for (const store of [
    typeof localStorage !== "undefined" ? localStorage : null,
    typeof sessionStorage !== "undefined" ? sessionStorage : null,
  ]) {
    if (!store) continue;
    try {
      const toRemove = [];
      for (let i = 0; i < store.length; i += 1) {
        const k = store.key(i);
        if (!k) continue;
        const hitViewerKey =
          k.startsWith(`${VIEWER_STATE_PREFIX}:`) &&
          nodeIdStr &&
          (k.endsWith(`__node_${nodeIdStr}`) || k.includes(`viewer_${nodeIdStr}`));
        const hitReloadKey =
          k.includes("iseq_reload_state_v1") &&
          ((wfUid && k.includes(wfUid)) || (nodeIdStr && k.includes(`viewer_${nodeIdStr}`)));
        if (hitViewerKey || hitReloadKey) {
          toRemove.push(k);
        }
      }
      toRemove.forEach((k) => store.removeItem(k));
    } catch (_) {}
  }
}

function getResolvedViewerNodeId(node) {
  if (!node || node.id === undefined || node.id === null) return null;
  const raw = String(node.id).trim();
  if (!raw || raw === "-1") return null;
  const num = Number(raw);
  return Number.isFinite(num) && num < 0 ? null : raw;
}

function getViewerHubKey(node) {
  return buildNodeStateKey(node, HUB_SECTIONS.VIEWER);
}

function unwrapViewerSectionEntry(rawSection, node = null, hubKey = "") {
  if (!rawSection || typeof rawSection !== "object") return null;
  if (Array.isArray(rawSection.viewers)) {
    const uid = readNodeUid(node, "viewer") || String(hubKey || "");
    const matched = rawSection.viewers.find(
      (item) => item && String(item.node_uid ?? item.nodeUid ?? "") === uid,
    );
    return matched || null;
  }
  if (!Array.isArray(rawSection.frames) && Array.isArray(rawSection.images)) {
    return { ...rawSection, frames: rawSection.images };
  }
  return rawSection;
}

function buildFallbackImagesFromCheckpoint(ckpt, viewerEngine, node = null) {
  if (!ckpt || typeof ckpt !== "object" || !viewerEngine) return [];

  const rawViewerSec =
    ckpt[HUB_SECTIONS.VIEWER] || ckpt.sections?.[HUB_SECTIONS.VIEWER] || null;
  const unwrappedViewer = unwrapViewerSectionEntry(
    rawViewerSec,
    node,
    getViewerHubKey(node),
  );
  const viewerEntry =
    unwrappedViewer ||
    extractNodeSectionFromCheckpoint(
      ckpt,
      HUB_SECTIONS.VIEWER,
      getResolvedViewerNodeId(node),
      getViewerHubKey(node),
    );

  const frozenFrames = viewerEntry?.frames || viewerEntry?.images;
  if (Array.isArray(frozenFrames) && frozenFrames.length > 0) {
    const restoredFromViewer = frozenFrames
      .map((item) => viewerEngine.restoreImageEntry(item))
      .filter(Boolean);
    if (restoredFromViewer.length > 0) return restoredFromViewer;
  }

  return [];
}

// Checkpoint state comes only from the hub snapshot; no legacy endpoint exists.
async function resolveCheckpointEntry(ckptId, node = null) {
  const cleanId = String(ckptId || "").trim();
  if (!node) return null;
  try {
    const bundle = await loadNodeCheckpointState(node, HUB_SECTIONS.VIEWER);
    const ckpt = bundle?.checkpoint || null;
    if (!ckpt || typeof ckpt !== "object") return null;
    const ckptKey = String(ckpt.checkpoint_id || ckpt.checkpointId || "").trim();
    return !cleanId || !ckptKey || ckptKey === cleanId ? ckpt : null;
  } catch (_) {
    return null;
  }
}

// --- Graph Topology & Event Helpers ---

function getEventBus() {
  return app?.api || api || null;
}

function isCheckpointResumeDetail(detail = {}) {
  if (detail.resetViewer === true || detail.freshBatch === true) return false;
  if (
    detail.isCheckpointResume === true ||
    detail.resumeFromCheckpoint === true ||
    detail.resumed === true
  ) {
    return true;
  }
  const startStep = Number(
    detail.startStep ?? detail.startIndex ?? detail.resumeIndex ?? detail.checkpointStep ?? 0,
  );
  return Number.isFinite(startStep) && startStep > 0;
}

function suppressNativeComfyPreview(node) {
  if (!node || node._iseqViewerDisposed) return;
  node.imgs = null;
  if (Array.isArray(node.widgets)) {
    for (const w of node.widgets) {
      if (!w || w.name === "iseq_viewer_dombox" || w.name === "viewer_ui") continue;
      if (w.type === "customtext" || w.name === "imgs" || w.name === "image") {
        w.hidden = true;
      }
    }
  }
}

// --- Node Controller & Lifecycle ---

export function registerViewerLogic(nodeType) {
  if (!nodeType || !nodeType.prototype) return;
  if (!nodeType.prototype._iseqViewerUiHooked) {
    nodeType.prototype._iseqViewerUiHooked = true;
    setupViewerUI(nodeType);
  }

  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnExecuted = nodeType.prototype.onExecuted;
  const origOnRemoved = nodeType.prototype.onRemoved;
  const origOnConfigure = nodeType.prototype.onConfigure;
  const origOnConnectionsChange = nodeType.prototype.onConnectionsChange;
  const origGetExtraMenuOptions = nodeType.prototype.getExtraMenuOptions;

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;
    if (node._iseqViewerLogicInitialized) return ret;
    node._iseqViewerLogicInitialized = true;
    node._iseqViewerDisposed = false;
    scheduleGraphIdentityReconcile(node);
    node._iseqViewerEpoch = (node._iseqViewerEpoch || 0) + 1;

    const viewerEngine = new ViewerPlaylistEngine();

    node.properties = node.properties || {};
    node.properties.userLocked = false;
    delete node.properties.stateKey;
    node._iseqViewerCheckpointId = "";
    node.properties.compareMode = "off";
    node.properties.splitRatio = 0.5;

    node._viewerState = viewerEngine.clearEmptyState(false);
    const probedUrls = new Set();
    let batchSequenceFiles = [];
    let nextStep = 1;
    let holdStep = 0;
    let runStep = 0;
    let lastExecPromptId = "";
    let lastExecSignature = "";
    let lastResumeNonce = "";
    let remoteWriteTimer = null;

    const getActiveStateKey = () => buildNodeStateKey(node, HUB_SECTIONS.VIEWER);

    const syncLockWithImages = () => {
      const hasImages =
        Array.isArray(node._viewerState?.images) && node._viewerState.images.length > 0;
      if (!hasImages) {
        node.properties.userLocked = false;
        node._viewerState.hasUnseenNewFrame = false;
        node._viewerState.currentIndex = 0;
      } else {
        node.properties.userLocked = Boolean(node.properties.userLocked);
      }
      return Boolean(node.properties.userLocked);
    };

    const buildSnapshot = () => {
      const locked = syncLockWithImages();
      const rawImages = Array.isArray(node._viewerState?.images)
        ? node._viewerState.images
        : [];
      const compactImages = rawImages.map((img) => ({
        step: Math.max(1, Math.floor(Number(img.step) || 1)),
        sub: Math.max(0, Math.floor(Number(img.sub) || 0)),
        source_name: img.sourceName || img.source_name || img.filename || "",
        // Cache references stay scope-relative; source frames keep their file path.
        a_cache: img.evicted ? null : img.aCacheRel || img.aCache || null,
        a_source: img.aSource || null,
        b_source: img.bSource || null,
        b_cache: img.bCacheRel || img.bCache || null,
        evicted: Boolean(img.evicted),
        path: img.path || "",
        filename: img.filename || "",
        compareFilename: img.compareFilename || null,
        fullPath: img.aSource || (!img.aCache && !img.evicted ? img.fullPath || "" : ""),
        url: "",
        thumbUrl: "",
        comparePath: img.bSource || (!img.bCache ? img.comparePath || null : null),
        compareUrl: null,
        width: img.width ?? null,
        height: img.height ?? null,
        compareWidth: img.compareWidth ?? null,
        compareHeight: img.compareHeight ?? null,
        sizeBytes: img.sizeBytes ?? null,
        compareSizeBytes: img.compareSizeBytes ?? null,
        flag: img.flag || "none",
      }));

      const ckptId = String(node._iseqViewerCheckpointId || "").trim();
      const isResumed = Boolean(
        ckptId && (node._viewerState?.isCheckpointResume || node._viewerState?.checkpointResumed),
      );
      const distinctSteps = new Set(
        rawImages.map((img) => Math.max(1, Math.floor(Number(img.step) || 1))),
      ).size;
      const completedCount = Math.max(
        0,
        Math.floor(Number(node._viewerState?.completed) || distinctSteps),
      );
      const totalImages = Math.max(
        completedCount,
        Math.floor(Number(node._viewerState?.total) || distinctSteps),
      );
      const clampedIdx = viewerEngine.clampIndex(
        node._viewerState?.currentIndex ?? 0,
        compactImages.length,
      );

      return {
        node_uid: getActiveStateKey(),
        checkpointId: ckptId,
        isCheckpointResume: isResumed,
        checkpointResumed: isResumed,
        resumeStep: isResumed ? (node._viewerState?.resumeStep ?? clampedIdx + 1) : null,
        userLocked: locked,
        compareMode: COMPARE_CYCLE.includes(node.properties.compareMode)
          ? node.properties.compareMode
          : "off",
        splitRatio:
          typeof node.properties.splitRatio === "number" &&
          Number.isFinite(node.properties.splitRatio)
            ? Math.max(0, Math.min(1, node.properties.splitRatio))
            : 0.5,
        currentIndex: clampedIdx,
        completed: completedCount,
        completed_count: completedCount,
        total: totalImages,
        zoom: Number(node._viewerState?.zoom) || 1,
        panX: Number(node._viewerState?.panX) || 0,
        panY: Number(node._viewerState?.panY) || 0,
        frames: compactImages,
        images: compactImages,
        updatedAt: Date.now(),
      };
    };

    const flushRemoteViewerSnapshot = (hubKey, snap) => {
      if (remoteWriteTimer) {
        clearTimeout(remoteWriteTimer);
        remoteWriteTimer = null;
      }
      if (node._iseqViewerDisposed || !snap) return;
      const queuerNode = findActiveQueuerNode(node);
      if (!queuerNode) return;
      writeViewerSectionState(queuerNode, hubKey, snap, node).catch(() => {});
    };

    const scheduleRemoteViewerSnapshot = (hubKey, snap, { immediate = false } = {}) => {
      if (node._iseqViewerDisposed || !snap) return;
      if (immediate) {
        flushRemoteViewerSnapshot(hubKey, snap);
        return;
      }
      if (remoteWriteTimer) clearTimeout(remoteWriteTimer);
      remoteWriteTimer = setTimeout(() => {
        remoteWriteTimer = null;
        flushRemoteViewerSnapshot(hubKey, snap);
      }, 200);
    };

    const resetToInitialState = (keyHint = "", { showCleared = false } = {}) => {
      if (remoteWriteTimer) {
        clearTimeout(remoteWriteTimer);
        remoteWriteTimer = null;
      }
      purgeLegacyViewerLocalState();
      probedUrls.clear();
      batchSequenceFiles = [];
      nextStep = 1;
      holdStep = 0;
      runStep = 0;
      lastExecPromptId = "";
      lastExecSignature = "";
      lastResumeNonce = "";
      node._iseqViewerCheckpointId = "";
      delete node.properties.stateKey;
      node.properties.userLocked = false;
      node.properties.compareMode = hasBothABInputsConnected(node) ? "wipe" : "off";
      node.properties.splitRatio = 0.5;
      node._viewerState = viewerEngine.clearEmptyState(showCleared);
    };

    const applyViewCacheData = (cached) => {
      if (!cached || typeof cached !== "object") return false;
      const unwrappedRaw =
        cached.snapshot && typeof cached.snapshot === "object"
          ? { ...cached, ...cached.snapshot }
          : cached.state && typeof cached.state === "object"
            ? { ...cached, ...cached.state }
            : cached;
      const unwrapped =
        unwrapViewerSectionEntry(unwrappedRaw, node, getViewerHubKey(node)) || unwrappedRaw;

      const restoredImages = Array.isArray(unwrapped.frames || unwrapped.images)
        ? (unwrapped.frames || unwrapped.images)
            .map((item) => viewerEngine.restoreImageEntry(item))
            .filter(Boolean)
        : [];

      const ckptId = String(unwrapped.checkpointId || unwrapped.checkpoint_id || "").trim();
      const hasResumeFlag = Boolean(
        ckptId &&
          (unwrapped.isCheckpointResume ||
            unwrapped.checkpointResumed ||
            unwrapped.checkpoint_id ||
            unwrapped.checkpointId),
      );
      if (restoredImages.length === 0 && !hasResumeFlag) return false;

      if (typeof unwrapped.splitRatio === "number" && Number.isFinite(unwrapped.splitRatio)) {
        node.properties.splitRatio = Math.max(0, Math.min(1, unwrapped.splitRatio));
      } else if (typeof unwrapped.split_ratio === "number" && Number.isFinite(unwrapped.split_ratio)) {
        node.properties.splitRatio = Math.max(0, Math.min(1, unwrapped.split_ratio));
      }

      const rawMode = unwrapped.compareMode || unwrapped.compare_mode;
      if (COMPARE_CYCLE.includes(rawMode)) {
        node.properties.compareMode = rawMode;
      }
      if (ckptId) {
        node._iseqViewerCheckpointId = ckptId;
      }

      // current_index in viewer snapshot is already 0-based.
      const rawIdx = unwrapped.currentIndex ?? unwrapped.current_index ?? restoredImages.length - 1;
      const clampedIdx = viewerEngine.clampIndex(rawIdx, restoredImages.length);
      node.properties.userLocked = Boolean(unwrapped.userLocked ?? unwrapped.user_locked);

      node._viewerState = {
        ...viewerEngine.clearEmptyState(false),
        images: restoredImages,
        currentIndex: clampedIdx,
        hasUnseenNewFrame: false,
        isBatchRunning: false,
        toggleShowCompareB: false,
        isCheckpointResume: hasResumeFlag,
        checkpointResumed: hasResumeFlag,
        resumeStep: hasResumeFlag ? (unwrapped.resumeStep ?? clampedIdx + 1) : null,
        checkpointData: null,
        isCleared: false,
        completed: Math.max(
          0,
          Math.floor(Number(unwrapped.completed ?? unwrapped.completed_count) || 0),
        ),
        total: Math.max(0, Math.floor(Number(unwrapped.total) || 0)),
        zoom: Number(unwrapped.zoom) || 1,
        panX: Number(unwrapped.panX) || 0,
        panY: Number(unwrapped.panY) || 0,
      };
      return true;
    };

    const applySnapshotData = (saved, ckptEntry = null) => {
      if (!ckptEntry || typeof ckptEntry !== "object") {
        resetToInitialState("", { showCleared: false });
        return false;
      }

      const unwrappedRaw =
        saved && typeof saved === "object"
          ? saved.snapshot && typeof saved.snapshot === "object"
            ? { ...saved, ...saved.snapshot }
            : saved.state && typeof saved.state === "object"
              ? { ...saved, ...saved.state }
              : saved
          : {};
      const unwrapped =
        unwrapViewerSectionEntry(unwrappedRaw, node, getViewerHubKey(node)) || unwrappedRaw;
      const viewerFromCkpt = unwrapViewerSectionEntry(
        ckptEntry[HUB_SECTIONS.VIEWER] || ckptEntry.sections?.[HUB_SECTIONS.VIEWER] || null,
        node,
        getViewerHubKey(node),
      );
      const mergedViewer = {
        ...(unwrapped && typeof unwrapped === "object" ? unwrapped : {}),
        ...(viewerFromCkpt && typeof viewerFromCkpt === "object" ? viewerFromCkpt : {}),
      };

      let restoredImages = Array.isArray(mergedViewer.frames || mergedViewer.images)
        ? (mergedViewer.frames || mergedViewer.images)
            .map((item) => viewerEngine.restoreImageEntry(item))
            .filter(Boolean)
        : [];

      if (restoredImages.length === 0) {
        restoredImages = buildFallbackImagesFromCheckpoint(ckptEntry, viewerEngine, node);
      }

      const ckptStep = Number(
        ckptEntry?.snapshot_step ??
          ckptEntry?.snapshotStep ??
          ckptEntry?.anchorCompletedCount ??
          ckptEntry?.completedCount ??
          ckptEntry?.completed_count ??
          mergedViewer.resumeStep ??
          0,
      );
      const hasValidCkptStep = Number.isFinite(ckptStep) && ckptStep >= 1;

      if (restoredImages.length > 0) {
        restoredImages = viewerEngine.truncateImagesToCheckpoint(restoredImages, ckptEntry);
      }

      const splitVal = mergedViewer.splitRatio ?? mergedViewer.split_ratio;
      if (typeof splitVal === "number" && Number.isFinite(splitVal)) {
        node.properties.splitRatio = Math.max(0, Math.min(1, splitVal));
      }

      const rawMode = mergedViewer.compareMode || mergedViewer.compare_mode;
      if (COMPARE_CYCLE.includes(rawMode)) {
        node.properties.compareMode = rawMode;
      }

      const savedCkptId = String(
        mergedViewer.checkpointId || mergedViewer.checkpoint_id || "",
      ).trim();
      const docCkptId = String(ckptEntry.checkpoint_id || ckptEntry.checkpointId || "").trim();
      const activeCkptId = String(
        node._iseqViewerCheckpointId || savedCkptId || docCkptId || "",
      ).trim();
      if (activeCkptId) {
        node._iseqViewerCheckpointId = activeCkptId;
      }

      if (restoredImages.length === 0) {
        node.properties.userLocked = false;
        node._viewerState = {
          ...viewerEngine.clearEmptyState(false),
          isBatchRunning: false,
          isCheckpointResume: true,
          checkpointResumed: true,
          resumeStep: hasValidCkptStep ? Math.floor(ckptStep) : 1,
          checkpointData: ckptEntry,
          isCleared: false,
        };
        return true;
      }

      const clampedIdx = viewerEngine.resolveCheckpointZeroBasedIndex(
        ckptEntry,
        {
          currentIndex: mergedViewer.currentIndex ?? mergedViewer.current_index,
          snapshotStep: ckptEntry.snapshot_step ?? ckptEntry.snapshotStep,
          completedCount: ckptEntry.completed_count ?? ckptEntry.completedCount,
        },
        restoredImages.length,
      );
      node.properties.userLocked = Boolean(
        mergedViewer.userLocked ?? mergedViewer.user_locked,
      );

      node._viewerState = {
        ...viewerEngine.clearEmptyState(false),
        images: restoredImages,
        currentIndex: clampedIdx,
        hasUnseenNewFrame: false,
        isBatchRunning: false,
        toggleShowCompareB: false,
        isCheckpointResume: true,
        checkpointResumed: true,
        resumeStep: hasValidCkptStep ? Math.floor(ckptStep) : clampedIdx + 1,
        checkpointData: ckptEntry,
        isCleared: false,
      };
      return true;
    };

    const syncLocalSnapshotOnly = ({ immediateRemote = false } = {}) => {
      if (node._iseqViewerDisposed) return;
      const hasImages =
        Array.isArray(node._viewerState?.images) && node._viewerState.images.length > 0;
      const ckptId = String(node._iseqViewerCheckpointId || "").trim();
      const isResumed = Boolean(
        ckptId && (node._viewerState?.isCheckpointResume || node._viewerState?.checkpointResumed),
      );
      const key = getActiveStateKey();
      const hubKey = buildNodeStateKey(node, HUB_SECTIONS.VIEWER);

      if (!isMemberNode(node)) return;
      const snap = buildSnapshot();
      writeReloadTransientState(node, HUB_SECTIONS.VIEWER, snap, hubKey);
      captureSavedWorkflowViewState(node, HUB_SECTIONS.VIEWER, snap);

      const remoteSnap = buildSnapshot();
      scheduleRemoteViewerSnapshot(hubKey, remoteSnap, { immediate: immediateRemote });
    };

    let cacheRefsTimer = null;
    const scheduleCacheRefsSync = () => {
      if (cacheRefsTimer) clearTimeout(cacheRefsTimer);
      cacheRefsTimer = setTimeout(() => {
        cacheRefsTimer = null;
        if (node._iseqViewerDisposed) return;
        const images = node._viewerState?.images || [];
        const names = (flaggedOnly) =>
          images
            .filter((img) => !flaggedOnly || (img.flag && img.flag !== "none"))
            .flatMap((img) => [img.aCache, img.bCache])
            .filter(Boolean);
        syncViewerCacheRefs({
          workflowUid: getWorkflowUidFromNode(node),
          viewerUid: readNodeUid(node, "viewer"),
          referenced: names(false),
          flagged: names(true),
          member: isMemberNode(node),
        }).catch(() => {});
      }, 250);
    };

    const readReloadSnapWithCandidates = (hubKey) => {
      const hit = readReloadTransientState(node, HUB_SECTIONS.VIEWER, hubKey);
      return hit && (hit.compareMode || hit.splitRatio !== undefined) ? hit : null;
    };

    const restoreViewerByMode = () => {
      if (node._iseqViewerDisposed) return false;
      purgeLegacyViewerLocalState();
      delete node.properties.stateKey;
      delete node.properties.viewerStateKey;
      delete node.properties.checkpointId;
      if (!isMemberNode(node)) {
        resetToInitialState("", { showCleared: false });
        return false;
      }
      if (getWorkflowRestoreMode(node) === HUB_RESTORE_MODES.FRESH) {
        resetToInitialState("", { showCleared: false });
        return false;
      }
      const hubKey = buildNodeStateKey(node, HUB_SECTIONS.VIEWER);
      const prefs = readReloadSnapWithCandidates(hubKey) ||
        restoreSavedWorkflowViewState(node, HUB_SECTIONS.VIEWER);
      if (prefs) {
        if (COMPARE_CYCLE.includes(prefs.compareMode)) node.properties.compareMode = prefs.compareMode;
        if (Number.isFinite(Number(prefs.splitRatio))) {
          node.properties.splitRatio = Math.max(0, Math.min(1, Number(prefs.splitRatio)));
        }
      }
      return false;
    };

    const hydrateViewerFromSnapshotFile = async () => {
      if (node._iseqViewerDisposed || !isMemberNode(node)) return false;
      const epoch = node._iseqViewerEpoch || 0;
      const hubKey = buildNodeStateKey(node, HUB_SECTIONS.VIEWER);

      try {
        const [secState, ckptBundle] = await Promise.all([
          readViewerSectionState(node, hubKey).catch(() => null),
          loadNodeCheckpointState(node, HUB_SECTIONS.VIEWER).catch(() => null),
        ]);
        if (node._iseqViewerDisposed || epoch !== node._iseqViewerEpoch) return false;

        const ckpt = ckptBundle?.checkpoint || null;
        const secEntry = unwrapViewerSectionEntry(secState, node, hubKey);
        const ckptEntry = unwrapViewerSectionEntry(ckptBundle?.entry, node, hubKey);

        if (ckpt && ckptEntry && !(secEntry?.frames?.length || secEntry?.images?.length)) {
          applyCheckpointMemberParamsToNode(node, HUB_SECTIONS.VIEWER, ckptEntry, ckpt.checkpoint_id);
          const applied = applySnapshotData(ckptEntry, ckpt);
          if (applied) {
            syncLocalSnapshotOnly({ immediateRemote: false });
            pushState();
            return true;
          }
        }

        if (secEntry && applyViewCacheData(secEntry)) {
          syncLocalSnapshotOnly({ immediateRemote: false });
          pushState();
          return true;
        }
      } catch (_) {}
      return false;
    };

    const pushState = (extraUiState = {}) => {
      if (node._iseqViewerDisposed) return;
      suppressNativeComfyPreview(node);
      const locked = syncLockWithImages();
      if (typeof node.updateUI === "function") {
        node.updateUI({
          ...node._viewerState,
          checkpointId: node._iseqViewerCheckpointId || "",
          userLocked: locked,
          compareMode: node.properties.compareMode || "off",
          splitRatio: node.properties.splitRatio ?? 0.5,
          zoom: node._viewerState?.zoom ?? 1,
          panX: node._viewerState?.panX ?? 0,
          panY: node._viewerState?.panY ?? 0,
          isDividerHovered: Boolean(node._viewerState?.isDividerHovered),
          isDividerDragging: Boolean(node._viewerState?.isDividerDragging),
          isCleared: Boolean(node._viewerState?.isCleared),
          ...extraUiState,
        });
      }
    };

    node._pushView = pushState;
    node._iseqOnMemberParamsApplied = () => pushState();
    node._persistViewerSnapshot = syncLocalSnapshotOnly;
    node._restoreViewerByMode = restoreViewerByMode;
    node._hydrateViewerFromSnapshotFile = hydrateViewerFromSnapshotFile;
    node._resetViewerToInitial = ({ showCleared = false } = {}) => {
      const hubKey = buildNodeStateKey(node, HUB_SECTIONS.VIEWER);
      resetToInitialState("", { showCleared });
      purgeViewerSavedAndSessionState(node, HUB_SECTIONS.VIEWER);
      const queuerNode = findActiveQueuerNode(node);
      if (queuerNode) {
        clearSnapshotSectionState(queuerNode, HUB_SECTIONS.VIEWER, hubKey).catch(() => {});
      }
      pushState({
        images: [],
        currentIndex: 0,
        userLocked: false,
        hasUnseenNewFrame: false,
        zoom: 1,
        panX: 0,
        panY: 0,
        isCheckpointResume: false,
        checkpointResumed: false,
        resumeStep: null,
        checkpointData: null,
        isCleared: Boolean(showCleared),
      });
    };

    const ensureBytesForIndex = async (idx) => {
      if (node._iseqViewerDisposed) return;
      const target = node._viewerState?.images?.[idx];
      if (!target) return;

      // Only a source file has a real size; display copies are never probed.
      const probeA = target.aSource ? target.url || target.fallbackUrl : "";
      const needsA =
        probeA &&
        !(typeof target.sizeBytes === "number" && target.sizeBytes > 0) &&
        !probedUrls.has(probeA);
      if (needsA) probedUrls.add(probeA);

      const probeB = target.bSource ? target.compareUrl || target.compareFallbackUrl : "";
      const needsB =
        probeB &&
        !(typeof target.compareSizeBytes === "number" && target.compareSizeBytes > 0) &&
        !probedUrls.has(probeB);
      if (needsB) probedUrls.add(probeB);

      if (!needsA && !needsB) return;

      const [bytesA, bytesB] = await Promise.all([
        needsA ? probeUrlBytes(probeA) : Promise.resolve(null),
        needsB ? probeUrlBytes(probeB) : Promise.resolve(null),
      ]);
      if (node._iseqViewerDisposed) return;

      const metaPatch = {};
      if (typeof bytesA === "number" && bytesA > 0) metaPatch.sizeBytes = bytesA;
      if (typeof bytesB === "number" && bytesB > 0) metaPatch.compareSizeBytes = bytesB;
      if (Object.keys(metaPatch).length === 0) return;

      const updated = viewerEngine.applyImageMeta({
        state: node._viewerState,
        index: idx,
        meta: metaPatch,
      });
      if (updated.changed) {
        node._viewerState = {
          ...node._viewerState,
          images: updated.images,
        };
        syncLocalSnapshotOnly({ immediateRemote: false });
        pushState();
      }
    };

    node.onWheelZoom = (deltaY = 0, clientX = 0, clientY = 0, options = {}) => {
      if (node._iseqViewerDisposed || node._viewerState?.isDividerDragging) return;

      const prevZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(node._viewerState?.zoom) || 1));
      const prevPanX = Number(node._viewerState?.panX) || 0;
      const prevPanY = Number(node._viewerState?.panY) || 0;
      const factor = deltaY < 0 ? 1.15 : 1 / 1.15;
      const nextZoom = Math.max(
        MIN_ZOOM,
        Math.min(MAX_ZOOM, Number((prevZoom * factor).toFixed(4))),
      );

      const rectWidth = Number(options?.stageWidth) || 0;
      const rectHeight = Number(options?.stageHeight) || 0;
      const localX = typeof options?.localX === "number" ? options.localX : rectWidth / 2;
      const localY = typeof options?.localY === "number" ? options.localY : rectHeight / 2;

      let nextPanX = prevPanX;
      let nextPanY = prevPanY;

      if (nextZoom <= 1.0001 && deltaY > 0 && nextZoom <= 1) {
        nextPanX = nextZoom === 1 ? 0 : prevPanX * (nextZoom / prevZoom);
        nextPanY = nextZoom === 1 ? 0 : prevPanY * (nextZoom / prevZoom);
      } else if (rectWidth > 0 && rectHeight > 0) {
        const cx = rectWidth / 2;
        const cy = rectHeight / 2;
        const scaleRatio = nextZoom / prevZoom;
        nextPanX = localX - cx - scaleRatio * (localX - cx - prevPanX);
        nextPanY = localY - cy - scaleRatio * (localY - cy - prevPanY);
      } else {
        const scaleRatio = nextZoom / prevZoom;
        nextPanX = prevPanX * scaleRatio;
        nextPanY = prevPanY * scaleRatio;
      }

      node._viewerState = {
        ...node._viewerState,
        zoom: nextZoom,
        panX: nextPanX,
        panY: nextPanY,
      };

      pushState({
        zoom: nextZoom,
        panX: nextPanX,
        panY: nextPanY,
        splitRatio: node.properties.splitRatio ?? 0.5,
        wheelClientX: clientX,
        wheelClientY: clientY,
      });
    };

    node.onDividerHoverChange = (hovered) => {
      if (node._iseqViewerDisposed) return;
      const nextHovered = Boolean(hovered);
      if (Boolean(node._viewerState?.isDividerHovered) === nextHovered) return;
      node._viewerState = {
        ...node._viewerState,
        isDividerHovered: nextHovered,
      };
      pushState({ isDividerHovered: nextHovered });
    };

    node.onDividerDragStart = (ratio, eventButton = 0) => {
      if (node._iseqViewerDisposed || eventButton !== 0) return false;
      const clamped = Math.max(0, Math.min(1, Number(ratio)));
      if (Number.isFinite(clamped)) node.properties.splitRatio = clamped;
      node._viewerState = {
        ...node._viewerState,
        isDividerDragging: true,
        isDividerHovered: true,
      };
      pushState({
        isDividerDragging: true,
        isDividerHovered: true,
        splitRatio: node.properties.splitRatio,
      });
      return true;
    };

    node.onDividerDragMove = (ratio, buttons = 1) => {
      if (node._iseqViewerDisposed || !node._viewerState?.isDividerDragging) return false;
      if (typeof buttons === "number" && (buttons & 1) === 0) {
        node.onDividerDragEnd(ratio);
        return false;
      }
      const clamped = Math.max(0, Math.min(1, Number(ratio)));
      if (!Number.isFinite(clamped)) return false;
      node.properties.splitRatio = clamped;
      pushState({
        isDividerDragging: true,
        splitRatio: clamped,
      });
      return true;
    };

    node.onDividerDragEnd = (ratio) => {
      if (node._iseqViewerDisposed) return;
      if (ratio !== undefined && ratio !== null) {
        const clamped = Math.max(0, Math.min(1, Number(ratio)));
        if (Number.isFinite(clamped)) node.properties.splitRatio = clamped;
      }
      const wasDragging = Boolean(node._viewerState?.isDividerDragging);
      node._viewerState = {
        ...node._viewerState,
        isDividerDragging: false,
      };
      if (wasDragging) {
        syncLocalSnapshotOnly({ immediateRemote: true });
      }
      pushState({
        isDividerDragging: false,
        splitRatio: node.properties.splitRatio,
      });
    };

    node.onImageDimensionsLoaded = (idx, width, height, side = "A") => {
      if (node._iseqViewerDisposed) return;
      const existing = node._viewerState?.images?.[idx];
      if (!existing) return;

      // Loaded pixels are the display copy; they only fill unknown dimensions.
      const meta =
        side === "B"
          ? {
              compareWidth: existing.compareWidth ?? (width > 0 ? width : null),
              compareHeight: existing.compareHeight ?? (height > 0 ? height : null),
            }
          : {
              width: existing.width ?? (width > 0 ? width : null),
              height: existing.height ?? (height > 0 ? height : null),
            };

      const updated = viewerEngine.applyImageMeta({
        state: node._viewerState,
        index: idx,
        meta,
      });
      if (updated.changed) {
        node._viewerState = { ...node._viewerState, images: updated.images };
        syncLocalSnapshotOnly({ immediateRemote: false });
        pushState();
      }
      ensureBytesForIndex(idx);
    };

    node.onImageLoadFailed = (idx, side = "A") => {
      if (node._iseqViewerDisposed) return;
      const images = Array.isArray(node._viewerState?.images) ? [...node._viewerState.images] : [];
      if (idx < 0 || idx >= images.length) return;
      const prev = images[idx];
      if (side === "B" && prev.compareLoadFailed) return;
      if (side !== "B" && prev.loadFailed) return;
      images[idx] = {
        ...prev,
        ...(side === "B" ? { compareLoadFailed: true } : { loadFailed: true }),
      };
      node._viewerState = { ...node._viewerState, images };
      pushState();
    };

    node.onAssignCompareImage = (
      targetIdx,
      rawComparePath,
      compareWidth = null,
      compareHeight = null,
      compareSizeBytes = null,
    ) => {
      if (node._iseqViewerDisposed) return;
      const idx =
        typeof targetIdx === "number" ? targetIdx : node._viewerState?.currentIndex ?? 0;
      const res = viewerEngine.assignCompareToImage({
        state: node._viewerState,
        index: idx,
        rawComparePath,
        compareWidth,
        compareHeight,
        compareSizeBytes,
      });
      if (!res.changed) return;
      node._viewerState = { ...node._viewerState, images: res.images };
      syncLocalSnapshotOnly({ immediateRemote: true });
      pushState();
      ensureBytesForIndex(idx);
    };

    node.onSetCurrentAsCompare = (targetIdx) => {
      if (node._iseqViewerDisposed) return;
      const idx =
        typeof targetIdx === "number" ? targetIdx : node._viewerState?.currentIndex ?? 0;
      const currentImg = node._viewerState?.images?.[idx];
      if (!currentImg) return;
      const nextCmp =
        currentImg.comparePath === currentImg.fullPath
          ? ""
          : currentImg.fullPath || currentImg.url || "";
      node.onAssignCompareImage(idx, nextCmp);
    };

    node.onCycleCompareMode = () => {
      if (node._iseqViewerDisposed) return;
      node.properties.compareMode = viewerEngine.cycleCompareMode(
        node.properties.compareMode || "off",
      );
      node._viewerState.toggleShowCompareB = false;
      node._viewerState.isDividerDragging = false;
      notifyMemberParamEdit(node, HUB_SECTIONS.VIEWER);
      syncLocalSnapshotOnly({ immediateRemote: true });
      pushState();
    };

    node.onSplitRatioChange = (ratio) => {
      if (node._iseqViewerDisposed) return;
      const clamped = Math.max(0, Math.min(1, Number(ratio)));
      if (!Number.isFinite(clamped)) return;
      node.properties.splitRatio = clamped;
      syncLocalSnapshotOnly({ immediateRemote: true });
      pushState();
    };

    node.onToggleCompareSide = () => {
      if (node._iseqViewerDisposed) return;
      node._viewerState.toggleShowCompareB = !node._viewerState.toggleShowCompareB;
      pushState({ toggleShowCompareB: node._viewerState.toggleShowCompareB });
    };

    node.onToggleFollowLock = () => {
      if (node._iseqViewerDisposed) return;
      const hasImages =
        Array.isArray(node._viewerState?.images) && node._viewerState.images.length > 0;
      if (!hasImages) {
        node.properties.userLocked = false;
        node._viewerState.hasUnseenNewFrame = false;
        syncLocalSnapshotOnly({ immediateRemote: false });
        pushState();
        return;
      }
      const nextLocked = !node.properties.userLocked;
      node.properties.userLocked = nextLocked;
      if (!nextLocked) {
        const jumped = viewerEngine.jumpToLatest({ state: node._viewerState });
        node._viewerState = {
          ...node._viewerState,
          currentIndex: jumped.currentIndex,
          hasUnseenNewFrame: jumped.hasUnseenNewFrame,
        };
        ensureBytesForIndex(jumped.currentIndex);
      }
      syncLocalSnapshotOnly({ immediateRemote: true });
      pushState();
    };

    node.onJumpToLatest = () => {
      if (node._iseqViewerDisposed) return;
      const hasImages =
        Array.isArray(node._viewerState?.images) && node._viewerState.images.length > 0;
      node.properties.userLocked = false;
      if (!hasImages) {
        node._viewerState = {
          ...node._viewerState,
          currentIndex: 0,
          hasUnseenNewFrame: false,
          zoom: 1,
          panX: 0,
          panY: 0,
        };
        syncLocalSnapshotOnly({ immediateRemote: false });
        pushState({ zoom: 1, panX: 0, panY: 0 });
        return;
      }
      const jumped = viewerEngine.jumpToLatest({ state: node._viewerState });
      node._viewerState = {
        ...node._viewerState,
        currentIndex: jumped.currentIndex,
        hasUnseenNewFrame: jumped.hasUnseenNewFrame,
        zoom: 1,
        panX: 0,
        panY: 0,
      };
      syncLocalSnapshotOnly({ immediateRemote: true });
      pushState({ zoom: 1, panX: 0, panY: 0 });
      ensureBytesForIndex(jumped.currentIndex);
    };

    node.onCycleFlag = (targetIdx) => {
      if (node._iseqViewerDisposed) return;
      const idx =
        typeof targetIdx === "number" ? targetIdx : node._viewerState?.currentIndex ?? 0;
      const res = viewerEngine.cycleImageFlag({ state: node._viewerState, index: idx });
      if (!res.changed) return;
      node._viewerState = { ...node._viewerState, images: res.images };
      syncLocalSnapshotOnly({ immediateRemote: true });
      scheduleCacheRefsSync();
      pushState();
    };

    const notifyCache = (detail, severity = "info") => {
      if (app?.extensionManager?.toast?.add) {
        app.extensionManager.toast.add({
          severity,
          summary: "ImageSeq Viewer cache",
          detail,
          life: 4200,
        });
      } else {
        console.warn(`[ImageSeqViewer] ${detail}`);
      }
    };
    const formatBytes = (bytes) => {
      const n = Number(bytes) || 0;
      if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
      if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
      return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    };
    const markOwnCacheCleared = () => {
      const marked = viewerEngine.markCacheEvicted(node._viewerState?.images || []);
      if (marked.changed) {
        node._viewerState = { ...node._viewerState, images: marked.images };
      }
      syncLocalSnapshotOnly({ immediateRemote: true });
      pushState();
    };

    // Local placeholder marking only; backend deletion runs via menu or Queuer Reset.
    node.clearViewerCache = () => {
      const marked = viewerEngine.markCacheEvicted(node._viewerState?.images || []);
      if (marked.changed) {
        node._viewerState = { ...node._viewerState, images: marked.images };
        pushState();
      }
    };

    node.onClearViewerCacheClicked = async () => {
      if (node._iseqViewerDisposed) return;
      const workflowUid = getWorkflowUidFromNode(node);
      const viewerUid = readNodeUid(node, "viewer");
      if (!workflowUid || !viewerUid) {
        notifyCache("This Viewer's cache could not be identified, so nothing was deleted.", "warn");
        return;
      }
      const stats = await getViewerCacheStats();
      const scope = stats?.scopes?.find(
        (item) => item.workflow_uid === workflowUid && item.viewer_uid === viewerUid,
      );
      const sizeText = scope ? ` (${formatBytes(scope.bytes)}, ${scope.files} files)` : "";
      if (
        typeof window !== "undefined" &&
        !window.confirm(
          `Clear this Viewer's cached previews${sizeText}? Frame records and flags stay; rerun to restore images.`,
        )
      ) {
        return;
      }
      const result = await clearViewerCacheEndpoint({ workflowUid, viewerUids: [viewerUid] });
      if (!result.ok) {
        notifyCache(result.error || "Viewer cache clear failed; nothing was deleted.", "warn");
        return;
      }
      markOwnCacheCleared();
      const leftover = Number(result.leftover_files || 0);
      notifyCache(
        `Cleared this Viewer's cached previews (${result.removed} files).${leftover ? " Some unrelated files were left untouched." : ""}`,
      );
    };

    node.onClearAllViewerCacheClicked = async () => {
      if (node._iseqViewerDisposed) return;
      const stats = await getViewerCacheStats();
      const totalText = stats ? formatBytes(stats.total_bytes) : "unknown size";
      if (
        typeof window !== "undefined" &&
        !window.confirm(
          `Clear all ImageSeq Viewer cache (${totalText})? Frame records and flags stay; rerun to restore images.`,
        )
      ) {
        return;
      }
      const result = await clearAllViewerCacheEndpoint();
      if (!result.ok) {
        notifyCache(result.error || "Global cache clear failed.", "warn");
        return;
      }
      markOwnCacheCleared();
      const skipped = Array.isArray(result.skipped) ? result.skipped.length : 0;
      notifyCache(
        `Cleared all Viewer cache (${result.removed} files${skipped ? `, ${skipped} cache folder${skipped === 1 ? "" : "s"} left untouched` : ""}).`,
        "info",
      );
    };

    node.onThumbnailSelected = (idx) => {
      if (node._iseqViewerDisposed) return;
      const res = viewerEngine.selectIndex({ state: node._viewerState, targetIndex: idx });
      if (!res.changed) return;
      node._viewerState.currentIndex = res.currentIndex;
      node._viewerState.hasUnseenNewFrame =
        res.currentIndex < (node._viewerState.images?.length || 0) - 1
          ? node._viewerState.hasUnseenNewFrame
          : false;
      node._viewerState.zoom = 1;
      node._viewerState.panX = 0;
      node._viewerState.panY = 0;
      node.properties.userLocked = true;
      syncLocalSnapshotOnly({ immediateRemote: true });
      pushState({ zoom: 1, panX: 0, panY: 0 });
      ensureBytesForIndex(res.currentIndex);
    };

    node.onPrevImage = () => {
      if (node._iseqViewerDisposed) return;
      const res = viewerEngine.stepPrev({ state: node._viewerState });
      if (!res.changed) return;
      node._viewerState.currentIndex = res.currentIndex;
      node._viewerState.hasUnseenNewFrame =
        res.currentIndex < (node._viewerState.images?.length || 0) - 1
          ? node._viewerState.hasUnseenNewFrame
          : false;
      node._viewerState.zoom = 1;
      node._viewerState.panX = 0;
      node._viewerState.panY = 0;
      node.properties.userLocked = true;
      syncLocalSnapshotOnly({ immediateRemote: true });
      pushState({ zoom: 1, panX: 0, panY: 0 });
      ensureBytesForIndex(res.currentIndex);
    };

    node.onNextImage = () => {
      if (node._iseqViewerDisposed) return;
      const res = viewerEngine.stepNext({ state: node._viewerState });
      if (!res.changed) return;
      node._viewerState.currentIndex = res.currentIndex;
      if (res.currentIndex >= (node._viewerState.images?.length || 0) - 1) {
        node._viewerState.hasUnseenNewFrame = false;
      }
      node._viewerState.zoom = 1;
      node._viewerState.panX = 0;
      node._viewerState.panY = 0;
      node.properties.userLocked = true;
      syncLocalSnapshotOnly({ immediateRemote: true });
      pushState({ zoom: 1, panX: 0, panY: 0 });
      ensureBytesForIndex(res.currentIndex);
    };

    node._iseqApplyExecuted = (rawMessage, promptId = "") => {
      if (node._iseqViewerDisposed) return;
      suppressNativeComfyPreview(node);
      if (!rawMessage || typeof rawMessage !== "object") return;
      const message =
        rawMessage.ui && typeof rawMessage.ui === "object"
          ? { ...rawMessage, ...rawMessage.ui }
          : rawMessage;
      const frames = viewerEngine.extractFrames(message);
      if (frames.length === 0) return;
      const meta = viewerEngine.extractSingleMeta(message);
      const sig = JSON.stringify(frames);
      if (promptId && promptId === lastExecPromptId && sig === lastExecSignature) return;
      if (!promptId && sig === lastExecSignature && !holdStep) return;
      lastExecPromptId = promptId || "";
      lastExecSignature = sig;
      if (!node._viewerState) node._viewerState = viewerEngine.clearEmptyState(false);

      const messageStep = Number(
        Array.isArray(message.step) ? message.step[0] : message.step ?? message.current_index?.[0],
      );
      // Step identity is internal: member frames follow Queuer run state,
      // generic frames append past the kept filmstrip.
      const memberFlag = Array.isArray(message.member) ? message.member[0] : message.member;
      const step = resolveViewerExecutedStep({
        member: Boolean(memberFlag) || isMemberNode(node),
        holdStep,
        runStep,
        nextStep,
        messageStep: Number.isFinite(messageStep) ? messageStep : 0,
        maxExistingStep: Math.max(
          0,
          ...(node._viewerState?.images || []).map((img) => Math.floor(Number(img?.step) || 0)),
        ),
      });
      // Source names align by step with slot wrap, never by filmstrip length.
      const matchedSource = batchSequenceFiles.length
        ? batchSequenceFiles[(step - 1) % batchSequenceFiles.length]
        : "";
      const normMatched = viewerEngine.normalizePath(
        typeof matchedSource === "string" ? matchedSource : matchedSource?.path || "",
      );
      const matchedName = normMatched ? viewerEngine.extractDisplayFilename(normMatched) : "";

      let state = node._viewerState;
      let currentIndex = state.currentIndex || 0;
      let hasUnseenNewFrame = Boolean(state.hasUnseenNewFrame);
      for (const frame of frames) {
        const frameMeta = {
          ...meta,
          step,
          sub: frame.sub,
          width: frame.width ?? meta.width ?? null,
          height: frame.height ?? meta.height ?? null,
          compareWidth: frame.compareWidth ?? meta.compareWidth ?? null,
          compareHeight: frame.compareHeight ?? meta.compareHeight ?? null,
          sizeBytes: frame.sizeBytes ?? (frame.aSource ? meta.sizeBytes : null) ?? null,
          compareSizeBytes: frame.compareSizeBytes ?? (frame.bSource ? meta.compareSizeBytes : null) ?? null,
          comparePath: frame.pathB || "",
          aCache: frame.aCache || null,
          aCacheRel: frame.aCacheRel || null,
          bCache: frame.bCache || null,
          bCacheRel: frame.bCacheRel || null,
          aSource: frame.aSource || null,
          bSource: frame.bSource || null,
          cacheError: frame.cacheError || "",
          displayFilename:
            matchedName && !viewerEngine.isCorruptedOrBareCacheName(matchedName)
              ? matchedName
              : frame.displayFilename || meta.displayFilename || "",
          compareDisplayFilename: frame.compareDisplayFilename || meta.compareDisplayFilename || "",
          sourceName: matchedName || meta.displayFilename || frame.displayFilename || meta.promptName || "",
          promptName: meta.promptName || "",
          promptText: meta.promptText || "",
          sourcePath:
            meta.sourcePath ||
            (normMatched.includes("/") ? normMatched.slice(0, normMatched.lastIndexOf("/")) : ""),
        };
        const next = viewerEngine.appendSingleImage({
          state,
          rawPathA: frame.pathA || "",
          userLocked: !!node.properties?.userLocked,
          meta: frameMeta,
        });
        state = { ...state, images: next.images, compareImages: next.compareImages };
        currentIndex = next.currentIndex;
        hasUnseenNewFrame = next.hasUnseenNewFrame;
      }

      const evictedNames = viewerEngine.extractEvictedNames(
        message,
        getWorkflowUidFromNode(node),
        readNodeUid(node, "viewer"),
      );
      if (evictedNames.length > 0) {
        state = {
          ...state,
          images: viewerEngine.markCacheEvicted(state.images, evictedNames).images,
        };
      }
      const isHoldRerun = holdStep > 0 && step === holdStep;
      const completed = isHoldRerun
        ? Math.max(0, Math.floor(Number(state.completed) || 0))
        : Math.max(Math.floor(Number(state.completed) || 0), step);
      if (!isHoldRerun) nextStep = Math.max(nextStep, step + 1);
      node._viewerState = {
        ...state,
        currentIndex,
        hasUnseenNewFrame,
        completed,
        total: Math.max(completed, Math.floor(Number(state.total) || 0)),
        isCleared: false,
      };
      if (
        hasBothABInputsConnected(node) &&
        (!node.properties.compareMode || node.properties.compareMode === "off")
      ) {
        node.properties.compareMode = "wipe";
      }
      syncLocalSnapshotOnly({ immediateRemote: true });
      scheduleCacheRefsSync();
      pushState();
      ensureBytesForIndex(currentIndex);
    };

    const eventBus = getEventBus();
    if (eventBus?.addEventListener) {
      const onQueueStart = async (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqViewerDisposed) return;

        const epoch = (node._iseqViewerEpoch = (node._iseqViewerEpoch || 0) + 1);
        probedUrls.clear();
        lastExecSignature = "";
        lastExecPromptId = "";
        holdStep = 0;
        nextStep = Math.max(1, Math.floor(Number(detail.startIndex ?? detail.index) || 1));
        runStep = nextStep;
        batchSequenceFiles = Array.isArray(detail.files) ? [...detail.files] : [];

        const candidateCkptId = String(
          detail.checkpointId || detail.checkpoint_id || node._iseqViewerCheckpointId || "",
        ).trim();
        if (candidateCkptId) node._iseqViewerCheckpointId = candidateCkptId;

        const cmpList = detail.compareImages || detail.compare_images || null;
        const wantsResume = isCheckpointResumeDetail(detail);
        const resumeStep =
          detail.snapshotStep ??
          detail.snapshot_step ??
          detail.startStep ??
          detail.current ??
          detail.checkpointStep ??
          null;
        const ckptEntry =
          wantsResume && candidateCkptId
            ? detail.checkpoint || (await resolveCheckpointEntry(candidateCkptId, node))
            : null;
        if (node._iseqViewerDisposed || epoch !== node._iseqViewerEpoch) return;

        if (wantsResume && ckptEntry) {
          const frozenImages = buildFallbackImagesFromCheckpoint(ckptEntry, viewerEngine, node);
          const baseImages = frozenImages.length > 0 ? frozenImages : node._viewerState?.images || [];
          node._viewerState = {
            ...node._viewerState,
            completed: Math.max(0, Math.floor(Number(detail.completed ?? detail.completedCount) || 0)),
            total: Math.max(0, Math.floor(Number(detail.total) || 0)),
            ...viewerEngine.prepareForResume({
              state: { ...node._viewerState, images: baseImages },
              comparePaths: Array.isArray(cmpList) ? cmpList : [],
              resumeStep,
              checkpointData: ckptEntry,
              extraPayload: detail,
            }),
          };
          syncLocalSnapshotOnly({ immediateRemote: true });
          pushState();
          return;
        }

        node._iseqViewerCheckpointId = "";
        const cleared = viewerEngine.clearForNewBatch();
        node._viewerState = {
          ...cleared,
          completed: Math.max(0, Math.floor(Number(detail.completed ?? detail.completedCount) || 0)),
          total: Math.max(0, Math.floor(Number(detail.total) || 0)),
          compareImages: viewerEngine.syncCompareList({
            state: cleared,
            comparePaths: Array.isArray(cmpList) ? cmpList : [],
          }),
        };
        node.properties.userLocked = false;
        syncLocalSnapshotOnly({ immediateRemote: false });
        pushState({
          zoom: 1,
          panX: 0,
          panY: 0,
          isCheckpointResume: false,
          checkpointResumed: false,
          resumeStep: null,
          checkpointData: null,
          isCleared: false,
        });
      };

      const onQueueTick = (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqViewerDisposed) return;
        if (Array.isArray(detail.files) && detail.files.length > 0) {
          batchSequenceFiles = [...detail.files];
        }
        nextStep = Math.max(1, Math.floor(Number(detail.current ?? detail.index) || nextStep));
        runStep = nextStep;
        const cmpList = detail.compareImages || detail.compare_images || null;
        node._viewerState = {
          ...node._viewerState,
          completed: Math.max(
            0,
            Math.floor(Number(detail.completed ?? detail.completedCount) || 0),
          ),
          total: Math.max(
            Math.floor(Number(detail.total) || 0),
            Math.floor(Number(node._viewerState?.total) || 0),
          ),
          ...(Array.isArray(cmpList) && cmpList.length > 0
            ? {
                compareImages: viewerEngine.syncCompareList({
                  state: node._viewerState,
                  comparePaths: cmpList,
                }),
              }
            : {}),
        };
        syncLocalSnapshotOnly({ immediateRemote: false });
        pushState();
      };

      const onQueueInterrupt = (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqViewerDisposed) return;
        runStep = 0;
        node._viewerState = {
          ...node._viewerState,
          isBatchRunning: false,
          completed: Math.max(
            0,
            Math.floor(Number(detail.completed ?? detail.completedCount) || 0),
          ),
          total: Math.max(
            Math.floor(Number(detail.total) || 0),
            Math.floor(Number(node._viewerState?.total) || 0),
          ),
        };
        syncLocalSnapshotOnly({ immediateRemote: true });
        pushState();
      };

      const onHoldEvent = (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqViewerDisposed) return;
        holdStep = detail.hold ? Math.max(1, Math.floor(Number(detail.index) || 1)) : 0;
        if (holdStep) runStep = holdStep;
        if (holdStep) lastExecSignature = "";
        node._viewerState = {
          ...node._viewerState,
          completed: Math.max(
            0,
            Math.floor(Number(detail.completed ?? detail.completedCount) || 0),
          ),
          total: Math.max(
            Math.floor(Number(detail.total) || 0),
            Math.floor(Number(node._viewerState?.total) || 0),
          ),
        };
        pushState();
      };

      const onQueueEnd = (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqViewerDisposed) return;
        runStep = 0;
        const total = Math.max(
          Math.floor(Number(detail.total) || 0),
          Math.floor(Number(node._viewerState?.total) || 0),
        );
        node._viewerState = {
          ...node._viewerState,
          isBatchRunning: false,
          isDividerDragging: false,
          completed: Math.max(
            total,
            Math.floor(Number(detail.completed ?? detail.completedCount) || 0),
          ),
          total,
        };
        syncLocalSnapshotOnly({ immediateRemote: true });
        pushState();
      };

      const onCheckpointResume = async (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqViewerDisposed) return;
        const queuerNode = findActiveQueuerNode(node);
        if (queuerNode) {
          consumeExplicitCheckpointResume(queuerNode);
        }
        const nonce = `${detail.checkpointId || detail.checkpoint_id || ""}|${detail.index ?? detail.snapshotStep ?? ""}|${detail.completedCount ?? ""}|${detail.total ?? ""}`;
        const isDuplicateBurst =
          nonce && nonce === lastResumeNonce && Date.now() - (node._iseqLastResumeMs || 0) < 60;
        lastResumeNonce = nonce;
        node._iseqLastResumeMs = Date.now();

        const epoch = (node._iseqViewerEpoch = (node._iseqViewerEpoch || 0) + 1);
        const key = "";
        const ckptId = String(
          detail.checkpointId || detail.checkpoint_id || node._iseqViewerCheckpointId || "",
        ).trim();
        const ckptEntry =
          detail.checkpoint && typeof detail.checkpoint === "object"
            ? detail.checkpoint
            : ckptId
              ? await resolveCheckpointEntry(ckptId, node)
              : null;
        if (node._iseqViewerDisposed || epoch !== node._iseqViewerEpoch) return;

        const saved = null;
        const existingImages =
          Array.isArray(node._viewerState?.images) && node._viewerState.images.length > 0
            ? node._viewerState.images
            : [];
        const fallbackCkptImages = ckptEntry
          ? buildFallbackImagesFromCheckpoint(ckptEntry, viewerEngine, node)
          : [];

        // Older checkpoints froze frames without cache refs; live section
        // frames for the same step keep the preview instead of looking evicted.
        const existingByStep = new Map(
          existingImages.map((img) => [`${img.step}:${img.sub || 0}`, img]),
        );
        const mergedFallback = fallbackCkptImages.map((img) => {
          const live = existingByStep.get(`${img.step}:${img.sub || 0}`);
          if (!live || img.aCache || img.aSource || img.fullPath || img.evicted) return img;
          return {
            ...img,
            aCache: live.aCache || null,
            aCacheRel: live.aCacheRel || null,
            bCache: live.bCache || null,
            bCacheRel: live.bCacheRel || null,
            aSource: live.aSource || null,
            bSource: live.bSource || null,
            fullPath: live.fullPath || "",
            thumbUrl: live.thumbUrl || "",
            url: live.url || "",
            fallbackUrl: live.fallbackUrl || "",
            comparePath: live.comparePath || null,
            compareThumbUrl: live.compareThumbUrl || null,
            compareUrl: live.compareUrl || null,
            compareFallbackUrl: live.compareFallbackUrl || null,
            evicted: Boolean(live.evicted),
          };
        });
        const candidateImages =
          mergedFallback.length > 0 ? mergedFallback : existingImages;

        if (!ckptEntry && candidateImages.length === 0) {
          if (isDuplicateBurst) return;
          resetToInitialState(key, { showCleared: false });
          pushState({
            zoom: 1,
            panX: 0,
            panY: 0,
            isCheckpointResume: false,
            checkpointResumed: false,
            resumeStep: null,
            checkpointData: null,
            isCleared: false,
          });
          return;
        }

        if (ckptId) node._iseqViewerCheckpointId = ckptId;

        let resolvedImages = candidateImages;
        if (ckptEntry) {
          applySnapshotData(saved, ckptEntry);
          if (Array.isArray(node._viewerState?.images) && node._viewerState.images.length > 0) {
            resolvedImages = node._viewerState.images;
          }
        }

        const trimmedImages = viewerEngine.truncateImagesToCheckpoint(
          resolvedImages,
          ckptEntry,
          detail,
        );
        const viewerSecEntry = unwrapViewerSectionEntry(
          detail.viewer || ckptEntry?.[HUB_SECTIONS.VIEWER] || null,
          node,
          getViewerHubKey(node),
        );
        const safeIdx = viewerEngine.resolveCheckpointZeroBasedIndex(
          ckptEntry,
          {
            currentIndex: detail.index ?? viewerSecEntry?.current_index,
            snapshotStep: detail.snapshotStep,
            completedCount: detail.completedCount,
          },
          trimmedImages.length,
        );
        const hasValidSnapshot = Boolean(ckptEntry || trimmedImages.length > 0);

        holdStep = 0;
        runStep = 0;
        nextStep = Math.max(
          1,
          Math.floor(Number(detail.completed ?? detail.completedCount) || 0) + 1,
        );
        node._viewerState = {
          ...node._viewerState,
          images: trimmedImages,
          completed: Math.max(
            0,
            Math.floor(Number(detail.completed ?? detail.completedCount) || 0),
          ),
          total: Math.max(0, Math.floor(Number(detail.total) || 0)),
          currentIndex: safeIdx,
          hasUnseenNewFrame: false,
          isBatchRunning: false,
          isCheckpointResume: hasValidSnapshot,
          checkpointResumed: hasValidSnapshot,
          resumeStep: hasValidSnapshot ? safeIdx + 1 : null,
          checkpointData: ckptEntry || node._viewerState?.checkpointData || null,
          isCleared: false,
        };
        syncLocalSnapshotOnly({ immediateRemote: true });
        pushState();
      };

      const onCheckpointClear = (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqViewerDisposed) return;
        // A debounced pre-Reset write must not recreate a deleted snapshot.
        if (remoteWriteTimer) {
          clearTimeout(remoteWriteTimer);
          remoteWriteTimer = null;
        }
        lastResumeNonce = "";
        lastExecSignature = "";
        lastExecPromptId = "";
        holdStep = 0;
        runStep = 0;
        nextStep = 1;
        batchSequenceFiles = [];
        probedUrls.clear();
        node._iseqViewerEpoch = (node._iseqViewerEpoch || 0) + 1;

        const hubKey = buildNodeStateKey(node, HUB_SECTIONS.VIEWER);
        purgeLegacyViewerLocalState();
        purgeViewerSavedAndSessionState(node, HUB_SECTIONS.VIEWER);

        const queuerNode = findActiveQueuerNode(node);
        if (queuerNode) {
          clearSnapshotSectionState(queuerNode, HUB_SECTIONS.VIEWER, hubKey).catch(() => {});
        }

        node._iseqViewerCheckpointId = "";
        delete node.properties.stateKey;
        node.properties.userLocked = false;
        node._viewerState = {
          ...viewerEngine.clearEmptyState(false),
          isBatchRunning: false,
          isCheckpointResume: false,
          checkpointResumed: false,
          resumeStep: null,
          checkpointData: null,
          isCleared: false,
        };
        pushState({
          images: [],
          currentIndex: 0,
          userLocked: false,
          hasUnseenNewFrame: false,
          zoom: 1,
          panX: 0,
          panY: 0,
          isCheckpointResume: false,
          checkpointResumed: false,
          resumeStep: null,
          checkpointData: null,
          isCleared: false,
        });
      };

      const onGlobalExecuted = async (e) => {
        if (node._iseqViewerDisposed || !node.graph) return;
        const detail = e?.detail || {};
        if (String(detail.node) !== String(node.id)) return;
        const promptId = promptIdFromEvent(e);
        const owned = promptId
          ? promptClaims.claimOf(promptId)
            ? await promptBelongsToNode(promptId, node, { classType: "ImageSeqViewer" })
            : promptEntryBelongsToNode(
                await lookupPromptEntryFast(promptId, comfyGetJson),
                node,
                { classType: "ImageSeqViewer" },
              )
          : app?.graph === node.graph;
        if (!owned || node._iseqViewerDisposed) return;
        if (detail.output && typeof node._iseqApplyExecuted === "function") {
          node._iseqApplyExecuted(detail.output, promptId || "");
          if (promptId) markExecutedConsumed(promptId, node.id);
        }
      };

      // Frames executed while this workflow was switched away are buffered
      // by the hub; replay them when the Queuer commits that prompt.
      const onPromptClaimed = (e) => {
        const detail = unwrapEnvelope(e, node);
        if (!detail || node._iseqViewerDisposed || detail.phase !== "finished") return;
        const promptId = String(detail.promptId || "");
        if (!promptId) return;
        const entries = takeBufferedExecuted({
          promptId,
          nodeId: node.id,
          nodeUid: readNodeUid(node, "viewer"),
          workflowUid: readWorkflowUid(node.graph),
        });
        for (const entry of entries) {
          node._iseqApplyExecuted?.(entry.output, promptId);
        }
      };

      const onBeforeUnload = () => {
        syncLocalSnapshotOnly({ immediateRemote: true });
      };
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("beforeunload", onBeforeUnload);
      }

      eventBus.addEventListener(HUB_EVENTS.QUEUE_START, onQueueStart);
      eventBus.addEventListener(HUB_EVENTS.QUEUE_TICK, onQueueTick);
      eventBus.addEventListener(HUB_EVENTS.QUEUE_END, onQueueEnd);
      eventBus.addEventListener(HUB_EVENTS.QUEUE_INTERRUPT, onQueueInterrupt);
      eventBus.addEventListener(HUB_EVENTS.HOLD_CHANGE, onHoldEvent);
      eventBus.addEventListener(HUB_EVENTS.HOLD_RERUN, onHoldEvent);
      eventBus.addEventListener(HUB_EVENTS.CHECKPOINT_RESUME, onCheckpointResume);
      eventBus.addEventListener(HUB_EVENTS.RESTORE_SNAPSHOT_STATE, onCheckpointResume);
      eventBus.addEventListener(HUB_EVENTS.CHECKPOINT_CLEAR, onCheckpointClear);
      eventBus.addEventListener(HUB_EVENTS.PROMPT_CLAIMED, onPromptClaimed);
      eventBus.addEventListener("executed", onGlobalExecuted);

      node._iseqViewerCleanup = () => {
        if (remoteWriteTimer) {
          clearTimeout(remoteWriteTimer);
          remoteWriteTimer = null;
        }
        if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
          window.removeEventListener("beforeunload", onBeforeUnload);
        }
        eventBus.removeEventListener(HUB_EVENTS.QUEUE_START, onQueueStart);
        eventBus.removeEventListener(HUB_EVENTS.QUEUE_TICK, onQueueTick);
        eventBus.removeEventListener(HUB_EVENTS.QUEUE_END, onQueueEnd);
        eventBus.removeEventListener(HUB_EVENTS.QUEUE_INTERRUPT, onQueueInterrupt);
        eventBus.removeEventListener(HUB_EVENTS.HOLD_CHANGE, onHoldEvent);
        eventBus.removeEventListener(HUB_EVENTS.HOLD_RERUN, onHoldEvent);
        eventBus.removeEventListener(HUB_EVENTS.CHECKPOINT_RESUME, onCheckpointResume);
        eventBus.removeEventListener(HUB_EVENTS.RESTORE_SNAPSHOT_STATE, onCheckpointResume);
        eventBus.removeEventListener(HUB_EVENTS.CHECKPOINT_CLEAR, onCheckpointClear);
        eventBus.removeEventListener(HUB_EVENTS.PROMPT_CLAIMED, onPromptClaimed);
        eventBus.removeEventListener("executed", onGlobalExecuted);
      };
    }

    resetToInitialState("", { showCleared: false });
    restoreViewerByMode();
    pushState();
    hydrateViewerFromSnapshotFile();
    return ret;
  };

  nodeType.prototype.onConfigure = function (info) {
    const retCfg = origOnConfigure ? origOnConfigure.apply(this, arguments) : undefined;
    migrateLegacyInterface(this, "ImageSeqViewer", info);
    if (this._iseqViewerDisposed) return retCfg;
    scheduleGraphIdentityReconcile(this);
    this._iseqViewerEpoch = (this._iseqViewerEpoch || 0) + 1;
    suppressNativeComfyPreview(this);
    this.properties = this.properties || {};
    // Defer until links exist so membership reads true on workflow switch.
    setTimeout(() => {
      if (this._iseqViewerDisposed) return;
      // Obsolete slots from older workflows are pruned only after configure
      // settles; valid links are never disconnected here.
      pruneLegacyViewerInputs(this);
      this._restoreViewerByMode?.();
      this._pushView?.();
      this._hydrateViewerFromSnapshotFile?.();
    }, 0);
    return retCfg;
  };

  nodeType.prototype.onConnectionsChange = function () {
    const ret = origOnConnectionsChange
      ? origOnConnectionsChange.apply(this, arguments)
      : undefined;
    if (this._iseqViewerDisposed) return ret;
    if (
      hasBothABInputsConnected(this) &&
      this.properties &&
      (!this.properties.compareMode || this.properties.compareMode === "off")
    ) {
      this.properties.compareMode = "wipe";
    }
    if (typeof this._pushView === "function") {
      this._pushView();
    } else if (typeof this.updateUI === "function" && this._viewerState) {
      const hasImages =
        Array.isArray(this._viewerState?.images) && this._viewerState.images.length > 0;
      this.updateUI({
        ...this._viewerState,
        userLocked: hasImages ? Boolean(this.properties?.userLocked) : false,
        compareMode: this.properties?.compareMode || "off",
        splitRatio: this.properties?.splitRatio ?? 0.5,
      });
    }
    return ret;
  };

  nodeType.prototype.onExecuted = function (message) {
    if (this._iseqViewerDisposed) return;
    suppressNativeComfyPreview(this);
    if (origOnExecuted) origOnExecuted.apply(this, arguments);
    if (this._iseqViewerDisposed) return;
    suppressNativeComfyPreview(this);
    // Frame intake runs through the prompt-checked global executed listener.
    void message;
  };

  nodeType.prototype.getExtraMenuOptions = function (_canvas, options) {
    origGetExtraMenuOptions?.apply(this, arguments);
    if (Array.isArray(options)) {
      options.push(
        {
          content: "Clear this Viewer's cache",
          callback: () => this.onClearViewerCacheClicked?.(),
        },
        {
          content: "Clear all ImageSeq Viewer cache...",
          callback: () => this.onClearAllViewerCacheClicked?.(),
        },
      );
    }
  };

  nodeType.prototype.onRemoved = function () {
    this._iseqViewerDisposed = true;
    this._iseqViewerEpoch = (this._iseqViewerEpoch || 0) + 1;
    if (this.properties) {
      delete this.properties.stateKey;
      delete this.properties.checkpointId;
    }
    this._iseqCancelViewerRaf?.();
    if (typeof this._iseqViewerCleanup === "function") {
      this._iseqViewerCleanup();
      this._iseqViewerCleanup = null;
    }
    if (typeof this._iseqViewerUiCleanup === "function") {
      this._iseqViewerUiCleanup();
      this._iseqViewerUiCleanup = null;
    }
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}

export const registerViewer = registerViewerLogic;
