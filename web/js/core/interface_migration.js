// © 2026 Herman Kwan | Released under the MIT License
// web/js/core/interface_migration.js
// Legacy slot migration: removed IMAGE_PATH, directory rename, mixed Queuer slots, Loader output order, Saver order, Timer total rename.
// @layer core
// @version v1.1.1.20261228.1 | @date 2026-12-28 | Saver order/date_override and Timer total_counts migration

import { applyQueuerSlotLabels, queuerSlotInputLabel } from "./membership.js";

// New output order per node; a legacy name absent here was removed and its
// links are dropped, never rebound onto a different slot by index. Loader
// order is SEQUENCE, IMAGE, DIRECTORY, PROMPTS, TOTAL and Queuer order is
// IMAGE_1..5, PROMPT, INDEX, MAX_TOTAL; legacy workflows carry other
// orders, so their links remap by serialized output name.
export const LEGACY_OUTPUT_MAPS = Object.freeze({
  ImageSeqLoader: Object.freeze({
    SEQUENCE: 0, IMAGE: 1, DIRECTORY: 2, PROMPTS: 3, TOTAL: 4,
  }),
  ImageSeqQueuer: Object.freeze({
    IMAGE_1: 0, IMAGE_2: 1, IMAGE_3: 2, IMAGE_4: 3, IMAGE_5: 4, PROMPT: 5, INDEX: 6, MAX_TOTAL: 7,
  }),
  ImageSeqViewer: Object.freeze({ IMAGE: 0 }),
  ImageSeqSaver: Object.freeze({ IMAGE: 0, REPORT: 1 }),
});

const NEW_OUTPUT_NAMES = Object.freeze({
  ImageSeqLoader: Object.freeze(["SEQUENCE", "IMAGE", "DIRECTORY", "PROMPTS", "TOTAL"]),
  ImageSeqQueuer: Object.freeze(["IMAGE_1", "IMAGE_2", "IMAGE_3", "IMAGE_4", "IMAGE_5", "PROMPT", "INDEX", "MAX_TOTAL"]),
  ImageSeqViewer: Object.freeze(["IMAGE"]),
  ImageSeqSaver: Object.freeze(["IMAGE", "REPORT"]),
});

const NEW_OUTPUT_TYPES = Object.freeze({
  SEQUENCE: "STRING", IMAGE: "IMAGE", TOTAL: "INT", DIRECTORY: "STRING", PROMPTS: "STRING",
  IMAGE_1: "IMAGE", IMAGE_2: "IMAGE", IMAGE_3: "IMAGE", IMAGE_4: "IMAGE", IMAGE_5: "IMAGE",
  INDEX: "INT", MAX_TOTAL: "INT", PROMPT: "STRING", REPORT: "STRING",
});

// Our own grey mark from the retired Queuer pair grey and the Loader
// inactive-output grey; migration clears it, live sync re-applies it.
const SLOT_GREY_COLOR = "#4a4a4a";

function clearGreyMarks(slot) {
  if (!slot || typeof slot !== "object") return false;
  let changed = false;
  for (const key of ["color_on", "color_off"]) {
    if (slot[key] === SLOT_GREY_COLOR) { delete slot[key]; changed = true; }
  }
  if (changed && slot.disabled === true) delete slot.disabled;
  return changed;
}

const linkIdsOf = (slot) => (Array.isArray(slot?.links) ? slot.links.filter((id) => id != null) : []);

