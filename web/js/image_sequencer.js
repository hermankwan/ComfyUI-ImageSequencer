/**
 * ComfyUI-ImageSequencer — 前端主入口
 *
 * 职责边界（ARCHITECTURE.md 第 1/8 节）：
 * - 唯一调用 app.registerExtension 的文件
 * - onNodeCreated：构建 iseq_panel DOM widget，绑定事件，安装 widget 同步
 * - onConfigure：工作流加载完成后重建 UI（含恢复提示）
 * - onExecuted：V1 仅做 index 推进（V2 在此接入 auto-queue）
 * - onRemoved：清理事件监听
 *
 * 不直接操作 DOM 细节（交给 dom.js），不直接读写 localStorage（交给 state.js），
 * 不直接发 fetch（交给 api.js）。本文件是"接线员"。
 */

import { app } from '/scripts/app.js';

import {
  MODE,
  SNAPSHOT_STATUS,
  readSnapshot,
  writeSnapshot,
  clearSnapshot,
  needsRecovery,
  isCompletedSnapshot,
  readLastDir,
  writeLastDir,
  createState,
  beginAutoRun,
  requestStop,
  finalizeStop,
  finishAll,
  resetToIdle,
  syncIndex,
  syncTotal,
} from './iseq/state.js';

import {
  listImages,
  browseDir,
  thumbUrl,
  listParamsFromWidgets,
  ApiError,
} from './iseq/api.js';

import {
  buildPanel,
  renderAll,
} from './iseq/dom.js';

// ────────────────────────────────────────────────────────────────
// 内部：按名取 widget
// ────────────────────────────────────────────────────────────────

function getWidget(node, name) {
  if (!node || !node.widgets) return null;
  return node.widgets.find((w) => w && w.name === name) || null;
}

function getWidgetValue(node, name, fallback) {
  const w = getWidget(node, name);
  return w ? w.value : fallback;
}

function setWidgetValue(node, name, value) {
  const w = getWidget(node, name);
  if (!w) return false;
  if (w.value === value) return false;
  w.value = value;
  if (typeof w.callback === 'function') {
    try { w.callback(value, app.canvas, node); } catch (_) { /* ignore */ }
  }
  return true;
}

// ────────────────────────────────────────────────────────────────
// 内部：读取 widget 集合 → 统一参数对象
// ────────────────────────────────────────────────────────────────

function readWidgets(node) {
  return {
    dir: String(getWidgetValue(node, 'directory', '') || ''),
    index: Number(getWidgetValue(node, 'index', 0)) || 0,
    sortOrder: String(getWidgetValue(node, 'sort_order', 'natural') || 'natural'),
    fileTypes: String(getWidgetValue(node, 'file_types', 'all') || 'all'),
    includeSubdirs: !!getWidgetValue(node, 'include_subdirs', false),
  };
}

// ────────────────────────────────────────────────────────────────
// 内部：单节点上下文（挂在 node.__iseq 上）
// ────────────────────────────────────────────────────────────────

function ensureCtx(node) {
  if (node.__iseq) return node.__iseq;
  const ctx = {
    app,
    node,
    state: createState(app, node.id),
    refs: null,          // dom.js 返回的 refs
    files: [],           // 当前扫描结果（name/mtime/size），供导航与缩略图
    scanDir: '',         // 上次扫描的目录
    scanError: '',
    browseOverlay: null, // 目录选择弹层（若打开）
  };
  node.__iseq = ctx;
  return ctx;
}

function disposeCtx(node) {
  const ctx = node.__iseq;
  if (!ctx) return;
  closeBrowseOverlay(ctx);
  node.__iseq = null;
}

// ────────────────────────────────────────────────────────────────
// 内部：视图模型组装 + 渲染
// ────────────────────────────────────────────────────────────────

