// © 2027 Herman Kwan | Released under the MIT License
// web/js/nodes/loader_logic.js
// Engine and controller layer for ImageSeqLoader: sequence state and member snapshot sync.
// @layer engine+controller
// @version v1.1.3.20261231.1 | @date 2026-12-31 | Clear residual widget hover text; every widget carries its own tooltip

import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";
import * as coreApi from "../core/api.js";
import {
  HUB_EVENTS,
  HUB_RESTORE_MODES,
  HUB_SECTIONS,
  buildNodeStateKey,
  clearLoaderUploadScopeEndpoint,
  clearSnapshotSectionState,
  dispatchHubEvent,
  ensureDestructiveIdentitySettled,
  validateDestructiveGate,
  findActiveQueuerNode,
  unwrapEnvelope,
  getWorkflowRestoreMode,
  loadCheckpointSnapshot,
  notifyUploadCleanupFailure,
  attachMemberParamWatchers,
  cancelPendingMemberParamWrites,
  readSnapshotSectionState,
  syncMemberParams,
  reconcileGraphIdentity,
  resolveWorkflowIdentity,
  scheduleGraphIdentityReconcile,
  writeSnapshotSectionState,
} from "../core/hub.js";
import { readNodeUid, readWorkflowUid } from "../core/identity.js";
import {
  migrateLegacyInterface,
  migrateLoaderWidgetValues,
} from "../core/interface_migration.js";
import { LOADER_DROPZONE_EMPTY_TEXT } from "../core/dombox.js";
import {
  CHECKPOINT_SEQUENCE_NOT_FOUND,
  canonicalUploadedPath,
  checkpointLoaderEntry,
  checkpointLoaderNeedsManifestRestore,
  directoryInUploadScope,
  gradedMatch,
  loaderSectionToSequence,
  normalizeLoaderSection,
  parseUploadScope,
  pendingPromptFromSection,
  planCheckpointLoaderRestore,
  planPromptClear,
  planPromptReload,
  planLoaderClearUploadCleanup,
  planUnreferencedUploadCleanup,
  promptSourceLabelFor,
  sourceLabelFor,
  uploadCleanupFailureDetail,
} from "../core/snapshot.js";
import {
  canConnectLoaderOutput,
  computeMembers,
  connectedLoaderSlot,
  isMemberNode,
  loaderOutputDisabledState,
  selectLoaderSlotRow,
  memberTargetUids,
  nodeById,
} from "../core/membership.js";
import { promptFollowFrame } from "./prompt_editor_ui.js";
import { decideNativePickError, decideNativePickOutcome } from "./loader_pick.js";
import {
  captureLegacyLoaderProperties,
  sequenceUsesLegacyUpload,
} from "../core/legacy.js";
import { LOADER_TOOLTIPS, setupLoaderUI } from "./loader_ui.js";

const UPLOAD_RETRY_DELAY_MS = 250;
const DEFAULT_UPLOAD_RETRIES = 4;
const INIT_SYNC_DELAY_MS = 120;
const LOCAL_CACHE_PREFIX = "iseq_loader_cache_v3:";
const COMPACT_CACHE_THRESHOLD = 100;
const DIMENSION_PROBE_BATCH_SIZE = 24;
const RESOLUTION_MISMATCH_TEXT =
  "Resolution mismatch detected. Use SEQUENCE instead or resize before loading.";
const NO_IMAGES_IN_FOLDER_TEXT = "No images found in selected folder.";
const subfolderImagesText = (count) =>
  `No images in the folder root. ${count} image(s) found in subfolders.`;

function sequenceEnginePathOf(entry) {
  if (typeof entry === "string") return entry;
  return entry?.path || entry?.fullPath || entry?.relativePath || entry?.filename || "";
}

// --- Sequence & Path Engine ---

export class LoaderSequenceEngine {
  normalizePath(rawPath) {
    let s = String(rawPath || "").trim();
    if (
      (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
      (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
    ) {
      s = s.slice(1, -1).trim();
    }
    if (typeof s.normalize === "function") {
      s = s.normalize("NFC");
    }
    return s.replace(/\\/g, "/");
  }

  getEntryPath(entry) {
    if (!entry) return "";
    const raw =
      typeof entry === "string"
        ? entry
        : entry.path || entry.fullPath || entry.relativePath || entry.filename || entry.name || "";
    return this.normalizePath(raw);
  }

  isLocalFilesystemPath(rawPath) {
    const norm = this.normalizePath(rawPath);
    return Boolean(norm) && (norm.startsWith("/") || /^[A-Za-z]:\//.test(norm));
  }

  normalizeItem(rawItem, index = 0, fallbackSourceType = "local_path") {
    const norm = this.normalizePath(
      typeof rawItem === "string" ? rawItem : rawItem?.path || rawItem?.fullPath || "",
    );
    const slashIdx = norm.lastIndexOf("/");
    const fallbackDir = slashIdx >= 0 ? norm.slice(0, slashIdx) : "";
    const fallbackName = slashIdx >= 0 ? norm.slice(slashIdx + 1) : norm;

    if (typeof rawItem === "string") {
      return {
        index,
        path: norm,
        source_dir: fallbackDir,
        filename: fallbackName,
        source_type: fallbackSourceType,
        size_bytes: null,
        width: null,
        height: null,
      };
    }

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
      width: typeof rawItem?.width === "number" && rawItem.width > 0 ? Math.floor(rawItem.width) : null,
      height:
        typeof rawItem?.height === "number" && rawItem.height > 0 ? Math.floor(rawItem.height) : null,
    };
  }

  buildSequenceSignature(entries = []) {
    if (!Array.isArray(entries) || entries.length === 0) return "";
    return entries.map((entry) => this.getEntryPath(entry)).filter(Boolean).join("|");
  }

  buildSequenceSnapshot({ dir = "", total = 0, rawItems = [], sourceType = "local_path", sourceLabel = undefined } = {}) {
    const normDir = this.normalizePath(dir);
    const items = (Array.isArray(rawItems) ? rawItems : [])
      .map((entry, idx) => this.normalizeItem(entry, idx, sourceType))
      .filter((item) => Boolean(item.path));
    const files = items.map((it) => it.path);
    const safeTotal =
      typeof total === "number" && Number.isFinite(total) && total >= 0
        ? Math.floor(total)
        : items.length;

    return {
      directory: normDir,
      total: safeTotal,
      sourceType,
      ...(sourceLabel !== undefined ? { source_label: sourceLabel, sourceLabel } : {}),
      items,
      files,
      sequenceSignature: this.buildSequenceSignature(files),
    };
  }

  extractSelectedRootFolderName(imageEntries = [], uploadedPaths = []) {
    for (const entry of Array.isArray(imageEntries) ? imageEntries : []) {
      const parts = this.normalizePath(entry?.relativePath || "").split("/").filter(Boolean);
      if (parts.length >= 2) return parts[0];
    }
    for (const relPath of Array.isArray(uploadedPaths) ? uploadedPaths : []) {
      const parts = this.normalizePath(relPath).split("/").filter(Boolean);
      // The iseq scope segment anchors absolute and relative forms alike;
      // a drive letter or filesystem root is never a source folder name.
      const scope = parseUploadScope(relPath);
      // Scoped paths never fall through: folder-less scope means no folder,
      // and the leading "iseq" segment is storage, not a source name.
      if (scope) return scope.sourceFolder || "";
      if (parts[0] === "iseq" && /^n\d+$/.test(parts[1] || "") && parts.length >= 4 && parts[2] !== "upload") {
        return parts[2];
      }
      if (this.isLocalFilesystemPath(relPath)) continue;
      if (parts.length >= 2 && !/^[A-Za-z]:$/.test(parts[0])) return parts[0];
    }
    return "";
  }

  resolveUploadedRootDirectory(rawDir = "", imageEntries = [], uploadedPaths = [], isFolderSelection = false) {
    const cleanDir = this.normalizePath(rawDir).replace(/\/+$/, "");
    if (!isFolderSelection) return cleanDir;

    const rootFolderName = this.extractSelectedRootFolderName(imageEntries, uploadedPaths);
    if (!rootFolderName) return cleanDir;
    if (!cleanDir) return rootFolderName;

    const baseName = cleanDir.split("/").filter(Boolean).pop() || "";
    return baseName.toLowerCase() === rootFolderName.toLowerCase()
      ? cleanDir
      : `${cleanDir}/${rootFolderName}`;
  }

  attachRootFolderToItem(item, rootFolderName = "", baseDir = "") {
    if (!rootFolderName) return item;
    const normItem = this.normalizeItem(item);
    const cleanBase = this.normalizePath(baseDir).replace(/\/+$/, "");
    // A scoped-upload rescan already sits inside the source folder; prefixing
    // again would invent ThemeC/ThemeC/... paths that do not exist.
    const baseTail = cleanBase.split("/").filter(Boolean).pop() || "";
    if (baseTail.toLowerCase() === rootFolderName.toLowerCase()) return normItem;
    const relPath =
      cleanBase && normItem.path.startsWith(`${cleanBase}/`)
        ? normItem.path.slice(cleanBase.length + 1)
        : normItem.path;
    const parts = relPath.split("/").filter(Boolean);

    if (parts.some((seg) => seg.toLowerCase() === rootFolderName.toLowerCase())) {
      return normItem;
    }

    const prefixedRel = parts.length > 0 ? `${rootFolderName}/${parts.join("/")}` : normItem.filename;
    const fullPath = cleanBase ? `${cleanBase}/${prefixedRel}` : prefixedRel;
    const slashIdx = fullPath.lastIndexOf("/");
    return {
      ...normItem,
      path: fullPath,
      source_dir: slashIdx >= 0 ? fullPath.slice(0, slashIdx) : cleanBase,
    };
  }

  isDirectChildUnderRoot(pathStr = "", rootFolderName = "", directory = "") {
    const path = this.normalizePath(pathStr);
    const parts = path.split("/").filter(Boolean);
    if (parts.length === 0) return false;
    // A known directory decides directness by the relative remainder alone.
    const dir = this.normalizePath(directory).replace(/\/+$/, "");
    if (dir && path.toLowerCase().startsWith(`${dir.toLowerCase()}/`)) {
      return !path.slice(dir.length + 1).includes("/");
    }
    // Scoped uploads are exact: source folder plus one file segment.
    const scopeIdx = parts.indexOf("iseq");
    if (scopeIdx >= 0 && parts.length - scopeIdx >= 4) {
      // Direct scope file (4) or source-folder file (5).
      return parts.length - scopeIdx <= 5;
    }
    if (parts[0] === "iseq" && /^n\d+$/.test(parts[1] || "") && parts.length >= 4) {
      return parts.length === 4;
    }
    if (rootFolderName) {
      const lowerRoot = String(rootFolderName).toLowerCase();
      const idx = parts.map((part) => part.toLowerCase()).lastIndexOf(lowerRoot);
      if (idx >= 0) return parts.length - idx === 2;
    }
    if (this.isLocalFilesystemPath(path)) return false;
    return parts.length <= 2;
  }

  // Uploaded paths are stored input-relative, never as absolute filesystem paths.
  canonicalUploadedFiles(files = [], directory = "") {
    return (Array.isArray(files) ? files : [])
      .map((file) => canonicalUploadedPath(sequenceEnginePathOf(file), directory))
      .filter(Boolean);
  }

  filterEntriesBySubfolderRule(entries = [], includeSubfolders = true, isFolderSelection = false) {
    const list = Array.isArray(entries) ? entries : [];
    if (includeSubfolders || !isFolderSelection) return list;
    return list.filter((entry) => {
      const rel = this.normalizePath(entry?.relativePath || "");
      return !rel || rel.split("/").filter(Boolean).length <= 2;
    });
  }

  filterUploadedPathsBySubfolderRule(
    uploadedPaths = [],
    includeSubfolders = true,
    isFolderSelection = false,
    rootFolderName = "",
  ) {
    const list = Array.isArray(uploadedPaths) ? uploadedPaths : [];
    if (includeSubfolders || !isFolderSelection) return list;
    return list.filter((relPath) => this.isDirectChildUnderRoot(relPath, rootFolderName));
  }

  // Graded matching is shared with the Queuer; signatures use different formats per layer.
  isSequenceMatched(candidateSeq, expectedMeta = {}) {
    if (!candidateSeq || typeof candidateSeq !== "object") return false;
    return gradedMatch(expectedMeta || {}, candidateSeq).ok;
  }

  hasResolutionMismatch(items = [], explicitMismatch = null) {
    if (typeof explicitMismatch === "boolean") return explicitMismatch;
    const dims = new Set();
    for (const it of Array.isArray(items) ? items : []) {
      if (it?.width > 0 && it?.height > 0) {
        dims.add(`${Math.floor(it.width)}x${Math.floor(it.height)}`);
        if (dims.size > 1) return true;
      }
    }
    return false;
  }

  detectOutputMethodMismatch(outputMethod = "sequence", connectedOutputs = {}) {
    const mode = String(outputMethod || "sequence").toLowerCase();
    if (mode === "image" && connectedOutputs?.sequence) {
      return "output_method is set to image, but SEQUENCE is connected. Set to sequence or connect IMAGE instead.";
    }
    if (mode !== "image" && connectedOutputs?.image) {
      return "output_method is set to sequence, but IMAGE is connected. Set to image or connect SEQUENCE instead.";
    }
    return "";
  }

  isRemoteEnvironment() {
    if (typeof window === "undefined" || !window.location) return false;
    const host = String(window.location.hostname || "").toLowerCase();
    return host !== "" && host !== "localhost" && host !== "127.0.0.1" && host !== "::1";
  }

  resolveCommonParentDir(paths = []) {
    const dirs = (Array.isArray(paths) ? paths : [])
      .map((p) => this.normalizePath(p))
      .filter((p) => p.includes("/"))
      .map((p) => {
        const idx = p.lastIndexOf("/");
        return idx > 0 ? p.slice(0, idx) : idx === 0 ? "/" : "";
      })
      .filter(Boolean);
    if (dirs.length === 0) return "";

    const splitDirs = dirs.map((d) => d.split("/"));
    const first = splitDirs[0];
    let commonLen = first.length;
    for (let i = 1; i < splitDirs.length; i += 1) {
      const curr = splitDirs[i];
      commonLen = Math.min(commonLen, curr.length);
      for (let j = 0; j < commonLen; j += 1) {
        if (curr[j] !== first[j]) {
          commonLen = j;
          break;
        }
      }
    }
    if (commonLen <= 0) return "";
    const joined = first.slice(0, commonLen).join("/");
    return joined === "" && dirs[0].startsWith("/") ? "/" : joined;
  }
}

// --- File & Status Engines ---

export class LoaderFileEngine {
  isHiddenOrSystemFile(nameOrPath) {
    const clean = String(nameOrPath || "").trim().replace(/\\/g, "/");
    if (!clean) return false;
    const lower = clean.toLowerCase();
    if (
      lower.includes("imagemetadatastrippertemp") ||
      lower.includes("bravesoftware") ||
      lower.includes("brave-browser") ||
      lower.includes("user data") ||
      lower.includes("ebwebview") ||
      lower.includes("/appdata/local/temp") ||
      /(?:^|\/)(?:temp|tmp|cache)(?:\/|$)/i.test(clean)
    ) {
      return true;
    }
    return clean
      .split("/")
      .filter(Boolean)
      .some((part) => part === ".DS_Store" || part.startsWith("._") || part === "__MACOSX");
  }

  isImageFile(file) {
    if (!file) return false;
    const name = typeof file.name === "string" ? file.name.trim() : "";
    const rel = typeof file.webkitRelativePath === "string" ? file.webkitRelativePath : "";
    const direct = typeof file.path === "string" ? file.path : "";
    if (
      this.isHiddenOrSystemFile(rel) ||
      this.isHiddenOrSystemFile(name) ||
      this.isHiddenOrSystemFile(direct)
    ) {
      return false;
    }
    if (typeof file.type === "string" && file.type.startsWith("image/")) return true;
    return /\.(png|jpe?g|webp|gif|bmp|tiff?|avif)$/i.test(name.toLowerCase());
  }

  normalizeFileEntries(files) {
    if (!Array.isArray(files)) return [];
    const out = [];
    for (const entry of files) {
      const blob = entry instanceof Blob ? entry : entry?.file instanceof Blob ? entry.file : null;
      if (!blob) continue;
      const name = (entry instanceof Blob ? entry.name : entry.name || blob.name) || "image.png";
      const rel =
        (entry instanceof Blob ? blob.webkitRelativePath : entry.relativePath || blob.webkitRelativePath) ||
        name;
      const cleanRel = String(rel).replace(/\\/g, "/");
      const directPath = String(
        (entry instanceof Blob ? blob.path : entry.directPath || blob.path) || "",
      )
        .trim()
        .replace(/\\/g, "/");
      if (
        this.isHiddenOrSystemFile(cleanRel) ||
        this.isHiddenOrSystemFile(name) ||
        this.isHiddenOrSystemFile(directPath)
      ) {
        continue;
      }
      out.push({ file: blob, name, relativePath: cleanRel, directPath });
    }
    return out;
  }

  async readEntryRecursively(entry, allowSubfolders = true, depth = 0, rootPrefix = "") {
    if (!entry || this.isHiddenOrSystemFile(entry.fullPath || entry.name || "")) return [];

    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      if (!this.isImageFile(file) || !(file instanceof Blob)) return [];
      const cleanName = file.name || entry.name || "image.png";
      const rawFull =
        typeof entry.fullPath === "string" && entry.fullPath.startsWith("/")
          ? entry.fullPath.slice(1)
          : cleanName;
      const cleanRel = rootPrefix ? `${rootPrefix}/${cleanName}` : rawFull;
      if (
        this.isHiddenOrSystemFile(cleanRel) ||
        this.isHiddenOrSystemFile(file.path || "")
      ) {
        return [];
      }
      return [
        {
          file,
          name: cleanName,
          relativePath: cleanRel,
          directPath: typeof file.path === "string" ? file.path : "",
        },
      ];
    }

    if (entry.isDirectory && typeof entry.createReader === "function") {
      if (!allowSubfolders && depth >= 1) return [];
      const dirName = entry.name || "folder";
      const nextPrefix = rootPrefix ? `${rootPrefix}/${dirName}` : dirName;
      const dirReader = entry.createReader();
      const entries = await new Promise((resolve, reject) => {
        const all = [];
        const readNext = () => {
          dirReader.readEntries(
            (batch) => (batch?.length ? (all.push(...batch), readNext()) : resolve(all)),
            (err) => reject(err || new Error("Failed to read dropped folder entries.")),
          );
        };
        readNext();
      });
      const nested = await Promise.all(
        (entries || []).map((sub) =>
          this.readEntryRecursively(sub, allowSubfolders, depth + 1, nextPrefix),
        ),
      );
      return nested.flat();
    }

    return [];
  }

  async collectDroppedEntries(dataTransfer, allowSubfolders = true) {
    const items = dataTransfer?.items || dataTransfer || null;
    const files = dataTransfer?.files || null;
    const tasks = [];
    let hasDirectory = false;
    if (items) {
      for (let i = 0; i < items.length; i += 1) {
        const entry = items[i]?.webkitGetAsEntry?.() || null;
        if (entry) {
          if (entry.isDirectory) hasDirectory = true;
          tasks.push(this.readEntryRecursively(entry, allowSubfolders, 0, ""));
        }
      }
    }
    const fromEntries = tasks.length ? (await Promise.all(tasks)).flat() : [];
    if (fromEntries.length > 0) {
      return { entries: this.normalizeFileEntries(fromEntries), hasDirectory };
    }
    const fallbackFiles = files
      ? Array.from(files)
      : items
        ? Array.from(items).map((item) => item?.getAsFile?.()).filter(Boolean)
        : [];
    return { entries: this.normalizeFileEntries(fallbackFiles), hasDirectory };
  }

  async probeBlobDimensions(blob) {
    if (!(blob instanceof Blob) || typeof document === "undefined") return null;
    if (typeof createImageBitmap === "function") {
      try {
        const bmp = await createImageBitmap(blob);
        const w = bmp?.width > 0 ? Math.floor(bmp.width) : null;
        const h = bmp?.height > 0 ? Math.floor(bmp.height) : null;
        bmp?.close?.();
        if (w && h) return { width: w, height: h };
      } catch (_) {}
    }
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth > 0 ? Math.floor(img.naturalWidth) : null;
        const h = img.naturalHeight > 0 ? Math.floor(img.naturalHeight) : null;
        URL.revokeObjectURL(url);
        resolve(w && h ? { width: w, height: h } : null);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    });
  }
}