// Plan from the serialized output names: link id -> new origin slot, or
// null for a removed output. Returns null when already in the new layout.
export function planLegacyOutputMigration(nodeTypeName, serializedOutputs) {
  const map = LEGACY_OUTPUT_MAPS[nodeTypeName];
  const names = NEW_OUTPUT_NAMES[nodeTypeName];
  if (!map || !names || !Array.isArray(serializedOutputs)) return null;
  const oldNames = serializedOutputs.map((slot) => String(slot?.name || ""));
  if (oldNames.length === names.length && oldNames.every((name, i) => name === names[i])) {
    return null;
  }
  const isLoaderReorder = nodeTypeName === "ImageSeqLoader" &&
    oldNames.length === names.length &&
    oldNames.every((name) => Object.prototype.hasOwnProperty.call(map, name));
  const isKnownSubset = oldNames.length > 0 &&
    oldNames.every((name) => Object.prototype.hasOwnProperty.call(map, name));
  if (!isLoaderReorder && !isKnownSubset &&
      !oldNames.some((name) => name.startsWith("IMAGE_PATH"))) return null;
  const remap = new Map();
  serializedOutputs.forEach((slot) => {
    const name = String(slot?.name || "");
    const target = Object.prototype.hasOwnProperty.call(map, name) ? map[name] : null;
    for (const id of linkIdsOf(slot)) remap.set(id, target);
  });
  return { remap, names: [...names] };
}

function graphLinkEntries(graph) {
  const links = graph?.links;
  if (!links) return [];
  if (links instanceof Map) return [...links.values()];
  if (Array.isArray(links)) return links;
  return Object.values(links);
}

function linkIdOf(link) {
  return Array.isArray(link) ? link[0] : link?.id;
}

// Apply a planned migration once graph links exist: remap origin slots by
// link id, drop removed-output links, rebuild the output rows by name.
// Idempotent; safe to call again after configure settles.
export function applyLegacyOutputMigration(node, plan) {
  if (!node || !plan) return false;
  let changed = false;
  for (const link of graphLinkEntries(node.graph)) {
    if (!link || typeof link !== "object") continue;
    const id = linkIdOf(link);
    if (!plan.remap.has(id)) continue;
    const target = plan.remap.get(id);
    if (target == null) {
      try {
        node.graph?.removeLink?.(id);
      } catch (_) {
        // A stale removed-output link must never block workflow restore.
      }
      changed = true;
    } else if (Array.isArray(link)) {
      if (link[2] !== target) { link[2] = target; changed = true; }
    } else if (link.origin_slot !== target) {
      link.origin_slot = target;
      changed = true;
    }
  }
  const current = Array.isArray(node.outputs) ? node.outputs : [];
  const byName = new Map(current.map((slot) => [String(slot?.name || ""), slot]));
  const rebuilt = plan.names.map((name) => {
    const slot = byName.get(name) || { name, type: NEW_OUTPUT_TYPES[name] || "IMAGE", links: [] };
    slot.name = name;
    if (!slot.type) slot.type = NEW_OUTPUT_TYPES[name] || "IMAGE";
    slot.links = linkIdsOf(slot).filter((id) => plan.remap.get(id) != null || !plan.remap.has(id));
    clearGreyMarks(slot);
    return slot;
  });
  if (current.length !== rebuilt.length || current.some((slot, i) => slot !== rebuilt[i])) {
    node.outputs = rebuilt;
    changed = true;
  }
  return changed;
}

// --- Loader output_method-First Widget Migration ---

// output_method moved ahead of directory; serialized widget values are
// positional, so a legacy [directory, include_subfolders, file_types,
// sort_order, output_method, ...] list rotates before the host assigns it.
// The boolean include_subfolders position tells the layouts apart even
// when a directory is literally named "sequence" or "image".
export const LOADER_WIDGET_ORDER = Object.freeze([
  "output_method", "directory", "include_subfolders", "file_types", "sort_order",
]);

export function migrateLoaderWidgetValues(info) {
  const values = info?.widgets_values;
  if (!Array.isArray(values) || values.length < 5) return false;
  const methods = ["sequence", "image"];
  const isLegacy = typeof values[1] === "boolean" &&
    typeof values[2] !== "boolean" && methods.includes(values[4]);
  if (!isLegacy) return false;
  info.widgets_values = [values[4], values[0], values[1], values[2], values[3],
    ...values.slice(5)];
  return true;
}