function buildViewModel(ctx) {
  const { node, state, files } = ctx;
  const widgets = readWidgets(node);
  const total = files.length;
  const index = widgets.index;
  const curName = (index >= 0 && index < total) ? files[index].name : '';
  const nextName = (index + 1 >= 0 && index + 1 < total) ? files[index + 1].name : '';

  const snapshot = readSnapshot(app, node.id);
  let recovery = '';
  let mode = state.mode;
  let stoppedAt = 0;
  let lastError = '';

  // 恢复提示只在 IDLE 下展示
  if (mode === MODE.IDLE) {
    if (needsRecovery(snapshot)) {
      recovery = 'stopped';
      stoppedAt = snapshot.stoppedAt;
    } else if (isCompletedSnapshot(snapshot)) {
      recovery = 'completed';
      stoppedAt = snapshot.stoppedAt;
    }
  }

  // ABORTED 且携带错误信息时，状态条按错误态渲染
  if (mode === MODE.ABORTED && state.lastError) {
    mode = 'ERROR';
    lastError = state.lastError;
  }

  // 缩略图 URL：只有能定位到文件时才构造
  let curUrl = '';
  let nextUrl = '';
  const dir = ctx.scanDir || widgets.dir;
  // 使用 rel_path 来拼接缩略图路径，兼容子目录
  const curRelPath = (index >= 0 && index < total) ? files[index].rel_path : '';
  const nextRelPath = (index + 1 >= 0 && index + 1 < total) ? files[index + 1].rel_path : '';
  
  if (dir && curRelPath) curUrl = thumbUrl(joinPath(dir, curRelPath), 128);
  if (dir && nextRelPath) nextUrl = thumbUrl(joinPath(dir, nextRelPath), 128);

  return {
    status: {
      mode,
      recovery,
      index,
      total,
      filename: curName,
      stoppedAt,
      lastError,
    },
    dir: widgets.dir,
    nav: {
      index,
      total,
      filename: curName,
      hasPrev: index > 0 && total > 0,
      hasNext: index + 1 < total && total > 0,
    },
    thumbs: {
      currentUrl: curUrl,
      currentName: curName,
      nextUrl: nextUrl,
      nextName: nextName,
    },
  };
}

function joinPath(dir, name) {
  if (!dir) return name;
  const sep = dir.endsWith('/') || dir.endsWith('\\') ? '' : '/';
  return `${dir}${sep}${name}`;
}

function render(ctx) {
  if (!ctx.refs) return;
  const viewModel = buildViewModel(ctx);
  renderAll(ctx.refs, viewModel, makeHandlers(ctx));
}

// ────────────────────────────────────────────────────────────────
// 内部：扫描目录（供 Rescan / Browse 完成后 / 初始加载调用）
// ────────────────────────────────────────────────────────────────

async function rescan(ctx) {
  const { node } = ctx;
  const widgets = readWidgets(node);
  if (!widgets.dir) {
    ctx.files = [];
    ctx.scanDir = '';
    ctx.scanError = '';
    render(ctx);
    return;
  }
  try {
    const res = await listImages(listParamsFromWidgets(widgets));
    ctx.files = Array.isArray(res.files) ? res.files : [];
    ctx.scanDir = res.dir || widgets.dir;
    ctx.scanError = '';
    syncTotal(ctx.state, ctx.files.length);
    // index 越界钳制，并写回 widget
    const total = ctx.files.length;
    if (total > 0) {
      const clamped = Math.max(0, Math.min(widgets.index, total - 1));
      if (clamped !== widgets.index) {
        setWidgetValue(node, 'index', clamped);
        syncIndex(ctx.state, clamped);
      }
    } else if (widgets.index !== 0) {
      setWidgetValue(node, 'index', 0);
      syncIndex(ctx.state, 0);
    }
    writeLastDir(ctx.scanDir);
  } catch (e) {
    ctx.files = [];
    ctx.scanDir = '';
    ctx.scanError = (e instanceof ApiError) ? e.message : String(e);
  }
  render(ctx);
}

// ────────────────────────────────────────────────────────────────
// 内部：目录选择弹层（简易实现，不依赖第三方库）
// ────────────────────────────────────────────────────────────────

