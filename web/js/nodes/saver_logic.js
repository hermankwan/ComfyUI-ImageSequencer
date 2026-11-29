// web/js/nodes/saver_logic.js
// State merge, widget sync, and display field configuration layer for ImageSeqSaver.

import { setupSaverUI } from "./saver_ui.js";

const SAVER_CFG_STORAGE_PREFIX = "iseq_saver_fields_v1:";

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
  { key: "status_text", label: "Saved" },
  { key: "index", label: "Index" },
  { key: "counter", label: "Counter" },
  { key: "total_text", label: "Total" },
  { key: "skipped_count", label: "Skipped" },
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
  index: true,
  counter: false,
  total_text: true,
  skipped_count: false,
  overwrite_mode: true,
  format: false,
  quality: true,
  save_workflow: true,
  extra_info: false,
};

// --- Logic & Algorithm ---

function formatFileCountOrNA(count, naText = "n/a") {
  const num = Number(count);
  if (!Number.isFinite(num) || num <= 0) return naText;
  const n = Math.floor(num);
  return n === 1 ? "1 file" : `${n} files`;
}

function formatSavedDisplayText(rawStatus, count, naText = "n/a") {
  const s = String(rawStatus || "").trim();
  if (!s || /^n\/a$/i.test(s) || /^ready$/i.test(s)) {
    return formatFileCountOrNA(count, naText);
  }

  const stripped = s.replace(/^saved\s*:\s*/i, "").replace(/^saved\s+/i, "").trim();
  if (!stripped) {
    return formatFileCountOrNA(count, naText);
  }

  const matchSingle = stripped.match(/^(\d+)\s*files?(\(s\))?$/i);
  if (matchSingle) {
    return formatFileCountOrNA(Number(matchSingle[1]), naText);
  }

  return stripped
    .replace(/\b1\s*file\(s\)\b/gi, "1 file")
    .replace(/\b(\d+)\s*file\(s\)\b/gi, (_, num) => formatFileCountOrNA(Number(num), naText));
}

function buildDefaultItems(defs, enabledMap, fallbackMap) {
  const active = defs.filter(
    (d) => (enabledMap?.[d.key] ?? DEFAULT_ENABLED_MAP[d.key]) === true,
  );
  const chosen = active.length > 0 ? active : [defs[0]];
  return chosen.map((d) => ({
    key: d.key,
    label: d.label,
    value: fallbackMap[d.key] ?? "n/a",
  }));
}

const DEFAULT_IMAGE_ITEMS = buildDefaultItems(ALL_IMAGE_DEFS, DEFAULT_ENABLED_MAP, {});
const DEFAULT_STATUS_ITEMS = buildDefaultItems(ALL_STATUS_DEFS, DEFAULT_ENABLED_MAP, {
  status_text: "n/a",
  index: "0",
  total_text: "n/a",
  skipped_count: "0",
  counter: "0",
  overwrite_mode: "unique",
  quality: "95",
  save_workflow: "Disabled",
});

export class SaverStateEngine {
  unwrapPayload(message) {
    if (!message || typeof message !== "object") return {};
    if (message.output && typeof message.output === "object") {
      return { ...message.output, ...message };
    }
    return message;
  }

  readText(src, key) {
    const val = src?.[key];
    if (Array.isArray(val) && val.length > 0) return String(val[0] ?? "").trim();
    if (typeof val === "string") return val.trim();
    return "";
  }

  readCount(src, key, fallback = 0) {
    const raw = Array.isArray(src?.[key]) ? src[key][0] : src?.[key];
    const num = Number(raw);
    return Number.isFinite(num) && num >= 0 ? Math.floor(num) : fallback;
  }