// Serialized input rows may still list directory first; rebuild them in
// the new order by name, remapping any converted-widget link target slots.
export function reorderLoaderInputs(node) {
  const current = Array.isArray(node?.inputs) ? node.inputs : [];
  const named = LOADER_WIDGET_ORDER
    .map((name) => current.find((input) => input?.name === name))
    .filter(Boolean);
  if (named.length < 2) return false;
  const rest = current.filter((input) => !named.includes(input));
  const rebuilt = [...named, ...rest];
  if (current.every((input, i) => input === rebuilt[i])) return false;
  node.inputs = rebuilt;
  for (const link of graphLinkEntries(node.graph)) {
    if (!link || typeof link !== "object") continue;
    const targetNode = Array.isArray(link) ? link[3] : link.target_id;
    if (String(targetNode) !== String(node.id)) continue;
    const oldSlot = Array.isArray(link) ? link[4] : link.target_slot;
    const input = current[oldSlot];
    if (!input || !named.includes(input)) continue;
    const newSlot = rebuilt.indexOf(input);
    if (Array.isArray(link)) link[4] = newSlot;
    else link.target_slot = newSlot;
  }
  return true;
}

// image_path input was renamed directory in place; the link and slot index
// stay exactly where they were.
export function renameLegacyDirectoryInput(node) {
  if (!node || !Array.isArray(node.inputs)) return false;
  if (node.inputs.some((input) => input?.name === "directory")) return false;
  const legacy = node.inputs.find((input) => input?.name === "image_path");
  if (!legacy) return false;
  legacy.name = "directory";
  legacy.label = "directory";
  return true;
}

// --- Saver Parameter Order / date_override Removal (1.1.1) ---

// Serialized widget values are positional. Pre-1.1.1 Savers saved
// [directory, index, counter, prefix, suffix, filename_template,
// date_override, format, quality, save_workflow, overwrite_mode,
// embed_text, state_json, ...extras]; 1.1.1 drops date_override and
// orders embed_text, overwrite_mode, format, quality, save_workflow
// (always last). Values remap by name before the host assigns them, so
// every kept parameter keeps its saved value in its new position.
export const SAVER_WIDGET_ORDER = Object.freeze([
  "directory", "index", "counter", "prefix", "suffix", "filename_template",
  "embed_text", "overwrite_mode", "format", "quality", "save_workflow",
  "state_json",
]);
const LEGACY_SAVER_WIDGET_ORDER = Object.freeze([
  "directory", "index", "counter", "prefix", "suffix", "filename_template",
  "date_override", "format", "quality", "save_workflow", "overwrite_mode",
  "embed_text", "state_json",
]);
const SAVER_WIDGET_DEFAULTS = Object.freeze({
  directory: "", index: 0, counter: 1, prefix: "images/%date/%source_folder",
  suffix: "_generated", filename_template: "%filename%suffix",
  embed_text: "", overwrite_mode: "unique", format: "original",
  quality: 95, save_workflow: false, state_json: "",
});

export function migrateSaverWidgetValues(info) {
  // Named values restore by name, so only the removed key needs dropping.
  const named = info?.widgets_values_named;
  if (named && typeof named === "object" && "date_override" in named) {
    delete named.date_override;
  }
  const values = info?.widgets_values;
  if (!Array.isArray(values) || values.length < 7) return false;
  const inputNames = Array.isArray(info?.inputs)
    ? info.inputs.map((input) => String(input?.name || ""))
    : [];
  let legacy = inputNames.includes("date_override");
  if (!legacy && inputNames.length === 0) {
    // No serialized rows to trust: the enum positions tell the layouts
    // apart (legacy format@7 + overwrite@10, current overwrite@7 +
    // format@8); the two enum sets never overlap.
    const formats = ["original", "png", "jpg", "webp"];
    const modes = ["unique", "overwrite", "skip"];
    legacy = formats.includes(values[7]) && modes.includes(values[10]);
  }
  if (!legacy) return false;
  const byName = new Map(LEGACY_SAVER_WIDGET_ORDER.map((name, i) => [name, values[i]]));
  info.widgets_values = [
    ...SAVER_WIDGET_ORDER.map((name) =>
      byName.has(name) && byName.get(name) !== undefined
        ? byName.get(name)
        : SAVER_WIDGET_DEFAULTS[name]),
    ...values.slice(LEGACY_SAVER_WIDGET_ORDER.length),
  ];
  // Serialized input rows follow the same order, date_override dropped;
  // each row keeps its link id, target slots are fixed after configure.
  if (Array.isArray(info.inputs)) {
    const rows = new Map(info.inputs.map((input) => [String(input?.name || ""), input]));
    const ordered = ["images", ...SAVER_WIDGET_ORDER]
      .map((name) => rows.get(name))
      .filter(Boolean);
    const rest = info.inputs.filter((input) =>
      input?.name !== "date_override" && !ordered.includes(input));
    info.inputs = [...ordered, ...rest];
  }
  return true;
}

