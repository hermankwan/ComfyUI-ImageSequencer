// web/js/nodes/loader_logic.js
// Engine and controller layer for ImageSeqLoader (pure file-list generator, per-node isolated state).

import * as coreApi from "../core/api.js";
import { setupLoaderUI } from "./loader_ui.js";

const UPLOAD_RETRY_DELAY_MS = 300;
const DEFAULT_UPLOAD_RETRIES = 5;
const INIT_SYNC_DELAY_MS = 100;
const LOCAL_SEQUENCE_PREFIX = "iseq_loader_sequences_v1:";

let loaderFallbackSeq = 0;

// ────────────────────────────────────────────────────────────────
// Pure Loader Engines (Sequence State, Path & File Entry Logic)
// ────────────────────────────────────────────────────────────────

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
      };
    }

    const norm = this.normalizePath(rawItem?.path || rawItem?.fullPath || "");
    const slashIdx = norm.lastIndexOf("/");
    const fallbackDir = slashIdx >= 0 ? norm.slice(0, slashIdx) : "";
    const fallbackName = slashIdx >= 0 ? norm.slice(slashIdx + 1) : norm;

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

  isTopLevelInSelectedFolder(entry) {
    const rel = String(entry?.relativePath || entry?.name || "")
      .replace(/\\/g, "/")
      .replace(/^\/+/, "");
    const parts = rel.split("/").filter(Boolean);
    return parts.length <= 2;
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

class LoaderStatusEngine {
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

const sequenceEngine = new LoaderSequenceEngine();
const loaderFileEngine = new LoaderFileEngine();
const loaderStatusEngine = new LoaderStatusEngine();

// ────────────────────────────────────────────────────────────────
// Transport & Persistence Helpers
// ────────────────────────────────────────────────────────────────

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
  if (nodeId != null && String(nodeId).trim() !== "") {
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

async function postLoaderSequence(payload) {
  const resp = await fetch("/iseq/loader_sequences", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

function getLoaderInstanceKey(node) {
  if (!node._iseqLoaderInstanceSeq) {
    loaderFallbackSeq += 1;
    node._iseqLoaderInstanceSeq = loaderFallbackSeq;
  }
  const nodePart =
    node && node.id != null && String(node.id).trim() !== ""
      ? String(node.id).trim()
      : `inst_${node._iseqLoaderInstanceSeq}`;
  return `loader:${nodePart}`;
}

function readLocalLoaderSequence(key) {
  if (typeof window === "undefined" || !window.localStorage || !key) return null;
  try {
    const raw = window.localStorage.getItem(`${LOCAL_SEQUENCE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (_) {
    return null;
  }
}

function writeLocalLoaderSequence(key, seq) {
  if (typeof window === "undefined" || !window.localStorage || !key) return;
  try {
    window.localStorage.setItem(`${LOCAL_SEQUENCE_PREFIX}${key}`, JSON.stringify(seq));
  } catch (_) {}
}

function removeLocalLoaderSequence(key) {
  if (typeof window === "undefined" || !window.localStorage || !key) return;
  try {
    window.localStorage.removeItem(`${LOCAL_SEQUENCE_PREFIX}${key}`);
  } catch (_) {}
}

function pickLatestSequence(...candidates) {
  let best = null;
  let bestTs = -1;
  for (const c of candidates) {
    if (!c || typeof c !== "object") continue;
    const ts = Number(c.updatedAt) || 0;
    if (ts >= bestTs) {
      bestTs = ts;
      best = c;
    }
  }
  return best;
}

function findWidget(node, name) {
  if (!node || !Array.isArray(node.widgets)) return null;
  return node.widgets.find((w) => w && w.name === name) || null;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ────────────────────────────────────────────────────────────────
// Node Controller
// ────────────────────────────────────────────────────────────────

export function registerLoaderLogic(nodeType) {
  if (!nodeType || !nodeType.prototype) return;
  if (!nodeType.prototype._iseqLoaderUiHooked) {
    nodeType.prototype._iseqLoaderUiHooked = true;
    setupLoaderUI(nodeType);
  }

  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnConfigure = nodeType.prototype.onConfigure;
  const origOnRemoved = nodeType.prototype.onRemoved;

  nodeType.prototype.onConfigure = function () {
    const ret = origOnConfigure ? origOnConfigure.apply(this, arguments) : undefined;
    if (typeof this._iseqRestoreLoaderSequence === "function") {
      this._iseqRestoreLoaderSequence({ syncAfter: true });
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
    node._iseqSourceType = initialSourceType;
    node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({
      sourceType: initialSourceType,
    });

    node.getSequenceSnapshot = function () {
      return node._sequenceSnapshot || sequenceEngine.buildSequenceSnapshot();
    };

    const pushStatus = (statusObj) => {
      if (node._iseqDisposed || !statusObj) return;
      if (typeof node.updateStatus === "function") {
        node.updateStatus(statusObj.text, statusObj.tone, statusObj.title || "");
      }
    };

    const setWidgetValueSilent = (widgetName, nextValue) => {
      const w = findWidget(node, widgetName);
      if (!w) return;
      w.value = nextValue;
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

      return {
        directory,
        includeSubfolders,
        fileTypes,
        sortOrder,
        sourceType,
        uploadedFiles,
        updatedAt: nowMs,
      };
    };

    const persistSequenceNow = () => {
      if (node._iseqDisposed || node._iseqApplyingSequence) return;
      const key = getLoaderInstanceKey(node);
      const seq = collectCurrentSequence(Date.now());
      node.properties.iseq_loader_sequence = seq;
      node.properties.iseq_uploaded_files = [...seq.uploadedFiles];
      writeLocalLoaderSequence(key, seq);
      postLoaderSequence({ action: "save", key, sequence: seq }).catch(() => {});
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
        node.properties.iseq_loader_sequence = {
          directory: typeof seq.directory === "string" ? seq.directory : "",
          includeSubfolders: Boolean(seq.includeSubfolders),
          fileTypes: typeof seq.fileTypes === "string" ? seq.fileTypes : "all",
          sortOrder: typeof seq.sortOrder === "string" ? seq.sortOrder : "natural",
          sourceType:
            typeof seq.sourceType === "string" && seq.sourceType
              ? seq.sourceType
              : Array.isArray(seq.uploadedFiles) && seq.uploadedFiles.length > 0
                ? "uploaded"
                : "local_path",
          uploadedFiles: Array.isArray(seq.uploadedFiles) ? [...seq.uploadedFiles] : [],
          updatedAt: Number(seq.updatedAt) || Date.now(),
        };
      } finally {
        node._iseqApplyingSequence = false;
      }
    };

    const setDirectoryWidgetValue = (nextDir, triggerCallback = true) => {
      if (node._iseqDisposed) return;
      const sourceW = findWidget(node, "directory");
      if (!sourceW) return;
      sourceW.value = nextDir;
      if (triggerCallback && typeof sourceW.callback === "function") {
        sourceW.callback(nextDir);
      }
      persistSequenceNow();
    };

    const syncDataAndUI = async (
      expectedMinCount = 0,
      retries = DEFAULT_UPLOAD_RETRIES,
      sourceType = null,
    ) => {
      if (node._iseqDisposed) return;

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
        node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({
          sourceType: activeSourceType,
        });
        pushStatus(loaderStatusEngine.emptyState());
        persistSequenceNow();
        return;
      }

      try {
        const res = await requestListImages({
          dir: rawDir,
          types: typeW?.value || "all",
          subdirs: subW ? !!subW.value : false,
          sort: sortW?.value || "natural",
        });

        if (node._iseqDisposed) return;

        if (!res) {
          pushStatus(loaderStatusEngine.loadErrorState("Empty response"));
          return;
        }

        const total =
          typeof res.total === "number" && Number.isFinite(res.total) ? res.total : 0;
        if (total === 0 && expectedMinCount > 0 && retries > 0) {
          await delay(UPLOAD_RETRY_DELAY_MS);
          return syncDataAndUI(expectedMinCount, retries - 1, activeSourceType);
        }

        if (res.ok === false) {
          pushStatus(loaderStatusEngine.loadErrorState(res.error || "Invalid directory"));
          return;
        }

        const resolvedDir = typeof res.dir === "string" && res.dir ? res.dir : rawDir;
        const rawEntries =
          Array.isArray(res.items) && res.items.length > 0
            ? res.items
            : Array.isArray(res.files)
              ? res.files
              : [];

        node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({
          dir: resolvedDir,
          total,
          rawItems: rawEntries,
          sourceType: activeSourceType,
        });

        persistSequenceNow();
        pushStatus(loaderStatusEngine.loadedState(resolvedDir, total));
      } catch (err) {
        pushStatus(loaderStatusEngine.loadErrorState(err?.message || "Error loading folder"));
      }
    };

    node._iseqRestoreLoaderSequence = async ({ syncAfter = true } = {}) => {
      if (node._iseqDisposed) return;
      const key = getLoaderInstanceKey(node);
      const propSeq = node.properties?.iseq_loader_sequence || null;
      const localSeq = readLocalLoaderSequence(key);

      let serverSeq = null;
      try {
        const resp = await postLoaderSequence({ action: "get", key });
        if (resp && resp.ok && resp.sequence && typeof resp.sequence === "object") {
          serverSeq = resp.sequence;
        }
      } catch (_) {}

      if (node._iseqDisposed) return;

      const chosen = pickLatestSequence(propSeq, localSeq, serverSeq);
      if (chosen) {
        applySequenceToNode(chosen);
        writeLocalLoaderSequence(key, node.properties.iseq_loader_sequence);
      }

      if (syncAfter) {
        await syncDataAndUI(0, 0);
      }
    };

    node.onBrowseServerClicked = async (customDir = null) => {
      if (node._iseqDisposed) return null;

      const sourceW = findWidget(node, "directory");
      const startDir =
        customDir != null
          ? String(customDir)
          : sourceW && sourceW.value != null
            ? String(sourceW.value).trim()
            : "";

      pushStatus(loaderStatusEngine.browsingState(startDir));

      try {
        const browseRes = await requestServerBrowse({ dir: startDir });
        if (node._iseqDisposed) return null;

        if (!browseRes || browseRes.ok === false) {
          pushStatus(loaderStatusEngine.loadErrorState(browseRes?.error || "Browse failed"));
          return browseRes || null;
        }

        if (typeof node.openServerBrowser === "function") {
          node.openServerBrowser(browseRes, async (pickedDir) => {
            if (!pickedDir || node._iseqDisposed) return;
            setDirectoryWidgetValue(pickedDir, false);
            await syncDataAndUI(0, 0, "server_browse");
          });
        } else if (typeof browseRes.dir === "string" && browseRes.dir) {
          setDirectoryWidgetValue(browseRes.dir, false);
          await syncDataAndUI(0, 0, "server_browse");
        }

        return browseRes;
      } catch (err) {
        pushStatus(
          loaderStatusEngine.loadErrorState(err?.message || "Server browse unavailable"),
        );
        return null;
      }
    };

    node.onAutoFolderPickClicked = async (preferredDir = null) => {
      if (node._iseqDisposed) return null;

      const sourceW = findWidget(node, "directory");
      const widgetDir = sourceW && sourceW.value != null ? String(sourceW.value).trim() : "";
      const currentDir = widgetDir || (preferredDir ? String(preferredDir).trim() : "");

      if (!sequenceEngine.isRemoteEnvironment()) {
        try {
          const picked = await requestNativeFolderPick(currentDir);
          if (node._iseqDisposed) return null;

          if (picked && picked.ok && typeof picked.path === "string" && picked.path) {
            if (typeof node.setBrowserDrawerActive === "function") {
              node.setBrowserDrawerActive(false);
            }
            setDirectoryWidgetValue(picked.path, false);
            await syncDataAndUI(0, 0, "local_path");
            return picked;
          }
          if (picked && picked.cancelled) {
            if (typeof node.setBrowserDrawerActive === "function") {
              node.setBrowserDrawerActive(false);
            }
            return picked;
          }
        } catch (_) {
          // Native picker unavailable -> fallback to server browse drawer
        }
      }

      if (typeof node.setBrowserDrawerActive === "function") {
        node.setBrowserDrawerActive(true);
      }
      return node.onBrowseServerClicked(currentDir);
    };

    const handleFileOrDropEntries = async (rawEntries, { isFolderSelection = false } = {}) => {
      if (node._iseqDisposed) return;

      if (typeof node.setBrowserDrawerActive === "function") {
        node.setBrowserDrawerActive(false);
      }

      const subW = findWidget(node, "include_subfolders");
      const allowSubfolders = subW ? Boolean(subW.value) : false;

      let normalized = loaderFileEngine.normalizeFileEntries(rawEntries);
      if (isFolderSelection && !allowSubfolders) {
        normalized = normalized.filter((entry) =>
          loaderFileEngine.isTopLevelInSelectedFolder(entry),
        );
      }

      const imageEntries = normalized.filter((entry) =>
        loaderFileEngine.isImageFile(entry.file),
      );

      if (imageEntries.length === 0) {
        pushStatus(
          loaderStatusEngine.loadErrorState("No image files found in selected folder"),
        );
        return;
      }

      pushStatus(loaderStatusEngine.uploadingState(imageEntries.length));

      try {
        const data = await requestUploadEntries(imageEntries, node.id);
        if (node._iseqDisposed) return;

        if (!data || data.ok === false) {
          pushStatus(loaderStatusEngine.uploadFailedState(data?.error || "Upload failed"));
          return;
        }

        const uploadedList = Array.isArray(data.files)
          ? data.files
          : Array.isArray(data.uploaded)
            ? data.uploaded
            : [];
        if (uploadedList.length > 0) {
          const existing = Array.isArray(node.properties.iseq_uploaded_files)
            ? node.properties.iseq_uploaded_files
            : [];
          node.properties.iseq_uploaded_files = Array.from(
            new Set([...existing, ...uploadedList]),
          );
        }

        let resolvedDir = typeof data.dir === "string" ? data.dir : "";
        if (uploadedList.length > 0 && resolvedDir && isFolderSelection && !allowSubfolders) {
          const firstRel = String(uploadedList[0]).replace(/\\/g, "/");
          const relParts = firstRel.split("/").filter(Boolean);
          // relParts format: ["iseq_uploads", "node_10", "Wallpaper", "img25.jpg"]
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
            total: typeof data.total === "number" ? data.total : data.items.length,
            rawItems: data.items,
            sourceType: "uploaded",
          });
          persistSequenceNow();
          pushStatus(
            loaderStatusEngine.loadedState(resolvedDir, node._sequenceSnapshot.total),
          );
        } else {
          await syncDataAndUI(imageEntries.length, DEFAULT_UPLOAD_RETRIES, "uploaded");
        }
      } catch (err) {
        pushStatus(loaderStatusEngine.networkErrorState(err?.message));
      }
    };

    node.onRescanClicked = () => {
      syncDataAndUI(0, 0);
    };

    // Only deletes files explicitly recorded as uploaded by this node instance.
    node.onClearClicked = async () => {
      if (node._iseqDisposed) return;

      if (typeof node.setBrowserDrawerActive === "function") {
        node.setBrowserDrawerActive(false);
      }

      const uploaded = Array.isArray(node.properties?.iseq_uploaded_files)
        ? [...node.properties.iseq_uploaded_files]
        : [];

      if (uploaded.length > 0) {
        try {
          await requestDeleteUploadedFiles(uploaded);
        } catch (err) {
          if (!node._iseqDisposed) {
            pushStatus(
              loaderStatusEngine.loadErrorState(
                err?.message || "Failed to clean uploaded files",
              ),
            );
          }
          return;
        }
      }

      if (node._iseqDisposed) return;

      node.properties.iseq_uploaded_files = [];
      node._iseqSourceType = "local_path";
      node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot();
      setDirectoryWidgetValue("", false);

      const key = getLoaderInstanceKey(node);
      delete node.properties.iseq_loader_sequence;
      removeLocalLoaderSequence(key);
      postLoaderSequence({ action: "clear", key }).catch(() => {});

      pushStatus(loaderStatusEngine.emptyState());
    };

    node.onFilesSelected = async (files, options = {}) => {
      await handleFileOrDropEntries(files, options);
    };

    node.onItemsDropped = async (items) => {
      const subW = findWidget(node, "include_subfolders");
      const allowSubfolders = subW ? Boolean(subW.value) : false;
      const droppedEntries = await loaderFileEngine.collectDroppedEntries(
        items,
        allowSubfolders,
      );
      await handleFileOrDropEntries(droppedEntries, { isFolderSelection: false });
    };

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
          if (node._iseqApplyingSequence) return;
          persistSequenceNow();
          syncDataAndUI(0, 0);
        };
      }
    }

    node._iseqLoaderInitTimer = setTimeout(() => {
      node._iseqRestoreLoaderSequence({ syncAfter: true });
    }, INIT_SYNC_DELAY_MS);

    return ret;
  };

  nodeType.prototype.onRemoved = function () {
    this._iseqDisposed = true;
    if (this._iseqLoaderInitTimer) {
      clearTimeout(this._iseqLoaderInitTimer);
      this._iseqLoaderInitTimer = null;
    }
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}

export const registerLoader = registerLoaderLogic;