  buildItemsFromConfig(fieldCfg, stateValues, naText) {
    const enabledMap =
      fieldCfg && fieldCfg.fields && typeof fieldCfg.fields === "object"
        ? fieldCfg.fields
        : DEFAULT_ENABLED_MAP;

    const pickList = (defs, fallbackItems) => {
      if (!enabledMap) {
        return fallbackItems.map((it) => ({
          ...it,
          value: stateValues[it.key] ?? it.value ?? naText,
        }));
      }
      const filtered = defs
        .filter((d) => enabledMap[d.key] === true)
        .map((d) => ({
          key: d.key,
          label: d.label,
          value: stateValues[d.key] ?? naText,
        }));
      return filtered.length > 0
        ? filtered
        : [
            {
              key: defs[0].key,
              label: defs[0].label,
              value: stateValues[defs[0].key] ?? naText,
            },
          ];
    };

    return {
      imageItems: pickList(ALL_IMAGE_DEFS, DEFAULT_IMAGE_ITEMS),
      statusItems: pickList(ALL_STATUS_DEFS, DEFAULT_STATUS_ITEMS),
    };
  }

  stateToFieldValues(state, naText) {
    const s = state || {};
    const totalSaved = Number(s.totalSaved) || 0;
    const savedCount = Number(s.savedCount) || 0;
    const indexVal = Number(s.index) || 0;
    const counterVal = Number(s.counter) || 0;
    const skippedVal = Number(s.skippedCount) || 0;
    const qualityVal =
      s.quality !== undefined && s.quality !== null ? String(s.quality) : "95";

    return {
      file_name: s.fileName || naText,
      file_type: s.fileType || naText,
      location: s.location || naText,
      full_path: s.fullPath || s.lastPath || naText,
      resolution: s.resolution || naText,
      file_size: s.fileSize || naText,
      created: s.created || naText,
      color_mode: s.colorMode || naText,
      status_text: formatSavedDisplayText(s.statusText, savedCount, naText),
      index: String(indexVal),
      counter: String(counterVal),
      total_text: s.totalText || formatFileCountOrNA(totalSaved, naText),
      skipped_count: String(skippedVal),
      overwrite_mode: s.overwriteMode || "unique",
      format: s.format || naText,
      quality: qualityVal,
      save_workflow: s.saveWorkflow || "Disabled",
      extra_info: s.extraInfo || naText,
    };
  }

  reapplyFieldConfig(prevState, fieldCfg) {
    const base = prevState || this.initialState(fieldCfg);
    const naText = fieldCfg?.na_text || base.naText || "n/a";
    const fieldValues = this.stateToFieldValues(base, naText);
    const { imageItems, statusItems } = this.buildItemsFromConfig(
      fieldCfg,
      fieldValues,
      naText,
    );

    return {
      ...base,
      naText,
      imageItems,
      statusItems,
    };
  }

  initialState(fieldCfg = null) {
    const naText = fieldCfg?.na_text || "n/a";
    const baseValues = {
      file_name: naText,
      file_type: naText,
      location: naText,
      full_path: naText,
      resolution: naText,
      file_size: naText,
      created: naText,
      color_mode: naText,
      status_text: naText,
      index: "0",
      counter: "0",
      total_text: naText,
      skipped_count: "0",
      overwrite_mode: "unique",
      format: naText,
      quality: "95",
      save_workflow: "Disabled",
      extra_info: naText,
    };
    const { imageItems, statusItems } = this.buildItemsFromConfig(
      fieldCfg,
      baseValues,
      naText,
    );

    return {
      naText,
      statusText: naText,
      savedCount: 0,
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
      index: 0,
      counter: 0,
      skippedCount: 0,
      totalText: naText,
      overwriteMode: "unique",
      format: naText,
      quality: 95,
      saveWorkflow: "Disabled",
      extraInfo: "",
      imageItems,
      statusItems,
    };
  }

