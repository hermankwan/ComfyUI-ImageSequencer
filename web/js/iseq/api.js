/**
 * ComfyUI-ImageSequencer — 数据层
 *
 * 职责边界（ARCHITECTURE.md 第 3 节）：
 * - 封装 /iseq/list、/iseq/browse、/iseq/thumb 三个 fetch
 * - 统一错误处理：所有 JSON 路由返回 { ok, ... } 或抛 ApiError
 * - 完全不碰 DOM
 * - 不读写 localStorage
 * - 不 import state.js / dom.js
 *
 * /iseq/thumb 返回 binary，不在此封装；由 dom.js 直接构造 <img src>。
 */

const BASE = '/iseq';

// ────────────────────────────────────────────────────────────────
// 错误类型
// ────────────────────────────────────────────────────────────────

export class ApiError extends Error {
  constructor(message, { status = 0, endpoint = '' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.endpoint = endpoint;
  }
}

// ────────────────────────────────────────────────────────────────
// 内部辅助
// ────────────────────────────────────────────────────────────────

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
    throw new ApiError(`网络错误：${e && e.message ? e.message : e}`, {
      status: 0,
      endpoint,
    });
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
    throw new ApiError(`响应不是合法 JSON：${e && e.message ? e.message : e}`, {
      status: resp.status,
      endpoint,
    });
  }

  if (!data || data.ok !== true) {
    const msg = (data && data.error) ? data.error : '未知错误';
    throw new ApiError(msg, { status: resp.status, endpoint });
  }
  return data;
}

// ────────────────────────────────────────────────────────────────
// 公开 API
// ────────────────────────────────────────────────────────────────

/**
 * GET /iseq/list
 *
 * @param {object} opts
 * @param {string} opts.dir              目录绝对路径
 * @param {string} [opts.types='all']    文件类型（all / png / jpg / webp / bmp / gif / tiff）
 * @param {boolean}[opts.subdirs=false]  是否递归
 * @param {string} [opts.sort='natural'] 排序（natural / name / mtime / size）
 * @returns {Promise<{ok:true, dir:string, total:number, files:Array<{name:string,mtime:number,size:number}>}>}
 */
export async function listImages({ dir, types = 'all', subdirs = false, sort = 'natural' }) {
  return getJson('/list', {
    dir,
    types,
    subdirs: subdirs ? 1 : 0,
    sort,
  });
}

/**
 * GET /iseq/browse
 *
 * @param {object} opts
 * @param {string} [opts.dir] 目录绝对路径；为空时后端用 os.getcwd()
 * @returns {Promise<{ok:true, dir:string, parent:string|null, items:Array<{name:string,is_dir:boolean,mtime:number,size:number}>}>}
 */
export async function browseDir({ dir }) {
  return getJson('/browse', { dir });
}

/**
 * 构造 /iseq/thumb 的 URL，供 <img src> 直接使用。
 * 注意：这不是 fetch，返回的是字符串 URL。
 *
 * @param {string} path  图片绝对路径
 * @param {number} [size=128]
 * @returns {string}
 */
export function thumbUrl(path, size = 128) {
  const url = new URL(`${BASE}/thumb`, window.location.origin);
  // 修复 Windows 路径反斜杠导致的 404 和 URL 编码问题
  url.searchParams.set('path', path.replace(/\\/g, '/'));
  url.searchParams.set('size', String(size));
  return url.toString();
}

// ────────────────────────────────────────────────────────────────
// 便捷：把 widget 值翻译成 listImages 参数
// ────────────────────────────────────────────────────────────────

/**
 * 从节点的 widget 值构造 listImages 参数。
 * 不读 DOM，只接收调用方传入的普通对象，保持 api.js 无副作用。
 *
 * @param {object} p
 * @param {string} p.dir
 * @param {string} p.fileTypes
 * @param {boolean} p.includeSubdirs
 * @param {string} p.sortOrder
 */
export function listParamsFromWidgets({ dir, fileTypes, includeSubdirs, sortOrder }) {
  return {
    dir,
    types: fileTypes || 'all',
    subdirs: !!includeSubdirs,
    sort: sortOrder || 'natural',
  };
}