function closeBrowseOverlay(ctx) {
  if (ctx.browseOverlay && ctx.browseOverlay.parentNode) {
    ctx.browseOverlay.parentNode.removeChild(ctx.browseOverlay);
  }
  ctx.browseOverlay = null;
}

async function openBrowseOverlay(ctx) {
  closeBrowseOverlay(ctx);
  const { node } = ctx;
  const startDir = readWidgets(node).dir || readLastDir() || '';

  const overlay = document.createElement('div');
  overlay.style.cssText = `
    position: fixed; inset: 0; z-index: 99999;
    background: rgba(0,0,0,0.55);
    display: flex; align-items: center; justify-content: center;
  `;
  const box = document.createElement('div');
  box.style.cssText = `
    background: #252525; color: #ddd; border: 1px solid #444; border-radius: 6px;
    width: 560px; max-height: 70vh; display: flex; flex-direction: column;
    font-size: 12px;
  `;

  const header = document.createElement('div');
  header.style.cssText = 'padding: 8px; border-bottom: 1px solid #444; display: flex; gap: 6px; align-items: center;';
  const pathLabel = document.createElement('span');
  pathLabel.style.cssText = 'flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: monospace;';
  pathLabel.textContent = startDir || '（默认目录）';
  const btnUp = document.createElement('button');
  btnUp.textContent = '⬆ 上级';
  btnUp.style.cssText = 'padding: 3px 8px; cursor: pointer;';
  const btnPick = document.createElement('button');
  btnPick.textContent = '选择此目录';
  btnPick.style.cssText = 'padding: 3px 8px; cursor: pointer; background: #2a4a6a; color: #cde; border: 1px solid #4a90d9; border-radius: 3px;';
  const btnClose = document.createElement('button');
  btnClose.textContent = '✕';
  btnClose.style.cssText = 'padding: 3px 8px; cursor: pointer;';
  header.append(btnUp, pathLabel, btnPick, btnClose);

  const list = document.createElement('div');
  list.style.cssText = 'flex: 1; overflow-y: auto; padding: 4px 0;';

  box.append(header, list);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  ctx.browseOverlay = overlay;

  let curDir = startDir;
  let parentDir = null;

  async function load(dir) {
    list.innerHTML = '';
    try {
      const res = await browseDir({ dir });
      curDir = res.dir;
      parentDir = res.parent;
      pathLabel.textContent = curDir;
      btnUp.disabled = !parentDir;

      for (const item of res.items) {
        const row = document.createElement('div');
        row.style.cssText = 'padding: 4px 10px; cursor: pointer; display: flex; gap: 6px;';
        row.textContent = `${item.is_dir ? '📁' : '🖼'} ${item.name}`;
        row.addEventListener('mouseenter', () => { row.style.background = '#333'; });
        row.addEventListener('mouseleave', () => { row.style.background = ''; });
        if (item.is_dir) {
          row.addEventListener('click', () => load(joinPath(curDir, item.name)));
        } else {
          row.style.opacity = '0.6';
        }
        list.appendChild(row);
      }
    } catch (e) {
      list.innerHTML = '';
      const err = document.createElement('div');
      err.style.cssText = 'padding: 10px; color: #f0a09e;';
      err.textContent = (e instanceof ApiError) ? e.message : String(e);
      list.appendChild(err);
    }
  }

  btnUp.addEventListener('click', () => { if (parentDir) load(parentDir); });
  btnClose.addEventListener('click', () => closeBrowseOverlay(ctx));
  overlay.addEventListener('click', (ev) => { if (ev.target === overlay) closeBrowseOverlay(ctx); });
  btnPick.addEventListener('click', async () => {
    if (!curDir) return;
    setWidgetValue(node, 'directory', curDir);
    writeLastDir(curDir);
    syncIndex(ctx.state, 0);
    setWidgetValue(node, 'index', 0);
    closeBrowseOverlay(ctx);
    await rescan(ctx);
  });

  await load(curDir);
}

// ────────────────────────────────────────────────────────────────
// 内部：事件处理器集合
// ────────────────────────────────────────────────────────────────