export class LoaderStatusEngine {
  emptyState() {
    return { text: LOADER_DROPZONE_EMPTY_TEXT, tone: "muted", title: "" };
  }
  loadingState() {
    return { text: "Images loading...", tone: "info", title: "" };
  }
  uploadingState(count) {
    return {
      text: "Images loading...",
      tone: "info",
      title: count === 1 ? "Uploading 1 image" : `Uploading ${count} images`,
    };
  }
  // Picker time stays blank; attention belongs on the folder dialog or drawer.
  pickingState() {
    return { text: "", tone: "muted", title: "" };
  }
  browsingState(dir) {
    return { text: "", tone: "muted", title: dir || "ComfyUI/input" };
  }
  loadedState(dir, total) {
    const count = Number(total) || 0;
    return {
      text: count === 1 ? "1 image loaded" : `${count} images loaded`,
      tone: "info",
      title: dir || "",
    };
  }
  // Status shown again after the drawer closes without picking a folder.
  restoredState(snapshot) {
    const total = Number(snapshot?.total) || 0;
    return total > 0 ? this.loadedState(snapshot.directory, total) : this.emptyState();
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

// --- Hub & Backend Helpers ---

const sequenceEngine = new LoaderSequenceEngine();
const loaderFileEngine = new LoaderFileEngine();
const loaderStatusEngine = new LoaderStatusEngine();

function getEventBus() {
  return app?.api || api || null;
}

function getLoaderStateKey(node) {
  return buildNodeStateKey(node, HUB_SECTIONS.LOADER);
}

const LOADER_SLOT_GREY_COLOR = "#4a4a4a";

// Grey the output_method-inactive IMAGE/SEQUENCE output in both renderers;
// an already-connected inactive output stays usable for disconnecting.
function syncLoaderOutputGrey(node) {
  const outputs = Array.isArray(node?.outputs) ? node.outputs : [];
  if (!outputs.length) return;
  const method = String(
    (node.widgets || []).find((w) => w?.name === "output_method")?.value || "sequence",
  ).toLowerCase();
  const state = loaderOutputDisabledState(outputs, method);
  node._iseqLoaderSlotOrigColors = node._iseqLoaderSlotOrigColors || {};
  for (const slot of outputs) {
    const name = String(slot?.name || "").toUpperCase();
    if (!(name in state)) continue;
    if (!node._iseqLoaderSlotOrigColors[name]) {
      node._iseqLoaderSlotOrigColors[name] = {
        color_on: slot.color_on === LOADER_SLOT_GREY_COLOR ? undefined : slot.color_on,
        color_off: slot.color_off === LOADER_SLOT_GREY_COLOR ? undefined : slot.color_off,
        disabled: slot.disabled === true ? undefined : slot.disabled,
        locked: slot.locked === true ? undefined : slot.locked,
      };
    }
    const orig = node._iseqLoaderSlotOrigColors[name];
    const disabled = state[name];
    const next = {
      disabled: disabled ? true : orig.disabled,
      locked: disabled ? true : orig.locked,
      color_off: disabled ? LOADER_SLOT_GREY_COLOR : orig.color_off,
      color_on: disabled ? LOADER_SLOT_GREY_COLOR : orig.color_on,
    };
    for (const [key, value] of Object.entries(next)) {
      if (slot[key] !== value) { slot[key] = value; node._iseqLoaderGreyDirty = true; }
    }
  }
  const host = node?._iseqUIDOMBox?.domboxEl;
  const nodeEl = host?.closest?.(".lg-node, [data-node-id]");
  if (nodeEl?.querySelectorAll) {
    const rows = [...nodeEl.querySelectorAll(".lg-slot--output, [data-slot-name]")];
    for (const [name, disabled] of Object.entries(state)) {
      const row = selectLoaderSlotRow(rows, name);
      if (!row) continue;
      // Idempotent writes only: the observer below re-syncs after host
      // re-renders, and writing an unchanged value would retrigger it.
      const opacity = disabled ? "0.45" : "";
      const pointerEvents = disabled ? "none" : "";
      if (row.style.opacity !== opacity) row.style.opacity = opacity;
      if (row.style.pointerEvents !== pointerEvents) {
        row.style.pointerEvents = pointerEvents;
      }
      if (disabled && row.dataset.iseqSlotDisabled !== "1") {
        row.dataset.iseqSlotDisabled = "1";
      } else if (!disabled && row.dataset.iseqSlotDisabled) {
        delete row.dataset.iseqSlotDisabled;
      }
    }
    ensureLoaderGreyObserver(node, nodeEl);
  }
  if (node._iseqLoaderGreyDirty) {
    node._iseqLoaderGreyDirty = false;
    node.graph?.setDirtyCanvas?.(true, true);
  }
}

// True when a host re-render wiped or inverted the inline grey, so the
// observer only re-syncs on real drift, not every DOM update in the node.
function loaderGreyDrifted(node, nodeEl) {
  const outputs = Array.isArray(node?.outputs) ? node.outputs : [];
  const method = String(
    (node.widgets || []).find((w) => w?.name === "output_method")?.value || "sequence",
  ).toLowerCase();
  const state = loaderOutputDisabledState(outputs, method);
  const rows = [...nodeEl.querySelectorAll(".lg-slot--output, [data-slot-name]")];
  for (const [name, disabled] of Object.entries(state)) {
    const row = selectLoaderSlotRow(rows, name);
    // A missing row means the host rebuilt (or has not mounted) the
    // slot rows; treat it as drift so a re-sync is attempted instead
    // of silently assuming the grey survived.
    if (!row) return true;
    if ((row.style.opacity === "0.45") !== disabled) return true;
    if ((row.style.pointerEvents === "none") !== disabled) return true;
  }
  return false;
}

// Nodes 2.0 re-renders slot rows on run, interrupt, and state changes,
// wiping the inline grey; watch the node element and re-apply whenever
// the host rebuilds or restyles rows. Sync writes are idempotent, so
// our own mutations settle after one extra pass instead of looping.
function ensureLoaderGreyObserver(node, nodeEl) {
  if (typeof MutationObserver === "undefined" || !nodeEl) return;
  if (node._iseqLoaderGreyObserverEl === nodeEl) return;
  node._iseqLoaderGreyObserver?.disconnect?.();
  const observer = new MutationObserver(() => {
    if (node._iseqDisposed || node._iseqLoaderGreySyncing) return;
    // Host replaced the whole node element: this observer now watches
    // a detached tree. Re-sync re-finds the live element and re-anchors.
    if (nodeEl.isConnected && !loaderGreyDrifted(node, nodeEl)) return;
    node._iseqLoaderGreySyncing = true;
    try {
      syncLoaderOutputGrey(node);
    } finally {
      node._iseqLoaderGreySyncing = false;
    }
  });
  observer.observe(nodeEl, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["style", "class"],
  });
  node._iseqLoaderGreyObserver = observer;
  node._iseqLoaderGreyObserverEl = nodeEl;
}

// Nodes 2.0 slot rows mount after creation/configure, and the legacy
// migration retry clears grey marks; re-sync on a short ladder so a fresh
// Loader shows the inactive output greyed without any user action.
// Self-healing watchdog: the MutationObserver only sees mutations
// inside the node element it was anchored to. If the host replaces
// that whole element (Vue remount, workflow switch, renderer switch
// rebuild) the observer watches a detached tree and the new rows
// would stay un-greyed until the next user action. A slow poll
// re-finds the live element and re-applies the grey on any drift;
// the check is a couple of querySelectorAll calls per Loader.
function ensureLoaderGreyWatchdog(node) {
  if (node._iseqLoaderGreyWatchdog || typeof setInterval === "undefined") return;
  node._iseqLoaderGreyWatchdog = setInterval(() => {
    if (node._iseqDisposed) return;
    const host = node?._iseqUIDOMBox?.domboxEl;
    const nodeEl = host?.closest?.(".lg-node, [data-node-id]");
    if (!nodeEl) return; // Legacy canvas or not mounted yet; draw hooks cover Legacy.
    if (nodeEl !== node._iseqLoaderGreyObserverEl || loaderGreyDrifted(node, nodeEl)) {
      syncLoaderOutputGrey(node);
    }
  }, 2000);
}

function scheduleLoaderOutputGrey(node) {
  ensureLoaderGreyWatchdog(node);
  syncLoaderOutputGrey(node);
  for (const timer of node._iseqLoaderGreyTimers || []) clearTimeout(timer);
  node._iseqLoaderGreyTimers = [0, 50, 250, 1000].map((ms) =>
    setTimeout(() => {
      if (!node._iseqDisposed) syncLoaderOutputGrey(node);
    }, ms),
  );
}

// Legacy canvas draws slot labels in a fixed colour (Nodes 2.0 uses
// DOM opacity). Painting grey over the host text leaves the top slice
// of the original glyphs above any mask that fits the slot row, so
// suppress the host label for this frame instead: both draw hooks run
// before the host draws slots (foreground included), so the label is
// blanked, grey text painted in foreground, label restored post-frame.
function inactiveLoaderOutputs(node) {
  const outputs = Array.isArray(node?.outputs) ? node.outputs : [];
  const method = String(
    (node?.widgets || []).find((w) => w?.name === "output_method")?.value || "sequence",
  ).toLowerCase();
  const state = loaderOutputDisabledState(outputs, method);
  const inactive = [];
  outputs.forEach((slot, index) => {
    const name = String(slot?.name || "").toUpperCase();
    if (!state[name]) return;
    inactive.push({
      slot,
      index,
      name,
      text: String(slot.label || slot.localized_name || slot.name || name),
    });
  });
  return inactive;
}

function restoreLegacyLoaderLabels(node) {
  const stash = node?._iseqLegacyGreyStash;
  if (!stash) return null;
  node._iseqLegacyGreyStash = null;
  for (const entry of stash) {
    // A label the user renamed mid-frame wins over the stashed value.
    if (entry.slot.label !== " ") continue;
    if (entry.hadLabel) entry.slot.label = entry.label;
    else delete entry.slot.label;
  }
  return stash;
}

function prepareLegacyLoaderOutputGrey(node) {
  if (!node || node._iseqDisposed) return;
  restoreLegacyLoaderLabels(node);
  const inactive = inactiveLoaderOutputs(node);
  if (!inactive.length) return;
  const stash = inactive.map((entry) => ({
    ...entry,
    hadLabel: Object.prototype.hasOwnProperty.call(entry.slot, "label"),
    label: entry.slot.label,
  }));
  // A single space is truthy, so the host draws it instead of falling
  // back to localized_name/name; the slot dot is drawn separately.
  for (const entry of stash) entry.slot.label = " ";
  node._iseqLegacyGreyStash = stash;
  // If this frame never reaches onDrawForeground (collapsed, low
  // detail, renderer switch), restore before anything else can read
  // the blanked label; the synchronous slot draw is already done.
  queueMicrotask(() => {
    if (node._iseqLegacyGreyStash === stash) restoreLegacyLoaderLabels(node);
  });
}

function drawLegacyLoaderOutputGrey(node, ctx) {
  if (!ctx || node?._iseqDisposed) return;
  // Host draw order (ComfyUI_frontend LGraphCanvas.drawNode):
  // drawNodeShape -> onDrawBackground, then onDrawForeground, and only
  // then drawSlots paints the slot labels in the global
  // LiteGraph.NODE_TEXT_COLOR (NodeSlot.draw has no per-slot label
  // colour). So the label must still be blank when drawSlots runs:
  // blank it here (foreground is still before slots, which also covers
  // frames where the background hook did not run), paint the grey text
  // at the host's own position/font, and let the microtask queued by
  // prepareLegacyLoaderOutputGrey restore the label after this
  // synchronous frame. Restoring in foreground let the host
  // repaint the white label over the grey one -- the ghost.
  if (!node._iseqLegacyGreyStash) prepareLegacyLoaderOutputGrey(node);
  const stash = node._iseqLegacyGreyStash;
  if (!stash) return;
  const width = Number(node.renderingSize?.[0] ?? node.size?.[0]) || 370;
  const lite = globalThis.LiteGraph || {};
  const fontSize = Number(lite.NODE_SUBTEXT_SIZE) || 12;
  const fontFamily = lite.NODE_FONT || "Inter, sans-serif";
  const slotHeight = Number(lite.NODE_SLOT_HEIGHT) || 20;
  for (const entry of stash) {
    // Do not derive X from getConnectionPos: host versions differ on
    // whether it returns the slot centre (width - 9) or the node edge
    // (width + 1), which shifted the grey label right onto the dot.
    // The host label's right edge sits 10px left of the dot centre.
    const localX = width - 9;
    let localY = null;
    try {
      const pos = node.getConnectionPos?.(false, entry.index);
      if (Array.isArray(pos) && Array.isArray(node.pos)) {
        localY = pos[1] - node.pos[1];
      }
    } catch (_) {}
    if (localY == null || !Number.isFinite(localY)) {
      localY = (entry.index + 0.7) * slotHeight;
    }
    ctx.save();
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.font = `normal ${fontSize}px ${fontFamily}`;
    ctx.fillStyle = "#6f6f6f";
    ctx.textAlign = "right";
    ctx.textBaseline = "alphabetic";
    // Host output labels end 10px left of the dot centre; their
    // baseline sits 5px below the connection Y (screenshot row
    // measurement: grey row sat ~1px high against host rows).
    ctx.fillText(entry.text, localX - 10, localY + 5);
    ctx.restore();
  }
}

function getConnectedOutputFlags(node) {
  let image = false;
  let sequence = false;
  for (const out of Array.isArray(node?.outputs) ? node.outputs : []) {
    if (!out) continue;
    const hasLink = (Array.isArray(out.links) && out.links.length > 0) || out.link != null;
    if (!hasLink) continue;
    const upperName = String(out.name || "").toUpperCase();
    if (upperName === "IMAGE") image = true;
    if (upperName === "SEQUENCE") sequence = true;
  }
  return { image, sequence };
}


// Upload and delete calls always carry the workflow and node scope plus the source folder.
function appendScopeFields(formData, scope = {}) {
  const fields = {
    workflow_uid: scope.workflowUid || "",
    node_uid: scope.nodeUid || "",
    source_folder: scope.sourceFolder || "",
  };
  for (const [name, value] of Object.entries(fields)) {
    if (value) formData.append(name, String(value));
  }
  if (scope.nodeId != null && String(scope.nodeId) !== "-1") {
    formData.append("node_id", String(scope.nodeId));
  }
}

function scopePayload(scope = {}) {
  return {
    workflow_uid: scope.workflowUid || "",
    node_uid: scope.nodeUid || "",
    source_folder: scope.sourceFolder || "",
    node_id: scope.nodeId != null ? String(scope.nodeId) : "",
  };
}

async function requestListImages(params) {
  return coreApi.listImages({
    dir: params?.dir || "",
    types: params?.types || "all",
    subdirs: Boolean(params?.subdirs),
    sort: params?.sort || "natural",
  });
}

async function requestServerBrowse({ dir = "" } = {}) {
  return coreApi.browseDir({ dir: dir || "" });
}

async function requestAddMaterialRoot(path) {
  return coreApi.addMaterialRoot(path);
}

// Outside-root list and browse results carry the dir and current roots for an explicit add.
function outsideRootsInfo(payload) {
  const data = payload?.data && typeof payload.data === "object" ? payload.data : payload;
  if (!data || data.code !== "outside_material_roots") return null;
  return {
    dir: String(data.dir || ""),
    roots: Array.isArray(data.roots)
      ? data.roots.map((root) =>
          root && typeof root === "object" ? String(root.path || root.name || "") : String(root),
        ).filter(Boolean)
      : [],
  };
}

async function requestNativeFolderPick(startDir = "") {
  return coreApi.pickNativeFolder({ dir: startDir });
}

async function requestNativePromptPick(startDir = "", mode = "") {
  return coreApi.pickNativePromptFolder({ dir: startDir, mode });
}

async function requestUploadEntries(entries, scope = {}) {
  const validEntries = loaderFileEngine
    .normalizeFileEntries(entries)
    .filter((item) => loaderFileEngine.isImageFile(item.file));
  if (validEntries.length === 0) return { ok: false, error: "No valid image files to upload" };
  if (!scope.workflowUid || !scope.nodeUid) {
    return { ok: false, error: "Upload blocked: workflow or node identity is unavailable." };
  }
  const formData = new FormData();
  appendScopeFields(formData, scope);
  for (const item of validEntries) {
    formData.append("file", item.file, item.relativePath || item.name || "image.png");
  }
  return coreApi.uploadFiles(formData);
}

async function requestDeleteUploadedFiles(files, scope = {}, reason = "delete_uploaded_files") {
  const list = Array.isArray(files) ? files.filter((f) => typeof f === "string" && f.trim()) : [];
  if (list.length === 0) return { ok: true, deleted: 0, rejected: [], failed: [] };
  console.info(`[ImageSequencer] delete uploaded files reason=${reason} count=${list.length}`);
  const data = await coreApi.deleteFiles(list, { ...scopePayload(scope), reason });
  // A rejected or failed file is a failed cleanup, never a silent success.
  if (!data?.ok || data.rejected?.length || data.failed?.length) {
    throw new Error(uploadCleanupFailureDetail(data || {}));
  }
  return data;
}

function getSnapshotEntryCount(seq) {
  if (!seq || typeof seq !== "object") return 0;
  for (const arr of [seq.items, seq.files, seq.uploadedFiles, seq.uploaded_files]) {
    if (Array.isArray(arr) && arr.length > 0) return arr.length;
  }
  return typeof seq.total === "number" && seq.total > 0 ? Math.floor(seq.total) : 0;
}

function hasSequencePayload(seq) {
  return Boolean(
    seq &&
      typeof seq === "object" &&
      (String(seq.directory || "").trim() || getSnapshotEntryCount(seq) > 0),
  );
}

function compactSequenceForStorage(seq, { stripItems = false } = {}) {
  if (!seq || typeof seq !== "object") return null;
  const files = Array.isArray(seq.files)
    ? seq.files
    : Array.isArray(seq.items)
      ? seq.items.map((it) => sequenceEngine.getEntryPath(it)).filter(Boolean)
      : [];
  const count = getSnapshotEntryCount(seq);
  const shouldDropItems =
    stripItems || (Array.isArray(seq.items) && seq.items.length > COMPACT_CACHE_THRESHOLD);

  const out = {
    ...seq,
    files,
    total: count,
    compactedForStorage: Boolean(shouldDropItems && Array.isArray(seq.items) && seq.items.length > 0),
  };
  if (shouldDropItems) {
    delete out.items;
  }
  return out;
}

function compactRecordForStorage(record, { stripItems = false } = {}) {
  if (!record || typeof record !== "object") return null;
  const next = { ...record };
  if (next.sequence && typeof next.sequence === "object") {
    next.sequence = compactSequenceForStorage(next.sequence, { stripItems });
  }
  if (next.pendingClear && typeof next.pendingClear === "object") {
    next.pendingClear = compactRecordForStorage(next.pendingClear, { stripItems });
  }
  return next;
}

function isQuotaError(err) {
  if (!err) return false;
  const name = String(err.name || "").toLowerCase();
  const msg = String(err.message || "").toLowerCase();
  return (
    name.includes("quota") ||
    msg.includes("quota") ||
    msg.includes("exceeded") ||
    err.code === 22 ||
    err.code === 1014
  );
}

function setStorageItemSafely(storage, key, record) {
  if (!storage || !key) return;
  const primaryPayload = JSON.stringify(compactRecordForStorage(record, { stripItems: false }));
  try {
    storage.setItem(key, primaryPayload);
    return;
  } catch (err) {
    if (!isQuotaError(err)) return;
  }
  try {
    const compactPayload = JSON.stringify(compactRecordForStorage(record, { stripItems: true }));
    storage.setItem(key, compactPayload);
  } catch (_) {}
}

function getLocalCacheKeys(node) {
  if (!node) return [];
  const uid = readNodeUid(node, "loader");
  const wfScope = resolveWorkflowIdentity(node, { createIfMissing: false })?.workflow_uid || "";
  return uid && wfScope ? [`${LOCAL_CACHE_PREFIX}${wfScope}:${uid}`] : [];
}

function writeLocalCacheRecord(node, record) {
  const keys = getLocalCacheKeys(node);
  for (const k of keys) {
    try {
      if (!record) {
        if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(k);
        if (typeof localStorage !== "undefined") localStorage.removeItem(k);
      } else {
        // Reload fallback keeps identity and counters only, never the file list.
        const minimal = {
          node_uid: readNodeUid(node, "loader"),
          clearedCount: Number(record.clearedCount) || 0,
          updatedAt: Date.now(),
        };
        if (typeof sessionStorage !== "undefined") setStorageItemSafely(sessionStorage, k, minimal);
        if (typeof localStorage !== "undefined") setStorageItemSafely(localStorage, k, minimal);
      }
    } catch (_) {}
  }
}

function readLocalCacheRecord(node) {
  const keys = getLocalCacheKeys(node);
  if (keys.length === 0) return null;
  for (const store of [
    typeof sessionStorage !== "undefined" ? sessionStorage : null,
    typeof localStorage !== "undefined" ? localStorage : null,
  ]) {
    if (!store) continue;
    try {
      const raw = store.getItem(keys[0]);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && parsed.node_uid === readNodeUid(node, "loader")) return parsed;
    } catch (_) {}
  }
  return null;
}

