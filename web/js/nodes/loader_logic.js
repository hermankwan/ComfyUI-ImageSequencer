// web/js/nodes/loader_logic.js
// Engine and controller layer for ImageSeqLoader.

import * as coreApi from "../core/api.js";
import { setupLoaderUI } from "./loader_ui.js";

const UPLOAD_RETRY_DELAY_MS = 250;
const DEFAULT_UPLOAD_RETRIES = 4;
const INIT_SYNC_DELAY_MS = 80;
const LOCAL_SEQUENCE_PREFIX = "iseq_loader_sequences_v1:";
const LOCAL_PENDING_CLEAR_PREFIX = "iseq_loader_pending_clear_v1:";

let loaderFallbackSeq = 0;

// --- Logic & Algorithm ---

export class LoaderSequenceEngine {
  normalizePath(rawPath) {
    return String(rawPath || "").trim().replace(/\\/g, "/");
  }

  normalizeItem(rawItem, index = 0, fallbackSourceType = "local_path") {
    if (typeof rawItem === "string") {
      const norm = this.normalizePath(rawItem);
      const slashIdx = norm.lastIndexOf("/");
      const dir = slashIdx >= 0 ? norm.slice(0, slashIdx) : "";
      const filename = slashIdx >= 0 ? norm.slice(slashIdx + 1) : norm;
      return {
        index,
        path: norm,
        source_dir: dir,
        filename,
        source_type: fallbackSourceType,
        size_bytes: null,
        width: null,
        height: null,
      };
    }

    const norm = this.normalizePath(rawItem?.path || rawItem?.fullPath || "");
    const slashIdx = norm.lastIndexOf("/");
    const fallbackDir = slashIdx >= 0 ? norm.slice(0, slashIdx) : "";
    const fallbackName = slashIdx >= 0 ? norm.slice(slashIdx + 1) : norm;

    const width =
      typeof rawItem?.width === "number" && rawItem.width > 0
        ? Math.floor(rawItem.width)
        : null;
    const height =
      typeof rawItem?.height === "number" && rawItem.height > 0
        ? Math.floor(rawItem.height)
        : null;

    return {
      index: typeof rawItem?.index === "number" ? rawItem.index : index,
      path: norm,
      source_dir: this.normalizePath(rawItem?.source_dir || fallbackDir),
      filename: rawItem?.filename || fallbackName,
      source_type: rawItem?.source_type || fallbackSourceType,
      size_bytes:
        typeof rawItem?.size_bytes === "number" && rawItem.size_bytes >= 0
          ? rawItem.size_bytes
          : null,
      width,
      height,
    };
  }

  buildSequenceSnapshot({ dir = "", total = 0, rawItems = [], sourceType = "local_path" } = {}) {
    const normDir = this.normalizePath(dir);
    const list = Array.isArray(rawItems) ? rawItems : [];
    const items = list
      .map((entry, idx) => this.normalizeItem(entry, idx, sourceType))
      .filter((item) => !!item.path);
    const safeTotal =
      typeof total === "number" && Number.isFinite(total) && total >= 0
        ? Math.floor(total)
        : items.length;

    return {
      directory: normDir,
      total: safeTotal,
      sourceType,
      items,
      files: items.map((it) => it.path),
    };
  }

  hasResolutionMismatch(items = [], explicitMismatch = null) {
    if (typeof explicitMismatch === "boolean") {
      return explicitMismatch;
    }
    const dims = new Set();
    for (const it of Array.isArray(items) ? items : []) {
      if (
        it &&
        typeof it.width === "number" &&
        it.width > 0 &&
        typeof it.height === "number" &&
        it.height > 0
      ) {
        dims.add(`${Math.floor(it.width)}x${Math.floor(it.height)}`);
      }
    }
    return dims.size > 1;
  }

  isRemoteEnvironment() {
    if (typeof window === "undefined" || !window.location) return false;
    const host = String(window.location.hostname || "").toLowerCase();
    return host !== "" && host !== "localhost" && host !== "127.0.0.1" && host !== "::1";
  }
}

export class LoaderFileEngine {
  isImageFile(file) {
    if (!file) return false;
    if (typeof file.type === "string" && file.type.startsWith("image/")) {
      return true;
    }
    const name = typeof file.name === "string" ? file.name.toLowerCase() : "";
    return /\.(png|jpe?g|webp|gif|bmp|tiff?|avif)$/i.test(name);
  }

  normalizeFileEntries(files) {
    if (!Array.isArray(files)) return [];
    const out = [];
    for (const entry of files) {
      if (!entry) continue;

      if (entry instanceof Blob) {
        const safeName = entry.name || "image.png";
        const relativePath =
          typeof entry.webkitRelativePath === "string" && entry.webkitRelativePath
            ? entry.webkitRelativePath.replace(/\\/g, "/")
            : safeName;
        const directPath =
          typeof entry.path === "string" && entry.path.trim()
            ? entry.path.trim().replace(/\\/g, "/")
            : "";
        out.push({
          file: entry,
          name: safeName,
          relativePath,
          directPath,
        });
        continue;
      }

      if (entry && entry.file instanceof Blob) {
        const safeName = entry.name || entry.file.name || "image.png";
        const relativePath =
          entry.relativePath ||
          (typeof entry.file.webkitRelativePath === "string" && entry.file.webkitRelativePath
            ? entry.file.webkitRelativePath.replace(/\\/g, "/")
            : safeName);
        const directPath =
          entry.directPath ||
          (typeof entry.file.path === "string" && entry.file.path.trim()
            ? entry.file.path.trim().replace(/\\/g, "/")
            : "");
        out.push({
          file: entry.file,
          name: safeName,
          relativePath,
          directPath,
        });
      }
    }
    return out;
  }

