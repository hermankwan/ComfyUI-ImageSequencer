export class ApiError extends Error {
  constructor(message, { status = 0, endpoint = '' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.endpoint = endpoint;
  }
}

const BASE = '/iseq';

function buildUrl(path, params) {
  const url = new URL(`${BASE}${path}`, window.location.origin);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue;
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

async function getJson(path, params) {
  const endpoint = `${BASE}${path}`;
  let resp;
  try {
    resp = await fetch(buildUrl(path, params), {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
  } catch (e) {
    throw new ApiError(`网络错误：${e && e.message ? e.message : e}`, { status: 0, endpoint });
  }

  if (!resp.ok) {
    let detail = '';
    try { detail = await resp.text(); } catch (_) { /* ignore */ }
    throw new ApiError(
      `HTTP ${resp.status}${detail ? `：${detail.slice(0, 200)}` : ''}`,
      { status: resp.status, endpoint },
    );
  }

  let data;
  try {
    data = await resp.json();
  } catch (e) {
    throw new ApiError(`响应不是合法 JSON：${e && e.message ? e.message : e}`, { status: resp.status, endpoint });
  }

  if (!data || data.ok !== true) {
    const msg = (data && data.error) ? data.error : '未知错误';
    throw new ApiError(msg, { status: resp.status, endpoint });
  }
  return data;
}

export async function listImages({ dir, types = 'all', subdirs = false, sort = 'natural' }) {
  return getJson('/list', { dir, types, subdirs: subdirs ? 1 : 0, sort });
}

export async function browseDir({ dir }) {
  return getJson('/browse', { dir });
}

export function thumbUrl(path, size = 128) {
  const url = new URL(`${BASE}/thumb`, window.location.origin);
  url.searchParams.set('path', path.replace(/\\/g, '/'));
  url.searchParams.set('size', String(size));
  return url.toString();
}

export function listParamsFromWidgets({ dir, fileTypes, includeSubdirs, sortOrder }) {
  return {
    dir,
    types: fileTypes || 'all',
    subdirs: !!includeSubdirs,
    sort: sortOrder || 'natural',
  };
}