function makeHandlers(ctx) {
  return {
    onBrowse: async () => { await openBrowseOverlay(ctx); },
    onRescan: async () => { await rescan(ctx); },
    onPrev: () => {
      const { node, state } = ctx;
      const total = ctx.files.length;
      if (total <= 0) return;
      const cur = Number(getWidgetValue(node, 'index', 0)) || 0;
      const next = Math.max(0, Math.min(cur - 1, total - 1));
      if (next !== cur) {
        setWidgetValue(node, 'index', next);
        syncIndex(state, next);
        render(ctx);
      }
    },
    onNext: () => {
      const { node, state } = ctx;
      const total = ctx.files.length;
      if (total <= 0) return;
      const cur = Number(getWidgetValue(node, 'index', 0)) || 0;
      const next = Math.max(0, Math.min(cur + 1, total - 1));
      if (next !== cur) {
        setWidgetValue(node, 'index', next);
        syncIndex(state, next);
        render(ctx);
      }
    },
    onQueueAll: async () => {
      const { node, state } = ctx;
      const widgets = readWidgets(node);
      // 首次进入时若还没有扫描，先扫描
      if (!ctx.files.length && widgets.dir) {
        await rescan(ctx);
      }
      const total = ctx.files.length;
      if (total <= 0) return;
      beginAutoRun(state, {
        index: widgets.index,
        total,
        dir: ctx.scanDir || widgets.dir,
      });
      render(ctx);
      // V1：Queue all 在 IDLE 下就是调用一次原生 queuePrompt
      try {
        if (typeof app.queuePrompt === 'function') app.queuePrompt(0, 1);
      } catch (e) {
        console.warn('[ImageSequencer] queuePrompt 失败', e);
      }
    },
    onStop: () => {
      const { state } = ctx;
      requestStop(state);
      render(ctx);
    },
    onContinue: () => {
      const { node, state } = ctx;
      const snapshot = readSnapshot(app, node.id);
      if (!snapshot) return;
      setWidgetValue(node, 'index', snapshot.index);
      syncIndex(state, snapshot.index);
      resetToIdle(state, { index: snapshot.index, total: snapshot.total });
      // Continue 不清快照；用户在 Queue all 时按 5.3 视情况覆盖
      render(ctx);
    },
    onRestart: () => {
      const { node, state } = ctx;
      clearSnapshot(app, node.id);
      setWidgetValue(node, 'index', 0);
      syncIndex(state, 0);
      resetToIdle(state, { index: 0, total: ctx.files.length });
      render(ctx);
    },
  };
}

// ────────────────────────────────────────────────────────────────
// 内部：widget 值变化时刷新 UI
// ────────────────────────────────────────────────────────────────

function installWidgetSync(ctx) {
  const { node } = ctx;
  const onChanged = (name) => (value) => {
    if (name === 'directory') {
      syncIndex(ctx.state, 0);
      setWidgetValue(node, 'index', 0);
      // 目录变了清空 files，等用户点 Rescan 或 Browse 确认
      ctx.files = [];
      ctx.scanDir = '';
      ctx.scanError = '';
    } else if (name === 'index') {
      const total = ctx.files.length;
      if (total > 0) {
        const clamped = Math.max(0, Math.min(Number(value) || 0, total - 1));
        if (clamped !== value) setWidgetValue(node, 'index', clamped);
        syncIndex(ctx.state, clamped);
      } else {
        syncIndex(ctx.state, Number(value) || 0);
      }
    } else if (name === 'sort_order' || name === 'file_types' || name === 'include_subdirs') {
      // 参数变化不自动重扫，只标记；用户点 Rescan 应用
    }
    render(ctx);
  };

  for (const name of ['directory', 'index', 'sort_order', 'file_types', 'include_subdirs']) {
    const w = getWidget(node, name);
    if (!w) continue;
    const prev = w.callback;
    w.callback = (value, ...rest) => {
      if (typeof prev === 'function') {
        try { prev.call(w, value, ...rest); } catch (_) { /* ignore */ }
      }
      onChanged(name)(value);
    };
  }
}