  async readEntryRecursively(entry, allowSubfolders = true, depth = 0) {
    if (!entry) return [];

    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => {
        entry.file(resolve, reject);
      }).catch(() => null);

      if (!this.isImageFile(file) || !(file instanceof Blob)) {
        return [];
      }

      const cleanRel =
        typeof entry.fullPath === "string" && entry.fullPath.startsWith("/")
          ? entry.fullPath.slice(1)
          : file.name || "image.png";

      return [
        {
          file,
          name: file.name || "image.png",
          relativePath: cleanRel,
          directPath: typeof file.path === "string" ? file.path : "",
        },
      ];
    }

    if (entry.isDirectory && typeof entry.createReader === "function") {
      if (!allowSubfolders && depth >= 1) {
        return [];
      }
      const dirReader = entry.createReader();
      const entries = await new Promise((resolve) => {
        dirReader.readEntries(resolve, () => resolve([]));
      });

      const collected = [];
      for (const subEntry of entries || []) {
        const childEntries = await this.readEntryRecursively(
          subEntry,
          allowSubfolders,
          depth + 1,
        );
        collected.push(...childEntries);
      }
      return collected;
    }

    return [];
  }

  async collectDroppedEntries(dataTransferItems, allowSubfolders = true) {
    if (!dataTransferItems) return [];
    const collected = [];
    const tasks = [];

    for (let i = 0; i < dataTransferItems.length; i += 1) {
      const item = dataTransferItems[i];
      const entry =
        item && typeof item.webkitGetAsEntry === "function"
          ? item.webkitGetAsEntry()
          : null;
      if (entry) {
        tasks.push(
          this.readEntryRecursively(entry, allowSubfolders, 0).then((found) => {
            collected.push(...found);
          }),
        );
      }
    }

    await Promise.all(tasks);
    return this.normalizeFileEntries(collected);
  }
}

export class LoaderStatusEngine {
  emptyState() {
    return { text: "No folder or files selected", tone: "muted", title: "" };
  }

  uploadingState(count) {
    const label = count === 1 ? "Uploading 1 image..." : `Uploading ${count} images...`;
    return { text: label, tone: "info", title: "" };
  }

  browsingState(dir) {
    return {
      text: "Browsing server folder...",
      tone: "info",
      title: dir || "ComfyUI/input",
    };
  }

  loadedState(dir, total) {
    const count = Number(total) || 0;
    const label = count === 1 ? "1 image loaded" : `${count} images loaded`;
    return { text: label, tone: "info", title: dir || "" };
  }

  loadErrorState(msg = "Error loading folder") {
    return { text: `⚠️ ${msg}`, tone: "error", title: msg };
  }

  uploadFailedState(msg = "Upload failed") {
    return { text: `⚠️ ${msg}`, tone: "error", title: msg };
  }

  networkErrorState(msg = "Upload endpoint unavailable or network error") {
    return { text: `⚠️ ${msg}`, tone: "error", title: msg };
  }
}

// --- Node Control ---

class LoaderStateStore {
  constructor(endpoint = "/iseq/loader_sequences") {
    this.endpoint = endpoint;
  }

  readLocal(storageKey) {
    if (typeof window === "undefined" || !window.localStorage || !storageKey) return null;
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  writeLocal(storageKey, val) {
    if (typeof window === "undefined" || !window.localStorage || !storageKey) return;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(val));
    } catch (_) {}
  }

  removeLocal(storageKey) {
    if (typeof window === "undefined" || !window.localStorage || !storageKey) return;
    try {
      window.localStorage.removeItem(storageKey);
    } catch (_) {}
  }

  async post(payload) {
    const resp = await fetch(this.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.json();
  }
}

const sequenceEngine = new LoaderSequenceEngine();
const loaderFileEngine = new LoaderFileEngine();
const loaderStatusEngine = new LoaderStatusEngine();
const loaderStateStore = new LoaderStateStore("/iseq/loader_sequences");

