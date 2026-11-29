// web/js/nodes/viewer_logic.js
// Engine and controller layer for ImageSeqViewer.

import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";
import { setupViewerUI } from "./viewer_ui.js";

export const FLAG_CYCLE = ["none", "keep", "rework", "reject"];
export const COMPARE_CYCLE = ["off", "wipe", "toggle"];
const VIEWER_STATE_PREFIX = "iseq_viewer_state_v1";

// --- Logic & Algorithm ---

class ViewerStateStore {
  constructor(prefix = VIEWER_STATE_PREFIX) {
    this.prefix = prefix;
  }

  getStorageKey(nodeId) {
    const wfName =
      app?.graph?.extra?.ds?.filename ||
      app?.ui?.lastGraphName ||
      "default";
    return `${this.prefix}:${String(wfName)}:${String(nodeId ?? "0")}`;
  }

  readLocal(nodeId) {
    if (typeof localStorage === "undefined") return null;
    try {
      const raw = localStorage.getItem(this.getStorageKey(nodeId));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  writeLocal(nodeId, snapshot) {
    if (typeof localStorage === "undefined") return;
    try {
      const key = this.getStorageKey(nodeId);
      if (!snapshot) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, JSON.stringify(snapshot));
      }
    } catch (_) {}
  }
}

export class ViewerPlaylistEngine {
  normalizePath(rawPath) {
    return String(rawPath || "").trim().replace(/\\/g, "/");
  }

  toDisplayUrl(rawPath, size = 512) {
    const normalized = this.normalizePath(rawPath);
    if (!normalized) return "";
    if (/^(https?:\/\/|data:|blob:|\/iseq\/|\/view\?)/i.test(normalized)) {
      return normalized;
    }
    return `/iseq/thumb?path=${encodeURIComponent(normalized)}&size=${size}`;
  }

  buildComfyViewUrl(imgObj) {
    if (!imgObj || typeof imgObj !== "object" || !imgObj.filename) return "";
    const params = new URLSearchParams();
    params.set("filename", String(imgObj.filename));
    if (imgObj.subfolder) {
      params.set("subfolder", String(imgObj.subfolder));
    }
    params.set("type", String(imgObj.type || "temp"));
    return `/view?${params.toString()}`;
  }

  extractDisplayFilename(rawPath, displayName = "") {
    const cleanName = String(displayName || "").trim();
    if (cleanName) {
      const parts = cleanName.replace(/\\/g, "/").split("/");
      return parts.pop() || cleanName;
    }

    const normalized = this.normalizePath(rawPath);
    if (!normalized) return "";

    if (normalized.startsWith("/view?")) {
      try {
        const parsed = new URL(normalized, "http://localhost");
        const fn = parsed.searchParams.get("filename") || "";
        const match = fn.match(/^iseq_[ab]_\d+_\d+x\d+_\d+_(.+)$/);
        if (match && match[1]) return match[1];
        if (/^iseq_[ab]_\d+_\d+x\d+_\d+\.png$/i.test(fn)) {
          return `Preview (${fn})`;
        }
        return fn || normalized;
      } catch (_) {
        return normalized;
      }
    }

    const lastSlash = normalized.lastIndexOf("/");
    return lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  }

  buildImageEntry(rawPath, meta = {}) {
    const normalized = this.normalizePath(rawPath);
    const isViewUrl = normalized.startsWith("/view?");
    const filePart = this.extractDisplayFilename(
      normalized,
      meta.displayFilename || meta.sourceFilename || "",
    );

    const dirPart =
      meta.sourcePath ||
      (isViewUrl
        ? ""
        : normalized.lastIndexOf("/") >= 0
          ? normalized.slice(0, normalized.lastIndexOf("/"))
          : "");

    const rawCompare =
      meta.comparePath ||
      meta.imageBPath ||
      meta.sourcePath ||
      meta.origPath ||
      meta.compareUrl ||
      "";
    const normalizedCompare = this.normalizePath(rawCompare);

    return {
      path: dirPart,
      filename: filePart,
      fullPath: normalized,
      url: this.toDisplayUrl(normalized, 512),
      comparePath: normalizedCompare || null,
      compareUrl: normalizedCompare ? this.toDisplayUrl(normalizedCompare, 512) : null,
      width: meta.width ?? null,
      height: meta.height ?? null,
      sizeBytes: meta.sizeBytes ?? null,
      flag: meta.flag || "none",
    };
  }