// ────────────────────────────────────────────────────────────────
// 内部：清理
// ────────────────────────────────────────────────────────────────

function teardown(ctx) {
  closeBrowseOverlay(ctx);
  // widget.callback 不恢复，节点即将销毁，无副作用
  if (ctx.refs && ctx.refs.root && ctx.refs.root.parentNode) {
    // DOM widget 会随节点一起销毁，无需手动移除
  }
}

// ────────────────────────────────────────────────────────────────
// 扩展注册
// ────────────────────────────────────────────────────────────────

app.registerExtension({
  name: 'Comfy.ImageSequencer',

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== 'ImageSequencer') return;

    // ── onNodeCreated ───────────────────────────────────────
    const onCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onCreated ? onCreated.apply(this, arguments) : undefined;
      const node = this;
      const ctx = ensureCtx(node);

      const { root, refs } = buildPanel(makeHandlers(ctx));
      ctx.refs = refs;

      // 构建时先渲染一次（此时 files 为空、index 为 widget 默认值）
      render(ctx);

      // 添加 DOM widget
      const widget = node.addDOMWidget('iseq_panel', 'iseq_panel', root, {
        getValue() { return ''; },
        setValue() { /* noop */ },
      });
      if (widget) {
        // 固定高度，避免 Nodes 2.0 下动态高度导致布局跳动
        widget.computeSize = (width) => [width, 260];
      }

      installWidgetSync(ctx);

      // 初次加载如果 directory 非空，自动扫描一次（供恢复提示与缩略图）
      const widgets = readWidgets(node);
      if (widgets.dir) {
        rescan(ctx).catch((e) => {
          console.warn('[ImageSequencer] 初次扫描失败', e);
        });
      }

      return r;
    };

    // ── onConfigure（工作流加载完成后）─────────────────────
    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (info) {
      const r = onConfigure ? onConfigure.apply(this, arguments) : undefined;
      const node = this;
      const ctx = ensureCtx(node);

      // onConfigure 时 DOM widget 可能尚未构建（取决于 ComfyUI 版本）。
      // 如果还没构建，onNodeCreated 已处理；这里只做"数据回填后刷新"。
      if (ctx.refs) {
        render(ctx);
        const widgets = readWidgets(node);
        if (widgets.dir) {
          rescan(ctx).catch(() => { /* ignore */ });
        }
      }
      return r;
    };

    // ── onExecuted（V1 仅推进 index；V2 在此接入 auto-queue）─
    const onExecuted = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
      const r = onExecuted ? onExecuted.apply(this, arguments) : undefined;
      const node = this;
      const ctx = node.__iseq;
      if (!ctx) return r;

      // 后端 output 顺序：IMAGE / MASK / FILENAME / TOTAL
      const filename = Array.isArray(message?.filename) ? message.filename[0] : '';
      const total = Array.isArray(message?.total) ? message.total[0] : ctx.files.length;

      if (Number.isFinite(total)) syncTotal(ctx.state, total);

      // V1：每次执行成功后，如果还没到最后一张，将 index 推进一格，
      // 让用户下一次手动 Queue 时自动落在下一张。
      const cur = Number(getWidgetValue(node, 'index', 0)) || 0;
      const next = cur + 1;
      if (next < total) {
        setWidgetValue(node, 'index', next);
        syncIndex(ctx.state, next);
      } else if (next >= total) {
        // 最后一张：写 COMPLETED 快照
        finishAll(ctx.state, { total, dir: ctx.scanDir || readWidgets(node).dir });
        // index 保持在最后一张，允许用户再点 Queue 重跑最后一张
        setWidgetValue(node, 'index', Math.max(0, total - 1));
        syncIndex(ctx.state, Math.max(0, total - 1));
      }

      render(ctx);
      return r;
    };

    // ── onRemoved ───────────────────────────────────────────
    const onRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function () {
      const ctx = this.__iseq;
      if (ctx) teardown(ctx);
      disposeCtx(this);
      const r = onRemoved ? onRemoved.apply(this, arguments) : undefined;
      return r;
    };
  },
});