// After configure, drop any surviving date_override row/widget, put the
// input rows in the current order by name, and point every moved link at
// its row's new target slot. Idempotent.
export function migrateSaverInputs(node) {
  if (!node) return false;
  let changed = false;
  const widgets = Array.isArray(node.widgets) ? node.widgets : [];
  const staleWidget = widgets.findIndex((w) => w?.name === "date_override");
  if (staleWidget >= 0) { widgets.splice(staleWidget, 1); changed = true; }
  const current = (Array.isArray(node.inputs) ? node.inputs : [])
    .filter((input) => input?.name !== "date_override");
  if (current.length !== (node.inputs || []).length) changed = true;
  const ordered = ["images", ...SAVER_WIDGET_ORDER]
    .map((name) => current.find((input) => input?.name === name))
    .filter(Boolean);
  const rest = current.filter((input) => !ordered.includes(input));
  const rebuilt = [...ordered, ...rest];
  if (rebuilt.length !== (node.inputs || []).length ||
      rebuilt.some((input, i) => input !== node.inputs[i])) {
    node.inputs = rebuilt;
    changed = true;
  }
  for (const [index, input] of rebuilt.entries()) {
    if (input?.link == null) continue;
    for (const link of graphLinkEntries(node.graph)) {
      if (!link || typeof link !== "object" || linkIdOf(link) !== input.link) continue;
      const targetNode = Array.isArray(link) ? link[3] : link.target_id;
      if (String(targetNode) !== String(node.id)) continue;
      if (Array.isArray(link)) {
        if (link[4] !== index) { link[4] = index; changed = true; }
      } else if (link.target_slot !== index) {
        link.target_slot = index;
        changed = true;
      }
    }
  }
  return changed;
}

// --- Timer total_images -> total_counts Rename (1.1.1) ---

// The count covers prompt-only frames too, so the input is total_counts.
// The slot index and link stay exactly where they were; only the
// serialized row/widget name changes, and the saved value is untouched.
export function migrateTimerTotalInput(node, info) {
  let changed = false;
  const named = info?.widgets_values_named;
  if (named && typeof named === "object" && "total_images" in named) {
    if (!("total_counts" in named)) named.total_counts = named.total_images;
    delete named.total_images;
    changed = true;
  }
  for (const row of Array.isArray(info?.inputs) ? info.inputs : []) {
    if (row?.name === "total_images") {
      row.name = "total_counts";
      if (row.label === "total_images") row.label = "total_counts";
      if (row.localized_name === "total_images") row.localized_name = "total_counts";
      if (row.widget?.name === "total_images") row.widget.name = "total_counts";
      changed = true;
    }
  }
  for (const input of Array.isArray(node?.inputs) ? node.inputs : []) {
    if (input?.name === "total_images") {
      input.name = "total_counts";
      if (input.label === "total_images") input.label = "total_counts";
      if (input.localized_name === "total_images") input.localized_name = "total_counts";
      if (input.widget?.name === "total_images") input.widget.name = "total_counts";
      changed = true;
    }
  }
  for (const widget of Array.isArray(node?.widgets) ? node.widgets : []) {
    if (widget?.name === "total_images") {
      widget.name = "total_counts";
      if (widget.label === "total_images") widget.label = "total_counts";
      changed = true;
    }
  }
  return changed;
}