  buildCompareEntry(rawPath) {
    const normalized = this.normalizePath(rawPath);
    if (!normalized) return null;
    const filePart = this.extractDisplayFilename(normalized);
    return {
      fullPath: normalized,
      filename: filePart,
      url: this.toDisplayUrl(normalized, 512),
    };
  }

  clampIndex(index, length) {
    const safeLen = Math.max(0, Number(length) || 0);
    if (safeLen <= 0) return 0;
    const safeIdx = Number.isFinite(Number(index)) ? Math.floor(Number(index)) : 0;
    return Math.max(0, Math.min(safeIdx, safeLen - 1));
  }

  clearForNewBatch() {
    return {
      images: [],
      compareImages: [],
      currentIndex: 0,
      hasUnseenNewFrame: false,
      isBatchRunning: true,
      toggleShowCompareB: false,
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

  appendSingleImage({ state, rawPath, userLocked, meta = {} }) {
    const images = Array.isArray(state?.images) ? [...state.images] : [];
    const compareImages = Array.isArray(state?.compareImages) ? [...state.compareImages] : [];
    let currentIndex = this.clampIndex(state?.currentIndex ?? 0, images.length);
    let hasUnseenNewFrame = !!state?.hasUnseenNewFrame;

    const normalized = this.normalizePath(rawPath);
    if (!normalized) {
      return { images, compareImages, currentIndex, hasUnseenNewFrame, added: false };
    }

    const entry = this.buildImageEntry(normalized, meta);
    const matchedCmp =
      compareImages[images.length] || compareImages[compareImages.length - 1] || null;
    if (!entry.compareUrl && matchedCmp?.url && matchedCmp.url !== entry.url) {
      entry.comparePath = matchedCmp.fullPath;
      entry.compareUrl = matchedCmp.url;
    }

    const existingIdx = images.findIndex(
      (img) => img.fullPath === entry.fullPath || img.url === entry.url,
    );

    if (existingIdx >= 0) {
      const prev = images[existingIdx];
      const nextFilename =
        entry.filename && !entry.filename.startsWith("Preview (")
          ? entry.filename
          : prev.filename || entry.filename;

      images[existingIdx] = {
        ...prev,
        ...entry,
        filename: nextFilename,
        path: entry.path || prev.path || "",
        comparePath: entry.comparePath || prev.comparePath || null,
        compareUrl: entry.compareUrl || prev.compareUrl || null,
        width: entry.width ?? prev.width ?? null,
        height: entry.height ?? prev.height ?? null,
        sizeBytes: entry.sizeBytes ?? prev.sizeBytes ?? null,
        flag: prev.flag || entry.flag || "none",
      };
      if (!userLocked) {
        currentIndex = existingIdx;
        hasUnseenNewFrame = false;
      } else if (existingIdx !== currentIndex) {
        hasUnseenNewFrame = true;
      }
      return { images, compareImages, currentIndex, hasUnseenNewFrame, added: false };
    }

    images.push(entry);
    const latestIdx = images.length - 1;
    if (!userLocked) {
      currentIndex = latestIdx;
      hasUnseenNewFrame = false;
    } else {
      currentIndex = this.clampIndex(currentIndex, images.length);
      hasUnseenNewFrame = latestIdx !== currentIndex;
    }

    return { images, compareImages, currentIndex, hasUnseenNewFrame, added: true };
  }

  assignCompareToImage({ state, index, rawComparePath }) {
    const images = Array.isArray(state?.images) ? [...state.images] : [];
    const safeIdx = this.clampIndex(index, images.length);
    if (images.length === 0) return { images, changed: false };

    const normalized = this.normalizePath(rawComparePath);
    const nextPath = normalized || null;
    const nextUrl = normalized ? this.toDisplayUrl(normalized, 512) : null;
    const prev = images[safeIdx];

    if (prev.comparePath === nextPath && prev.compareUrl === nextUrl) {
      return { images, changed: false };
    }

    images[safeIdx] = {
      ...prev,
      comparePath: nextPath,
      compareUrl: nextUrl,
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
    const nextSizeBytes = meta.sizeBytes ?? prev.sizeBytes ?? null;
    const nextFilename =
      meta.displayFilename && !String(meta.displayFilename).startsWith("Preview (")
        ? String(meta.displayFilename)
        : prev.filename;
    const nextPath = meta.sourcePath || prev.path || "";

    const changed =
      nextWidth !== prev.width ||
      nextHeight !== prev.height ||
      nextSizeBytes !== prev.sizeBytes ||
      nextFilename !== prev.filename ||
      nextPath !== prev.path;

    if (!changed) {
      return { images, changed: false };
    }

    images[index] = {
      ...prev,
      width: nextWidth,
      height: nextHeight,
      sizeBytes: nextSizeBytes,
      filename: nextFilename,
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

  extractSinglePath(message) {
    if (!message || typeof message !== "object") return null;

    if (Array.isArray(message.iseq_preview) && message.iseq_preview.length > 0) {
      const first = message.iseq_preview[0];
      if (typeof first === "string") return first;
      if (first && typeof first === "object" && first.filename) {
        return this.buildComfyViewUrl(first);
      }
    }

    if (Array.isArray(message.image_path) && message.image_path.length > 0) {
      return message.image_path[0];
    }
    if (typeof message.image_path === "string" && message.image_path.trim()) {
      return message.image_path;
    }

    if (Array.isArray(message.saved_path) && message.saved_path.length > 0) {
      return message.saved_path[0];
    }
    if (typeof message.saved_path === "string" && message.saved_path.trim()) {
      return message.saved_path;
    }

    if (Array.isArray(message.images) && message.images.length > 0) {
      const first = message.images[0];
      if (typeof first === "string") return first;
      if (first && typeof first === "object" && first.filename) {
        return this.buildComfyViewUrl(first);
      }
    }

    return null;
  }

  extractComparePath(message) {
    if (!message || typeof message !== "object") return null;

    if (Array.isArray(message.iseq_compare) && message.iseq_compare.length > 0) {
      const first = message.iseq_compare[0];
      if (typeof first === "string") return first;
      if (first && typeof first === "object" && first.filename) {
        return this.buildComfyViewUrl(first);
      }
    }

    if (Array.isArray(message.image_b_preview) && message.image_b_preview.length > 0) {
      const first = message.image_b_preview[0];
      if (typeof first === "string") return first;
      if (first && typeof first === "object" && first.filename) {
        return this.buildComfyViewUrl(first);
      }
    }

    const raw =
      message.image_b_path ??
      message.compare_path ??
      message.source_path ??
      message.orig_path;
    const candidate = Array.isArray(raw) ? raw[0] : raw;
    return typeof candidate === "string" && candidate.trim() ? candidate.trim() : null;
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

    meta.width =
      pickNum(message.image_width ?? message.width) ??
      pickNum(previewObj?.orig_width);
    meta.height =
      pickNum(message.image_height ?? message.height) ??
      pickNum(previewObj?.orig_height);
    meta.sizeBytes = pickNum(message.size_bytes ?? message.file_size ?? message.size);
    meta.comparePath = this.extractComparePath(message);

    const directDir = pickStr(
      message.source_dir ??
        message.directory ??
        message.dir ??
        message.subfolder,
    );
    const fullSrc = pickStr(
      message.source_path ??
        message.file_path ??
        message.filepath ??
        message.image_path,
    );

    if (directDir) {
      meta.sourcePath = this.normalizePath(directDir);
    }
    if (fullSrc && !fullSrc.startsWith("/view?")) {
      const normFull = this.normalizePath(fullSrc);
      const slashIdx = normFull.lastIndexOf("/");
      if (slashIdx > 0 && !meta.sourcePath) {
        meta.sourcePath = normFull.slice(0, slashIdx);
      }
      meta.displayFilename = this.extractDisplayFilename(normFull);
    }

    return meta;
  }
}

// --- Node Control ---

const viewerStateStore = new ViewerStateStore(VIEWER_STATE_PREFIX);

async function probeFileBytes(url) {
  if (!url) return null;

  try {
    const headRes = await fetch(url, { method: "HEAD" });
    const headerBytes = Number(
      headRes.headers.get("X-File-Size") || headRes.headers.get("Content-Length"),
    );
    if (Number.isFinite(headerBytes) && headerBytes > 0) {
      return headerBytes;
    }
  } catch (_) {}

  try {
    const getRes = await fetch(url);
    const headerBytes = Number(
      getRes.headers.get("X-File-Size") || getRes.headers.get("Content-Length"),
    );
    if (Number.isFinite(headerBytes) && headerBytes > 0) {
      return headerBytes;
    }
    const blob = await getRes.blob();
    if (blob && blob.size > 0) {
      return blob.size;
    }
  } catch (_) {}

  return null;
}

function getEventBus() {
  return app?.api || api || null;
}

function getLinkById(linkId) {
  if (linkId == null || !app?.graph?.links) return null;
  if (typeof app.graph.links.get === "function") {
    return app.graph.links.get(linkId) || null;
  }
  return app.graph.links[linkId] || null;
}

function getNodeById(nodeId) {
  if (nodeId == null || typeof app?.graph?.getNodeById !== "function") return null;
  return app.graph.getNodeById(nodeId) || null;
}

function shouldViewerReceiveQueueEvent(viewerNode, detail = {}) {
  if (!viewerNode || viewerNode._iseqViewerDisposed || !viewerNode.graph) return false;

  if (Array.isArray(detail.targetViewerIds)) {
    return detail.targetViewerIds.map(String).includes(String(viewerNode.id));
  }
  if (detail.viewerId != null) {
    return String(detail.viewerId) === String(viewerNode.id);
  }

  const visited = new Set([String(viewerNode.id)]);
  const queue = [];

  if (Array.isArray(viewerNode.inputs)) {
    for (const inp of viewerNode.inputs) {
      if (inp?.link != null) {
        const link = getLinkById(inp.link);
        if (link?.origin_id != null) queue.push(link.origin_id);
      }
    }
  }

  let hasQueuerUpstream = false;
  let hasSaverUpstream = false;

  while (queue.length > 0) {
    const currId = queue.shift();
    const key = String(currId);
    if (visited.has(key)) continue;
    visited.add(key);

    const originNode = getNodeById(currId);
    if (!originNode) continue;

    const nType = String(originNode.type || originNode.comfyClass || "");
    if (nType.includes("Queuer") || nType.includes("Loader")) {
      hasQueuerUpstream = true;
    }
    if (nType.includes("Saver") || nType === "SaveImage") {
      hasSaverUpstream = true;
    }

    if (Array.isArray(originNode.inputs)) {
      for (const inp of originNode.inputs) {
        if (inp?.link != null) {
          const link = getLinkById(inp.link);
          if (link?.origin_id != null) queue.push(link.origin_id);
        }
      }
    }
  }

  if (hasSaverUpstream) return false;
  return hasQueuerUpstream;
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

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;
    if (node._iseqViewerLogicInitialized) return ret;
    node._iseqViewerLogicInitialized = true;
    node._iseqViewerDisposed = false;

    const viewerEngine = new ViewerPlaylistEngine();

    node.properties = node.properties || {};
    if (typeof node.properties.userLocked !== "boolean") {
      node.properties.userLocked = false;
    }
    if (!COMPARE_CYCLE.includes(node.properties.compareMode)) {
      node.properties.compareMode = "off";
    }
    if (
      typeof node.properties.splitRatio !== "number" ||
      !Number.isFinite(node.properties.splitRatio)
    ) {
      node.properties.splitRatio = 0.5;
    }

    node._viewerState = {
      images: [],
      compareImages: [],
      currentIndex: 0,
      hasUnseenNewFrame: false,
      isBatchRunning: false,
      toggleShowCompareB: false,
    };
    const probedUrls = new Set();
    let batchSequenceFiles = [];
    let lastExecSignature = "";

    const persistViewerPreferences = () => {
      if (node._iseqViewerDisposed) return;
      node.properties = node.properties || {};
      node.properties.userLocked = !!node.properties.userLocked;
      node.properties.compareMode = COMPARE_CYCLE.includes(node.properties.compareMode)
        ? node.properties.compareMode
        : "off";
      node.properties.splitRatio =
        typeof node.properties.splitRatio === "number" &&
        Number.isFinite(node.properties.splitRatio)
          ? Math.max(0, Math.min(1, node.properties.splitRatio))
          : 0.5;

      viewerStateStore.writeLocal(node.id, {
        userLocked: node.properties.userLocked,
        compareMode: node.properties.compareMode,
        splitRatio: node.properties.splitRatio,
        currentIndex: node._viewerState?.currentIndex ?? 0,
        updatedAt: Date.now(),
      });
    };

    const pushState = () => {
      if (node._iseqViewerDisposed) return;
      suppressNativeComfyPreview(node);
      if (typeof node.updateUI === "function") {
        node.updateUI({
          ...node._viewerState,
          userLocked: !!node.properties.userLocked,
          compareMode: node.properties.compareMode || "off",
          splitRatio: node.properties.splitRatio ?? 0.5,
        });
      }
    };

    node._pushView = pushState;

    const ensureBytesForIndex = async (idx) => {
      if (node._iseqViewerDisposed) return;
      const target = node._viewerState?.images?.[idx];
      if (!target || !target.url) return;
      if (typeof target.sizeBytes === "number" && target.sizeBytes > 0) return;
      if (probedUrls.has(target.url)) return;
      probedUrls.add(target.url);

      const bytes = await probeFileBytes(target.url);
      if (node._iseqViewerDisposed || typeof bytes !== "number" || bytes <= 0) return;

      const updated = viewerEngine.applyImageMeta({
        state: node._viewerState,
        index: idx,
        meta: { sizeBytes: bytes },
      });
      if (updated.changed) {
        node._viewerState = {
          ...node._viewerState,
          images: updated.images,
        };
        pushState();
      }
    };

    node.onImageDimensionsLoaded = (idx, width, height) => {
      if (node._iseqViewerDisposed) return;
      const existing = node._viewerState?.images?.[idx];
      const safeW = existing?.width ?? width;
      const safeH = existing?.height ?? height;
      const updated = viewerEngine.applyImageMeta({
        state: node._viewerState,
        index: idx,
        meta: { width: safeW, height: safeH },
      });
      if (updated.changed) {
        node._viewerState = {
          ...node._viewerState,
          images: updated.images,
        };
        pushState();
      }
      ensureBytesForIndex(idx);
    };

    node.onAssignCompareImage = (targetIdx, rawComparePath) => {
      if (node._iseqViewerDisposed) return;
      const idx =
        typeof targetIdx === "number" ? targetIdx : node._viewerState?.currentIndex ?? 0;
      const res = viewerEngine.assignCompareToImage({
        state: node._viewerState,
        index: idx,
        rawComparePath,
      });
      if (!res.changed) return;
      node._viewerState = {
        ...node._viewerState,
        images: res.images,
      };
      pushState();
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
      const nextMode = viewerEngine.cycleCompareMode(node.properties.compareMode || "off");
      node.properties.compareMode = nextMode;
      node._viewerState.toggleShowCompareB = false;
      persistViewerPreferences();
      pushState();
    };

    node.onSplitRatioChange = (ratio) => {
      if (node._iseqViewerDisposed) return;
      const clamped = Math.max(0, Math.min(1, Number(ratio)));
      if (!Number.isFinite(clamped)) return;
      node.properties.splitRatio = clamped;
      persistViewerPreferences();
      pushState();
    };

    node.onToggleCompareSide = () => {
      if (node._iseqViewerDisposed) return;
      node._viewerState.toggleShowCompareB = !node._viewerState.toggleShowCompareB;
      pushState();
    };

    node.onToggleFollowLock = () => {
      if (node._iseqViewerDisposed) return;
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
      persistViewerPreferences();
      pushState();
    };

    node.onJumpToLatest = () => {
      if (node._iseqViewerDisposed) return;
      node.properties.userLocked = false;
      const jumped = viewerEngine.jumpToLatest({ state: node._viewerState });
      node._viewerState = {
        ...node._viewerState,
        currentIndex: jumped.currentIndex,
        hasUnseenNewFrame: jumped.hasUnseenNewFrame,
      };
      persistViewerPreferences();
      pushState();
      ensureBytesForIndex(jumped.currentIndex);
    };

    node.onCycleFlag = (targetIdx) => {
      if (node._iseqViewerDisposed) return;
      const idx =
        typeof targetIdx === "number" ? targetIdx : node._viewerState?.currentIndex ?? 0;
      const res = viewerEngine.cycleImageFlag({
        state: node._viewerState,
        index: idx,
      });
      if (!res.changed) return;
      node._viewerState = {
        ...node._viewerState,
        images: res.images,
      };
      pushState();
    };

    node.onThumbnailSelected = (idx) => {
      if (node._iseqViewerDisposed) return;
      const res = viewerEngine.selectIndex({
        state: node._viewerState,
        targetIndex: idx,
      });
      if (!res.changed) return;
      node._viewerState.currentIndex = res.currentIndex;
      node._viewerState.hasUnseenNewFrame =
        res.currentIndex < (node._viewerState.images?.length || 0) - 1
          ? node._viewerState.hasUnseenNewFrame
          : false;
      node.properties.userLocked = true;
      persistViewerPreferences();
      pushState();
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
      node.properties.userLocked = true;
      persistViewerPreferences();
      pushState();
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
      node.properties.userLocked = true;
      persistViewerPreferences();
      pushState();
      ensureBytesForIndex(res.currentIndex);
    };

    node._iseqApplyExecuted = (message) => {
      if (node._iseqViewerDisposed) return;
      suppressNativeComfyPreview(node);
      if (!message || typeof message !== "object") return;

      const sig = JSON.stringify({
        p: message.iseq_preview || message.images || message.image_path || "",
        c: message.iseq_compare || message.image_b_preview || "",
      });
      if (sig && sig === lastExecSignature) {
        return;
      }
      lastExecSignature = sig;

      if (!node._viewerState) {
        node._viewerState = {
          images: [],
          compareImages: [],
          currentIndex: 0,
          hasUnseenNewFrame: false,
          isBatchRunning: false,
          toggleShowCompareB: false,
        };
      }

      const newImagePath = viewerEngine.extractSinglePath(message);
      if (typeof newImagePath === "string" && newImagePath.trim()) {
        const meta = viewerEngine.extractSingleMeta(message);
        const framePos = node._viewerState.images.length;
        const matchedSource =
          Array.isArray(batchSequenceFiles) && batchSequenceFiles.length > 0
            ? batchSequenceFiles[Math.min(framePos, batchSequenceFiles.length - 1)]
            : "";

        if (matchedSource) {
          const normMatched = viewerEngine.normalizePath(matchedSource);
          const lastSlash = normMatched.lastIndexOf("/");
          if (!meta.sourcePath && lastSlash > 0) {
            meta.sourcePath = normMatched.slice(0, lastSlash);
          }
          if (!meta.displayFilename) {
            meta.displayFilename = viewerEngine.extractDisplayFilename(normMatched);
          }
        }

        const next = viewerEngine.appendSingleImage({
          state: node._viewerState,
          rawPath: newImagePath,
          userLocked: !!node.properties?.userLocked,
          meta,
        });
        node._viewerState = {
          ...node._viewerState,
          images: next.images,
          compareImages: next.compareImages,
          currentIndex: next.currentIndex,
          hasUnseenNewFrame: next.hasUnseenNewFrame,
        };

        persistViewerPreferences();
        pushState();

        const activeUrl = next.images[next.currentIndex]?.url;
        if (activeUrl && !(meta.sizeBytes > 0)) {
          probeFileBytes(activeUrl).then((bytes) => {
            if (node._iseqViewerDisposed || typeof bytes !== "number" || bytes <= 0) return;
            const updated = viewerEngine.applyImageMeta({
              state: node._viewerState,
              index: next.currentIndex,
              meta: { sizeBytes: bytes },
            });
            if (updated.changed) {
              node._viewerState = { ...node._viewerState, images: updated.images };
              pushState();
            }
          });
        }
      }
    };

    const eventBus = getEventBus();
    if (eventBus?.addEventListener) {
      const onQueueStart = (e) => {
        if (node._iseqViewerDisposed || !shouldViewerReceiveQueueEvent(node, e?.detail || {})) return;
        probedUrls.clear();
        lastExecSignature = "";
        const detail = e?.detail || {};
        batchSequenceFiles = Array.isArray(detail.files) ? [...detail.files] : [];
        const cleared = viewerEngine.clearForNewBatch();
        const cmpList = detail.compareImages || detail.compare_images || null;
        node._viewerState = {
          ...cleared,
          compareImages: viewerEngine.syncCompareList({
            state: cleared,
            comparePaths: Array.isArray(cmpList) ? cmpList : [],
          }),
        };
        node.properties.userLocked = false;
        persistViewerPreferences();
        pushState();
      };

      const onQueueTick = (e) => {
        const detail = e?.detail || {};
        if (node._iseqViewerDisposed || !shouldViewerReceiveQueueEvent(node, detail)) return;
        if (Array.isArray(detail.files) && detail.files.length > 0) {
          batchSequenceFiles = [...detail.files];
        }
        const cmpList = detail.compareImages || detail.compare_images || null;
        if (Array.isArray(cmpList) && cmpList.length > 0) {
          node._viewerState = {
            ...node._viewerState,
            compareImages: viewerEngine.syncCompareList({
              state: node._viewerState,
              comparePaths: cmpList,
            }),
          };
          pushState();
        }
      };

      const onQueueEnd = (e) => {
        if (node._iseqViewerDisposed || !shouldViewerReceiveQueueEvent(node, e?.detail || {})) return;
        node._viewerState = {
          ...node._viewerState,
          isBatchRunning: false,
        };
        pushState();
      };

      const onGlobalExecuted = (e) => {
        if (node._iseqViewerDisposed || !node.graph) return;
        const detail = e?.detail || {};
        if (String(detail.node) !== String(node.id)) return;
        if (detail.output && typeof node._iseqApplyExecuted === "function") {
          node._iseqApplyExecuted(detail.output);
        }
      };

      eventBus.addEventListener("iseq:queue-start", onQueueStart);
      eventBus.addEventListener("iseq:queue-tick", onQueueTick);
      eventBus.addEventListener("iseq:queue-end", onQueueEnd);
      eventBus.addEventListener("executed", onGlobalExecuted);

      node._iseqViewerCleanup = () => {
        eventBus.removeEventListener("iseq:queue-start", onQueueStart);
        eventBus.removeEventListener("iseq:queue-tick", onQueueTick);
        eventBus.removeEventListener("iseq:queue-end", onQueueEnd);
        eventBus.removeEventListener("executed", onGlobalExecuted);
      };
    }

    pushState();
    return ret;
  };

  nodeType.prototype.onConfigure = function () {
    if (origOnConfigure) origOnConfigure.apply(this, arguments);
    if (this._iseqViewerDisposed) return;
    suppressNativeComfyPreview(this);
    this.properties = this.properties || {};
    const localSaved = viewerStateStore.readLocal(this.id);
    if (localSaved && typeof localSaved.splitRatio === "number" && Number.isFinite(localSaved.splitRatio)) {
      this.properties.splitRatio = Math.max(0, Math.min(1, localSaved.splitRatio));
    } else if (
      typeof this.properties.splitRatio !== "number" ||
      !Number.isFinite(this.properties.splitRatio)
    ) {
      this.properties.splitRatio = 0.5;
    }
    this.properties.compareMode = "off";
    if (this._viewerState) {
      this._viewerState.toggleShowCompareB = false;
    }
    if (typeof this.updateUI === "function" && this._viewerState) {
      this.updateUI({
        ...this._viewerState,
        userLocked: !!this.properties.userLocked,
        compareMode: this.properties.compareMode,
        splitRatio: this.properties.splitRatio,
      });
    }
  };

  nodeType.prototype.onConnectionsChange = function () {
    const ret = origOnConnectionsChange
      ? origOnConnectionsChange.apply(this, arguments)
      : undefined;
    if (this._iseqViewerDisposed) return ret;
    if (typeof this._pushView === "function") {
      this._pushView();
    } else if (typeof this.updateUI === "function" && this._viewerState) {
      this.updateUI({
        ...this._viewerState,
        userLocked: !!this.properties?.userLocked,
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
    if (typeof this._iseqApplyExecuted === "function") {
      this._iseqApplyExecuted(message);
    }
  };

  nodeType.prototype.onRemoved = function () {
    this._iseqViewerDisposed = true;
    if (typeof this._iseqViewerCleanup === "function") {
      this._iseqViewerCleanup();
      this._iseqViewerCleanup = null;
    }
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}

export const registerViewer = registerViewerLogic;