  reduceExecutedState(prevState, message, fieldCfg = null) {
    const base = prevState || this.initialState(fieldCfg);
    const src = this.unwrapPayload(message);
    const naText =
      fieldCfg?.na_text || this.readText(src, "na_text") || base.naText || "n/a";

    const savedPath = (
      this.readText(src, "image_path") || this.readText(src, "text")
    ).replace(/\\/g, "/");
    const delta = this.readCount(src, "saved_count", 1);
    const nextIndex = this.readCount(src, "index", base.index ?? 0);
    const nextCounter = this.readCount(src, "counter", base.counter ?? 0);
    const nextSkipped = this.readCount(src, "skipped_count", base.skippedCount ?? 0);
    const nextQuality = this.readCount(src, "quality", base.quality ?? 95);
    const isRestart = nextIndex === 0 && (Number(base.index) || 0) > 0;
    const nextTotalSaved = (isRestart ? 0 : Number(base.totalSaved) || 0) + delta;
    const nextTotalText = formatFileCountOrNA(nextTotalSaved, naText);

    const rawStatus = this.readText(src, "status_text");
    const statusText = formatSavedDisplayText(rawStatus, delta, naText);
    const fileName = this.readText(src, "file_name") || base.fileName || naText;
    const fileType = this.readText(src, "file_type") || base.fileType || naText;
    const location = (
      this.readText(src, "location") ||
      base.location ||
      naText
    ).replace(/\\/g, "/");
    const fullPath = (
      this.readText(src, "full_path") ||
      savedPath ||
      base.fullPath ||
      naText
    ).replace(/\\/g, "/");
    const resolution = this.readText(src, "resolution") || base.resolution || naText;
    const fileSize = this.readText(src, "file_size") || base.fileSize || naText;
    const created = this.readText(src, "created") || base.created || naText;
    const colorMode = this.readText(src, "color_mode") || base.colorMode || naText;
    const overwriteMode =
      this.readText(src, "overwrite_mode") || base.overwriteMode || naText;
    const format = this.readText(src, "format") || base.format || naText;
    const saveWorkflow =
      this.readText(src, "save_workflow") || base.saveWorkflow || "Disabled";
    const extraInfo = this.readText(src, "extra_info") || base.extraInfo || "";

    const { imageItems, statusItems } = this.buildItemsFromConfig(
      fieldCfg,
      {
        file_name: fileName,
        file_type: fileType,
        location,
        full_path: fullPath,
        resolution,
        file_size: fileSize,
        created,
        color_mode: colorMode,
        status_text: statusText,
        index: String(nextIndex),
        counter: String(nextCounter),
        total_text: nextTotalText,
        skipped_count: String(nextSkipped),
        overwrite_mode: overwriteMode,
        format,
        quality: String(nextQuality),
        save_workflow: saveWorkflow,
        extra_info: extraInfo || naText,
      },
      naText,
    );

    return {
      naText,
      statusText,
      savedCount: delta,
      totalSaved: nextTotalSaved,
      fileName,
      fileType,
      location,
      fullPath,
      lastPath: savedPath || base.lastPath || "",
      resolution,
      fileSize,
      created,
      colorMode,
      index: nextIndex,
      counter: nextCounter,
      skippedCount: nextSkipped,
      totalText: nextTotalText,
      overwriteMode,
      format,
      quality: nextQuality,
      saveWorkflow,
      extraInfo,
      imageItems,
      statusItems,
    };
  }
}

// --- Node Control ---

const saverEngine = new SaverStateEngine();

function getResolvedNodeId(node) {
  if (!node || node.id === undefined || node.id === null) return null;
  const raw = String(node.id).trim();
  if (!raw || raw === "-1") return null;
  const num = Number(raw);
  if (Number.isFinite(num) && num < 0) return null;
  return raw;
}

function getSaverNodeKey(node) {
  const resolvedId = getResolvedNodeId(node);
  return resolvedId ? `saver:${resolvedId}` : "saver:default";
}