function clearStorageSequenceForNode(node) {
  writeLocalCacheRecord(node, null);
}

function filterVisibleEntries(list) {
  return (Array.isArray(list) ? list : []).filter(
    (ent) => !loaderFileEngine.isHiddenOrSystemFile(sequenceEngine.getEntryPath(ent)),
  );
}

function findWidget(node, name) {
  return Array.isArray(node?.widgets)
    ? node.widgets.find((w) => w && w.name === name) || null
    : null;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// --- Node Registration & Lifecycle ---

// Legacy lists live in saved properties, which only exist after configure.
function captureLegacyLoaderState(node) {
  const captured = captureLegacyLoaderProperties(node);
  if (captured.sequence && !node._iseqLegacySequence) {
    node._iseqLegacySequence = captured.sequence;
  }
  if (captured.pending && !node._iseqLegacyPending) {
    node._iseqLegacyPending = captured.pending;
  }
  if (
    captured.uploadedFiles.length > 0 &&
    !(Array.isArray(node._iseqUploadedFiles) && node._iseqUploadedFiles.length > 0)
  ) {
    node._iseqUploadedFiles = sequenceEngine.canonicalUploadedFiles(captured.uploadedFiles);
  }
  return captured;
}

export function registerLoaderLogic(nodeType) {
  if (!nodeType?.prototype) return;
  if (!nodeType.prototype._iseqLoaderUiHooked) {
    nodeType.prototype._iseqLoaderUiHooked = true;
    setupLoaderUI(nodeType);
  }

  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnConfigure = nodeType.prototype.onConfigure;
  const origOnExecuted = nodeType.prototype.onExecuted;
  const origOnConnectionsChange = nodeType.prototype.onConnectionsChange;
  const origOnRemoved = nodeType.prototype.onRemoved;
  const origConnectOutput = nodeType.prototype.onConnectOutput;
  const origOnDrawForeground = nodeType.prototype.onDrawForeground;
  const origOnDrawBackground = nodeType.prototype.onDrawBackground;

  // Suppress the inactive output's host label before slots are drawn;
  // the label stays blank through drawSlots and is restored after the
  // frame, while drawLegacyLoaderOutputGrey paints the grey text.
  nodeType.prototype.onDrawBackground = function (ctx) {
    prepareLegacyLoaderOutputGrey(this);
    return origOnDrawBackground ? origOnDrawBackground.apply(this, arguments) : undefined;
  };

  nodeType.prototype.onDrawForeground = function (ctx) {
    const ret = origOnDrawForeground ? origOnDrawForeground.apply(this, arguments) : undefined;
    drawLegacyLoaderOutputGrey(this, ctx);
    return ret;
  };

  // The output_method-inactive output refuses new links; configure-time
  // restore is never refused and existing links are never disconnected.
  nodeType.prototype.onConnectOutput = function (outputSlot) {
    const outputs = Array.isArray(this.outputs) ? this.outputs : [];
    const targetName = outputs[outputSlot]?.name || "";
    const method = String(
      (this.widgets || []).find((w) => w?.name === "output_method")?.value || "sequence",
    ).toLowerCase();
    const configuring = Boolean(
      app?.configuringGraph || this.graph?._iseqLoadingWorkflow ||
      this.graph?._iseqSwitchingWorkflow,
    );
    if (!this._iseqDisposed && !canConnectLoaderOutput(outputs, targetName, method, { configuring })) {
      return false;
    }
    return origConnectOutput ? origConnectOutput.apply(this, arguments) : true;
  };

  const applyLoaderTooltips = (node) => {
    for (const slot of node.outputs || []) {
      const tip = LOADER_TOOLTIPS[String(slot?.name || "").toUpperCase()];
      if (tip) slot.tooltip = tip;
    }
    for (const widget of node.widgets || []) {
      const tip = LOADER_TOOLTIPS[widget?.name];
      if (!tip) {
        // Clear any residual hover text a reused host element carried
        // over from another node (e.g. a Saver default value).
        if (widget) widget.tooltip = "";
        if (widget?.options && typeof widget.options === "object") widget.options.tooltip = "";
        if (widget?.element) widget.element.title = "";
        continue;
      }
      widget.tooltip = tip;
      if (widget.options && typeof widget.options === "object") widget.options.tooltip = tip;
      if (widget.element) widget.element.title = tip;
    }
    // The early output_method=prompt is gone: PROMPTS is always active now.
    const method = (node.widgets || []).find((w) => w?.name === "output_method");
    if (method && String(method.value).toLowerCase() === "prompt") method.value = "sequence";
    // Prompt folder lives in the editor only; its serialized widget stays
    // hidden so the image directory never displays a prompt folder.
    const promptDirWidget = (node.widgets || []).find((w) => w?.name === "prompt_directory");
    if (promptDirWidget) {
      promptDirWidget.hidden = true;
      promptDirWidget.computeSize = () => [0, -4];
      promptDirWidget.computeLayoutSize = undefined;
    }
  };

  nodeType.prototype.onConfigure = function (info) {
    // Positional widget values rotate to output_method-first before the
    // host assigns them, so legacy values land on their named widgets.
    migrateLoaderWidgetValues(info);
    const ret = origOnConfigure ? origOnConfigure.apply(this, arguments) : undefined;
    // Legacy IMAGE-first outputs remap by name onto SEQUENCE, IMAGE,
    // TOTAL, DIRECTORY before grey sync reads the rows.
    migrateLegacyInterface(this, "ImageSeqLoader", info);
    applyLoaderTooltips(this);
    captureLegacyLoaderState(this);
    scheduleGraphIdentityReconcile(this);
    scheduleLoaderOutputGrey(this);
    if (this._iseqLoaderLogicInitialized && !this._iseqDisposed) {
      if (this._iseqLoaderInitTimer) {
        clearTimeout(this._iseqLoaderInitTimer);
        this._iseqLoaderInitTimer = null;
      }
      // Links may not be configured yet during onConfigure; membership would
      // read false and the snapshot section would be refused. Defer one tick.
      if (this._iseqLoaderRestoreTimer) clearTimeout(this._iseqLoaderRestoreTimer);
      this._iseqLoaderRestoreTimer = setTimeout(() => {
        this._iseqLoaderRestoreTimer = null;
        if (!this._iseqDisposed) {
          this._iseqRestoreLoaderSequence?.({ syncAfter: true });
          this._iseqSyncDiagnostics?.();
          void this._iseqRefreshPrompts?.();
        }
      }, 0);
    }
    return ret;
  };

  nodeType.prototype.onConnectionsChange = function () {
    const ret = origOnConnectionsChange
      ? origOnConnectionsChange.apply(this, arguments)
      : undefined;
    if (this._iseqLoaderLogicInitialized && !this._iseqDisposed) {
      // The graph is known by connection time; settle any late UID here too.
      scheduleGraphIdentityReconcile(this);
      syncLoaderOutputGrey(this);
      void syncMemberParams(this, HUB_SECTIONS.LOADER);
      this._iseqSyncDiagnostics?.();
    }
    return ret;
  };

  nodeType.prototype.onExecuted = function (output) {
    const ret = origOnExecuted ? origOnExecuted.apply(this, arguments) : undefined;
    if (!this._iseqDisposed) {
      if (Array.isArray(output?.resolution_mismatch) && output.resolution_mismatch.length > 0) {
        this._iseqExplicitMismatch = Boolean(output.resolution_mismatch[0]);
      }
      this._iseqRuntimeError =
        Array.isArray(output?.error) && output.error.length > 0 && output.error[0]
          ? String(output.error[0])
          : "";
      if (Array.isArray(output?.prompt_total) && output.prompt_total.length > 0) {
        this._iseqPromptTotal = Math.max(0, Math.floor(Number(output.prompt_total[0]) || 0));
      }
      this._iseqSyncDiagnostics?.();
      scheduleLoaderOutputGrey(this);
    }
    return ret;
  };

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;
    if (node._iseqLoaderLogicInitialized) return ret;
    node._iseqLoaderLogicInitialized = true;
    applyLoaderTooltips(node);
    scheduleGraphIdentityReconcile(node);

    node.properties =
      node.properties && typeof node.properties === "object" ? node.properties : {};
    // Saved properties are not applied yet; capture runs again in onConfigure.
    node._iseqLegacySequence = node._iseqLegacySequence || null;
    node._iseqLegacyPending = node._iseqLegacyPending || null;
    node._iseqUploadedFiles = Array.isArray(node._iseqUploadedFiles)
      ? [...node._iseqUploadedFiles]
      : [];
    captureLegacyLoaderState(node);
    // Runtime fields stay defined; later paths read them without guards.
    node._iseqSequenceRecord = null;
    node._iseqPendingRecord = null;

    const initialSourceType =
      node._iseqUploadedFiles.length > 0 ? "uploaded" : "local_path";

    node._iseqDisposed = false;
    node._iseqApplyingSequence = false;
    node._iseqReloadingSequence = false;
    node._iseqOpSeq = 0;
    node._iseqClearedCount = 0;
    node._iseqSourceType = initialSourceType;
    node._iseqExplicitMismatch = null;
    node._iseqOutputMethodMismatch = "";
    node._iseqRuntimeError = "";
    node._iseqFolderWarning = "";
    node._iseqLastFolderEntries = null;
    node._iseqRestoreSettled = false;
    node._iseqRestorePromise = null;
    node._iseqBackgroundValidating = false;
    node._iseqPendingMismatchToast = "";
    node._iseqUploadScopeOwnerUid = "";
    node._iseqLoaderTotalState = null;
    node._iseqPromptPending = null;
    node._iseqPromptCleared = false;
    node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({ sourceType: initialSourceType });

    const beginOp = () => ++node._iseqOpSeq;
    const isStale = (opId) => node._iseqDisposed || opId !== node._iseqOpSeq;
    const findWidgetValue = (name) => findWidget(node, name)?.value;

    const getIncludeSubfoldersValue = (fallback = true) => {
      const wVal = findWidgetValue("include_subfolders");
      if (typeof wVal === "boolean") return wVal;
      if (wVal !== undefined && wVal !== null) return Boolean(wVal);
      const seqProp = node._iseqSequenceRecord;
      if (typeof seqProp?.includeSubfolders === "boolean") return seqProp.includeSubfolders;
      if (typeof seqProp?.include_subfolders === "boolean") return seqProp.include_subfolders;
      return Boolean(fallback);
    };

    const normalizePendingRecord = (raw) => {
      if (!raw || typeof raw !== "object") return null;
      const markedFlag = Boolean(raw.markedForDelete ?? raw.marked_for_delete);
      if (!markedFlag) return null;
      const seq = raw.sequence || {};
      const files = Array.isArray(seq.files)
        ? seq.files
        : Array.isArray(seq.items)
          ? seq.items.map((it) => sequenceEngine.getEntryPath(it)).filter(Boolean)
          : Array.isArray(seq.uploadedFiles)
            ? seq.uploadedFiles
            : Array.isArray(seq.uploaded_files)
              ? seq.uploaded_files
              : [];
      const normalized = {
        markedForDelete: true,
        markedAt: Number(raw.markedAt ?? raw.marked_at ?? seq.updatedAt ?? seq.updated_at) || 0,
        sequence: {
          ...seq,
          files,
          sequenceSignature:
            seq.sequenceSignature ||
            seq.sequence_signature ||
            sequenceEngine.buildSequenceSignature(files),
        },
      };
      return hasSequencePayload(normalized.sequence) ? normalized : null;
    };

    const getPendingClearRecord = () => {
      if (node._iseqReloadingSequence) return null;
      return normalizePendingRecord(node._iseqHubPendingClear) ||
        normalizePendingRecord(node._iseqPendingRecord);
    };

    const dispatchSequenceChanged = (reason = "updated", extraDetail = {}) => {
      if (node._iseqDisposed) return;
      const snap = node._sequenceSnapshot || sequenceEngine.buildSequenceSnapshot();
      const pending = getPendingClearRecord();
      const canReload = Boolean(!node._iseqReloadingSequence && pending && hasSequencePayload(pending.sequence));
      const files = Array.isArray(snap.files) ? [...snap.files] : [];
      const incSub = getIncludeSubfoldersValue(true);
      const sig = snap.sequenceSignature || sequenceEngine.buildSequenceSignature(files);
      const total = Number(snap.total) || 0;
      const dir = snap.directory || "";
      // Pure txt2img: no image files, so the prompt folder leaf is the
      // source label Saver preview/checkpoint use for %source_folder.
      const sourceLabel = files.length > 0
        ? (Object.hasOwn(extraDetail, "sourceLabel") ? extraDetail.sourceLabel
          : snap.source_label ?? snap.sourceLabel ?? sourceLabelFor(dir))
        : (node._iseqPromptItems || []).length > 0
          ? promptSourceLabelFor(findWidgetValue("prompt_directory") || "")
          : snap.source_label || snap.sourceLabel || extraDetail.sourceLabel ||
            sourceLabelFor(dir);

      publishLoaderTotalState(reason);
      const queuerNode = findActiveQueuerNode(node);
      if (!queuerNode || !connectedLoaderSlot(node.graph, queuerNode, node)) return;
      // A Loader added after creation may lack a UID because creation-time
      // reconcile ran before the node joined the graph; settle identity now
      // so membership and envelope targets are proven before dispatch.
      reconcileGraphIdentity(node.graph);
      if (!isMemberNode(node)) return;
      dispatchHubEvent(
        HUB_EVENTS.SEQUENCE_CHANGED,
        {
          nodeId: node.id,
          node_id: String(node.id ?? ""),
          nodeUid: readNodeUid(node, "loader"),
          directory: dir,
          includeSubfolders: incSub,
          include_subfolders: incSub,
          total,
          files,
          sequenceSignature: sig,
          seq_signature: sig,
          sourceType: snap.sourceType || node._iseqSourceType || "local_path",
          source_label: sourceLabel,
          sourceLabel,
          canReload,
          isClearedPermanently: !canReload && total === 0 && !dir,
          reason,
          ...extraDetail,
          source_label: sourceLabel,
          sourceLabel,
          updatedAt: Date.now(),
        },
        {
          graph: node.graph,
          sourceNode: node,
          // Queuer drives scheduling; Timer and Saver also need total and label.
          targetNodeUids: [readNodeUid(queuerNode, "queuer"), ...memberTargetUids(computeMembers(node.graph, queuerNode))],
        },
      );
    };

    // Pending prompts mirror the pending image list: empty in the editor
    // and count, recoverable until a second Clear makes it permanent.
    const getPromptPending = () => pendingPromptFromSection({
      prompt_pending_clear: Boolean(node._iseqPromptPending),
      prompt_cleared: Boolean(node._iseqPromptCleared),
      pending_prompt_directory: node._iseqPromptPending?.directory || "",
      pending_prompt_file: node._iseqPromptPending?.file || "",
      pending_prompt_items: node._iseqPromptPending?.items || [],
    });
    node.hasPendingPrompts = () => Boolean(getPromptPending());

    // Timer sibling link reads this directly; it is not member or snapshot state.
    const publishLoaderTotalState = (reason = "updated", dispatch = true) => {
      const snap = node._sequenceSnapshot || sequenceEngine.buildSequenceSnapshot();
      const pending = getPendingClearRecord();
      const state = {
        nodeId: node.id,
        nodeUid: readNodeUid(node, "loader"),
        total: Math.max(0, Math.floor(Number(snap.total) || 0)),
        promptTotal: Math.max(0, Math.floor(Number(node._iseqPromptTotal) || 0)),
        outputMethod: String(findWidgetValue("output_method") || "sequence").toLowerCase(),
        directory: snap.directory || "",
        sourceType: snap.sourceType || node._iseqSourceType || "local_path",
        hasActiveSequence: Boolean(snap.directory) || (Number(snap.total) || 0) > 0,
        pending: Boolean(pending?.sequence),
        canReload: Boolean(pending?.sequence),
        promptPendingClear: Boolean(getPromptPending()),
        reason,
        updatedAt: Date.now(),
      };
      node._iseqLoaderTotalState = state;
      if (!dispatch) return state;
      try {
        getEventBus()?.dispatchEvent?.(
          new CustomEvent("iseq-loader-total-changed", { detail: state }),
        );
      } catch (_) {}
      return state;
    };
    node.getLoaderTotalState = () => publishLoaderTotalState("read", false);
    node._iseqPublishLoaderTotalState = publishLoaderTotalState;

    const syncReloadButtonState = () => {
      if (node._iseqDisposed || typeof node.setReloadAvailable !== "function") return;
      if (node._iseqReloadingSequence) {
        node.setReloadAvailable(false);
        return;
      }
      const seq = getPendingClearRecord()?.sequence;
      if (hasSequencePayload(seq)) {
        const count = getSnapshotEntryCount(seq);
        const countPart = count > 0 ? ` (${count} images)` : "";
        const dirPart = seq.directory ? ` @ ${seq.directory}` : "";
        node.setReloadAvailable(true, `Reload previous sequence${countPart}${dirPart}`);
      } else {
        node.setReloadAvailable(false);
      }
    };

    const writeLoaderSnapshotPayload = async ({
      sequence = undefined,
      pendingClear = undefined,
      clearedCount = null,
    } = {}) => {
      const effectiveSeq =
        sequence !== undefined ? sequence : node._iseqSequenceRecord || null;
      const effectivePending =
        node._iseqReloadingSequence
          ? null
          : pendingClear !== undefined
            ? pendingClear
            : getPendingClearRecord();
      const effectiveClearedCount =
        clearedCount !== null ? Number(clearedCount) || 0 : Number(node._iseqClearedCount) || 0;
      writeLocalCacheRecord(node, { clearedCount: effectiveClearedCount });
      // Same late-UID guard as dispatch: reconcile before the member gate.
      if (node.graph) reconcileGraphIdentity(node.graph);
      if (!isMemberNode(node)) return;
      const uid = readNodeUid(node, "loader");
      if (!uid) return;
      try {
        const promptDir = sequenceEngine.normalizePath(findWidgetValue("prompt_directory") || "");
        const promptPending = !promptDir && !(node._iseqPromptItems || []).length
          ? getPromptPending() : null;
        if (!effectiveSeq && !effectivePending && !promptDir &&
            !(node._iseqPromptItems || []).length && !promptPending &&
            !node._iseqPromptCleared) {
          // Empty state is a legal write; the clear must land on disk.
          await writeSnapshotSectionState(node, HUB_SECTIONS.LOADER, uid, {}, node);
          return;
        }
        if (promptDir) { node._iseqPromptCleared = false; node._iseqPromptPending = null; }
        const source = effectivePending?.sequence || effectiveSeq || {};
        // Pending/permanent prompt state is explicit in every write, so a
        // source record carrying the old folder cannot resurrect it.
        const entry = normalizeLoaderSection({
          ...source,
          files: source.items?.length ? source.items : source.files || source.uploadedFiles || [],
          prompt_directory: promptPending ? "" : promptDir || source.prompt_directory || "",
          prompt_file: promptPending ? "" : node._iseqPromptFile || source.prompt_file || "",
          prompt_items: promptPending ? [] : node._iseqPromptItems || source.prompt_items || [],
          prompt_cleared: Boolean(node._iseqPromptCleared) && !promptDir &&
            !(node._iseqPromptItems || []).length,
          ...(promptPending
            ? {
                prompt_pending_clear: true,
                pending_prompt_directory: promptPending.directory,
                pending_prompt_file: promptPending.file,
                pending_prompt_items: promptPending.items,
              }
            : {}),
          pending: Boolean(effectivePending),
          cleared_count: effectiveClearedCount,
        });
        await writeSnapshotSectionState(
          node,
          HUB_SECTIONS.LOADER,
          uid,
          { ...entry, node_uid: uid },
          node,
        );
      } catch (_) {}
    };

    const setPendingClearRecord = async (record) => {
      if (node._iseqDisposed) return;
      const normalized = node._iseqReloadingSequence ? null : normalizePendingRecord(record);
      node._iseqPendingRecord = normalized;
      node._iseqHubPendingClear = normalized;
      syncReloadButtonState();
      await writeLoaderSnapshotPayload({ pendingClear: normalized });
    };

    const pushStatus = (statusObj, opId = null) => {
      if (!node._iseqDisposed && statusObj && (opId == null || !isStale(opId))) {
        node.updateStatus?.(statusObj.text, statusObj.tone, statusObj.title || "");
      }
    };

    // Destructive or replacing actions wait for restore, then settle identity.
    const awaitDestructiveGate = async (reason) => {
      if (!node._iseqRestoreSettled && node._iseqRestorePromise) {
        await Promise.race([
          node._iseqRestorePromise.catch(() => null),
          delay(10000),
        ]);
      }
      if (!node._iseqRestoreSettled) {
        pushStatus(
          loaderStatusEngine.loadErrorState(
            "Restore has not settled yet; nothing was changed. Wait a moment and try again.",
          ),
        );
        return { ok: false, reason: "restore_unsettled" };
      }
      return ensureDestructiveIdentitySettled(node, { reason });
    };
    node._iseqAwaitDestructiveGate = awaitDestructiveGate;

    // Closing the drawer must not leave the browsing text over the real state.
    node._iseqRestoreLoaderStatus = () => {
      pushStatus(loaderStatusEngine.restoredState(node._sequenceSnapshot));
    };

    // Adding a material root is explicit only; loading a workflow never grants a root.
    let pendingRootRetry = null;
    const clearAddRootOffer = () => {
      pendingRootRetry = null;
      node._iseqOutsideRootDir = "";
      node.setAddRootAvailable?.("");
    };
    const offerAddRoot = (info, retry, opId = null) => {
      if (!info?.dir) return false;
      pendingRootRetry = typeof retry === "function" ? retry : null;
      node._iseqOutsideRootDir = info.dir;
      node.setAddRootAvailable?.(info.dir);
      const rootsText = info.roots.length ? ` Current roots: ${info.roots.join("; ")}` : "";
      pushStatus(
        loaderStatusEngine.loadErrorState(
          `Outside material roots: ${info.dir}. Click "Add root" to allow this folder.${rootsText}`,
        ),
        opId,
      );
      return true;
    };
    // Root empty but subfolders hold images: one click turns the setting on
    // (explicit user action) and reloads the same folder selection.
    let pendingSubfolderReload = null;
    const clearSubfolderReloadOffer = () => {
      pendingSubfolderReload = null;
      node.setSubfolderReloadAvailable?.(0);
    };
    const offerSubfolderReload = (count, retry) => {
      const n = Math.max(0, Math.floor(Number(count) || 0));
      if (n === 0 || typeof retry !== "function") { clearSubfolderReloadOffer(); return false; }
      pendingSubfolderReload = retry;
      node._iseqFolderWarning = subfolderImagesText(n);
      node.setSubfolderReloadAvailable?.(n);
      syncDiagnostics();
      return true;
    };
    node.onIncludeSubfoldersReloadClicked = async () => {
      const retry = pendingSubfolderReload;
      if (!retry || node._iseqDisposed) return;
      clearSubfolderReloadOffer();
      setWidgetValueSilent("include_subfolders", true);
      await retry();
    };

    // Delete scoped uploads no longer referenced after an explicit reload.
    // Exact own scope only; pending-clear files stay referenced. Housekeeping
    // failure is silent and left to orphan/startup cleanup.
    const cleanupUnreferencedScopedUploads = async (dir, referencedPaths, opId = null) => {
      const workflowUid = readWorkflowUid(node.graph);
      const loaderUid = readNodeUid(node, "loader");
      if (!dir || !directoryInUploadScope(dir, workflowUid, loaderUid)) return;
      try {
        const res = await requestListImages({
          dir, types: "all", subdirs: true, sort: "natural",
        });
        if (opId != null && isStale(opId)) return;
        const all = filterVisibleEntries(
          Array.isArray(res?.items) && res.items.length > 0 ? res.items : res?.files,
        ).map((ent) => sequenceEngine.getEntryPath(ent));
        const pending = getPendingClearRecord()?.sequence;
        const referenced = [
          ...(Array.isArray(referencedPaths) ? referencedPaths : []),
          ...(pending?.files || []),
          ...(pending?.uploadedFiles || []),
          ...(pending?.items || []).map((it) => sequenceEngine.getEntryPath(it)),
        ];
        const stale = planUnreferencedUploadCleanup({
          allFiles: all, referencedFiles: referenced, workflowUid, loaderUid,
        });
        if (stale.length > 0) {
          await requestDeleteUploadedFiles(
            stale,
            { workflowUid, nodeUid: loaderUid, nodeId: node.id, sourceFolder: sourceLabelFor(dir) },
            "reload_unreferenced_uploads",
          );
        }
      } catch (err) {
        console.info(`[ImageSequencer] unreferenced upload cleanup deferred detail=${err?.message || err}`);
      }
    };

    node.onAddMaterialRootClicked = async () => {
      const dir = String(node._iseqOutsideRootDir || "");
      if (!dir || node._iseqDisposed) return;
      const retry = pendingRootRetry;
      try {
        const res = await requestAddMaterialRoot(dir);
        if (!res || res.ok === false) {
          pushStatus(
            loaderStatusEngine.loadErrorState(res?.error || `Could not add material root: ${dir}`),
          );
          return;
        }
        clearAddRootOffer();
        pushStatus({ text: `Material root added: ${dir}`, tone: "info", title: dir });
        if (retry) await retry();
      } catch (err) {
        pushStatus(
          loaderStatusEngine.loadErrorState(err?.message || `Could not add material root: ${dir}`),
        );
      }
    };

    const enrichEntriesWithDimensions = async (rawEntries, opId = null) => {
      const list = Array.isArray(rawEntries) ? rawEntries : [];
      if (list.length === 0) return list;
      const out = list.map((ent, idx) =>
        typeof ent === "object" && ent !== null ? { ...ent } : sequenceEngine.normalizeItem(ent, idx),
      );
      for (let i = 0; i < out.length; i += DIMENSION_PROBE_BATCH_SIZE) {
        if (opId != null && isStale(opId)) return list;
        const batch = out.slice(i, i + DIMENSION_PROBE_BATCH_SIZE);
        await Promise.all(
          batch.map(async (item) => {
            if ((item.width > 0 && item.height > 0) || !(item.file instanceof Blob)) return;
            const dims = await loaderFileEngine.probeBlobDimensions(item.file);
            if (dims) {
              item.width = dims.width;
              item.height = dims.height;
            }
          }),
        );
      }
      return opId != null && isStale(opId) ? list : out;
    };

    const applyErrorDisplay = (combinedError) => {
      if (typeof node.setErrorMessage === "function") {
        node.setErrorMessage(combinedError);
      } else if (typeof node.setResolutionMismatchWarning === "function") {
        node.setResolutionMismatchWarning(Boolean(combinedError));
      }
    };

    const syncDiagnostics = ({ flushToast = false } = {}) => {
      if (node._iseqDisposed) return;
      syncLoaderOutputGrey(node);
      const outputMethod = String(findWidgetValue("output_method") || "sequence").toLowerCase();
      const connected = getConnectedOutputFlags(node);
      const connMismatchMsg = sequenceEngine.detectOutputMethodMismatch(outputMethod, connected);
      if (connMismatchMsg !== node._iseqOutputMethodMismatch) {
        node._iseqOutputMethodMismatch = connMismatchMsg;
        // Restore-time wiring is transient; its toast waits for restore to settle.
        if (connMismatchMsg && !node._iseqRestoreSettled) {
          node._iseqPendingMismatchToast = connMismatchMsg;
        } else if (connMismatchMsg) {
          node._iseqPendingMismatchToast = "";
          try {
            app?.extensionManager?.toast?.add?.({
              severity: "warn",
              summary: "ImageSeq Loader",
              detail: connMismatchMsg,
              life: 5000,
            });
          } catch (_) {}
        }
      }
      if (
        flushToast &&
        node._iseqRestoreSettled &&
        connMismatchMsg &&
        node._iseqPendingMismatchToast === connMismatchMsg
      ) {
        node._iseqPendingMismatchToast = "";
        try {
          app?.extensionManager?.toast?.add?.({
            severity: "warn",
            summary: "ImageSeq Loader",
            detail: connMismatchMsg,
            life: 5000,
          });
        } catch (_) {}
      }
      if (!connMismatchMsg) node._iseqPendingMismatchToast = "";
      if (connMismatchMsg) {
        applyErrorDisplay(connMismatchMsg);
        return;
      }

      const shouldCheckResolution = outputMethod === "image" && connected.image;
      const resMismatch =
        shouldCheckResolution &&
        sequenceEngine.hasResolutionMismatch(
          node._sequenceSnapshot?.items || [],
          node._iseqExplicitMismatch,
        );

      // A prompt-only setup is valid: no image warning when prompts exist.
      const folderWarning =
        node._iseqFolderWarning === NO_IMAGES_IN_FOLDER_TEXT &&
        Math.max(0, Math.floor(Number(node._iseqPromptTotal) || 0)) > 0
          ? ""
          : node._iseqFolderWarning;
      const combinedError = [
        node._iseqRuntimeError,
        node._iseqPromptWarning,
        folderWarning,
        resMismatch ? RESOLUTION_MISMATCH_TEXT : "",
      ]
        .filter(Boolean)
        .join("\n");

      applyErrorDisplay(combinedError);
    };
    node._iseqSyncDiagnostics = syncDiagnostics;
    node._iseqSyncResolutionMismatchWarning = syncDiagnostics;

    const setWidgetValueSilent = (widgetName, nextValue) => {
      const w = findWidget(node, widgetName);
      if (w) w.value = nextValue;
    };

    const setDirectoryWidgetValue = (nextDir, triggerCallback = false) => {
      if (node._iseqDisposed) return;
      const normDir = sequenceEngine.normalizePath(nextDir);
      const w = findWidget(node, "directory");
      if (!w) return;
      w.value = normDir;
      if (triggerCallback && typeof w.callback === "function") w.callback(normDir);
    };

    const resetSelectionScope = async () => {
      clearSubfolderReloadOffer();
      node._iseqClearedCount = 0;
      node._iseqRuntimeError = "";
      node._iseqFolderWarning = "";
      node._iseqUploadedFiles = [];
      await setPendingClearRecord(null);
    };

    const buildPersistedSequence = (snap, overrides = {}) => {
      const prev = node._iseqSequenceRecord || {};
      const rawUploadedFiles = Array.isArray(overrides.uploadedFiles)
        ? [...overrides.uploadedFiles]
        : Array.isArray(node._iseqUploadedFiles)
          ? [...node._iseqUploadedFiles]
          : [];
      const uploadedFiles = sequenceEngine.canonicalUploadedFiles(
        rawUploadedFiles,
        overrides.directory ?? snap?.directory ?? prev.directory ?? "",
      );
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

      const resolvedSubfolders =
        overrides.includeSubfolders ??
        overrides.include_subfolders ??
        getIncludeSubfoldersValue(prev.includeSubfolders ?? prev.include_subfolders ?? true);
      const sig =
        snap?.sequenceSignature ||
        snap?.seq_signature ||
        sequenceEngine.buildSequenceSignature(files);

      return {
        directory:
          overrides.directory ??
          (findWidgetValue("directory") != null
            ? sequenceEngine.normalizePath(findWidgetValue("directory"))
            : sequenceEngine.normalizePath(prev.directory || "")),
        includeSubfolders: Boolean(resolvedSubfolders),
        include_sub_folders: Boolean(resolvedSubfolders),
        include_subfolders: Boolean(resolvedSubfolders),
        fileTypes: String(overrides.fileTypes || findWidgetValue("file_types") || prev.fileTypes || "all"),
        file_types: String(overrides.fileTypes || findWidgetValue("file_types") || prev.fileTypes || "all"),
        sortOrder: String(overrides.sortOrder || findWidgetValue("sort_order") || prev.sortOrder || "natural"),
        sort_order: String(overrides.sortOrder || findWidgetValue("sort_order") || prev.sortOrder || "natural"),
        outputMethod: String(
          overrides.outputMethod || overrides.output_method ||
            findWidgetValue("output_method") || prev.outputMethod || prev.output_method || "sequence",
        ).toLowerCase(),
        output_method: String(
          overrides.outputMethod || overrides.output_method ||
            findWidgetValue("output_method") || prev.outputMethod || prev.output_method || "sequence",
        ).toLowerCase(),
        sourceType:
          overrides.sourceType ||
          snap?.sourceType ||
          node._iseqSourceType ||
          prev.sourceType ||
          (uploadedFiles.length > 0 ? "uploaded" : "local_path"),
        source_label:
          items.length === 0 && files.length === 0 && uploadedFiles.length === 0 &&
          (node._iseqPromptItems || []).length > 0
            ? promptSourceLabelFor(findWidgetValue("prompt_directory") || "")
            : Object.hasOwn(overrides, "sourceLabel") ? overrides.sourceLabel
              : Object.hasOwn(overrides, "source_label") ? overrides.source_label
              : snap?.source_label ?? snap?.sourceLabel ??
                prev.source_label ?? sourceLabelFor(snap?.directory || ""),
        uploadedFiles,
        total,
        items,
        files,
        sequenceSignature: sig,
        seq_signature: sig,
        updatedAt: Number(overrides.updatedAt) || Date.now(),
      };
    };

    const collectCurrentSequence = (nowMs = Date.now()) =>
      buildPersistedSequence(node._sequenceSnapshot, { updatedAt: nowMs });

    const persistSequenceNow = async (seqOverride = null, opId = null) => {
      if (node._iseqDisposed || node._iseqApplyingSequence || (opId != null && isStale(opId))) return;
      const seq = seqOverride || collectCurrentSequence(Date.now());
      node._iseqSequenceRecord = seq;
      node._iseqUploadedFiles = [...(seq.uploadedFiles || [])];
      await writeLoaderSnapshotPayload({ sequence: seq });
    };

    const filterEntriesByCurrentSubfolderSetting = (entries = [], sourceType = "local_path") => {
      if (getIncludeSubfoldersValue(true)) return entries;
      const dir = sequenceEngine.normalizePath(findWidgetValue("directory") || "");
      const rootFolderName =
        sourceType === "uploaded"
          ? sequenceEngine.extractSelectedRootFolderName([], node._iseqUploadedFiles)
          : "";

      return entries.filter((ent) => {
        const p = sequenceEngine.getEntryPath(ent);
        if (!p) return false;
        if (sourceType === "uploaded") {
          // Uncertain path forms are kept; filtering never proves a file is nested.
          if (!rootFolderName && !dir) return true;
          return sequenceEngine.isDirectChildUnderRoot(p, rootFolderName, dir);
        }
        if (dir && p.startsWith(`${dir}/`)) {
          return !p.slice(dir.length + 1).includes("/");
        }
        return true;
      });
    };

    const applySequenceToNode = (seq) => {
      if (!seq || typeof seq !== "object") return;
      node._iseqApplyingSequence = true;
      try {
        const incSub = seq.includeSubfolders ?? seq.include_subfolders;
        if (typeof incSub === "boolean") {
          setWidgetValueSilent("include_subfolders", incSub);
        }
        if (typeof seq.directory === "string") {
          setWidgetValueSilent("directory", sequenceEngine.normalizePath(seq.directory));
        }
        const fTypes = seq.fileTypes || seq.file_types;
        if (typeof fTypes === "string" && fTypes) {
          setWidgetValueSilent("file_types", fTypes);
        }
        const sOrder = seq.sortOrder || seq.sort_order;
        if (typeof sOrder === "string" && sOrder) {
          setWidgetValueSilent("sort_order", sOrder);
        }
        const outMethod = seq.outputMethod || seq.output_method;
        if (typeof outMethod === "string" && outMethod) {
          setWidgetValueSilent("output_method", outMethod.toLowerCase());
        }
        // Pending/permanent prompts stay parked: applying a sequence must
        // not refill the editor from a record carrying the cleared folder.
        const seqPendingPrompt = pendingPromptFromSection(seq);
        if (seqPendingPrompt) {
          node._iseqPromptPending = seqPendingPrompt;
          node._iseqPromptCleared = false;
          setWidgetValueSilent("prompt_directory", "");
          node._iseqPromptItems = [];
          node._iseqPromptTotal = 0;
        } else if (seq.prompt_cleared || node._iseqPromptCleared) {
          node._iseqPromptPending = null;
          node._iseqPromptCleared = true;
          setWidgetValueSilent("prompt_directory", "");
          node._iseqPromptItems = [];
          node._iseqPromptTotal = 0;
        } else if (!getPromptPending()) {
          if (typeof seq.prompt_directory === "string" && seq.prompt_directory) {
            setWidgetValueSilent("prompt_directory", sequenceEngine.normalizePath(seq.prompt_directory));
            node._iseqPromptCleared = false;
          }
          if (typeof seq.prompt_file === "string" && seq.prompt_file) {
            node._iseqPromptFile = seq.prompt_file;
            node.properties = node.properties || {};
            node.properties.iseqPromptFile = seq.prompt_file;
          }
          if (Array.isArray(seq.prompt_items) && seq.prompt_items.length) {
            node._iseqPromptItems = seq.prompt_items;
            node._iseqPromptTotal = seq.prompt_items.length;
          }
        }
        const rawUploads = Array.isArray(seq.uploadedFiles)
          ? seq.uploadedFiles
          : Array.isArray(seq.uploaded_files)
            ? seq.uploaded_files
            : null;
        if (rawUploads) {
          node._iseqUploadedFiles = sequenceEngine.canonicalUploadedFiles(
            filterVisibleEntries(rawUploads),
            seq.directory || "",
          );
        }
        const scope = parseUploadScope(seq.directory || node._iseqUploadedFiles[0] || "");
        if (scope && scope.loaderUid === readNodeUid(node, "loader")) {
          node._iseqUploadScopeOwnerUid = scope.workflowUid;
        }
        if (typeof seq.sourceType === "string" && seq.sourceType) {
          node._iseqSourceType = seq.sourceType;
        }

        const effectiveSourceType =
          typeof seq.sourceType === "string" && seq.sourceType
            ? seq.sourceType
            : node._iseqUploadedFiles.length > 0
              ? "uploaded"
              : "local_path";

        const rawEntries = filterVisibleEntries(
          Array.isArray(seq.items) && seq.items.length > 0
            ? seq.items
            : Array.isArray(seq.files) && seq.files.length > 0
              ? seq.files
              : node._iseqUploadedFiles,
        );
        const filteredEntries = filterEntriesByCurrentSubfolderSetting(
          rawEntries,
          effectiveSourceType,
        );
        const resolvedSubfolders = getIncludeSubfoldersValue(
          typeof incSub === "boolean" ? incSub : true,
        );
        // A stored list filtered to zero is a path-form mismatch, not an empty
        // sequence; keep the manifest instead of writing an empty section over it.
        const effectiveEntries = filteredEntries.length > 0 ? filteredEntries : rawEntries;
        const preservedTotal =
          effectiveEntries.length > 0
            ? effectiveEntries.length
            : Number(seq.total) > 0 && rawEntries.length === 0
              ? Math.floor(Number(seq.total))
              : 0;

        const snap = sequenceEngine.buildSequenceSnapshot({
          dir: typeof seq.directory === "string" ? seq.directory : "",
          total: preservedTotal,
          rawItems: effectiveEntries,
          sourceType: effectiveSourceType,
        });

        node._sequenceSnapshot = snap;
        node._iseqExplicitMismatch =
          typeof seq.resolution_mismatch === "boolean" ? seq.resolution_mismatch : null;
        node._iseqFolderWarning = "";
        node._iseqSequenceRecord = buildPersistedSequence(snap, {
          directory: snap.directory,
          includeSubfolders: resolvedSubfolders,
          include_subfolders: resolvedSubfolders,
          fileTypes: typeof fTypes === "string" && fTypes ? fTypes : "all",
          sortOrder: typeof sOrder === "string" && sOrder ? sOrder : "natural",
          sourceType: snap.sourceType,
          outputMethod: typeof outMethod === "string" && outMethod ? outMethod : undefined,
          updatedAt: Number(seq.updatedAt ?? seq.updated_at) || Date.now(),
        });
        syncDiagnostics();
      } finally {
        node._iseqApplyingSequence = false;
      }
    };

    const commitSnapshotAndNotify = async (snap, opId, reason, extraDetail = {}) => {
      node._sequenceSnapshot = snap;
      node._iseqRuntimeError = "";
      if (snap.total > 0) node._iseqFolderWarning = "";
      syncDiagnostics();
      await persistSequenceNow(null, opId);
      if (isStale(opId)) return;
      syncReloadButtonState();
      pushStatus(
        snap.total > 0
          ? loaderStatusEngine.loadedState(snap.directory, snap.total)
          : loaderStatusEngine.emptyState(),
        opId,
      );
      dispatchSequenceChanged(reason, extraDetail);
    };

    const syncDataAndUI = async (
      expectedMinCount = 0,
      retries = DEFAULT_UPLOAD_RETRIES,
      sourceType = null,
      fallbackSnapshot = null,
      opId = null,
      notifyReason = "synced",
      extraDetail = {},
    ) => {
      const activeOp = opId ?? node._iseqOpSeq;
      if (isStale(activeOp)) return;
      if (sourceType) node._iseqSourceType = sourceType;
      const activeSourceType = node._iseqSourceType || "local_path";
      const includeSubfolders = getIncludeSubfoldersValue(true);

      const restoreValidate = extraDetail?.restoreValidate === true;
      const keepManifest = async (warning = "") => {
        if (!fallbackSnapshot || getSnapshotEntryCount(fallbackSnapshot) === 0) return false;
        // Background validation never empty-writes over a restored manifest.
        applySequenceToNode(fallbackSnapshot);
        if (warning) node._iseqFolderWarning = warning;
        syncDiagnostics();
        pushStatus(
          loaderStatusEngine.loadedState(
            node._sequenceSnapshot.directory,
            node._sequenceSnapshot.total,
          ),
          activeOp,
        );
        dispatchSequenceChanged(notifyReason, extraDetail);
        return true;
      };
      const tryFallback = async () => {
        if (restoreValidate) return keepManifest();
        if (fallbackSnapshot && getSnapshotEntryCount(fallbackSnapshot) > 0) {
          applySequenceToNode(fallbackSnapshot);
          await commitSnapshotAndNotify(node._sequenceSnapshot, activeOp, notifyReason, extraDetail);
          return true;
        }
        return false;
      };

      const rawDir = sequenceEngine.normalizePath(findWidgetValue("directory") ?? "");
      if (!rawDir) {
        if (await tryFallback()) return;
        node._iseqExplicitMismatch = null;
        await commitSnapshotAndNotify(
          sequenceEngine.buildSequenceSnapshot({ sourceType: activeSourceType }),
          activeOp,
          notifyReason,
          extraDetail,
        );
        return;
      }

      // Manifest-first restore keeps its loaded count during background checks.
      if (!restoreValidate) pushStatus(loaderStatusEngine.loadingState(), activeOp);
      try {
        const res = await requestListImages({
          dir: rawDir,
          types: findWidgetValue("file_types") || "all",
          subdirs: includeSubfolders,
          sort: findWidgetValue("sort_order") || "natural",
        });
        if (isStale(activeOp)) return;
        const outside = outsideRootsInfo(res);
        if (outside) {
          // A restored manifest stays authoritative; never drop it or starve
          // Queuer of the sequence-changed event because a rescan was gated.
          if (await tryFallback()) return;
          offerAddRoot(
            outside,
            () =>
              syncDataAndUI(
                expectedMinCount,
                retries,
                activeSourceType,
                fallbackSnapshot,
                activeOp,
                notifyReason,
                extraDetail,
              ),
            activeOp,
          );
          dispatchSequenceChanged(notifyReason, extraDetail);
          return;
        }
        clearAddRootOffer();

        const cleanList = filterVisibleEntries(
          Array.isArray(res?.items) && res.items.length > 0 ? res.items : res?.files,
        );

        if (cleanList.length === 0 && expectedMinCount > 0 && retries > 0) {
          await delay(UPLOAD_RETRY_DELAY_MS);
          if (isStale(activeOp)) return;
          return syncDataAndUI(
            expectedMinCount,
            retries - 1,
            activeSourceType,
            fallbackSnapshot,
            activeOp,
            notifyReason,
            extraDetail,
          );
        }

        if (cleanList.length === 0 && restoreValidate && (await keepManifest(NO_IMAGES_IN_FOLDER_TEXT))) return;
        if (cleanList.length === 0 && includeSubfolders && (await tryFallback())) return;

        if (!res || res.ok === false) {
          if (await tryFallback()) return;
          pushStatus(
            loaderStatusEngine.loadErrorState(res?.error || "Invalid directory"),
            activeOp,
          );
          return;
        }

        let entries = cleanList;
        if (activeSourceType === "uploaded") {
          if (node._iseqUploadedFiles.length > 0) {
            const allowedNames = new Set(
              filterVisibleEntries(node._iseqUploadedFiles).map((rel) =>
                sequenceEngine.normalizePath(rel).split("/").pop()?.toLowerCase(),
              ),
            );
            entries = entries.filter((ent) => {
              const base = sequenceEngine.getEntryPath(ent).split("/").pop()?.toLowerCase();
              return Boolean(base && allowedNames.has(base));
            });
          }
          // An empty uploaded list never pre-clears a rescan; the scan decides.
        }

        entries = filterEntriesByCurrentSubfolderSetting(entries, activeSourceType);

        const effectiveDir =
          typeof res.dir === "string" && res.dir ? sequenceEngine.normalizePath(res.dir) : rawDir;
        const rootFolderName =
          activeSourceType === "uploaded" && includeSubfolders
            ? sequenceEngine.extractSelectedRootFolderName([], node._iseqUploadedFiles)
            : "";
        const normalizedEntries = rootFolderName
          ? entries.map((ent, idx) =>
              sequenceEngine.attachRootFolderToItem(
                sequenceEngine.normalizeItem(ent, idx, activeSourceType),
                rootFolderName,
                effectiveDir,
              ),
            )
          : entries;

        if (normalizedEntries.length === 0 && restoreValidate && cleanList.length > 0) {
          if (await keepManifest()) return;
        }
        node._iseqExplicitMismatch =
          typeof res.resolution_mismatch === "boolean" ? res.resolution_mismatch : null;
        node._iseqFolderWarning = normalizedEntries.length === 0 ? NO_IMAGES_IN_FOLDER_TEXT : "";
        if (normalizedEntries.length === 0 && cleanList.length === 0 && !includeSubfolders && !restoreValidate) {
          // Probe subfolders so the offer button only appears when useful.
          try {
            const probe = await requestListImages({
              dir: rawDir,
              types: findWidgetValue("file_types") || "all",
              subdirs: true,
              sort: findWidgetValue("sort_order") || "natural",
            });
            if (isStale(activeOp)) return;
            const subCount = filterVisibleEntries(
              Array.isArray(probe?.items) && probe.items.length > 0 ? probe.items : probe?.files,
            ).length;
            if (subCount > 0) {
              offerSubfolderReload(subCount, () =>
                syncDataAndUI(0, 0, activeSourceType, null, beginOp(), "include_subfolders_reload"),
              );
            } else clearSubfolderReloadOffer();
          } catch (_) { clearSubfolderReloadOffer(); }
        } else if (normalizedEntries.length > 0) {
          clearSubfolderReloadOffer();
        }
        await commitSnapshotAndNotify(
          sequenceEngine.buildSequenceSnapshot({
            dir: effectiveDir,
            total: normalizedEntries.length,
            rawItems: normalizedEntries,
            sourceType: activeSourceType,
          }),
          activeOp,
          notifyReason,
          extraDetail,
        );
        if (
          includeSubfolders &&
          ["rescanned", "widget:include_subfolders", "include_subfolders_reload"].includes(notifyReason)
        ) {
          await cleanupUnreferencedScopedUploads(
            effectiveDir,
            normalizedEntries.map((ent) => sequenceEngine.getEntryPath(ent)),
            activeOp,
          );
        }
      } catch (err) {
        if (isStale(activeOp)) return;
        const outside = outsideRootsInfo(err);
        if (outside) {
          if (await tryFallback()) return;
          offerAddRoot(
            outside,
            () =>
              syncDataAndUI(
                expectedMinCount,
                retries,
                activeSourceType,
                fallbackSnapshot,
                activeOp,
                notifyReason,
                extraDetail,
              ),
            activeOp,
          );
          dispatchSequenceChanged(notifyReason, extraDetail);
          return;
        }
        if (await tryFallback()) return;
        pushStatus(loaderStatusEngine.loadErrorState(err?.message || "Error loading folder"), activeOp);
      }
    };

    node.getSequenceSnapshot = () =>
      node._sequenceSnapshot || sequenceEngine.buildSequenceSnapshot();

    node.hasReloadableSequence = () => Boolean(!node._iseqReloadingSequence && getPendingClearRecord());

    node.isClearedPermanently = () => {
      const snap = node.getSequenceSnapshot();
      return !(snap?.directory || getSnapshotEntryCount(snap) > 0) && !node.hasReloadableSequence();
    };

    node.getLoaderCheckpointState = () => {
      const snap = node.getSequenceSnapshot();
      const pending = getPendingClearRecord();
      const canReload = node.hasReloadableSequence();
      const hasActive = Boolean(snap?.directory) || getSnapshotEntryCount(snap) > 0;
      const activeSeq = hasActive ? snap : canReload ? pending.sequence : snap;
      const files = Array.isArray(activeSeq?.files) ? [...activeSeq.files] : [];
      const sig =
        activeSeq?.sequenceSignature ||
        activeSeq?.seq_signature ||
        sequenceEngine.buildSequenceSignature(files);
      const incSub = getIncludeSubfoldersValue(
        activeSeq?.includeSubfolders ?? activeSeq?.include_subfolders ?? true,
      );

      return {
        nodeId: node.id,
        node_id: String(node.id ?? ""),
        nodeUid: readNodeUid(node, "loader"),
        clearedCount: Number(node._iseqClearedCount) || 0,
        isClearedPermanently: !hasActive && !canReload,
        canReload,
        hasActiveSequence: hasActive,
        directory: activeSeq?.directory || "",
        includeSubfolders: incSub,
        include_subfolders: incSub,
        fileTypes: String(findWidgetValue("file_types") || "all"),
        file_types: String(findWidgetValue("file_types") || "all"),
        sortOrder: String(findWidgetValue("sort_order") || "natural"),
        sort_order: String(findWidgetValue("sort_order") || "natural"),
        outputMethod: String(findWidgetValue("output_method") || "sequence"),
        // Prompt fields ride the checkpoint state too; omitting them
        // emptied the live section when the checkpoint was saved.
        prompt_directory: sequenceEngine.normalizePath(findWidgetValue("prompt_directory") || ""),
        prompt_file: node._iseqPromptFile || "",
        prompt_items: [...(node._iseqPromptItems || [])],
        prompt_total: Math.max(0, Math.floor(Number(node._iseqPromptTotal) || 0)),
        prompt_cleared: Boolean(node._iseqPromptCleared) &&
          !findWidgetValue("prompt_directory") && !(node._iseqPromptItems || []).length,
        // Pending prompts freeze as pending, never as loaded prompts.
        promptPendingClear: Boolean(getPromptPending()),
        ...(getPromptPending()
          ? {
              prompt_pending_clear: true,
              pending_prompt_directory: getPromptPending().directory,
              pending_prompt_file: getPromptPending().file,
              pending_prompt_items: getPromptPending().items,
            }
          : {}),
        sourceType: activeSeq?.sourceType || node._iseqSourceType || "local_path",
        total: getSnapshotEntryCount(activeSeq),
        current_index: Number(activeSeq?.current_index ?? activeSeq?.currentIndex ?? 0) || 0,
        items: Array.isArray(activeSeq?.items) ? [...activeSeq.items] : [],
        files,
        sequenceSignature: sig,
        seq_signature: sig,
        pendingSequence: pending?.sequence || null,
      };
    };

    // The Queuer grades and confirms first; this executes only this Loader's own plan.
    node.coordinateCheckpointResume = async (snapshotMeta = {}) => {
      const mismatch = (message = CHECKPOINT_SEQUENCE_NOT_FOUND) => ({
        ok: false,
        status: "mismatch",
        canResumeImmediately: false,
        waitForQueueAll: false,
        message,
      });
      if (node._iseqDisposed) return mismatch();
      const nodeUid = readNodeUid(node, "loader");
      const meta = snapshotMeta && typeof snapshotMeta === "object" ? snapshotMeta : {};
      let checkpoint = null;
      try {
        checkpoint = await loadCheckpointSnapshot({ node });
      } catch (_) {}
      // Only the frozen entry for this node UID may match or reload this Loader.
      const expected = checkpointLoaderEntry(checkpoint, nodeUid) ||
        checkpointLoaderEntry({ loader: meta }, nodeUid);
      if (!expected) {
        // A prompt-only checkpoint may carry no image payload; the flag
        // still restores pending prompts instead of mismatching.
        if (getPromptPending() && await node.restorePendingPrompts?.()) {
          return {
            ok: true,
            status: "reloaded_sequence",
            canResumeImmediately: true,
            waitForQueueAll: false,
            sequence: node.getSequenceSnapshot(),
            message: "Pending prompts restored for checkpoint resume.",
          };
        }
        return mismatch();
      }
      if (!node._iseqPromptCleared &&
          Array.isArray(expected.prompt_items) && expected.prompt_items.length > 0) {
        node._iseqFrozenPromptItems = expected.prompt_items;
        void node._iseqRefreshPrompts?.();
      }
      // The image snapshot carries no prompt fields; grade prompts from
      // the checkpoint state so a permanent prompt Clear blocks here too.
      const planFor = (active, pending) => planCheckpointLoaderRestore(
        { loaders: { [nodeUid]: expected } },
        [{ nodeUid, active, pending, prompt: node.getLoaderCheckpointState() }],
      );
      const syncSubfoldersToWidget = () => {
        const targetSub = expected.include_subfolders ?? expected.includeSubfolders;
        if (typeof targetSub === "boolean") {
          setWidgetValueSilent("include_subfolders", targetSub);
        }
      };
      const currentSnap = node.getSequenceSnapshot();
      const pending = getPendingClearRecord();
      const plan = planFor(
        hasSequencePayload(currentSnap) ? currentSnap : null,
        pending?.sequence || null,
      );
      // A permanent prompt Clear blocks before any manifest restore can
      // rebuild the images and resume promptless.
      if (plan.level === "prompt_cleared") return mismatch(plan.reason);
      // Frozen params already restored include_subfolders silently, but no
      // widget callback rescans. An active list emptied by toggling it off
      // is rebuilt from the frozen manifest, then validated by a rescan of
      // the scoped upload directory so display and Queuer agree.
      if (checkpointLoaderNeedsManifestRestore(expected, currentSnap, {
        hasPending: Boolean(pending?.sequence),
        clearedCount: node._iseqClearedCount,
      })) {
        syncSubfoldersToWidget();
        clearSubfolderReloadOffer();
        applySequenceToNode(loaderSectionToSequence(expected));
        const restoredSnap = node.getSequenceSnapshot();
        if (getSnapshotEntryCount(restoredSnap) > 0) {
          node._iseqFolderWarning = "";
          syncDiagnostics();
          pushStatus(
            loaderStatusEngine.loadedState(restoredSnap.directory, restoredSnap.total),
            node._iseqOpSeq,
          );
          void writeLoaderSnapshotPayload({ sequence: node._iseqSequenceRecord });
          dispatchSequenceChanged("checkpoint_manifest_restored", {});
          void syncDataAndUI(
            0,
            0,
            restoredSnap.sourceType,
            restoredSnap,
            beginOp(),
            "checkpoint_manifest_validate",
            { restoreValidate: true },
          );
          const promptsRestored = await node.restorePendingPrompts?.();
          if (plan.decisions[0]?.promptSource === "pending" && !promptsRestored) {
            return mismatch(
              "Pending prompts could not be restored; checkpoint cannot resume. Reload the prompts or Reset.",
            );
          }
          return {
            ok: true,
            status: "reloaded_sequence",
            canResumeImmediately: true,
            waitForQueueAll: false,
            sequence: restoredSnap,
            message: "Checkpoint sequence restored from the frozen manifest.",
          };
        }
      }
      if (plan.action === "blocked") return mismatch(plan.reason);
      // "none" is a prompt-only (or empty) frozen entry: no image list to
      // grade, so pending prompts restore and loaded prompts match.
      if (plan.decisions[0]?.source === "active" ||
          plan.decisions[0]?.source === "none") {
        syncSubfoldersToWidget();
        // The flag restores pending prompts like a pending sequence; a
        // planned restore that fails must not resume promptless.
        const promptsRestored = await node.restorePendingPrompts?.();
        if (plan.decisions[0]?.promptSource === "pending" && !promptsRestored) {
          return mismatch(
            "Pending prompts could not be restored; checkpoint cannot resume. Reload the prompts or Reset.",
          );
        }
        // The Queuer already emitted the full checkpoint resume detail.
        return {
          ok: true,
          status: "matched",
          canResumeImmediately: true,
          waitForQueueAll: false,
          sequence: currentSnap,
          message: "Matched sequence active. Restoring node states for checkpoint resume.",
        };
      }
      if (plan.reloadNodeUids.includes(nodeUid)) {
        const reloaded = await node.onReloadSequenceClicked();
        const restoredSnap = node.getSequenceSnapshot();
        const restoredPlan = planFor(
          hasSequencePayload(restoredSnap) ? restoredSnap : null,
          null,
        );
        if (reloaded && restoredPlan.action !== "blocked") {
          syncSubfoldersToWidget();
          const promptsRestored = await node.restorePendingPrompts?.();
          if (restoredPlan.decisions[0]?.promptSource === "pending" &&
              !promptsRestored) {
            return mismatch(
              "Pending prompts could not be restored; checkpoint cannot resume. Reload the prompts or Reset.",
            );
          }
          // Member counts come from the Queuer resume detail, not the sequence.
          return {
            ok: true,
            status: "reloaded_sequence",
            canResumeImmediately: true,
            waitForQueueAll: false,
            sequence: restoredSnap,
            message: "Previous sequence automatically reloaded for checkpoint resume.",
          };
        }
      }
      return mismatch();
    };

    node.setResolutionMismatch = (mismatch) => {
      node._iseqExplicitMismatch = typeof mismatch === "boolean" ? mismatch : null;
      syncDiagnostics();
    };
    node._iseqSyncResolutionMismatchWarning = syncDiagnostics;

    const runRestoreLoaderSequence = async ({
      syncAfter = true,
      extraDetail = {},
      notifyReason = "restored",
    } = {}) => {
      const opId = beginOp();
      if (isStale(opId)) return;
      node._iseqRestoreSettled = false;
      const settleRestore = () => {
        node._iseqRestoreSettled = true;
        syncReloadButtonState();
        syncDiagnostics({ flushToast: true });
        publishLoaderTotalState(notifyReason);
      };
      const restoreMode = getWorkflowRestoreMode(node);
      if (restoreMode === HUB_RESTORE_MODES.FRESH) {
        clearStorageSequenceForNode(node);
        node._iseqSequenceRecord = null;
        node._iseqPendingRecord = null;
        node._iseqHubPendingClear = null;
        node._iseqPromptPending = null;
        node._iseqPromptCleared = false;
        node._iseqClearedCount = 0;
        node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({ sourceType: "local_path" });
        node._iseqExplicitMismatch = null;
        pushStatus(loaderStatusEngine.emptyState(), opId);
        dispatchSequenceChanged(notifyReason, extraDetail);
        settleRestore();
        return;
      }
      let hubSection = null;
      try {
        hubSection = await readSnapshotSectionState(
          node,
          HUB_SECTIONS.LOADER,
          readNodeUid(node, "loader"),
        );
      } catch (_) {}
      if (isStale(opId)) return;
      const cacheRec = readLocalCacheRecord(node);
      node._iseqClearedCount = Math.max(
        Number(hubSection?.cleared_count) || 0,
        Number(cacheRec?.clearedCount) || 0,
      );
      // Snapshot pending list is authoritative and survives reload.
      if (hubSection?.pending && Array.isArray(hubSection.files) && hubSection.files.length > 0) {
        const pending = normalizePendingRecord({
          markedForDelete: true,
          sequence: loaderSectionToSequence(hubSection),
        });
        node._iseqPendingRecord = pending;
        node._iseqHubPendingClear = pending;
        // Prompt pending/permanent state survives reopen beside the images.
        node._iseqPromptPending = pendingPromptFromSection(hubSection);
        node._iseqPromptCleared = Boolean(hubSection.prompt_cleared);
        if (node._iseqPromptPending || node._iseqPromptCleared) {
          setWidgetValueSilent("prompt_directory", "");
          node._iseqPromptItems = [];
          node._iseqPromptTotal = 0;
          void node._iseqRefreshPrompts?.();
        }
        node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({ sourceType: "local_path" });
        pushStatus(loaderStatusEngine.emptyState(), opId);
        dispatchSequenceChanged(notifyReason, extraDetail);
        settleRestore();
        return;
      }
      captureLegacyLoaderState(node);
      const hubSeq = hubSection && (hubSection.files?.length || hubSection.directory || hubSection.prompt_directory || hubSection.params?.prompt_directory || hubSection.prompt_pending_clear || hubSection.prompt_cleared)
        ? loaderSectionToSequence(hubSection)
        : null;
      const legacySeq = node._iseqLegacySequence || null;
      const legacyPending = normalizePendingRecord(node._iseqLegacyPending);
      node._iseqLegacySequence = null;
      node._iseqLegacyPending = null;
      const chosen = hubSeq && (hasSequencePayload(hubSeq) || hubSeq.prompt_directory ||
          hubSeq.prompt_pending_clear || hubSeq.prompt_cleared)
        ? hubSeq
        : legacySeq && hasSequencePayload(legacySeq)
          ? legacySeq
          : null;
      if (!chosen && legacyPending) {
        node._iseqPendingRecord = legacyPending;
        node._iseqHubPendingClear = legacyPending;
        await writeLoaderSnapshotPayload({ sequence: null, pendingClear: legacyPending });
        dispatchSequenceChanged(notifyReason, extraDetail);
        settleRestore();
        return;
      }
      if (chosen) {
        applySequenceToNode(chosen);
        const legacyUpload = sequenceUsesLegacyUpload(chosen);
        pushStatus(
          node._sequenceSnapshot.total > 0
            ? loaderStatusEngine.loadedState(node._sequenceSnapshot.directory, node._sequenceSnapshot.total)
            : loaderStatusEngine.emptyState(),
          opId,
        );
        // The manifest is authoritative first; Queuer need not wait for a rescan.
        dispatchSequenceChanged(notifyReason, extraDetail);
        void node._iseqRefreshPrompts?.();
        settleRestore();
        const manifestSnapshot = node._sequenceSnapshot;
        const manifestRecord = node._iseqSequenceRecord;
        void writeLoaderSnapshotPayload({ sequence: manifestRecord });
        const restoredUpload =
          manifestSnapshot.sourceType === "uploaded" && manifestSnapshot.total > 0;
        if (restoredUpload) {
          // A lost scoped upload source is named explicitly, never silent-empty.
          void requestListImages({
            dir: manifestSnapshot.directory,
            types: "all",
            subdirs: true,
            sort: "natural",
          }).then((res) => {
            if (isStale(opId) || node._iseqDisposed) return;
            const found = Array.isArray(res?.files) ? res.files.length : 0;
            if (!res || res.ok === false || found === 0) {
              node._iseqFolderWarning =
                "Uploaded source is missing; reload the files or folder.";
              syncDiagnostics();
            }
          }).catch(() => {
            // A failed probe keeps the manifest; execution will surface it.
          });
        }
        if (syncAfter && !restoredUpload) {
          node._iseqBackgroundValidating = true;
          void syncDataAndUI(
            0,
            0,
            null,
            manifestSnapshot,
            opId,
            notifyReason,
            { ...extraDetail, restoreValidate: true },
          ).finally(() => {
            node._iseqBackgroundValidating = false;
          });
        }
        if (legacyUpload && !isStale(opId)) {
          const warning =
            `Legacy upload folder input/iseq/n${legacyUpload.nodeId} may be shared with ` +
            "other workflows. Re-load the folder or files to migrate into this " +
            "workflow's scoped upload folder; nothing was moved or deleted.";
          console.warn(`[ImageSeqLoader] ${warning}`);
          node._iseqFolderWarning = warning;
          syncDiagnostics();
        }
      } else if (syncAfter && sequenceEngine.normalizePath(findWidgetValue("directory") ?? "")) {
        // Generic or shared workflows carry no list; rescan the directory widget.
        await syncDataAndUI(0, 0, null, null, opId, notifyReason, extraDetail);
      } else {
        dispatchSequenceChanged(notifyReason, extraDetail);
      }
      settleRestore();
    };
    node._iseqRestoreLoaderSequence = (options = {}) => {
      const promise = runRestoreLoaderSequence(options);
      node._iseqRestorePromise = promise;
      return promise.finally(() => {
        if (node._iseqRestorePromise === promise) node._iseqRestorePromise = null;
      });
    };

    node.onBrowseServerClicked = async (customDir = null, { preserveStatus = false } = {}) => {
      const opId = beginOp();
      if (isStale(opId)) return null;
      const startDir = sequenceEngine.normalizePath(
        customDir != null ? customDir : (findWidgetValue("directory") ?? ""),
      );
      if (!preserveStatus) pushStatus(loaderStatusEngine.browsingState(startDir), opId);

      try {
        const browseRes = await requestServerBrowse({ dir: startDir });
        if (isStale(opId)) return null;
        if (!browseRes || browseRes.ok === false) {
          const outside = outsideRootsInfo(browseRes);
          if (outside) {
            offerAddRoot(outside, () => node.onBrowseServerClicked(startDir), opId);
          } else {
            pushStatus(loaderStatusEngine.loadErrorState(browseRes?.error || "Browse failed"), opId);
          }
          return browseRes || null;
        }
        clearAddRootOffer();

        const applyPickedDir = async (pickedDir) => {
          const pickOp = beginOp();
          if (!pickedDir || isStale(pickOp)) return;
          const gate = await awaitDestructiveGate("server_folder_pick");
          if (!gate.ok || isStale(pickOp)) return;
          pushStatus(loaderStatusEngine.loadingState(), pickOp);
          await resetSelectionScope();
          setDirectoryWidgetValue(pickedDir, false);
          await syncDataAndUI(0, 0, "server_browse", null, pickOp, "directory_picked");
        };

        if (typeof node.openServerBrowser === "function") {
          node.openServerBrowser(browseRes, applyPickedDir);
        } else if (browseRes.dir) {
          await applyPickedDir(browseRes.dir);
        }
        return browseRes;
      } catch (err) {
        const outside = outsideRootsInfo(err);
        if (outside) {
          offerAddRoot(outside, () => node.onBrowseServerClicked(startDir), opId);
        } else {
          pushStatus(
            loaderStatusEngine.loadErrorState(err?.message || "Server browse unavailable"),
            opId,
          );
        }
        return null;
      }
    };

    node.onNativeFolderPickClicked = async (preferredDir = null) => {
      if (node._iseqNativePickBusy) return null;
      const opId = beginOp();
      if (isStale(opId)) return null;
      const currentDir =
        sequenceEngine.normalizePath(findWidgetValue("directory") ?? "") ||
        (preferredDir ? sequenceEngine.normalizePath(preferredDir) : "");

      // Unavailable or failed Native picks always land in the Server drawer.
      const openServerFallback = async (reason) => {
        if (isStale(opId)) return null;
        pushStatus({ text: "", tone: "muted", title: reason }, opId);
        node.setBrowserDrawerActive?.(true);
        return node.onBrowseServerClicked(currentDir, { preserveStatus: true });
      };

      if (sequenceEngine.isRemoteEnvironment()) {
        return openServerFallback(
          "Native folder picker is unavailable in a remote browser.",
        );
      }

      node._iseqNativePickBusy = true;
      node.setNativePickBusy?.(true);
      pushStatus(loaderStatusEngine.pickingState(), opId);
      try {
        let outcome;
        try {
          outcome = decideNativePickOutcome(await requestNativeFolderPick(currentDir));
        } catch (err) {
          outcome = decideNativePickError(err);
        }
        if (isStale(opId)) return null;
        if (outcome.action === "load") {
          node.setBrowserDrawerActive?.(false);
          const gate = await awaitDestructiveGate("native_folder_pick");
          if (!gate.ok || isStale(opId)) return outcome;
          pushStatus(loaderStatusEngine.loadingState(), opId);
          await resetSelectionScope();
          setDirectoryWidgetValue(outcome.dir, false);
          await syncDataAndUI(0, 0, "local_path", null, opId, "folder_picked");
          return outcome;
        }
        if (outcome.action === "cancelled") {
          node.setBrowserDrawerActive?.(false);
          // Cancel feedback never replaces an already loaded sequence count.
          if (Number(node._sequenceSnapshot?.total) > 0) {
            node._iseqRestoreLoaderStatus?.();
          } else {
            pushStatus(loaderStatusEngine.emptyState(), opId);
          }
          return outcome;
        }
        return await openServerFallback(outcome.reason);
      } finally {
        node._iseqNativePickBusy = false;
        node.setNativePickBusy?.(false);
      }
    };

    const handleFileOrDropEntries = async (rawEntries, { isFolderSelection = false } = {}) => {
      const opId = beginOp();
      if (isStale(opId)) return;
      node.setBrowserDrawerActive?.(false);
      const gate = await awaitDestructiveGate("loader_replace");
      if (!gate.ok || isStale(opId)) return;
      pushStatus(loaderStatusEngine.loadingState(), opId);

      const includeSubfolders = getIncludeSubfoldersValue(true);
      const allImageEntries = loaderFileEngine
        .normalizeFileEntries(rawEntries)
        .filter((entry) => loaderFileEngine.isImageFile(entry.file));

      if (isFolderSelection) {
        node._iseqLastFolderEntries = allImageEntries;
      } else if (rawEntries?.length > 0) {
        node._iseqLastFolderEntries = null;
      }

      const imageEntries = sequenceEngine.filterEntriesBySubfolderRule(
        allImageEntries,
        includeSubfolders,
        isFolderSelection,
      );

      if (imageEntries.length === 0) {
        const scopedDirBefore = sequenceEngine.normalizePath(findWidgetValue("directory") || "");
        const hadPriorFolderCache =
          Array.isArray(node._iseqLastFolderEntries) && node._iseqLastFolderEntries.length > 0;
        if (!hadPriorFolderCache) {
          await resetSelectionScope();
          setDirectoryWidgetValue("", false);
        } else {
          node._iseqUploadedFiles = [];
          await setPendingClearRecord(null);
        }
        node._iseqSequenceRecord = null;
        node._iseqExplicitMismatch = null;
        node._iseqFolderWarning = NO_IMAGES_IN_FOLDER_TEXT;
        if (isFolderSelection && !includeSubfolders && allImageEntries.length > 0) {
          offerSubfolderReload(allImageEntries.length, () =>
            handleFileOrDropEntries(rawEntries, { isFolderSelection: true }),
          );
          // Folder entries stay in hand, so stale scoped copies can go now;
          // the button re-uploads instead of accumulating another copy.
          if (hadPriorFolderCache) {
            await cleanupUnreferencedScopedUploads(scopedDirBefore, [], opId);
          }
        } else {
          clearSubfolderReloadOffer();
        }
        node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({ sourceType: "local_path" });
        await writeLoaderSnapshotPayload({ sequence: null, pendingClear: null });
        syncDiagnostics();
        pushStatus(loaderStatusEngine.emptyState(), opId);
        dispatchSequenceChanged("empty_folder");
        return;
      }

      const probedEntries = await enrichEntriesWithDimensions(imageEntries, opId);
      if (isStale(opId)) return;

      const directPaths = probedEntries
        .map((e) => sequenceEngine.normalizePath(e.directPath || ""))
        .filter((path) => sequenceEngine.isLocalFilesystemPath(path));
      const commonDir = directPaths.length
        ? sequenceEngine.resolveCommonParentDir(directPaths)
        : "";
      // Only a folder selection has a source folder; individually picked
      // files stay folder-less even when a parent path is visible.
      const sourceFolder = isFolderSelection
        ? sequenceEngine.extractSelectedRootFolderName(probedEntries, []) ||
          (commonDir ? commonDir.split("/").filter(Boolean).pop() || "" : "")
        : "";
      const uploadScope = {
        workflowUid: readWorkflowUid(node.graph),
        nodeUid: readNodeUid(node, "loader"),
        nodeId: node.id,
        sourceFolder,
      };

      // Real local paths are read in place and never uploaded.
      if (!sequenceEngine.isRemoteEnvironment() && directPaths.length === probedEntries.length) {
        let rootDir = commonDir;
        if (isFolderSelection) {
          const first = probedEntries[0];
          const rel = sequenceEngine.normalizePath(first.relativePath || "");
          const direct = sequenceEngine.normalizePath(first.directPath || "");
          if (rel && direct.toLowerCase().endsWith(`/${rel.toLowerCase()}`)) {
            const parent = direct.slice(0, direct.length - rel.length).replace(/\/+$/, "");
            rootDir = parent ? `${parent}/${rel.split("/")[0]}` : rel.split("/")[0];
          }
        }
        if (rootDir) {
          try {
            const res = await requestListImages({
              dir: rootDir,
              types: findWidgetValue("file_types") || "all",
              subdirs: includeSubfolders,
              sort: findWidgetValue("sort_order") || "natural",
            });
            if (isStale(opId)) return;
            const outside = outsideRootsInfo(res);
            if (outside) {
              offerAddRoot(
                outside,
                () => handleFileOrDropEntries(rawEntries, { isFolderSelection }),
                opId,
              );
              return;
            }
            const scanned = filterVisibleEntries(
              Array.isArray(res?.items) && res.items.length > 0 ? res.items : res?.files,
            );
            const scannedPaths = new Set(
              scanned.map((ent) => sequenceEngine.getEntryPath(ent).toLowerCase()),
            );
            const exactSelection =
              scannedPaths.size === directPaths.length &&
              directPaths.every((path) => scannedPaths.has(path.toLowerCase()));
            if (scanned.length > 0 && (isFolderSelection || exactSelection)) {
              await resetSelectionScope();
              node._iseqSourceType = "local_path";
              setDirectoryWidgetValue(rootDir, false);
              node._iseqExplicitMismatch =
                typeof res.resolution_mismatch === "boolean" ? res.resolution_mismatch : null;
              await commitSnapshotAndNotify(
                sequenceEngine.buildSequenceSnapshot({
                  dir: rootDir,
                  total: scanned.length,
                  rawItems: scanned,
                  sourceType: "local_path",
                  sourceLabel: sourceFolder,
                }),
                opId,
                "native_dropped",
                { isFolderSelection, sourceLabel: sourceFolder },
              );
              return;
            }
          } catch (_) {
            // The server cannot read the client path, so the scoped upload below is the fallback.
          }
        }
      }

      const totalBytes = probedEntries.reduce((sum, ent) => sum + (ent.file?.size || 0), 0);
      const oversized = probedEntries.find((ent) => (ent.file?.size || 0) > 100 * 1024 * 1024);
      if (probedEntries.length > 2000 || oversized || totalBytes > 1024 * 1024 * 1024) {
        pushStatus(
          loaderStatusEngine.uploadFailedState(
            oversized
              ? `File exceeds the 100 MB upload limit: ${oversized.name}. Previous sequence kept.`
              : `Upload exceeds the server limit (2000 files / 1 GB total); ${probedEntries.length} files selected. Previous sequence kept.`,
          ),
          opId,
        );
        return;
      }
      const previousUploaded = [...node._iseqUploadedFiles];
      pushStatus(loaderStatusEngine.uploadingState(probedEntries.length), opId);
      try {
        const data = await requestUploadEntries(probedEntries, uploadScope);
        if (isStale(opId)) return;
        if (!data || data.ok === false) {
          pushStatus(loaderStatusEngine.uploadFailedState(data?.error || "Upload failed"), opId);
          return;
        }

        const rawUploadedList = Array.isArray(data.files)
          ? data.files
          : Array.isArray(data.uploaded)
            ? data.uploaded
            : [];
        if (data.truncated || rawUploadedList.length < probedEntries.length) {
          const limitText = data.limit ? ` Server limit: ${data.limit}.` : "";
          await requestDeleteUploadedFiles(rawUploadedList, uploadScope, "upload_incomplete_cleanup")
            .catch((err) => notifyUploadCleanupFailure({ error: err?.message }));
          pushStatus(
            loaderStatusEngine.uploadFailedState(
              `Upload incomplete: ${rawUploadedList.length} of ${probedEntries.length} files stored.${limitText} Previous sequence kept.`,
            ),
            opId,
          );
          return;
        }
        const rootFolderName =
          sequenceEngine.extractSelectedRootFolderName(probedEntries, rawUploadedList) ||
          sourceFolder;
        const filteredUploaded = sequenceEngine.filterUploadedPathsBySubfolderRule(
          rawUploadedList,
          includeSubfolders,
          isFolderSelection,
          rootFolderName,
        );
        const uniqueUploaded = Array.from(new Set(filterVisibleEntries(filteredUploaded)));

        await resetSelectionScope();
        node._iseqUploadedFiles = uniqueUploaded;
        node._iseqSourceType = "uploaded";
        node._iseqUploadScopeOwnerUid = uploadScope.workflowUid;

        const resolvedDir = sequenceEngine.resolveUploadedRootDirectory(
          typeof data.dir === "string" ? data.dir : "",
          probedEntries,
          uniqueUploaded,
          isFolderSelection,
        );
        if (resolvedDir) setDirectoryWidgetValue(resolvedDir, false);

        const cleanItems = filterVisibleEntries(data.items);
        if (cleanItems.length > 0 || uniqueUploaded.length > 0) {
          const baseClean = resolvedDir.replace(/\/+$/, "");
          const probeByName = new Map();
          for (const pe of probedEntries) {
            const k = sequenceEngine.normalizePath(pe.name).toLowerCase();
            if (k && pe.width && pe.height && !probeByName.has(k)) {
              probeByName.set(k, { width: pe.width, height: pe.height });
            }
          }

          const rawItems =
            cleanItems.length > 0
              ? cleanItems.map((ent, idx) => {
                  const baseItem = sequenceEngine.attachRootFolderToItem(
                    sequenceEngine.normalizeItem(ent, idx, "uploaded"),
                    rootFolderName,
                    baseClean,
                  );
                  const dim = probeByName.get(
                    sequenceEngine.normalizePath(baseItem.filename).toLowerCase(),
                  );
                  return dim && (!baseItem.width || !baseItem.height)
                    ? { ...baseItem, width: dim.width, height: dim.height }
                    : baseItem;
                })
              : uniqueUploaded.map((relPath, idx) => {
                  const normRel = sequenceEngine.normalizePath(relPath);
                  const parts = normRel.split("/").filter(Boolean);
                  const filename = parts.pop() || normRel;
                  const rootIdx = rootFolderName
                    ? parts.findIndex((seg) => seg.toLowerCase() === rootFolderName.toLowerCase())
                    : -1;
                  const subRelDir =
                    rootIdx >= 0 && rootIdx + 1 < parts.length
                      ? parts.slice(rootIdx + 1).join("/")
                      : "";
                  const itemDir = subRelDir ? `${baseClean}/${subRelDir}` : baseClean;
                  const dim = probeByName.get(filename.toLowerCase());
                  return {
                    index: idx,
                    path: itemDir ? `${itemDir}/${filename}` : normRel,
                    source_dir: itemDir,
                    filename,
                    source_type: "uploaded",
                    width: dim?.width ?? null,
                    height: dim?.height ?? null,
                  };
                });

          node._iseqExplicitMismatch =
            typeof data.resolution_mismatch === "boolean" ? data.resolution_mismatch : null;
          await commitSnapshotAndNotify(
            sequenceEngine.buildSequenceSnapshot({
              dir: resolvedDir,
              total: rawItems.length,
              rawItems,
              sourceType: "uploaded",
              sourceLabel: rootFolderName,
            }),
            opId,
            "uploaded",
            { isFolderSelection, sourceLabel: rootFolderName },
          );
        } else {
          await syncDataAndUI(
            probedEntries.length,
            DEFAULT_UPLOAD_RETRIES,
            "uploaded",
            null,
            opId,
            "uploaded",
            { isFolderSelection, sourceLabel: rootFolderName },
          );
        }
        // Only this workflow scope may be cleaned; a forked copy keeps the original.
        const staleUploaded = previousUploaded.filter(
          (path) =>
            !uniqueUploaded.includes(path) &&
            parseUploadScope(path)?.workflowUid === uploadScope.workflowUid,
        );
        if (staleUploaded.length > 0) {
          // Replacement already succeeded; stale-file cleanup is housekeeping.
          // A transient lock must not toast as if the swap failed: retry once
          // deferred, then leave it to orphan/startup cleanup, silently.
          const cleanStale = () =>
            requestDeleteUploadedFiles(staleUploaded, uploadScope, "upload_replace_stale");
          cleanStale().catch(() => {
            setTimeout(() => {
              cleanStale().catch((err) =>
                console.info(
                  `[ImageSequencer] stale upload cleanup deferred count=${staleUploaded.length} detail=${err?.message || err}`,
                ),
              );
            }, 5000);
          });
        }
      } catch (err) {
        if (!isStale(opId)) pushStatus(loaderStatusEngine.networkErrorState(err?.message), opId);
      }
    };

    node.onRescanClicked = () => {
      if (!node._iseqDisposed) {
        node._iseqRuntimeError = "";
        syncDataAndUI(0, 0, null, null, beginOp(), "rescanned");
      }
    };

    const clearClickedImpl = async () => {
      const opId = beginOp();
      if (isStale(opId)) return;
      node.setBrowserDrawerActive?.(false);
      pushStatus({ text: "Clearing...", tone: "info", title: "" }, opId);
      const gate = await awaitDestructiveGate("loader_clear");
      if (!gate.ok || isStale(opId)) {
        if (!isStale(opId)) pushStatus(loaderStatusEngine.restoredState(node._sequenceSnapshot), opId);
        return;
      }
      node._iseqReloadingSequence = false;

      const currentSeq = collectCurrentSequence(Date.now());
      const hasPayload = hasSequencePayload(currentSeq);
      const prevMarked = getPendingClearRecord();
      const workflowUid = readWorkflowUid(node.graph);
      const loaderUid = readNodeUid(node, "loader");
      const sequenceIsUpload = (seq) =>
        Boolean(seq) &&
        (seq.sourceType === "uploaded" || seq.source_kind === "upload" ||
          (Array.isArray(seq.uploadedFiles) && seq.uploadedFiles.length > 0) ||
          directoryInUploadScope(seq.directory, workflowUid, loaderUid));
      const scopeOwnerUid =
        parseUploadScope(currentSeq.directory || currentSeq.uploadedFiles?.[0] || "")?.workflowUid ||
        parseUploadScope(prevMarked?.sequence?.directory || prevMarked?.sequence?.uploadedFiles?.[0] || "")
          ?.workflowUid ||
        node._iseqUploadScopeOwnerUid ||
        "";
      // Adoption provisional scopes are owned; forked-from scopes are foreign.
      const adoptedFrom = node.graph?._iseqAdoptedFromWorkflowUid || "";
      const foreignUploadScope = Boolean(
        scopeOwnerUid && scopeOwnerUid !== workflowUid && scopeOwnerUid !== adoptedFrom,
      );
      const deleteWorkflowUid = foreignUploadScope ? workflowUid : scopeOwnerUid || workflowUid;
      const cleanupPlan = planLoaderClearUploadCleanup({
        hasPayload,
        hasPending: Boolean(prevMarked?.sequence),
        currentIsUpload: sequenceIsUpload(currentSeq),
        pendingIsUpload: sequenceIsUpload(prevMarked?.sequence),
        currentInOwnScope: directoryInUploadScope(currentSeq.directory, workflowUid, loaderUid),
        foreignUploadScope,
      });
      if (foreignUploadScope) {
        console.info(
          `[ImageSequencer] loader clear keeps foreign upload scope owner=${scopeOwnerUid} reason=foreign_scope_kept`,
        );
      }

      // Upload cleanup runs beside the snapshot write below, not before the
      // node visibly clears: serially awaiting it (then the snapshot write,
      // then the Queuer's duplicate section write) made Clear take seconds
      // in multi-node workflows. Returns an error sentence or "".
      const cleanupUploads = async () => {
        if (cleanupPlan.clearScope) {
          // Whole-scope deletion needs no file list, so a restored pending
          // sequence with an empty uploaded list still cleans its folder.
          const result = await clearLoaderUploadScopeEndpoint({
            workflowUid: deleteWorkflowUid,
            loaderUid,
            reason: `loader_clear_${cleanupPlan.reason}`,
            gate,
            node,
          });
          return result.ok ? "" : uploadCleanupFailureDetail(result);
        }
        if (
          hasPayload && prevMarked?.sequence &&
          sequenceIsUpload(prevMarked.sequence) && sequenceIsUpload(currentSeq)
        ) {
          // Both sequences share this scope; only the superseded files may go.
          const currentSet = new Set(
            (currentSeq.uploadedFiles || []).map((f) => String(f).replace(/\\/g, "/")),
          );
          const oldUploaded = (prevMarked.sequence.uploadedFiles || []).filter(
            (f) =>
              typeof f === "string" &&
              f.trim() &&
              !currentSet.has(f.trim().replace(/\\/g, "/")) &&
              [workflowUid, adoptedFrom].includes(parseUploadScope(f)?.workflowUid || workflowUid),
          );
          if (oldUploaded.length > 0 && validateDestructiveGate(node, gate)) {
            try {
              await requestDeleteUploadedFiles(
                oldUploaded,
                {
                  workflowUid: deleteWorkflowUid,
                  nodeUid: loaderUid,
                  nodeId: node.id,
                  sourceFolder: prevMarked.sequence.source_label || "",
                },
                "loader_clear_superseded_pending",
              );
            } catch (err) {
              notifyUploadCleanupFailure({ error: err?.message });
              return err?.message || "Failed to clean previous marked files";
            }
          }
        }
        return "";
      };

      const isSecondClear = !hasPayload && Boolean(prevMarked?.sequence);
      node._iseqClearedCount = hasPayload
        ? 1
        : isSecondClear
          ? 2
          : Math.max(1, (Number(node._iseqClearedCount) || 0) + 1);

      const nextPending = hasPayload
        ? { markedForDelete: true, markedAt: Date.now(), sequence: currentSeq }
        : null;

      // Clear the node itself first; cleanup/persistence finish behind the
      // Clearing... button state. A cleanup failure still surfaces as an
      // error status, and a further Clear retries the residual scope.
      cancelPendingMemberParamWrites(node, HUB_SECTIONS.LOADER);
      node._iseqApplyingSequence = true;
      try {
        node._iseqUploadedFiles = [];
        node._iseqSourceType = "local_path";
        node._iseqExplicitMismatch = null;
        node._iseqRuntimeError = "";
        node._iseqFolderWarning = "";
        node._iseqLastFolderEntries = null;
        node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({ sourceType: "local_path" });
        setDirectoryWidgetValue("", false);
        node._iseqSequenceRecord = null;
        if (isSecondClear) {
          clearStorageSequenceForNode(node);
        }
        syncDiagnostics();
      } finally {
        node._iseqApplyingSequence = false;
      }

      if (nextPending) {
        node._iseqPendingRecord = nextPending;
        node._iseqHubPendingClear = nextPending;
      } else {
        node._iseqPendingRecord = null;
        node._iseqHubPendingClear = null;
      }
      syncReloadButtonState();
      pushStatus(loaderStatusEngine.emptyState(), opId);
      dispatchSequenceChanged("cleared", {
        clearedCount: node._iseqClearedCount,
        isClearedPermanently: node.isClearedPermanently(),
        canReload: node.hasReloadableSequence(),
      });

      const [, cleanupError] = await Promise.all([
        writeLoaderSnapshotPayload({
          sequence: null,
          pendingClear: nextPending,
          clearedCount: node._iseqClearedCount,
        }),
        cleanupUploads(),
      ]);
      if (cleanupError && !isStale(opId)) {
        pushStatus(loaderStatusEngine.loadErrorState(cleanupError), opId);
      }
    };

    // One click, one Clear stage: a double dispatch must not delete twice.
    node.onClearClicked = async () => {
      if (node._iseqClearInFlight) return;
      node._iseqClearInFlight = true;
      node.setClearBusy?.(true);
      try {
        await clearClickedImpl();
      } finally {
        node._iseqClearInFlight = false;
        node.setClearBusy?.(false);
        syncReloadButtonState();
      }
    };

    node.onReloadSequenceClicked = async () => {
      const opId = beginOp();
      if (isStale(opId)) return false;
      const pending = getPendingClearRecord();
      if (!pending || !hasSequencePayload(pending.sequence)) {
        node._iseqReloadingSequence = false;
        syncReloadButtonState();
        return false;
      }

      node._iseqReloadingSequence = true;
      node._iseqPendingRecord = null;
      node._iseqHubPendingClear = null;
      node.setReloadAvailable?.(false);

      const restoredSeq = { ...pending.sequence, updatedAt: Date.now() };
      node._iseqClearedCount = 0;
      node._iseqSequenceRecord = restoredSeq;

      try {
        applySequenceToNode(restoredSeq);
        await writeLoaderSnapshotPayload({
          sequence: node._iseqSequenceRecord,
          pendingClear: null,
          clearedCount: 0,
        });
        if (isStale(opId)) return false;

        await syncDataAndUI(0, 0, restoredSeq.sourceType || null, restoredSeq, opId, "reloaded");
        return true;
      } finally {
        node._iseqReloadingSequence = false;
        if (!node._iseqDisposed) {
          syncReloadButtonState();
        }
      }
    };

    node.onFilesSelected = async (files, options = {}) => {
      if (!node._iseqDisposed) await handleFileOrDropEntries(files, options);
    };

    node.onItemsDropped = async (dataTransfer) => {
      if (node._iseqDisposed) return;
      try {
        const { entries, hasDirectory } = await loaderFileEngine.collectDroppedEntries(
          dataTransfer,
          getIncludeSubfoldersValue(true),
        );
        if (!node._iseqDisposed) {
          await handleFileOrDropEntries(entries, { isFolderSelection: hasDirectory });
        }
      } catch (err) {
        if (!node._iseqDisposed) {
          pushStatus(
            loaderStatusEngine.loadErrorState(
              `Could not read all dropped files: ${err?.message || err}. Nothing was loaded.`,
            ),
          );
        }
      }
    };

    const bus = getEventBus();
    const onCheckpointResumeNotify = async (ev) => {
      if (node._iseqDisposed) return;
      const detail = unwrapEnvelope(ev, node);
      if (!detail) return;
      const snapMeta = detail.loader || detail.checkpoint?.loader || detail;
      await node.coordinateCheckpointResume(snapMeta);
    };

    const onCheckpointClearNotify = async (ev) => {
      if (node._iseqDisposed) return;
      if (!unwrapEnvelope(ev, node)) return;
      // Reset keeps the Loader sequence and pending list.
      syncReloadButtonState();
      syncDiagnostics();
    };

    // Follow the current prompt: the Loader hands the whole prompt
    // sequence to the Queuer each frame and the Queuer wraps its index
    // into it, so the editor mirrors the dispatched frame from hub
    // events. Only the Loader wired to that Queuer's prompts input
    // follows; a sequence-only member Loader never moves. Pure view:
    // no parameter, snapshot, or save writes.
    const followEvents = [
      HUB_EVENTS.QUEUE_START, HUB_EVENTS.QUEUE_TICK, HUB_EVENTS.QUEUE_END,
      HUB_EVENTS.QUEUE_INTERRUPT, HUB_EVENTS.PROMPT_CLAIMED,
      HUB_EVENTS.HOLD_CHANGE, HUB_EVENTS.HOLD_RERUN,
      HUB_EVENTS.CHECKPOINT_CLEAR,
    ];
    const onFollowPromptEvent = (ev) => {
      if (node._iseqDisposed) return;
      // Silent pre-filter: events addressed to other members are not
      // this Loader's business and must not warn as dropped envelopes.
      const targets = ev?.detail?.targetNodeUids;
      if (Array.isArray(targets) && !targets.includes(readNodeUid(node))) return;
      const detail = unwrapEnvelope(ev, node);
      if (!detail) return;
      const frame = promptFollowFrame(ev?.type, detail);
      if (frame == null) return;
      const queuerNode = nodeById(node.graph, detail.nodeId);
      if (!queuerNode) return;
      const members = computeMembers(node.graph, queuerNode);
      if (members.promptLoader?.node !== node) return;
      node.followPromptEditor?.(frame);
    };

    bus?.addEventListener?.(HUB_EVENTS.CHECKPOINT_RESUME, onCheckpointResumeNotify);
    bus?.addEventListener?.(HUB_EVENTS.CHECKPOINT_CLEAR, onCheckpointClearNotify);
    for (const name of followEvents) bus?.addEventListener?.(name, onFollowPromptEvent);

    const outMethodW = findWidget(node, "output_method");
    if (outMethodW) {
      const origOutCb = outMethodW.callback;
      outMethodW.callback = function () {
        origOutCb?.apply(this, arguments);
        if (node._iseqDisposed) return;
        syncDiagnostics();
        publishLoaderTotalState("output_method_changed");
        if (node._iseqRestoreSettled && node._iseqSequenceRecord) {
          void persistSequenceNow(null, node._iseqOpSeq);
        }
      };
    }

    for (const widgetName of ["directory", "include_subfolders", "file_types", "sort_order"]) {
      const widget = findWidget(node, widgetName);
      if (!widget) continue;
      const origCallback = widget.callback;
      widget.callback = function () {
        origCallback?.apply(this, arguments);
        if (node._iseqDisposed || node._iseqApplyingSequence) return;
        const opId = beginOp();
        if (widgetName === "directory") {
          resetSelectionScope();
          node._iseqSourceType = "local_path";
          node._iseqLastFolderEntries = null;
        }
        if (
          widgetName === "include_subfolders" &&
          Array.isArray(node._iseqLastFolderEntries) &&
          node._iseqLastFolderEntries.length > 0
        ) {
          handleFileOrDropEntries(node._iseqLastFolderEntries, { isFolderSelection: true });
          return;
        }
        persistSequenceNow(null, opId).then(() => {
          if (!isStale(opId)) syncDataAndUI(0, 0, null, null, opId, `widget:${widgetName}`);
        });
      };
    }

    // Prompt sequence state for the editor panel and the Queuer count.
    node._iseqPromptFile = node._iseqPromptFile || node.properties?.iseqPromptFile || "";
    const promptDirValue = () =>
      sequenceEngine.normalizePath(findWidgetValue("prompt_directory") || "");
    const setPromptDirValue = (nextDir) => {
      const w = findWidget(node, "prompt_directory");
      if (!w) return;
      w.value = sequenceEngine.normalizePath(nextDir || "");
      // Member-param watcher persists it; not a user parameter rewrite.
      if (typeof w.callback === "function") w.callback(w.value);
    };
    const refreshPrompts = async () => {
      // Prompt folder only: never probe or adopt the image directory.
      const dir = promptDirValue();
      if (!dir && (node._iseqPromptItems || []).length > 0) {
        // Loaded prompts survive a folder cleared underneath the editor;
        // the explicit clear action empties the items itself first.
        return null;
      }
      if (!dir) {
        node._iseqPromptItems = [];
        node._iseqPromptTotal = 0;
        // Pending prompts show as empty; Reload/Clear stay usable on them.
        node.setPromptEditorState?.({ dir: "", promptFile: "", files: [], items: [], total: 0, error: "", warning: "", notice: "", pendingPrompt: Boolean(getPromptPending()) });
        return null;
      }
      const pendingAtStart = node._iseqPromptPending;
      const res = await coreApi.listPrompts(dir);
      if (node._iseqDisposed) return null;
      // A Clear (or folder change) while this read was in flight wins:
      // the stale result must not null the pending prompts or flip the
      // editor back to pendingPrompt:false, which left Reload disabled
      // after the first Clear. Re-run for the current state instead.
      if (promptDirValue() !== dir || node._iseqPromptPending !== pendingAtStart) {
        return refreshPrompts();
      }
      if (!res?.ok) {
        // A failed reload (e.g. an external edit broke the JSON) must
        // not unload prompts that are already loaded and in use: keep
        // items/total/files and surface a dismissible notice. Only a
        // first load with nothing usable is a blocking error.
        if ((node._iseqPromptItems || []).length > 0 || (node._iseqPromptTotal || 0) > 0) {
          node.setPromptEditorState?.({
            notice: res?.error || "Could not read prompt files; keeping the loaded prompts.",
          });
        } else {
          node.setPromptEditorState?.({
            dir, files: [], items: [], total: 0,
            error: res?.error || "Could not read prompt files.",
            warning: "", notice: "",
          });
        }
        return res;
      }
      node._iseqPromptItems = Array.isArray(res.items) ? res.items : [];
      node._iseqPromptTotal = Math.max(0, Math.floor(Number(res.total) || 0));
      // A successfully loaded folder wins over pending/permanent clear state.
      node._iseqPromptCleared = false;
      node._iseqPromptPending = null;
      // Checkpoint froze the prompt sequence; a changed/deleted JSON since
      // then must be visible, and the frozen count keeps Queuer total sane
      // until the files are restored (execution reads the folder live).
      const frozen = node._iseqFrozenPromptItems;
      let promptWarning = "";
      if (Array.isArray(frozen) && frozen.length > 0 &&
          JSON.stringify(frozen) !== JSON.stringify(node._iseqPromptItems)) {
        promptWarning = node._iseqPromptItems.length === 0
          ? `Prompt files missing since checkpoint (${frozen.length} frozen); restore them before resuming.`
          : `Prompt files changed since checkpoint (${frozen.length} frozen, ${node._iseqPromptItems.length} now); resume uses the current files.`;
        if (node._iseqPromptItems.length === 0) node._iseqPromptTotal = frozen.length;
      }
      node._iseqPromptWarning = promptWarning;
      node.setPromptEditorState?.({
        dir: res.dir || dir, promptFile: node._iseqPromptFile || "", files: res.files || [], items: res.items || [],
        total: Math.max(0, Math.floor(Number(res.total) || 0)),
        // Checkpoint mismatch / a bad sibling file is a persistent
        // warning, not a reason to disable the editor; a successful
        // reload also clears any transient failure notice.
        error: "",
        warning: res.error || promptWarning,
        notice: "",
        pendingPrompt: false,
      });
      syncDiagnostics();
      publishLoaderTotalState("prompts_refreshed");
      return res;
    };
    node._iseqRefreshPrompts = refreshPrompts;
    // Reload/flag restore: pending prompts become the loaded prompts
    // again; an already-loaded folder simply drops the pending copy.
    const restorePendingPrompts = async () => {
      const pending = getPromptPending();
      if (!pending || node._iseqDisposed) return false;
      if (promptDirValue() || (node._iseqPromptItems || []).length > 0) {
        node._iseqPromptPending = null;
        await refreshPrompts();
        return true;
      }
      node._iseqPromptPending = null;
      node._iseqPromptCleared = false;
      node._iseqPromptFile = pending.file || "";
      node.properties = node.properties || {};
      node.properties.iseqPromptFile = node._iseqPromptFile;
      node._iseqPromptItems = [...pending.items];
      node._iseqPromptTotal = pending.items.length;
      setPromptDirValue(pending.directory);
      cancelPendingMemberParamWrites(node, HUB_SECTIONS.LOADER);
      await refreshPrompts();
      syncDiagnostics();
      publishLoaderTotalState("prompts_reloaded");
      dispatchSequenceChanged("prompts_reloaded");
      await persistSequenceNow(null, node._iseqOpSeq);
      return true;
    };
    node.restorePendingPrompts = restorePendingPrompts;
    node.onPromptEditorAction = async (action, payload = {}) => {
      if (action === "refresh") {
        // Loaded prompts re-read disk as before; empty-after-Clear
        // restores the pending prompts on the explicit Reload click.
        const plan = planPromptReload({
          directory: promptDirValue(),
          items: node._iseqPromptItems || [],
          pending: getPromptPending(),
        });
        if (plan.action === "restore" && payload.restorePending) await restorePendingPrompts();
        else await refreshPrompts();
        return true;
      }
      if (action === "select-file") {
        node._iseqPromptFile = String(payload.file || "");
        node.properties = node.properties || {};
        node.properties.iseqPromptFile = node._iseqPromptFile;
        await persistSequenceNow(null, node._iseqOpSeq);
        return true;
      }
      if (action === "browse-dir") {
        return coreApi.browsePromptDir({ dir: payload.dir || "" });
      }
      if (action === "pick-dir") {
        const picked = sequenceEngine.normalizePath(payload.dir || "");
        if (!picked) return false;
        const gate = await awaitDestructiveGate("prompt_editor_folder_pick");
        if (!gate.ok) return false;
        setPromptDirValue(picked);
        await refreshPrompts();
        await persistSequenceNow(null, node._iseqOpSeq);
        dispatchSequenceChanged("prompt_folder_picked");
        return true;
      }
      if (action === "pick-new-file-folder") {
        // Folder-only native picker for the New prompt file dialog: it
        // only returns the chosen folder to fill the dialog field. The
        // loaded prompt folder, snapshot, and Queuer count change only
        // when the file is actually created there.
        if (sequenceEngine.isRemoteEnvironment()) {
          return { ok: false, error: "Native folder picker is unavailable for a remote ComfyUI; type the prompt folder instead." };
        }
        let outcome;
        try {
          outcome = decideNativePickOutcome(
            await requestNativePromptPick(payload.dir || promptDirValue(), "folder"),
          );
        } catch (err) {
          outcome = decideNativePickError(err);
        }
        if (outcome.action === "load" && outcome.dir) return { ok: true, dir: outcome.dir };
        if (outcome.action === "cancelled") return { ok: false, cancelled: true, error: "" };
        return { ok: false, error: outcome.reason || "Native folder picker is unavailable on this server; type the prompt folder instead." };
      }
      if (action === "select-folder") {
        // Native picker for the prompt folder only; the image directory
        // and sequence are untouched. Unavailable/remote falls back to
        // the expand editor directory tree, never the image drawer.
        if (sequenceEngine.isRemoteEnvironment()) return { action: "fallback" };
        let outcome;
        try {
          outcome = decideNativePickOutcome(await requestNativePromptPick(promptDirValue()));
        } catch (err) {
          outcome = decideNativePickError(err);
        }
        if (outcome.action === "load" && outcome.dir) {
          setPromptDirValue(outcome.dir);
          if (outcome.file) {
            node._iseqPromptFile = outcome.file;
            node.properties = node.properties || {};
            node.properties.iseqPromptFile = outcome.file;
          }
          await refreshPrompts();
          await persistSequenceNow(null, node._iseqOpSeq);
          dispatchSequenceChanged("prompt_folder_picked");
        }
        return outcome;
      }
      if (action === "clear-prompts") {
        // First Clear parks the prompts as pending (Prompts: 0; Reload or
        // the Queuer flag restores them); Clear again while pending is
        // permanent and never resurrects. JSON files stay on disk and a
        // saved checkpoint keeps its frozen copy untouched.
        const plan = planPromptClear({
          directory: promptDirValue(),
          file: node._iseqPromptFile || "",
          items: node._iseqPromptItems || [],
          pending: getPromptPending(),
        });
        if (plan.action === "noop") return { ok: true };
        node.setPromptEditorState?.({ notice: "Clearing loaded prompts..." });
        const gate = await awaitDestructiveGate("prompt_editor_clear");
        if (!gate.ok) {
          node.setPromptEditorState?.({ notice: "Restore has not settled yet; nothing was changed." });
          return { ok: false, error: "Restore has not settled yet; nothing was changed." };
        }
        const permanent = plan.action === "permanent";
        node._iseqPromptPending = permanent ? null : plan.pending;
        node._iseqPromptCleared = permanent;
        setPromptDirValue("");
        // The widget callback debounced a member-param section write; the
        // authoritative persist below supersedes it, so cancel the duplicate.
        cancelPendingMemberParamWrites(node, HUB_SECTIONS.LOADER);
        node._iseqPromptFile = "";
        node.properties = node.properties || {};
        node.properties.iseqPromptFile = "";
        node._iseqPromptItems = [];
        node._iseqPromptTotal = 0;
        node._iseqPromptWarning = "";
        // Strip active prompt fields from every in-memory record the
        // snapshot write falls back to, or the folder would resurrect;
        // pending fields ride only in the live section write itself.
        const strip = {
          prompt_directory: "", prompt_file: "", prompt_items: [],
          prompt_cleared: permanent,
          prompt_pending_clear: !permanent,
          pending_prompt_directory: permanent ? "" : plan.pending.directory,
          pending_prompt_file: permanent ? "" : plan.pending.file,
          pending_prompt_items: permanent ? [] : plan.pending.items,
        };
        if (node._iseqSequenceRecord) {
          node._iseqSequenceRecord = { ...node._iseqSequenceRecord, ...strip };
        }
        const pending = getPendingClearRecord();
        if (pending?.sequence) {
          const stripped = {
            ...pending,
            sequence: { ...pending.sequence, ...strip },
          };
          node._iseqHubPendingClear = stripped;
          node._iseqPendingRecord = stripped;
        }
        // Editor/Queuer clear immediately; the snapshot write finishes
        // behind them instead of gating the visible result.
        await refreshPrompts();
        syncDiagnostics();
        publishLoaderTotalState("prompts_cleared");
        dispatchSequenceChanged("prompts_cleared");
        await persistSequenceNow(null, node._iseqOpSeq);
        // The Clear owns the pending state until the user acts: if an
        // async sync overwrote it during the persist, restore it and
        // re-assert the editor so Reload/Clear stay active at once.
        if (!permanent && !getPromptPending()) node._iseqPromptPending = plan.pending;
        node.setPromptEditorState?.({
          dir: "", promptFile: "", files: [], items: [], total: 0,
          error: "", warning: "", notice: "",
          pendingPrompt: !permanent && Boolean(getPromptPending()),
        });
        return { ok: true, pending: !permanent };
      }
      if (action === "save") {
        const dir = promptDirValue();
        if (!dir) {
          node.setPromptEditorState?.({ notice: "Select a prompt folder first." });
          return { ok: false, error: "Select a prompt folder first." };
        }
        const res = await coreApi.writePrompts(dir, payload.file, payload.items || []);
        if (!res?.ok) {
          // Transient failure: loaded prompts and toolbar stay usable.
          node.setPromptEditorState?.({ notice: res?.error || "Save failed." });
          return { ok: false, error: res?.error || "Save failed." };
        }
        await refreshPrompts();
        await persistSequenceNow(null, node._iseqOpSeq);
        dispatchSequenceChanged("prompts_saved");
        return { ok: true };
      }
      if (action === "split-save") {
        const dir = promptDirValue();
        if (!dir) return { ok: false, error: "Select a prompt folder first." };
        const res = await coreApi.splitPrompts(dir, payload.file, payload.items || []);
        if (!res?.ok) {
          node.setPromptEditorState?.({ notice: res?.error || "Split failed." });
          return { ok: false, error: res?.error || "Split failed." };
        }
        const keep = (res.files || []).includes(payload.selectedFile)
          ? payload.selectedFile : (res.files || [])[0] || "";
        node._iseqPromptFile = keep;
        node.properties = node.properties || {};
        node.properties.iseqPromptFile = keep;
        await refreshPrompts();
        await persistSequenceNow(null, node._iseqOpSeq);
        dispatchSequenceChanged("prompts_split");
        return { ok: true, files: res.files || [], file: keep };
      }
      if (action === "join-save") {
        // Share one in-flight join: a duplicate Save must not send a
        // second request with the pre-join file list after the first
        // already collapsed the folder to prompts.json.
        if (node._iseqJoinSavePromise) return node._iseqJoinSavePromise;
        const runJoin = async () => {
          const dir = promptDirValue();
          if (!dir) return { ok: false, error: "Select a prompt folder first." };
          let res = await coreApi.joinPrompts(
            dir, payload.file, payload.items || [], payload.files || []);
          if (!res?.ok &&
              /at least two prompt files are needed to join/.test(res?.error || "")) {
            // Stale/duplicate request after a successful join: if the
            // folder is already just prompts.json, that is the asked
            // end state -- refresh (clearing the notice) and succeed
            // silently instead of warning in both editors.
            const refreshed = await refreshPrompts();
            const files = refreshed?.files || [];
            if (refreshed?.ok && files.length === 1 &&
                String(files[0]?.name || "").toLowerCase() === "prompts.json") {
              res = { ok: true, deleted: [] };
            }
          }
          if (!res?.ok) {
            node.setPromptEditorState?.({ notice: res?.error || "Join failed." });
            return { ok: false, error: res?.error || "Join failed." };
          }
          node._iseqPromptFile = "prompts.json";
          node.properties = node.properties || {};
          node.properties.iseqPromptFile = "prompts.json";
          await refreshPrompts();
          await persistSequenceNow(null, node._iseqOpSeq);
          dispatchSequenceChanged("prompts_joined");
          return { ok: true, file: "prompts.json", deleted: res.deleted || [] };
        };
        node._iseqJoinSavePromise = runJoin();
        try { return await node._iseqJoinSavePromise; }
        finally { node._iseqJoinSavePromise = null; }
      }
      if (action === "new-file") {
        const dir = sequenceEngine.normalizePath(payload.dir || "");
        if (!dir || !payload.file) return { ok: false, error: "Choose a prompt folder and file name." };
        const items = [];
        const res = await coreApi.writePrompts(dir, payload.file, items, {
          format: "multi",
          overwrite: payload.overwrite === true,
        });
        if (!res?.ok) {
          node.setPromptEditorState?.({ notice: res?.error || "Save failed." });
          return { ok: false, error: res?.error || "Save failed." };
        }
        setPromptDirValue(res.dir || dir);
        node._iseqPromptFile = res.file || payload.file;
        node.properties = node.properties || {};
        node.properties.iseqPromptFile = node._iseqPromptFile;
        await refreshPrompts();
        await persistSequenceNow(null, node._iseqOpSeq);
        dispatchSequenceChanged("prompt_file_created");
        return { ok: true, file: node._iseqPromptFile, dir: res.dir || dir };
      }
      if (action === "import") {
        const dir = promptDirValue();
        if (!dir) {
          node.setPromptEditorState?.({ notice: "Select a prompt folder first." });
          return { ok: false, error: "Select a prompt folder first." };
        }
        const res = await coreApi.importPrompts(dir, payload.text || "", payload.filename || "", payload.mode || "append");
        if (!res?.ok) {
          // Nothing was written; existing prompts stay loaded and the
          // toolbar stays enabled. The notice is dismissible and the
          // import dialog shows the same error for fix-and-retry.
          node.setPromptEditorState?.({ notice: res?.error || "Import failed." });
          return { ok: false, error: res?.error || "Import failed." };
        }
        await refreshPrompts();
        await persistSequenceNow(null, node._iseqOpSeq);
        dispatchSequenceChanged("prompts_imported");
        return { ok: true };
      }
      return false;
    };
    void refreshPrompts();

    attachMemberParamWatchers(node, HUB_SECTIONS.LOADER);
    node._iseqOnMemberParamsApplied = (section, applied) => {
      syncDiagnostics();
      if (Array.isArray(applied) && applied.includes("prompt_directory")) void refreshPrompts();
    };
    node._iseqSyncLoaderOutputGrey = () => scheduleLoaderOutputGrey(node);
    syncDiagnostics();
    scheduleLoaderOutputGrey(node);
    node._iseqLoaderInitTimer = setTimeout(() => {
      node._iseqLoaderInitTimer = null;
      if (!node._iseqDisposed) node._iseqRestoreLoaderSequence({ syncAfter: true });
    }, INIT_SYNC_DELAY_MS);

    node._iseqCleanupBusListeners = () => {
      bus?.removeEventListener?.(HUB_EVENTS.CHECKPOINT_RESUME, onCheckpointResumeNotify);
      bus?.removeEventListener?.(HUB_EVENTS.CHECKPOINT_CLEAR, onCheckpointClearNotify);
      for (const name of followEvents) bus?.removeEventListener?.(name, onFollowPromptEvent);
    };

    return ret;
  };

  nodeType.prototype.onRemoved = function () {
    this._iseqDisposed = true;
    this._iseqOpSeq = (this._iseqOpSeq || 0) + 1;
    if (this._iseqLoaderInitTimer) {
      clearTimeout(this._iseqLoaderInitTimer);
      this._iseqLoaderInitTimer = null;
    }
    for (const timer of this._iseqLoaderGreyTimers || []) clearTimeout(timer);
    this._iseqLoaderGreyTimers = null;
    this._iseqLoaderGreyObserver?.disconnect?.();
    this._iseqLoaderGreyObserver = null;
    this._iseqLoaderGreyObserverEl = null;
    if (this._iseqLoaderGreyWatchdog) clearInterval(this._iseqLoaderGreyWatchdog);
    this._iseqLoaderGreyWatchdog = null;
    this._iseqCleanupBusListeners?.();
    this._iseqCleanupBusListeners = null;
    this._iseqLoaderUiCleanup?.();
    this._iseqLoaderUiCleanup = null;
    this._iseqUIDOMBox?.destroy?.();
    origOnRemoved?.apply(this, arguments);
  };
}

export const registerLoader = registerLoaderLogic;
