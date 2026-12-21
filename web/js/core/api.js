// © 2026 Herman Kwan | Released under the MIT License
// web/js/core/api.js
// Sole HTTP client for /iseq/* endpoints plus ComfyUI queue/history reads.
// @layer core
// @version v1.0.3.20261219.1 | @date 2026-12-19 | Delete calls carry an audit reason

// --- Error Type ---

export class ApiError extends Error {
  constructor(message, { status = 0, endpoint = "", code = "", data = null } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.endpoint = endpoint;
    this.code = code;
    this.data = data;
  }
}

// --- URL Building ---

const BASE = "/iseq";

function buildUrl(path, params) {
  const cleanPath = String(path || "").startsWith("/") ? String(path) : `/${path}`;
  if (!params) return `${BASE}${cleanPath}`;
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    qs.set(key, String(value));
  }
  const text = qs.toString();
  return text ? `${BASE}${cleanPath}?${text}` : `${BASE}${cleanPath}`;
}

export function thumbUrl(path, size = 128) {
  if (typeof path !== "string" || !path.trim()) return "";
  return buildUrl("/thumb", { path: path.trim().replace(/\\/g, "/"), size });
}

export function imageUrl(path) {
  if (typeof path !== "string" || !path.trim()) return "";
  return buildUrl("/image", { path: path.trim().replace(/\\/g, "/") });
}

// --- Response Parsing ---

// Errors carry both the HTTP status and the ok/code/error body fields.
async function parseJsonResponse(resp, endpoint, { soft = false } = {}) {
  const status = Number(resp?.status) || 0;
  let data = null;
  try {
    const text = await resp.text();
    data = text ? JSON.parse(text) : null;
  } catch (_) {
    data = null;
  }
  const httpOk = status >= 200 && status < 300;
  if (httpOk && data && data.ok !== false) return data;
  const message =
    (data && (data.error || data.message)) ||
    (httpOk ? "Unknown API error" : `HTTP ${status}`);
  if (soft) {
    return data && typeof data === "object"
      ? { ok: false, ...data }
      : { ok: false, error: message, status };
  }
  throw new ApiError(message, {
    status,
    endpoint,
    code: data?.code ? String(data.code) : "",
    data,
  });
}

async function requestJson(url, init, { soft = false } = {}) {
  let resp;
  try {
    resp = await fetch(url, { cache: "no-store", ...init });
  } catch (err) {
    if (soft) return { ok: false, error: `Network error: ${err?.message || err}`, status: 0 };
    throw new ApiError(`Network error: ${err?.message || err}`, { status: 0, endpoint: url });
  }
  return parseJsonResponse(resp, url, { soft });
}

// --- Generic Verbs ---

export async function apiGet(path, params, options = {}) {
  return requestJson(buildUrl(path, params), { method: "GET", headers: { Accept: "application/json" } }, options);
}

export async function apiPost(path, payload, options = {}) {
  return requestJson(
    buildUrl(path),
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload ?? {}),
    },
    options,
  );
}

export async function apiPostForm(path, formData, options = {}) {
  return requestJson(buildUrl(path), { method: "POST", body: formData }, options);
}

// Snapshot calls need the raw status to tell a 409 version conflict apart.
export async function apiPostWithStatus(path, payload) {
  const url = buildUrl(path);
  try {
    const resp = await fetch(url, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload ?? {}),
    });
    const data = await parseJsonResponse(resp, url, { soft: true });
    return { status: Number(resp?.status) || 0, ok: Boolean(resp?.ok && data?.ok), data };
  } catch (_) {
    return { status: 0, ok: false, data: null };
  }
}

// HEAD only; a missing size header means unknown, never a full download.
export async function probeUrlBytes(url) {
  if (!url) return null;
  try {
    const resp = await fetch(url, { method: "HEAD", cache: "no-store" });
    const bytes = Number(resp.headers.get("X-File-Size") || resp.headers.get("Content-Length"));
    return Number.isFinite(bytes) && bytes > 0 ? bytes : null;
  } catch (_) {
    return null;
  }
}

// --- ComfyUI Native Reads ---

// The hub injects api.fetchApi so subpath deployments keep working.
let _comfyFetchApi = null;

export function registerComfyFetchApi(fn) {
  _comfyFetchApi = typeof fn === "function" ? fn : null;
}

export async function comfyGetJson(path) {
  try {
    const resp = _comfyFetchApi
      ? await _comfyFetchApi(path)
      : await fetch(path, { cache: "no-store" });
    if (!resp || resp.ok === false) return null;
    return await resp.json();
  } catch (_) {
    return null;
  }
}

// --- Endpoint Wrappers ---

export async function listImages({ dir, types = "all", subdirs = false, sort = "natural" } = {}) {
  return apiGet("/list", { dir, types, subdirs: subdirs ? 1 : 0, sort }, { soft: true });
}

export async function browseDir({ dir = "" } = {}) {
  return apiGet("/browse", { dir }, { soft: true });
}

export async function pickNativeFolder({ dir = "" } = {}) {
  return apiPost("/pick-folder", { dir: dir || "" }, { soft: true });
}

export async function addMaterialRoot(path) {
  return apiPost("/roots", { action: "add", path }, { soft: true });
}

export async function identityPathExists(path) {
  const data = await apiPost("/identity/path_exists", { path }, { soft: true });
  return typeof data?.exists === "boolean" ? data.exists : null;
}

export async function uploadFiles(formData) {
  return apiPostForm("/upload", formData);
}

export async function deleteFiles(files = [], scope = {}) {
  return apiPost("/delete", { files, ...scope });
}

// Soft so partial deletion counts reach the caller for an explicit warning.
export async function deleteUploadScope(scope = {}) {
  return apiPost("/delete", { clear_scope: true, ...scope }, { soft: true });
}

export async function saverInfofields(payload) {
  return apiPost("/saver_infofields", payload);
}

export async function saverExists(paths) {
  return apiPost("/saver/exists", { paths }, { soft: true });
}

export async function saverOpenFolder(path) {
  return apiPost("/saver/open_folder", { path }, { soft: true });
}

export async function cacheClear(payload) {
  return apiPost("/cache/clear", payload, { soft: true });
}

export async function cacheStats() {
  const data = await apiGet("/cache/stats", null, { soft: true });
  return data?.ok ? data : null;
}

export async function cacheRefs(payload) {
  const data = await apiPost("/cache/refs", payload, { soft: true });
  return Boolean(data?.ok);
}

export function listParamsFromWidgets({ dir, fileTypes, includeSubdirs, sortOrder } = {}) {
  return {
    dir,
    types: fileTypes || "all",
    subdirs: !!includeSubdirs,
    sort: sortOrder || "natural",
  };
}