// --- Queuer Mixed Slot Input Migration ---

// Basic legacy migration only: old image_N/sequence_N links move onto the
// mixed sequence_image_N slot (sequence wins a double-wired slot, as the
// old backend preferred it) and max_total becomes total. Anything more
// unusual is left for the user to rewire on a fresh node.
const LEGACY_QUEUER_INPUT_RE = /^(image|sequence)_([1-5])$/;
const NEW_QUEUER_SOCKETS = Object.freeze([
  "sequence_image_1", "sequence_image_2", "sequence_image_3",
  "sequence_image_4", "sequence_image_5", "prompts", "total",
]);

export function planLegacyQueuerInputMigration(serializedInputs) {
  if (!Array.isArray(serializedInputs)) return null;
  const legacy = serializedInputs.filter((input) =>
    LEGACY_QUEUER_INPUT_RE.test(String(input?.name || "")) || input?.name === "max_total");
  const mixed = serializedInputs.filter((input) =>
    /^sequence_image_[1-5]$/.test(String(input?.name || "")));
  const hasPrompt = serializedInputs.some((input) => input?.name === "prompts");
  const hasLegacyPrompt = serializedInputs.some((input) => input?.name === "prompt_sequence");
  // Socket rows already in the new order need nothing; a pure reorder
  // (total before prompts in earlier builds) still plans a migration so
  // the rows and their link target slots swap by name, links preserved.
  const socketOrder = serializedInputs
    .map((input) => String(input?.name || ""))
    .filter((name) => NEW_QUEUER_SOCKETS.includes(name));
  const socketsOrdered = socketOrder.length === NEW_QUEUER_SOCKETS.length &&
    socketOrder.every((name, i) => name === NEW_QUEUER_SOCKETS[i]);
  if (legacy.length === 0 && mixed.length >= 5 && hasPrompt && !hasLegacyPrompt &&
      socketsOrdered) return null;
  if (legacy.length === 0 && mixed.length === 0) return null;
  const slotLinks = [null, null, null, null, null];
  const dropped = [];
  // Sequence first so it wins a double-wired slot; the image link drops.
  for (const kind of ["sequence", "image"]) {
    for (const input of legacy) {
      const match = LEGACY_QUEUER_INPUT_RE.exec(String(input?.name || ""));
      if (!match || match[1] !== kind || input.link == null) continue;
      const index = Number(match[2]) - 1;
      if (slotLinks[index] == null) slotLinks[index] = input.link;
      else dropped.push(input.link);
    }
  }
  for (const input of mixed) {
    const index = Number(String(input.name).slice(-1)) - 1;
    if (input.link != null && slotLinks[index] == null) slotLinks[index] = input.link;
  }
  const totalInput = legacy.find((input) => input?.name === "max_total") ||
    serializedInputs.find((input) => input?.name === "total");
  // prompt_sequence was the early name; its link moves onto prompts.
  const promptsInput = serializedInputs.find((input) => input?.name === "prompts");
  const legacyPromptInput = serializedInputs.find((input) => input?.name === "prompt_sequence");
  const promptInput = promptsInput?.link != null ? promptsInput : (legacyPromptInput || promptsInput);
  // Both rows wired: prompts wins, the leftover prompt_sequence link drops.
  if (promptsInput?.link != null && legacyPromptInput?.link != null &&
      legacyPromptInput.link !== promptsInput.link) {
    dropped.push(legacyPromptInput.link);
  }
  return { slotLinks, totalLink: totalInput?.link ?? null, promptLink: promptInput?.link ?? null, dropped };
}

