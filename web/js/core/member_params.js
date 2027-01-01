// © 2027 Herman Kwan | Released under the MIT License
// web/js/core/member_params.js
// Member node parameters in the snapshot: whitelist, collect, silent apply.
// @layer core
// @version v1.1.1.20261228.1 | @date 2026-12-28 | Saver order, date_override dropped, total_counts rename

export const MEMBER_PARAM_DEBOUNCE_MS = 400;

// One spec per member parameter; names match the widget (Viewer uses its
// compareMode property, stored under the section's compare_mode name).
export const MEMBER_PARAM_SPECS = Object.freeze({
  queuer: Object.freeze({
    delay_sec: { type: "float", min: 0, max: 3600 },
    uniform_max_side: { type: "bool" },
    target_max_side: { type: "int", min: 64, max: 8192 },
    proportional_only: { type: "bool" },
  }),
  loader: Object.freeze({
    directory: { type: "string", maxLength: 4096 },
    include_subfolders: { type: "bool" },
    file_types: { type: "enum", values: ["all", "png", "jpg", "webp", "bmp", "gif", "tiff"] },
    sort_order: { type: "enum", values: ["natural", "name", "type", "size", "modified_time"] },
    output_method: { type: "enum", values: ["sequence", "image"] },
    prompt_directory: { type: "string", maxLength: 4096 },
  }),
  // Saver order matches the node: embed_text, overwrite_mode, format,
  // quality, save_workflow last. A frozen pre-1.1.1 date_override has no
  // spec left, so the whitelist drops it on restore.
  saver: Object.freeze({
    counter: { type: "int", min: 0, max: 999999 },
    prefix: { type: "string", maxLength: 4096 },
    suffix: { type: "string", maxLength: 4096 },
    filename_template: { type: "string", maxLength: 4096 },
    embed_text: { type: "string", maxLength: 100000 },
    overwrite_mode: { type: "enum", values: ["unique", "overwrite", "skip"] },
    format: { type: "enum", values: ["original", "png", "jpg", "webp"] },
    quality: { type: "int", min: 1, max: 100 },
    save_workflow: { type: "bool" },
  }),
  timer: Object.freeze({
    total_counts: { type: "int", min: 0, max: 999999 },
  }),
  viewer: Object.freeze({
    compare_mode: { type: "enum", values: ["off", "wipe", "toggle"], property: "compareMode" },
  }),
});

function validParamValue(spec, value) {
  if (!spec) return { ok: false };
  if (spec.type === "bool") {
    return typeof value === "boolean" ? { ok: true, value } : { ok: false };
  }
  if (spec.type === "string") {
    return typeof value === "string" && value.length <= spec.maxLength
      ? { ok: true, value }
      : { ok: false };
  }
  if (spec.type === "enum") {
    return spec.values.includes(value) ? { ok: true, value } : { ok: false };
  }
  if (spec.type === "int" || spec.type === "float") {
    if (typeof value !== "number" || !Number.isFinite(value)) return { ok: false };
    if (spec.type === "int" && !Number.isInteger(value)) return { ok: false };
    if (value < spec.min || value > spec.max) return { ok: false };
    return { ok: true, value };
  }
  return { ok: false };
}

// Whitelist validation: an invalid key is dropped, never the whole section,
// so restore falls back to the widget value for that key only.
export function normalizeMemberParams(section, raw) {
  const sec = String(section || "").trim().toLowerCase();
  const specs = MEMBER_PARAM_SPECS[sec];
  if (!specs || !raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  // Pre-1.1.1 snapshots froze the Timer total as total_images.
  if (sec === "timer" && !("total_counts" in raw) && "total_images" in raw) {
    raw = { ...raw, total_counts: raw.total_images };
  }
  const out = {};
  for (const [key, spec] of Object.entries(specs)) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const checked = validParamValue(spec, raw[key]);
    if (checked.ok) out[key] = checked.value;
  }
  return out;
}

export function memberParamKeys(section) {
  const specs = MEMBER_PARAM_SPECS[String(section || "").trim().toLowerCase()];
  return specs ? Object.keys(specs) : [];
}

function widgetOf(node, name) {
  return (node?.widgets || []).find((w) => w && w.name === name) || null;
}

// A linked input wins over the snapshot; its value never enters params.
export function memberParamLinked(node, name) {
  if (widgetOf(node, name)?.link != null) return true;
  return (node?.inputs || []).some((input) => input?.name === name && input.link != null);
}