function readLocalSaverConfig(key) {
  if (typeof window === "undefined" || !window.localStorage || !key) return null;
  try {
    const raw = window.localStorage.getItem(`${SAVER_CFG_STORAGE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (_) {
    return null;
  }
}

function writeLocalSaverConfig(key, cfg) {
  if (typeof window === "undefined" || !window.localStorage || !key || !cfg) return;
  try {
    window.localStorage.setItem(
      `${SAVER_CFG_STORAGE_PREFIX}${key}`,
      JSON.stringify(cfg),
    );
  } catch (_) {}
}

async function fetchSaverFieldConfig(nodeKey) {
  const resp = await fetch("/iseq/saver_infofields", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "ensure", node_key: nodeKey }),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  return data && data.ok && data.config && typeof data.config === "object"
    ? data.config
    : null;
}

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
  const origOnRemoved = nodeType.prototype.onRemoved;

  const renderNodeState = (node) => {
    if (!node || node._iseqSaverDisposed) return;
    if (typeof node.renderSaverUI === "function") {
      node.renderSaverUI(node._saverState);
    }
  };

  const syncFromWidgets = (node) => {
    if (!node || node._iseqSaverDisposed || !Array.isArray(node.widgets)) return;
    if (!node._saverState) {
      node._saverState = saverEngine.initialState(node._iseqSaverFieldCfg);
    }

    const getWidgetVal = (name, fallback) => {
      const w = node.widgets.find((item) => item && item.name === name);
      return w !== undefined ? w.value : fallback;
    };

    const rawQuality = Number(getWidgetVal("quality", node._saverState.quality ?? 95));
    const nextQuality = Number.isFinite(rawQuality)
      ? Math.max(1, Math.min(100, Math.floor(rawQuality)))
      : (node._saverState.quality ?? 95);

    const saveWfBool = Boolean(
      getWidgetVal("save_workflow", node._saverState.saveWorkflow === "Enabled"),
    );
    const nextSaveWorkflow = saveWfBool ? "Enabled" : "Disabled";

    const nextOverwriteMode = String(
      getWidgetVal("overwrite_mode", node._saverState.overwriteMode || "unique"),
    );

    const rawIndex = Number(getWidgetVal("index", node._saverState.index ?? 0));
    const nextIndex =
      Number.isFinite(rawIndex) && rawIndex >= 0
        ? Math.floor(rawIndex)
        : (node._saverState.index ?? 0);

    const rawCounter = Number(getWidgetVal("counter", node._saverState.counter ?? 0));
    const nextCounter =
      Number.isFinite(rawCounter) && rawCounter >= 0
        ? Math.floor(rawCounter)
        : (node._saverState.counter ?? 0);

    const rawFmt = String(getWidgetVal("format", "")).trim().toLowerCase();
    const nextFormat =
      rawFmt && rawFmt !== "original"
        ? rawFmt.toUpperCase()
        : (node._saverState.format || "n/a");

    const naText =
      node._iseqSaverFieldCfg?.na_text || node._saverState.naText || "n/a";
    const updatedState = {
      ...node._saverState,
      quality: nextQuality,
      saveWorkflow: nextSaveWorkflow,
      overwriteMode: nextOverwriteMode,
      index: nextIndex,
      counter: nextCounter,
      format: nextFormat,
    };

    const fieldValues = saverEngine.stateToFieldValues(updatedState, naText);
    const { imageItems, statusItems } = saverEngine.buildItemsFromConfig(
      node._iseqSaverFieldCfg,
      fieldValues,
      naText,
    );

    node._saverState = {
      ...updatedState,
      imageItems,
      statusItems,
    };
    renderNodeState(node);
  };

  const bindWidgetAutoSync = (node) => {
    if (!node || !Array.isArray(node.widgets) || node._iseqSaverWidgetsBound) return;
    node._iseqSaverWidgetsBound = true;

    for (const w of node.widgets) {
      if (!w) continue;
      const origCb = w.callback;
      w.callback = function () {
        const res = origCb ? origCb.apply(this, arguments) : undefined;
        syncFromWidgets(node);
        return res;
      };
    }

    syncFromWidgets(node);
  };

  const syncSaverConfigForNode = (
    node,
    { force = false, preserveState = true } = {},
  ) => {
    if (!node || node._iseqSaverDisposed) return Promise.resolve(null);
    const resolvedId = getResolvedNodeId(node);
    const nextKey = getSaverNodeKey(node);

    if (!resolvedId && !force) {
      return Promise.resolve(null);
    }

    if (
      !force &&
      node._iseqSaverSyncedKey === nextKey &&
      node._iseqSaverFieldCfg
    ) {
      return Promise.resolve(node._iseqSaverFieldCfg);
    }

    node._iseqSaverSyncedKey = nextKey;

    const cachedCfg =
      node.properties?.iseq_saver_config || readLocalSaverConfig(nextKey) || null;
    if (cachedCfg && !node._iseqSaverFieldCfg) {
      node._iseqSaverFieldCfg = cachedCfg;
      node._saverState = preserveState
        ? saverEngine.reapplyFieldConfig(node._saverState, cachedCfg)
        : saverEngine.initialState(cachedCfg);
      renderNodeState(node);
      syncFromWidgets(node);
    }

    return fetchSaverFieldConfig(nextKey)
      .then((serverCfg) => {
        if (!serverCfg || node._iseqSaverDisposed || !node.graph) return null;
        const currentKey = getSaverNodeKey(node);
        if (currentKey !== nextKey) {
          return syncSaverConfigForNode(node, { force: true, preserveState });
        }
        node._iseqSaverFieldCfg = serverCfg;
        node.properties = node.properties || {};
        node.properties.iseq_saver_config = serverCfg;
        writeLocalSaverConfig(nextKey, serverCfg);
        node._saverState = preserveState
          ? saverEngine.reapplyFieldConfig(node._saverState, serverCfg)
          : saverEngine.initialState(serverCfg);
        renderNodeState(node);
        syncFromWidgets(node);
        return serverCfg;
      })
      .catch(() => null);
  };

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;

    if (node._iseqSaverLogicInitialized) return ret;
    node._iseqSaverLogicInitialized = true;
    node._iseqSaverDisposed = false;
    node._iseqSaverSyncedKey = null;

    node.properties = node.properties || {};
    const initKey = getSaverNodeKey(node);
    const cachedCfg =
      node.properties.iseq_saver_config || readLocalSaverConfig(initKey) || null;
    node._iseqSaverFieldCfg = cachedCfg;
    node._saverState = saverEngine.initialState(cachedCfg);

    node.refreshSaverConfig = () =>
      syncSaverConfigForNode(node, { force: true, preserveState: true });

    node.onSaverAction = (actionName, _payload = null) => {
      if (node._iseqSaverDisposed) return;
      if (actionName === "refresh_config") {
        node.refreshSaverConfig();
        return;
      }
      renderNodeState(node);
    };

    renderNodeState(node);
    bindWidgetAutoSync(node);

    queueMicrotask(() => {
      if (node._iseqSaverDisposed) return;
      bindWidgetAutoSync(node);
      syncSaverConfigForNode(node, { preserveState: false });
    });
    node._iseqSaverIdSyncTimer = setTimeout(() => {
      node._iseqSaverIdSyncTimer = null;
      if (node._iseqSaverDisposed) return;
      bindWidgetAutoSync(node);
      syncSaverConfigForNode(node, { preserveState: false });
    }, 80);

    return ret;
  };

  nodeType.prototype.getExtraMenuOptions = function (_canvas, options) {
    if (origGetExtraMenuOptions) {
      origGetExtraMenuOptions.apply(this, arguments);
    }
    const node = this;
    if (Array.isArray(options)) {
      options.push({
        content: "Refresh Info Fields Config",
        callback: () => {
          node.refreshSaverConfig?.();
        },
      });
    }
  };

  nodeType.prototype.onConfigure = function () {
    const retCfg = origOnConfigure ? origOnConfigure.apply(this, arguments) : undefined;
    if (this._iseqSaverDisposed) return retCfg;
    bindWidgetAutoSync(this);
    syncFromWidgets(this);
    syncSaverConfigForNode(this, { preserveState: true });
    return retCfg;
  };

  nodeType.prototype.onExecuted = function (message) {
    const retExec = origOnExecuted ? origOnExecuted.apply(this, arguments) : undefined;
    const node = this;
    if (node._iseqSaverDisposed) return retExec;

    node._saverState = saverEngine.reduceExecutedState(
      node._saverState,
      message,
      node._iseqSaverFieldCfg,
    );

    renderNodeState(node);

    return retExec;
  };

  nodeType.prototype.onRemoved = function () {
    this._iseqSaverDisposed = true;
    if (this._iseqSaverIdSyncTimer) {
      clearTimeout(this._iseqSaverIdSyncTimer);
      this._iseqSaverIdSyncTimer = null;
    }
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}

export const registerSaver = registerSaverLogic;