export function applyLegacyQueuerInputMigration(node, plan) {
  if (!node || !plan) return false;
  let changed = false;
  for (const id of plan.dropped) {
    const stillThere = graphLinkEntries(node.graph).some((link) => linkIdOf(link) === id);
    if (!stillThere) continue;
    try {
      node.graph?.removeLink?.(id);
      changed = true;
    } catch (_) {
      // A stale double-wired link must never block workflow restore.
    }
  }
  // Widget inputs keep their rows and order; only the socket rows rebuild.
  const current = Array.isArray(node.inputs) ? node.inputs : [];
  const kept = current.filter((input) =>
    !LEGACY_QUEUER_INPUT_RE.test(String(input?.name || "")) &&
    input?.name !== "max_total" &&
    input?.name !== "prompt_sequence" &&
    !NEW_QUEUER_SOCKETS.includes(input?.name));
  const sockets = NEW_QUEUER_SOCKETS.map((name, i) => {
    const existing = current.find((input) => input?.name === name) || {};
    const slot = i < 5 ? i + 1 : 0;
    return {
      ...existing,
      name,
      type: name === "total" ? "INT" : name === "prompts" ? "STRING" : "*",
      link: name === "total" ? plan.totalLink
        : name === "prompts" ? (plan.promptLink ?? existing.link ?? null)
        : plan.slotLinks[i],
      ...(slot ? { label: queuerSlotInputLabel(slot), localized_name: queuerSlotInputLabel(slot) } : name === "prompts" ? { label: "prompts", localized_name: "prompts" } : {}),
    };
  });
  for (const socket of sockets) clearGreyMarks(socket);
  const rebuilt = [...kept, ...sockets];
  if (current.length !== rebuilt.length ||
      current.some((input, i) => input?.name !== rebuilt[i]?.name || input?.link !== rebuilt[i]?.link)) {
    node.inputs = rebuilt;
    changed = true;
  }
  // Point each moved link at its new target row.
  const targetIndex = new Map(sockets.map((socket, i) => [socket.link, kept.length + i]));
  for (const link of graphLinkEntries(node.graph)) {
    if (!link || typeof link !== "object") continue;
    const id = linkIdOf(link);
    if (!targetIndex.has(id) || id == null) continue;
    const target = targetIndex.get(id);
    if (Array.isArray(link)) {
      if (link[4] !== target) { link[4] = target; changed = true; }
    } else if (link.target_slot !== target) {
      link.target_slot = target;
      changed = true;
    }
  }
  // A converted max_total widget renames in place; its value is untouched.
  const widgets = Array.isArray(node.widgets) ? node.widgets : [];
  const legacyWidget = widgets.find((w) => w?.name === "max_total");
  if (legacyWidget && !widgets.some((w) => w?.name === "total")) {
    legacyWidget.name = "total";
    if (legacyWidget.label === "max_total") legacyWidget.label = "total";
    changed = true;
  }
  return changed;
}

// Configure-time entry: plan from serialized info, apply now and once more
// after the host finishes rebinding graph links. Every step is idempotent.
export function migrateLegacyInterface(node, nodeTypeName, info) {
  const applyAll = () => {
    renameLegacyDirectoryInput(node);
    if (nodeTypeName === "ImageSeqSaver") migrateSaverInputs(node);
    if (nodeTypeName === "ImageSeqTimer") migrateTimerTotalInput(node, info);
    if (nodeTypeName === "ImageSeqLoader") reorderLoaderInputs(node);
    if (nodeTypeName === "ImageSeqQueuer") {
      const inputPlan = planLegacyQueuerInputMigration(info?.inputs) ||
        planLegacyQueuerInputMigration(node?.inputs);
      if (inputPlan) applyLegacyQueuerInputMigration(node, inputPlan);
      applyQueuerSlotLabels(node);
      for (const input of Array.isArray(node?.inputs) ? node.inputs : []) {
        if (/^sequence_image_[1-3]$/.test(String(input?.name || ""))) clearGreyMarks(input);
      }
    }
    const plan = planLegacyOutputMigration(nodeTypeName, info?.outputs);
    if (plan) applyLegacyOutputMigration(node, plan);
    return plan;
  };
  const plan = applyAll();
  const retry = () => {
    if (!node._iseqDisposed) {
      applyAll();
      node.graph?.setDirtyCanvas?.(true, true);
    }
  };
  if (typeof queueMicrotask === "function") queueMicrotask(retry);
  if (typeof setTimeout === "function") setTimeout(retry, 0);
  return plan;
}
