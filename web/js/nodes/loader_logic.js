// © 2026 Herman Kwan | Released under the MIT License
// web/js/nodes/loader_logic.js
// Engine and controller layer for ImageSeqLoader: sequence state and member snapshot sync.
// @layer engine+controller
// @version v1.0.5.20261223.3 | @date 2026-12-23 | clearer subfolder warning wording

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
  planCheckpointLoaderRestore,
  planLoaderClearUploadCleanup,
  planUnreferencedUploadCleanup,
  uploadCleanupFailureDetail,
} from "../core/snapshot.js";
import {
  canConnectLoaderOutput,
  computeMembers,
  connectedLoaderSlot,
  isMemberNode,
  loaderOutputDisabledState,
  memberTargetUids,
} from "../core/membership.js";
import { decideNativePickError, decideNativePickOutcome } from "./loader_pick.js";
import {
  captureLegacyLoaderProperties,
  sequenceUsesLegacyUpload,
} from "../core/legacy.js";
import { setupLoaderUI } from "./loader_ui.js";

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

  buildSequenceSnapshot({ dir = "", total = 0, rawItems = [], sourceType = "local_path" } = {}) {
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
      if (scope?.sourceFolder) return scope.sourceFolder;
      if (parts[0] === "iseq" && /^n\d+$/.test(parts[1] || "") && parts.length >= 4) {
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
    if (scopeIdx >= 0 && parts.length - scopeIdx >= 5) {
      return parts.length - scopeIdx === 5;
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
      };
    }
    const orig = node._iseqLoaderSlotOrigColors[name];
    const disabled = state[name];
    const next = {
      disabled: disabled ? true : orig.disabled,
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
      const matches = rows.filter((row) => {
        const declared = row.dataset?.slotName || row.getAttribute?.("data-slot-name");
        if (declared) return String(declared).toUpperCase() === name;
        return new RegExp(`(^|[^a-z0-9_])${name}([^a-z0-9_]|$)`).test(
          String(row.textContent || ""),
        );
      });
      if (matches.length !== 1) continue;
      const row = matches[0];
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
    const matches = rows.filter((row) => {
      const declared = row.dataset?.slotName || row.getAttribute?.("data-slot-name");
      if (declared) return String(declared).toUpperCase() === name;
      return new RegExp(`(^|[^a-z0-9_])${name}([^a-z0-9_]|$)`).test(
        String(row.textContent || ""),
      );
    });
    if (matches.length !== 1) continue;
    if ((matches[0].style.opacity === "0.45") !== disabled) return true;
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
    if (!loaderGreyDrifted(node, nodeEl)) return;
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
function scheduleLoaderOutputGrey(node) {
  syncLoaderOutputGrey(node);
  for (const timer of node._iseqLoaderGreyTimers || []) clearTimeout(timer);
  node._iseqLoaderGreyTimers = [0, 50, 250, 1000].map((ms) =>
    setTimeout(() => {
      if (!node._iseqDisposed) syncLoaderOutputGrey(node);
    }, ms),
  );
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

  nodeType.prototype.onConfigure = function (info) {
    // Positional widget values rotate to output_method-first before the
    // host assigns them, so legacy values land on their named widgets.
    migrateLoaderWidgetValues(info);
    const ret = origOnConfigure ? origOnConfigure.apply(this, arguments) : undefined;
    // Legacy IMAGE-first outputs remap by name onto SEQUENCE, IMAGE,
    // TOTAL, DIRECTORY before grey sync reads the rows.
    migrateLegacyInterface(this, "ImageSeqLoader", info);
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
          source_label:
            snap.source_label || snap.sourceLabel || extraDetail.sourceLabel ||
            dir.split("/").filter(Boolean).pop() || "",
          sourceLabel:
            snap.source_label || snap.sourceLabel || extraDetail.sourceLabel ||
            dir.split("/").filter(Boolean).pop() || "",
          canReload,
          isClearedPermanently: !canReload && total === 0 && !dir,
          reason,
          ...extraDetail,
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

    // Timer sibling link reads this directly; it is not member or snapshot state.
    const publishLoaderTotalState = (reason = "updated", dispatch = true) => {
      const snap = node._sequenceSnapshot || sequenceEngine.buildSequenceSnapshot();
      const pending = getPendingClearRecord();
      const state = {
        nodeId: node.id,
        nodeUid: readNodeUid(node, "loader"),
        total: Math.max(0, Math.floor(Number(snap.total) || 0)),
        outputMethod: String(findWidgetValue("output_method") || "sequence").toLowerCase(),
        directory: snap.directory || "",
        sourceType: snap.sourceType || node._iseqSourceType || "local_path",
        hasActiveSequence: Boolean(snap.directory) || (Number(snap.total) || 0) > 0,
        pending: Boolean(pending?.sequence),
        canReload: Boolean(pending?.sequence),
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
        if (!effectiveSeq && !effectivePending) {
          // Empty state is a legal write; the clear must land on disk.
          await writeSnapshotSectionState(node, HUB_SECTIONS.LOADER, uid, {}, node);
          return;
        }
        const source = effectivePending?.sequence || effectiveSeq || {};
        const entry = normalizeLoaderSection({
          ...source,
          files: source.items?.length ? source.items : source.files || source.uploadedFiles || [],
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
            { workflowUid, nodeUid: loaderUid, nodeId: node.id, sourceFolder: dir.split("/").filter(Boolean).pop() || "" },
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

      const combinedError = [
        node._iseqRuntimeError,
        node._iseqFolderWarning,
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
          overrides.sourceLabel ||
          overrides.source_label ||
          snap?.source_label ||
          prev.source_label ||
          sequenceEngine.normalizePath(snap?.directory || "").split("/").filter(Boolean).pop() ||
          "",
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
      if (!expected) return mismatch();
      const planFor = (active, pending) => planCheckpointLoaderRestore(
        { loaders: { [nodeUid]: expected } },
        [{ nodeUid, active, pending }],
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
      if (plan.decisions[0]?.source === "active") {
        syncSubfoldersToWidget();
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
        node._sequenceSnapshot = sequenceEngine.buildSequenceSnapshot({ sourceType: "local_path" });
        pushStatus(loaderStatusEngine.emptyState(), opId);
        dispatchSequenceChanged(notifyReason, extraDetail);
        settleRestore();
        return;
      }
      captureLegacyLoaderState(node);
      const hubSeq = hubSection && (hubSection.files?.length || hubSection.directory)
        ? loaderSectionToSequence(hubSection)
        : null;
      const legacySeq = node._iseqLegacySequence || null;
      const legacyPending = normalizePendingRecord(node._iseqLegacyPending);
      node._iseqLegacySequence = null;
      node._iseqLegacyPending = null;
      const chosen = hubSeq && hasSequencePayload(hubSeq)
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
      const sourceFolder =
        sequenceEngine.extractSelectedRootFolderName(probedEntries, []) ||
        (commonDir ? commonDir.split("/").filter(Boolean).pop() || "" : "");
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

    node.onClearClicked = async () => {
      const opId = beginOp();
      if (isStale(opId)) return;
      node.setBrowserDrawerActive?.(false);
      const gate = await awaitDestructiveGate("loader_clear");
      if (!gate.ok || isStale(opId)) return;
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
        if (!result.ok) {
          if (!isStale(opId)) {
            pushStatus(loaderStatusEngine.loadErrorState(uploadCleanupFailureDetail(result)), opId);
          }
          return;
        }
      } else if (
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

      const isSecondClear = !hasPayload && Boolean(prevMarked?.sequence);
      node._iseqClearedCount = hasPayload
        ? 1
        : isSecondClear
          ? 2
          : Math.max(1, (Number(node._iseqClearedCount) || 0) + 1);

      const nextPending = hasPayload
        ? { markedForDelete: true, markedAt: Date.now(), sequence: currentSeq }
        : null;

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
      await writeLoaderSnapshotPayload({
        sequence: null,
        pendingClear: nextPending,
        clearedCount: node._iseqClearedCount,
      });
      if (isStale(opId)) return;

      pushStatus(loaderStatusEngine.emptyState(), opId);
      dispatchSequenceChanged("cleared", {
        clearedCount: node._iseqClearedCount,
        isClearedPermanently: node.isClearedPermanently(),
        canReload: node.hasReloadableSequence(),
      });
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

    bus?.addEventListener?.(HUB_EVENTS.CHECKPOINT_RESUME, onCheckpointResumeNotify);
    bus?.addEventListener?.(HUB_EVENTS.CHECKPOINT_CLEAR, onCheckpointClearNotify);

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

    attachMemberParamWatchers(node, HUB_SECTIONS.LOADER);
    node._iseqOnMemberParamsApplied = () => syncDiagnostics();
    syncDiagnostics();
    scheduleLoaderOutputGrey(node);
    node._iseqLoaderInitTimer = setTimeout(() => {
      node._iseqLoaderInitTimer = null;
      if (!node._iseqDisposed) node._iseqRestoreLoaderSequence({ syncAfter: true });
    }, INIT_SYNC_DELAY_MS);

    node._iseqCleanupBusListeners = () => {
      bus?.removeEventListener?.(HUB_EVENTS.CHECKPOINT_RESUME, onCheckpointResumeNotify);
      bus?.removeEventListener?.(HUB_EVENTS.CHECKPOINT_CLEAR, onCheckpointClearNotify);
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
    this._iseqCleanupBusListeners?.();
    this._iseqCleanupBusListeners = null;
    this._iseqLoaderUiCleanup?.();
    this._iseqLoaderUiCleanup = null;
    this._iseqUIDOMBox?.destroy?.();
    origOnRemoved?.apply(this, arguments);
  };
}

export const registerLoader = registerLoaderLogic;