export function collectMemberParams(node, section) {
  const sec = String(section || "").trim().toLowerCase();
  const specs = MEMBER_PARAM_SPECS[sec];
  if (!node || !specs) return {};
  const raw = {};
  for (const [key, spec] of Object.entries(specs)) {
    if (spec.property) {
      const value = node.properties?.[spec.property];
      if (value !== undefined) raw[key] = value;
      continue;
    }
    if (memberParamLinked(node, key)) continue;
    const widget = widgetOf(node, key);
    if (widget) raw[key] = widget.value;
  }
  return normalizeMemberParams(sec, raw);
}

// Silent restore: direct value assignment never fires the widget callback,
// so applying snapshot params cannot write back or churn the version.
export function applyMemberParams(node, section, params) {
  const sec = String(section || "").trim().toLowerCase();
  const specs = MEMBER_PARAM_SPECS[sec];
  if (!node || !specs) return [];
  const clean = normalizeMemberParams(sec, params);
  const applied = [];
  node._iseqApplyingMemberParams = true;
  try {
    for (const [key, value] of Object.entries(clean)) {
      const spec = specs[key];
      if (spec.property) {
        node.properties = node.properties || {};
        if (node.properties[spec.property] !== value) {
          node.properties[spec.property] = value;
          applied.push(key);
        }
        continue;
      }
      if (memberParamLinked(node, key)) continue;
      const widget = widgetOf(node, key);
      if (widget && widget.value !== value) {
        widget.value = value;
        applied.push(key);
      }
    }
  } finally {
    node._iseqApplyingMemberParams = false;
  }
  if (applied.length) node.setDirtyCanvas?.(true, true);
  return applied;
}

// A manual general-to-member reconnect keeps the current widget values:
// they are what the user just set and wired. Restore-time connection
// events (configure/load/switch) keep snapshot authority instead, so an
// unsaved reopen still recovers the last member values.
export function memberParamsAuthority({ wasMember, isMember, configuring = false } = {}) {
  return wasMember === false && isMember === true && !configuring ? "widget" : "snapshot";
}

// Priority per key: checkpoint freeze, then live section, then the widget;
// on a manual reconnect the widget wins over the live section instead.
// Keys missing everywhere in the snapshot seed from the widget value.
export function resolveMemberParams(section, { checkpoint = null, live = null, widget = null, authority = "snapshot" } = {}) {
  const sec = String(section || "").trim().toLowerCase();
  const fromCheckpoint = normalizeMemberParams(sec, checkpoint);
  const fromLive = normalizeMemberParams(sec, live);
  const fromWidget = normalizeMemberParams(sec, widget);
  const params = authority === "widget"
    ? { ...fromLive, ...fromWidget, ...fromCheckpoint }
    : { ...fromWidget, ...fromLive, ...fromCheckpoint };
  const missingKeys = memberParamKeys(sec).filter(
    (key) => !(key in fromCheckpoint) && !(key in fromLive) && key in fromWidget,
  );
  const source = Object.keys(fromCheckpoint).length
    ? "checkpoint"
    : Object.keys(fromLive).length
      ? "live"
      : "widget";
  return { params, source, missingKeys };
}

// Debounces member parameter edits per node key; text typing coalesces into
// one live-section write instead of one write per keystroke.
export class ParamEditScheduler {
  constructor({ delayMs = MEMBER_PARAM_DEBOUNCE_MS, setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout } = {}) {
    this.delayMs = delayMs;
    // Host timers throw Illegal invocation when called as methods of this
    // scheduler; bind them to the global object they belong to.
    this._setTimeout = setTimeoutFn.bind(globalThis);
    this._clearTimeout = clearTimeoutFn.bind(globalThis);
    this._timers = new Map();
  }

  schedule(key, task) {
    this.cancel(key);
    let timer;
    try {
      timer = this._setTimeout(() => {
        this._timers.delete(key);
        task();
      }, this.delayMs);
    } catch (_) {
      return null;
    }
    this._timers.set(key, timer);
    return timer;
  }

  cancel(key) {
    const timer = this._timers.get(key);
    if (timer !== undefined) {
      try {
        this._clearTimeout(timer);
      } catch (_) {}
      this._timers.delete(key);
    }
  }

  cancelAll() {
    for (const key of [...this._timers.keys()]) this.cancel(key);
  }

  get pendingCount() {
    return this._timers.size;
  }
}
