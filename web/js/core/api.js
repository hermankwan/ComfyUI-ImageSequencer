// web/js/core/api.js
// HTTP client wrappers for /iseq/* endpoints.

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
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === '') continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

async function parseJsonResponse(resp, endpoint) {
  if (!resp.ok) {
    let detail = '';
    try {
      detail = await resp.text();
    } catch (_) {
      // Ignore response body read errors.
    }
    throw new ApiError(
      `HTTP ${resp.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`,
      { status: resp.status, endpoint },
    );
  }

  let data;
  try {
    data = await resp.json();
  } catch (err) {
    throw new ApiError(
      `Invalid JSON response: ${err && err.message ? err.message : err}`,
      { status: resp.status, endpoint },
    );
  }

  if (!data || data.ok !== true) {
    const message = data && data.error ? data.error : 'Unknown API error';
    throw new ApiError(message, { status: resp.status, endpoint });
  }

  return data;
}

async function getJson(path, params) {
  const endpoint = `${BASE}${path}`;
  let resp;
  try {
    resp = await fetch(buildUrl(path, params), {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
  } catch (err) {
    throw new ApiError(
      `Network error: ${err && err.message ? err.message : err}`,
      { status: 0, endpoint },
    );
  }

  return parseJsonResponse(resp, endpoint);
}

async function postJson(path, payload) {
  const endpoint = `${BASE}${path}`;
  let resp;
  try {
    resp = await fetch(buildUrl(path), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload ?? {}),
    });
  } catch (err) {
    throw new ApiError(
      `Network error: ${err && err.message ? err.message : err}`,
      { status: 0, endpoint },
    );
  }

  return parseJsonResponse(resp, endpoint);
}

export async function listImages({ dir, types = 'all', subdirs = false, sort = 'natural' } = {}) {
  return getJson('/list', { dir, types, subdirs: subdirs ? 1 : 0, sort });
}

export async function browseDir({ dir = '' } = {}) {
  return getJson('/browse', { dir });
}

export async function uploadFiles(fileEntries = [], nodeId = '') {
  const endpoint = `${BASE}/upload`;
  const formData = new FormData();

  if (nodeId !== undefined && nodeId !== null && String(nodeId).trim() !== '') {
    formData.append('node_id', String(nodeId).trim());
  }

  for (const entry of fileEntries) {
    if (!entry || !entry.file) continue;
    const relName = entry.relativePath || entry.name || entry.file.name || 'image.png';
    formData.append('file', entry.file, relName);
  }

  let resp;
  try {
    resp = await fetch(buildUrl('/upload'), {
      method: 'POST',
      body: formData,
    });
  } catch (err) {
    throw new ApiError(
      `Network error: ${err && err.message ? err.message : err}`,
      { status: 0, endpoint },
    );
  }

  return parseJsonResponse(resp, endpoint);
}

export async function deleteFiles(files = []) {
  return postJson('/delete', { files });
}

export function thumbUrl(path, size = 128) {
  if (typeof path !== 'string' || !path.trim()) return '';
  const url = new URL(`${BASE}/thumb`, window.location.origin);
  url.searchParams.set('path', path.trim().replace(/\\/g, '/'));
  url.searchParams.set('size', String(size));
  return url.toString();
}

export function listParamsFromWidgets({ dir, fileTypes, includeSubdirs, sortOrder } = {}) {
  return {
    dir,
    types: fileTypes || 'all',
    subdirs: !!includeSubdirs,
    sort: sortOrder || 'natural',
  };
}