async function requestListImages(params) {
  if (typeof coreApi.listImages === "function") {
    return coreApi.listImages(params);
  }
  const qs = new URLSearchParams({
    dir: params?.dir || "",
    types: params?.types || "all",
    subdirs: params?.subdirs ? "1" : "0",
    sort: params?.sort || "natural",
  });
  const resp = await fetch(`/iseq/list?${qs.toString()}`);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

async function requestServerBrowse({ dir = "" } = {}) {
  if (typeof coreApi.browseDir === "function") {
    return coreApi.browseDir({ dir });
  }
  const qs = new URLSearchParams({ dir: dir || "" });
  const resp = await fetch(`/iseq/browse?${qs.toString()}`);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

async function requestNativeFolderPick(startDir = "") {
  if (typeof coreApi.pickNativeFolder === "function") {
    return coreApi.pickNativeFolder({ dir: startDir });
  }
  const resp = await fetch("/iseq/pick-folder", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dir: startDir || "" }),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

async function requestUploadEntries(entries, nodeId = "") {
  const validEntries = loaderFileEngine
    .normalizeFileEntries(entries)
    .filter((item) => loaderFileEngine.isImageFile(item.file));
  if (validEntries.length === 0) {
    return { ok: false, error: "No valid image files to upload" };
  }
  if (typeof coreApi.uploadFiles === "function") {
    return coreApi.uploadFiles(validEntries, nodeId);
  }
  const formData = new FormData();
  if (nodeId != null && String(nodeId).trim() !== "" && String(nodeId).trim() !== "-1") {
    formData.append("node_id", String(nodeId).trim());
  }
  for (const item of validEntries) {
    if (item && item.file instanceof Blob) {
      formData.append("file", item.file, item.relativePath || item.name || "image.png");
    }
  }
  const resp = await fetch("/iseq/upload", { method: "POST", body: formData });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

async function requestDeleteUploadedFiles(files) {
  const list = Array.isArray(files)
    ? files.filter((f) => typeof f === "string" && f.trim())
    : [];
  if (list.length === 0) return { ok: true, deleted: [] };
  if (typeof coreApi.deleteFiles === "function") {
    return coreApi.deleteFiles(list);
  }
  const resp = await fetch("/iseq/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ files: list }),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

function getLoaderInstanceKey(node) {
  if (!node._iseqLoaderInstanceSeq) {
    loaderFallbackSeq += 1;
    node._iseqLoaderInstanceSeq = loaderFallbackSeq;
  }
  const rawId = node && node.id != null ? String(node.id).trim() : "";
  const nodePart =
    rawId && rawId !== "-1" && !rawId.startsWith("-")
      ? rawId
      : `inst_${node._iseqLoaderInstanceSeq}`;
  return `loader:${nodePart}`;
}

function pickLatestSequence(...candidates) {
  let best = null;
  let bestTs = -1;
  for (const c of candidates) {
    if (!c || typeof c !== "object") continue;
    const ts = Number(c.updatedAt ?? c.markedAt) || 0;
    if (ts >= bestTs) {
      bestTs = ts;
      best = c;
    }
  }
  return best;
}

function getSnapshotEntryCount(seq) {
  if (!seq || typeof seq !== "object") return 0;
  const itemsLen = Array.isArray(seq.items) ? seq.items.length : 0;
  const filesLen = Array.isArray(seq.files) ? seq.files.length : 0;
  const uploadedLen = Array.isArray(seq.uploadedFiles) ? seq.uploadedFiles.length : 0;
  if (itemsLen > 0) return itemsLen;
  if (filesLen > 0) return filesLen;
  if (uploadedLen > 0) return uploadedLen;
  return typeof seq.total === "number" && seq.total > 0 ? Math.floor(seq.total) : 0;
}

function hasSequencePayload(seq) {
  if (!seq || typeof seq !== "object") return false;
  const hasDir = typeof seq.directory === "string" && seq.directory.trim() !== "";
  return hasDir || getSnapshotEntryCount(seq) > 0;
}

function findWidget(node, name) {
  if (!node || !Array.isArray(node.widgets)) return null;
  return node.widgets.find((w) => w && w.name === name) || null;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function registerLoaderLogic(nodeType) {
  if (!nodeType || !nodeType.prototype) return;
  if (!nodeType.prototype._iseqLoaderUiHooked) {
    nodeType.prototype._iseqLoaderUiHooked = true;
    setupLoaderUI(nodeType);
  }

  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnConfigure = nodeType.prototype.onConfigure;
  const origOnExecuted = nodeType.prototype.onExecuted;
  const origOnRemoved = nodeType.prototype.onRemoved;

  nodeType.prototype.onConfigure = function () {
    const ret = origOnConfigure ? origOnConfigure.apply(this, arguments) : undefined;
    if (this._iseqLoaderLogicInitialized && !this._iseqDisposed) {
      if (typeof this._iseqRestoreLoaderSequence === "function") {
        this._iseqRestoreLoaderSequence({ syncAfter: true });
      }
      if (typeof this._iseqSyncResolutionMismatchWarning === "function") {
        this._iseqSyncResolutionMismatchWarning();
      }
    }
    return ret;
  };

  nodeType.prototype.onExecuted = function (output) {
    const ret = origOnExecuted ? origOnExecuted.apply(this, arguments) : undefined;
    if (!this._iseqDisposed && output && Array.isArray(output.resolution_mismatch) && output.resolution_mismatch.length > 0) {
      this._iseqExplicitMismatch = Boolean(output.resolution_mismatch[0]);
      if (typeof this._iseqSyncResolutionMismatchWarning === "function") {
        this._iseqSyncResolutionMismatchWarning();
      }
    }
    return ret;
  };

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;

    if (node._iseqLoaderLogicInitialized) return ret;
    node._iseqLoaderLogicInitialized = true;

    node.properties = node.properties || {};
    if (!Array.isArray(node.properties.iseq_uploaded_files)) {
      node.properties.iseq_uploaded_files = [];
    }

    const initialSourceType =
      node.properties.iseq_uploaded_files.length > 0 ? "uploaded" : "local_path";

    node._iseqDisposed = false;
    node._iseqApplyingSequence = false;
    node._iseqOpSeq = 0;
    node._iseqSourceType = initialSourceType;
    node._iseqExplicitMismatch = null;
    node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({
      sourceType: initialSourceType,
    });

    const beginOp = () => {
      node._iseqOpSeq = (node._iseqOpSeq || 0) + 1;
      return node._iseqOpSeq;
    };

    const isStale = (opId) => node._iseqDisposed || opId !== node._iseqOpSeq;

    node.getSequenceSnapshot = function () {
      return node._sequenceSnapshot || sequenceEngine.buildSequenceSnapshot();
    };

    const pushStatus = (statusObj, opId = null) => {
      if (node._iseqDisposed || !statusObj) return;
      if (opId != null && isStale(opId)) return;
      if (typeof node.updateStatus === "function") {
        node.updateStatus(statusObj.text, statusObj.tone, statusObj.title || "");
      }
    };

    const syncResolutionMismatchWarning = () => {
      if (node._iseqDisposed || typeof node.setResolutionMismatchWarning !== "function") return;
      const outW = findWidget(node, "output_method");
      const method = String(outW?.value || "sequence").toLowerCase();
      const isImageMode = method === "image";

      const mismatch = sequenceEngine.hasResolutionMismatch(
        node._sequenceSnapshot?.items || [],
        node._iseqExplicitMismatch,
      );

      node.setResolutionMismatchWarning(isImageMode && mismatch);
    };

    node.setResolutionMismatch = function (mismatch) {
      node._iseqExplicitMismatch = typeof mismatch === "boolean" ? mismatch : null;
      syncResolutionMismatchWarning();
    };

    const setWidgetValueSilent = (widgetName, nextValue) => {
      const w = findWidget(node, widgetName);
      if (!w) return;
      w.value = nextValue;
    };

    const getPendingClearRecord = () => {
      const key = getLoaderInstanceKey(node);
      const propRec = node.properties?.iseq_pending_clear_sequence;
      const localRec = loaderStateStore.readLocal(`${LOCAL_PENDING_CLEAR_PREFIX}${key}`);
      const best = pickLatestSequence(
        propRec && propRec.markedForDelete ? { ...propRec, updatedAt: propRec.markedAt || 0 } : null,
        localRec && localRec.markedForDelete ? { ...localRec, updatedAt: localRec.markedAt || 0 } : null,
      );
      if (best && best.markedForDelete && hasSequencePayload(best.sequence)) {
        return best;
      }
      return null;
    };

    const syncReloadButtonState = () => {
      if (node._iseqDisposed || typeof node.setReloadAvailable !== "function") return;
      const pending = getPendingClearRecord();
      const seq = pending?.sequence;
      if (pending && pending.markedForDelete && hasSequencePayload(seq)) {
        const count = getSnapshotEntryCount(seq);
        const countPart = count > 0 ? ` (${count} images)` : "";
        const dirPart = seq.directory ? ` @ ${seq.directory}` : "";
        node.setReloadAvailable(true, `Reload previous sequence${countPart}${dirPart}`);
      } else {
        node.setReloadAvailable(false);
      }
    };

    const setPendingClearRecord = (record) => {
      const key = getLoaderInstanceKey(node);
      if (!record) {
        delete node.properties.iseq_pending_clear_sequence;
        loaderStateStore.removeLocal(`${LOCAL_PENDING_CLEAR_PREFIX}${key}`);
      } else {
        node.properties.iseq_pending_clear_sequence = record;
        loaderStateStore.writeLocal(`${LOCAL_PENDING_CLEAR_PREFIX}${key}`, record);
      }
      syncReloadButtonState();
    };

    const collectCurrentSequence = (nowMs = Date.now()) => {
      const dirW = findWidget(node, "directory");
      const subW = findWidget(node, "include_subfolders");
      const typeW = findWidget(node, "file_types");
      const sortW = findWidget(node, "sort_order");

      const directory =
        dirW && dirW.value != null
          ? String(dirW.value).trim()
          : String(node.properties?.iseq_loader_sequence?.directory || "");
      const includeSubfolders = subW
        ? Boolean(subW.value)
        : Boolean(node.properties?.iseq_loader_sequence?.includeSubfolders);
      const fileTypes =
        typeW && typeW.value != null
          ? String(typeW.value)
          : String(node.properties?.iseq_loader_sequence?.fileTypes || "all");
      const sortOrder =
        sortW && sortW.value != null
          ? String(sortW.value)
          : String(node.properties?.iseq_loader_sequence?.sortOrder || "natural");
      const uploadedFiles = Array.isArray(node.properties?.iseq_uploaded_files)
        ? [...node.properties.iseq_uploaded_files]
        : [];
      const sourceType =
        node._iseqSourceType ||
        node.properties?.iseq_loader_sequence?.sourceType ||
        (uploadedFiles.length > 0 ? "uploaded" : "local_path");
      const snap = node._sequenceSnapshot;

      const items = Array.isArray(snap?.items) ? [...snap.items] : [];
      const files = Array.isArray(snap?.files) ? [...snap.files] : [];
      const total =
        items.length > 0
          ? items.length
          : files.length > 0
            ? files.length
            : typeof snap?.total === "number" && snap.total >= 0
              ? Math.floor(snap.total)
              : uploadedFiles.length;

      return {
        directory,
        includeSubfolders,
        fileTypes,
        sortOrder,
        sourceType,
        uploadedFiles,
        total,
        items,
        files,
        updatedAt: nowMs,
      };
    };

    const persistSequenceNow = async (seqOverride = null, opId = null) => {
      if (node._iseqDisposed || node._iseqApplyingSequence) return;
      if (opId != null && isStale(opId)) return;
      const key = getLoaderInstanceKey(node);
      const seq = seqOverride || collectCurrentSequence(Date.now());
      node.properties.iseq_loader_sequence = seq;
      node.properties.iseq_uploaded_files = [...(seq.uploadedFiles || [])];
      loaderStateStore.writeLocal(`${LOCAL_SEQUENCE_PREFIX}${key}`, seq);
      try {
        await loaderStateStore.post({ action: "save", key, sequence: seq });
      } catch (_) {}
    };

    const applySequenceToNode = (seq) => {
      if (!seq || typeof seq !== "object") return;
      node._iseqApplyingSequence = true;
      try {
        if (typeof seq.directory === "string") {
          setWidgetValueSilent("directory", seq.directory);
        }
        if (typeof seq.includeSubfolders === "boolean") {
          setWidgetValueSilent("include_subfolders", seq.includeSubfolders);
        }
        if (typeof seq.fileTypes === "string" && seq.fileTypes) {
          setWidgetValueSilent("file_types", seq.fileTypes);
        }
        if (typeof seq.sortOrder === "string" && seq.sortOrder) {
          setWidgetValueSilent("sort_order", seq.sortOrder);
        }
        if (Array.isArray(seq.uploadedFiles)) {
          node.properties.iseq_uploaded_files = [...seq.uploadedFiles];
        }
        if (typeof seq.sourceType === "string" && seq.sourceType) {
          node._iseqSourceType = seq.sourceType;
        }

        const rawEntries =
          Array.isArray(seq.items) && seq.items.length > 0
            ? seq.items
            : Array.isArray(seq.files) && seq.files.length > 0
              ? seq.files
              : Array.isArray(seq.uploadedFiles)
                ? seq.uploadedFiles
                : [];
        const fallbackCount =
          typeof seq.total === "number" && seq.total >= 0
            ? Math.floor(seq.total)
            : rawEntries.length;

        const snap = sequenceEngine.buildSequenceSnapshot({
          dir: typeof seq.directory === "string" ? seq.directory : "",
          total: rawEntries.length > 0 ? rawEntries.length : fallbackCount,
          rawItems: rawEntries,
          sourceType:
            typeof seq.sourceType === "string" && seq.sourceType
              ? seq.sourceType
              : Array.isArray(seq.uploadedFiles) && seq.uploadedFiles.length > 0
                ? "uploaded"
                : "local_path",
        });

        node._sequenceSnapshot = snap;
        node._iseqExplicitMismatch =
          typeof seq.resolution_mismatch === "boolean" ? seq.resolution_mismatch : null;

        const normalizedSeq = {
          directory: snap.directory,
          includeSubfolders: Boolean(seq.includeSubfolders),
          fileTypes: typeof seq.fileTypes === "string" ? seq.fileTypes : "all",
          sortOrder: typeof seq.sortOrder === "string" ? seq.sortOrder : "natural",
          sourceType: snap.sourceType,
          uploadedFiles: Array.isArray(seq.uploadedFiles) ? [...seq.uploadedFiles] : [],
          total: snap.total,
          items: snap.items,
          files: snap.files,
          updatedAt: Number(seq.updatedAt) || Date.now(),
        };
        node.properties.iseq_loader_sequence = normalizedSeq;
        syncResolutionMismatchWarning();
      } finally {
        node._iseqApplyingSequence = false;
      }
    };

    const setDirectoryWidgetValue = (nextDir, triggerCallback = false) => {
      if (node._iseqDisposed) return;
      const sourceW = findWidget(node, "directory");
      if (!sourceW) return;
      sourceW.value = nextDir;
      if (triggerCallback && typeof sourceW.callback === "function") {
        sourceW.callback(nextDir);
      }
    };

    const syncDataAndUI = async (
      expectedMinCount = 0,
      retries = DEFAULT_UPLOAD_RETRIES,
      sourceType = null,
      fallbackSnapshot = null,
      opId = null,
    ) => {
      const activeOp = opId ?? node._iseqOpSeq;
      if (isStale(activeOp)) return;

      if (sourceType) {
        node._iseqSourceType = sourceType;
      }
      const activeSourceType = node._iseqSourceType || "local_path";

      const sourceW = findWidget(node, "directory");
      const subW = findWidget(node, "include_subfolders");
      const typeW = findWidget(node, "file_types");
      const sortW = findWidget(node, "sort_order");

      const rawDir = sourceW && sourceW.value != null ? String(sourceW.value).trim() : "";
      if (!rawDir) {
        if (fallbackSnapshot && getSnapshotEntryCount(fallbackSnapshot) > 0) {
          applySequenceToNode(fallbackSnapshot);
          await persistSequenceNow(null, activeOp);
          if (isStale(activeOp)) return;
          pushStatus(
            loaderStatusEngine.loadedState(
              node._sequenceSnapshot.directory,
              node._sequenceSnapshot.total,
            ),
            activeOp,
          );
          return;
        }
        node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({
          sourceType: activeSourceType,
        });
        node._iseqExplicitMismatch = null;
        syncResolutionMismatchWarning();
        await persistSequenceNow(null, activeOp);
        if (isStale(activeOp)) return;
        pushStatus(loaderStatusEngine.emptyState(), activeOp);
        return;
      }

      try {
        const res = await requestListImages({
          dir: rawDir,
          types: typeW?.value || "all",
          subdirs: subW ? !!subW.value : false,
          sort: sortW?.value || "natural",
        });

        if (isStale(activeOp)) return;

        if (!res) {
          if (fallbackSnapshot && getSnapshotEntryCount(fallbackSnapshot) > 0) {
            applySequenceToNode(fallbackSnapshot);
            await persistSequenceNow(null, activeOp);
            if (isStale(activeOp)) return;
            pushStatus(
              loaderStatusEngine.loadedState(
                node._sequenceSnapshot.directory,
                node._sequenceSnapshot.total,
              ),
              activeOp,
            );
            return;
          }
          pushStatus(loaderStatusEngine.loadErrorState("Empty response"), activeOp);
          return;
        }

        const total =
          typeof res.total === "number" && Number.isFinite(res.total) ? res.total : 0;
        if (total === 0 && expectedMinCount > 0 && retries > 0) {
          await delay(UPLOAD_RETRY_DELAY_MS);
          if (isStale(activeOp)) return;
          return syncDataAndUI(
            expectedMinCount,
            retries - 1,
            activeSourceType,
            fallbackSnapshot,
            activeOp,
          );
        }

        if (total === 0 && fallbackSnapshot && getSnapshotEntryCount(fallbackSnapshot) > 0) {
          applySequenceToNode(fallbackSnapshot);
          await persistSequenceNow(null, activeOp);
          if (isStale(activeOp)) return;
          pushStatus(
            loaderStatusEngine.loadedState(
              node._sequenceSnapshot.directory,
              node._sequenceSnapshot.total,
            ),
            activeOp,
          );
          return;
        }

        if (res.ok === false) {
          pushStatus(loaderStatusEngine.loadErrorState(res.error || "Invalid directory"), activeOp);
          return;
        }

        const resolvedDir = typeof res.dir === "string" && res.dir ? res.dir : rawDir;
        let rawEntries =
          Array.isArray(res.items) && res.items.length > 0
            ? res.items
            : Array.isArray(res.files)
              ? res.files
              : [];

        if (
          activeSourceType === "uploaded" &&
          Array.isArray(node.properties?.iseq_uploaded_files) &&
          node.properties.iseq_uploaded_files.length > 0
        ) {
          const allowedNames = new Set(
            node.properties.iseq_uploaded_files.map((rel) =>
              sequenceEngine.normalizePath(rel).split("/").pop()?.toLowerCase(),
            ),
          );
          const scoped = rawEntries.filter((ent) => {
            const p = typeof ent === "string" ? ent : ent?.path || ent?.filename || "";
            const base = sequenceEngine.normalizePath(p).split("/").pop()?.toLowerCase();
            return base && allowedNames.has(base);
          });
          if (scoped.length > 0) {
            rawEntries = scoped;
          }
        }

        node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({
          dir: resolvedDir,
          total: rawEntries.length,
          rawItems: rawEntries,
          sourceType: activeSourceType,
        });
        node._iseqExplicitMismatch =
          typeof res.resolution_mismatch === "boolean" ? res.resolution_mismatch : null;
        syncResolutionMismatchWarning();

        await persistSequenceNow(null, activeOp);
        if (isStale(activeOp)) return;
        pushStatus(loaderStatusEngine.loadedState(resolvedDir, node._sequenceSnapshot.total), activeOp);
      } catch (err) {
        if (isStale(activeOp)) return;
        if (fallbackSnapshot && getSnapshotEntryCount(fallbackSnapshot) > 0) {
          applySequenceToNode(fallbackSnapshot);
          await persistSequenceNow(null, activeOp);
          if (isStale(activeOp)) return;
          pushStatus(
            loaderStatusEngine.loadedState(
              node._sequenceSnapshot.directory,
              node._sequenceSnapshot.total,
            ),
            activeOp,
          );
          return;
        }
        pushStatus(loaderStatusEngine.loadErrorState(err?.message || "Error loading folder"), activeOp);
      }
    };

    node._iseqSyncResolutionMismatchWarning = syncResolutionMismatchWarning;

    node._iseqRestoreLoaderSequence = async ({ syncAfter = true } = {}) => {
      const opId = beginOp();
      if (isStale(opId)) return;

      const key = getLoaderInstanceKey(node);
      const propSeq = node.properties?.iseq_loader_sequence || null;
      const localSeq = loaderStateStore.readLocal(`${LOCAL_SEQUENCE_PREFIX}${key}`);

      let serverSeq = null;
      let serverPending = null;
      try {
        const resp = await loaderStateStore.post({ action: "get", key });
        if (isStale(opId)) return;
        if (resp && resp.ok) {
          if (resp.sequence && typeof resp.sequence === "object") {
            serverSeq = resp.sequence;
          }
          if (
            resp.pendingClear &&
            typeof resp.pendingClear === "object" &&
            resp.pendingClear.markedForDelete
          ) {
            serverPending = {
              ...resp.pendingClear,
              updatedAt: Number(resp.pendingClear.markedAt) || 0,
            };
          }
        }
      } catch (_) {}

      if (isStale(opId)) return;

      const chosen = pickLatestSequence(propSeq, localSeq, serverSeq);
      if (chosen && hasSequencePayload(chosen)) {
        applySequenceToNode(chosen);
        loaderStateStore.writeLocal(
          `${LOCAL_SEQUENCE_PREFIX}${key}`,
          node.properties.iseq_loader_sequence,
        );
      } else {
        node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({
          sourceType: "local_path",
        });
        node._iseqExplicitMismatch = null;
        syncResolutionMismatchWarning();
        pushStatus(loaderStatusEngine.emptyState(), opId);
      }

      const localPending = getPendingClearRecord();
      const chosenPending = pickLatestSequence(localPending, serverPending);
      if (
        chosenPending &&
        chosenPending.markedForDelete &&
        hasSequencePayload(chosenPending.sequence)
      ) {
        setPendingClearRecord(chosenPending);
      } else {
        syncReloadButtonState();
      }

      if (syncAfter && chosen && hasSequencePayload(chosen)) {
        await syncDataAndUI(0, 0, null, chosen, opId);
      }
      syncResolutionMismatchWarning();
    };

    node.onBrowseServerClicked = async (customDir = null) => {
      const opId = beginOp();
      if (isStale(opId)) return null;

      const sourceW = findWidget(node, "directory");
      const startDir =
        customDir != null
          ? String(customDir)
          : sourceW && sourceW.value != null
            ? String(sourceW.value).trim()
            : "";

      pushStatus(loaderStatusEngine.browsingState(startDir), opId);

      try {
        const browseRes = await requestServerBrowse({ dir: startDir });
        if (isStale(opId)) return null;

        if (!browseRes || browseRes.ok === false) {
          pushStatus(loaderStatusEngine.loadErrorState(browseRes?.error || "Browse failed"), opId);
          return browseRes || null;
        }

        if (typeof node.openServerBrowser === "function") {
          node.openServerBrowser(browseRes, async (pickedDir) => {
            const pickOp = beginOp();
            if (!pickedDir || isStale(pickOp)) return;
            node.properties.iseq_uploaded_files = [];
            setPendingClearRecord(null);
            setDirectoryWidgetValue(pickedDir, false);
            await syncDataAndUI(0, 0, "server_browse", null, pickOp);
          });
        } else if (typeof browseRes.dir === "string" && browseRes.dir) {
          node.properties.iseq_uploaded_files = [];
          setPendingClearRecord(null);
          setDirectoryWidgetValue(browseRes.dir, false);
          await syncDataAndUI(0, 0, "server_browse", null, opId);
        }

        return browseRes;
      } catch (err) {
        pushStatus(
          loaderStatusEngine.loadErrorState(err?.message || "Server browse unavailable"),
          opId,
        );
        return null;
      }
    };

    node.onAutoFolderPickClicked = async (preferredDir = null) => {
      const opId = beginOp();
      if (isStale(opId)) return null;

      const sourceW = findWidget(node, "directory");
      const widgetDir = sourceW && sourceW.value != null ? String(sourceW.value).trim() : "";
      const currentDir = widgetDir || (preferredDir ? String(preferredDir).trim() : "");

      if (!sequenceEngine.isRemoteEnvironment()) {
        try {
          const picked = await requestNativeFolderPick(currentDir);
          if (isStale(opId)) return null;

          if (picked && picked.ok && typeof picked.path === "string" && picked.path) {
            if (typeof node.setBrowserDrawerActive === "function") {
              node.setBrowserDrawerActive(false);
            }
            node.properties.iseq_uploaded_files = [];
            setPendingClearRecord(null);
            setDirectoryWidgetValue(picked.path, false);
            await syncDataAndUI(0, 0, "local_path", null, opId);
            return picked;
          }
          if (picked && picked.cancelled) {
            if (typeof node.setBrowserDrawerActive === "function") {
              node.setBrowserDrawerActive(false);
            }
            return picked;
          }
        } catch (_) {}
      }

      if (typeof node.setBrowserDrawerActive === "function") {
        node.setBrowserDrawerActive(true);
      }
      return node.onBrowseServerClicked(currentDir);
    };

    const handleFileOrDropEntries = async (rawEntries, { isFolderSelection = false } = {}) => {
      const opId = beginOp();
      if (isStale(opId)) return;

      if (typeof node.setBrowserDrawerActive === "function") {
        node.setBrowserDrawerActive(false);
      }

      const subW = findWidget(node, "include_subfolders");
      const allowSubfolders = subW ? Boolean(subW.value) : false;

      const normalized = loaderFileEngine.normalizeFileEntries(rawEntries);
      const imageEntries = normalized.filter((entry) =>
        loaderFileEngine.isImageFile(entry.file),
      );

      if (imageEntries.length === 0) {
        pushStatus(
          loaderStatusEngine.loadErrorState("No image files found in selected folder"),
          opId,
        );
        return;
      }

      pushStatus(loaderStatusEngine.uploadingState(imageEntries.length), opId);

      try {
        const prevUploaded = Array.isArray(node.properties?.iseq_uploaded_files)
          ? [...node.properties.iseq_uploaded_files]
          : [];
        if (prevUploaded.length > 0) {
          await requestDeleteUploadedFiles(prevUploaded).catch(() => {});
          if (isStale(opId)) return;
        }

        const data = await requestUploadEntries(imageEntries, node.id);
        if (isStale(opId)) return;

        if (!data || data.ok === false) {
          pushStatus(loaderStatusEngine.uploadFailedState(data?.error || "Upload failed"), opId);
          return;
        }

        const uploadedList = Array.isArray(data.files)
          ? data.files
          : Array.isArray(data.uploaded)
            ? data.uploaded
            : [];
        const uniqueUploaded = Array.from(new Set(uploadedList));
        node.properties.iseq_uploaded_files = uniqueUploaded;
        setPendingClearRecord(null);
        node._iseqSourceType = "uploaded";

        let resolvedDir = typeof data.dir === "string" ? data.dir : "";
        if (uniqueUploaded.length > 0 && resolvedDir && isFolderSelection && !allowSubfolders) {
          const firstRel = String(uniqueUploaded[0]).replace(/\\/g, "/");
          const relParts = firstRel.split("/").filter(Boolean);
          if (relParts.length >= 4) {
            const subFolderRel = relParts.slice(2, -1).join("/");
            const baseClean = resolvedDir.replace(/\/+$/, "");
            resolvedDir = `${baseClean}/${subFolderRel}`;
          }
        }
        if (resolvedDir) {
          setDirectoryWidgetValue(resolvedDir, false);
        }

        if (Array.isArray(data.items) && data.items.length > 0) {
          node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({
            dir: resolvedDir,
            total: data.items.length,
            rawItems: data.items,
            sourceType: "uploaded",
          });
          node._iseqExplicitMismatch =
            typeof data.resolution_mismatch === "boolean"
              ? data.resolution_mismatch
              : null;
          syncResolutionMismatchWarning();
          const nextSeq = collectCurrentSequence(Date.now());
          await persistSequenceNow(nextSeq, opId);
          if (isStale(opId)) return;
          pushStatus(
            loaderStatusEngine.loadedState(resolvedDir, node._sequenceSnapshot.total),
            opId,
          );
        } else if (uniqueUploaded.length > 0) {
          const baseClean = (resolvedDir || "").replace(/\/+$/, "");
          const batchItems = uniqueUploaded.map((relPath, idx) => {
            const normRel = sequenceEngine.normalizePath(relPath);
            const filename = normRel.split("/").pop() || normRel;
            const fullPath = baseClean ? `${baseClean}/${filename}` : normRel;
            return {
              index: idx,
              path: fullPath,
              source_dir: baseClean,
              filename,
              source_type: "uploaded",
            };
          });
          node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({
            dir: resolvedDir,
            total: batchItems.length,
            rawItems: batchItems,
            sourceType: "uploaded",
          });
          node._iseqExplicitMismatch = null;
          syncResolutionMismatchWarning();
          const nextSeq = collectCurrentSequence(Date.now());
          await persistSequenceNow(nextSeq, opId);
          if (isStale(opId)) return;
          pushStatus(
            loaderStatusEngine.loadedState(resolvedDir, node._sequenceSnapshot.total),
            opId,
          );
        } else {
          await syncDataAndUI(imageEntries.length, DEFAULT_UPLOAD_RETRIES, "uploaded", null, opId);
        }
      } catch (err) {
        if (isStale(opId)) return;
        pushStatus(loaderStatusEngine.networkErrorState(err?.message), opId);
      }
    };

    node.onRescanClicked = () => {
      if (node._iseqDisposed) return;
      const opId = beginOp();
      syncDataAndUI(0, 0, null, null, opId);
    };

    node.onClearClicked = async () => {
      const opId = beginOp();
      if (isStale(opId)) return;

      if (typeof node.setBrowserDrawerActive === "function") {
        node.setBrowserDrawerActive(false);
      }

      const currentSeq = collectCurrentSequence(Date.now());
      const hasPayload = hasSequencePayload(currentSeq);
      const prevMarked = getPendingClearRecord();

      if (prevMarked && prevMarked.markedForDelete && prevMarked.sequence) {
        const currentSet = new Set(
          (currentSeq.uploadedFiles || []).map((f) => String(f).replace(/\\/g, "/")),
        );
        const oldUploaded = Array.isArray(prevMarked.sequence.uploadedFiles)
          ? prevMarked.sequence.uploadedFiles.filter(
              (f) =>
                typeof f === "string" &&
                f.trim() &&
                !currentSet.has(f.trim().replace(/\\/g, "/")),
            )
          : [];
        if (oldUploaded.length > 0) {
          try {
            await requestDeleteUploadedFiles(oldUploaded);
          } catch (err) {
            if (!isStale(opId)) {
              pushStatus(
                loaderStatusEngine.loadErrorState(
                  err?.message || "Failed to clean previous marked files",
                ),
                opId,
              );
            }
            return;
          }
        }
      }

      if (isStale(opId)) return;

      if (hasPayload) {
        setPendingClearRecord({
          markedForDelete: true,
          markedAt: Date.now(),
          sequence: currentSeq,
        });
      } else {
        setPendingClearRecord(null);
      }

      node._iseqApplyingSequence = true;
      try {
        node.properties.iseq_uploaded_files = [];
        node._iseqSourceType = "local_path";
        node._iseqExplicitMismatch = null;
        node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({
          sourceType: "local_path",
        });
        setDirectoryWidgetValue("", false);
        delete node.properties.iseq_loader_sequence;
        syncResolutionMismatchWarning();
      } finally {
        node._iseqApplyingSequence = false;
      }

      const key = getLoaderInstanceKey(node);
      loaderStateStore.removeLocal(`${LOCAL_SEQUENCE_PREFIX}${key}`);
      try {
        await loaderStateStore.post({
          action: "clear",
          key,
          pendingSequence: hasPayload ? currentSeq : null,
        });
      } catch (_) {}

      if (isStale(opId)) return;
      pushStatus(loaderStatusEngine.emptyState(), opId);
    };

    node.onReloadSequenceClicked = async () => {
      const opId = beginOp();
      if (isStale(opId)) return;

      const pending = getPendingClearRecord();
      if (!pending || !pending.markedForDelete || !hasSequencePayload(pending.sequence)) {
        syncReloadButtonState();
        return;
      }

      const restoredSeq = {
        ...pending.sequence,
        updatedAt: Date.now(),
      };

      setPendingClearRecord(null);
      applySequenceToNode(restoredSeq);
      await persistSequenceNow(restoredSeq, opId);
      if (isStale(opId)) return;

      const key = getLoaderInstanceKey(node);
      loaderStateStore.post({ action: "consume_pending", key }).catch(() => {});

      await syncDataAndUI(0, 0, restoredSeq.sourceType || null, restoredSeq, opId);
    };

    node.onFilesSelected = async (files, options = {}) => {
      if (node._iseqDisposed) return;
      await handleFileOrDropEntries(files, options);
    };

    node.onItemsDropped = async (items) => {
      if (node._iseqDisposed) return;
      const subW = findWidget(node, "include_subfolders");
      const allowSubfolders = subW ? Boolean(subW.value) : false;
      const droppedEntries = await loaderFileEngine.collectDroppedEntries(
        items,
        allowSubfolders,
      );
      if (node._iseqDisposed) return;
      await handleFileOrDropEntries(droppedEntries, { isFolderSelection: false });
    };

    const outMethodW = findWidget(node, "output_method");
    if (outMethodW) {
      const origOutCb = outMethodW.callback;
      outMethodW.callback = function () {
        if (origOutCb) origOutCb.apply(this, arguments);
        if (!node._iseqDisposed) {
          syncResolutionMismatchWarning();
        }
      };
    }

    for (const widgetName of [
      "directory",
      "include_subfolders",
      "file_types",
      "sort_order",
    ]) {
      const widget = findWidget(node, widgetName);
      if (widget) {
        const origCallback = widget.callback;
        widget.callback = function () {
          if (origCallback) origCallback.apply(this, arguments);
          if (node._iseqDisposed || node._iseqApplyingSequence) return;
          const opId = beginOp();
          if (widgetName === "directory") {
            node.properties.iseq_uploaded_files = [];
            node._iseqSourceType = "local_path";
            setPendingClearRecord(null);
          }
          persistSequenceNow(null, opId).then(() => {
            if (!isStale(opId)) {
              syncDataAndUI(0, 0, null, null, opId);
            }
          });
        };
      }
    }

    syncResolutionMismatchWarning();
    node._iseqLoaderInitTimer = setTimeout(() => {
      node._iseqLoaderInitTimer = null;
      if (!node._iseqDisposed) {
        node._iseqRestoreLoaderSequence({ syncAfter: true });
      }
    }, INIT_SYNC_DELAY_MS);

    return ret;
  };

  nodeType.prototype.onRemoved = function () {
    this._iseqDisposed = true;
    this._iseqOpSeq = (this._iseqOpSeq || 0) + 1;
    if (this._iseqLoaderInitTimer) {
      clearTimeout(this._iseqLoaderInitTimer);
      this._iseqLoaderInitTimer = null;
    }
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}

export const registerLoader = registerLoaderLogic;