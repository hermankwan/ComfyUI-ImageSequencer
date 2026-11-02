/**
 * ComfyUI-ImageSequencer — UI 渲染层
 *
 * 职责边界（ARCHITECTURE.md 第 2/7/8 节）：
 * - 构建 iseq_panel 的四行 DOM：状态条 / 目录行 / 导航行 / 缩略图行
 * - 状态条五态渲染（含 V1 未激活的 AUTO_RUNNING / STOPPING，结构与 class 先写全）
 * - 恢复 UI（Continue / Restart）
 * - directory / index Widget 的双向同步
 * - 完全不碰 localStorage、不发 fetch（调用方传入数据）
 *
 * 依赖：
 * - 不 import state.js / api.js，只接收它们产出的数据与回调
 * - 通过 ctx 对象注入所有外部能力
 */

// ────────────────────────────────────────────────────────────────
// 样式注入（一次性）
// ────────────────────────────────────────────────────────────────

const STYLE_ID = 'iseq-panel-style';

function injectStyleOnce() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .iseq-panel {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px;
      font-size: 12px;
      color: #ddd;
      background: #1e1e1e;
      border-radius: 4px;
      box-sizing: border-box;
      width: 100%;
    }
    .iseq-row { display: flex; align-items: center; gap: 6px; }
    .iseq-row--status { flex-direction: column; align-items: stretch; gap: 4px; }
    .iseq-status-text { font-size: 12px; line-height: 1.4; word-break: break-all; }
    .iseq-progress {
      height: 6px; background: #333; border-radius: 3px; overflow: hidden;
    }
    .iseq-progress__bar {
      height: 100%; background: #4a90d9; width: 0%; transition: width 0.2s;
    }
    .iseq-buttons { display: flex; gap: 6px; flex-wrap: wrap; }
    .iseq-btn {
      padding: 3px 10px; font-size: 12px; cursor: pointer;
      border: 1px solid #555; border-radius: 3px;
      background: #2a2a2a; color: #ddd;
    }
    .iseq-btn:hover:not(:disabled) { background: #3a3a3a; }
    .iseq-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .iseq-btn--primary { border-color: #4a90d9; color: #9cc7f0; }
    .iseq-btn--danger  { border-color: #d9534f; color: #f0a09e; }
    .iseq-dir-path {
      flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      font-family: monospace; font-size: 11px; color: #aaa;
    }
    .iseq-nav-label {
      flex: 1; text-align: center; font-size: 12px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .iseq-thumbs {
      display: flex; gap: 8px; height: 96px;
    }
    .iseq-thumb {
      flex: 1; display: flex; flex-direction: column; align-items: center;
      gap: 2px; min-width: 0;
    }
    .iseq-thumb img {
      width: 100%; height: 72px; object-fit: cover;
      background: #111; border: 1px solid #333; border-radius: 3px;
    }
    .iseq-thumb span {
      font-size: 10px; color: #888; max-width: 100%;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }

    .iseq-panel[data-mode="IDLE"]        .iseq-status-text { color: #bbb; }
    .iseq-panel[data-mode="AUTO_RUNNING"].iseq-status-text { color: #9cc7f0; }
    .iseq-panel[data-mode="STOPPING"]    .iseq-status-text { color: #e8b44a; }
    .iseq-panel[data-mode="ABORTED"]     .iseq-status-text { color: #999; }
    .iseq-panel[data-mode="ERROR"]       .iseq-status-text { color: #f0a09e; }

    .iseq-panel[data-mode="IDLE"][data-recovery="stopped"]   .iseq-progress__bar { background: #e8b44a; }
    .iseq-panel[data-mode="IDLE"][data-recovery="completed"] .iseq-progress__bar { background: #5cb85c; }
    .iseq-panel[data-mode="STOPPING"]    .iseq-progress__bar { background: #e8b44a; }
    .iseq-panel[data-mode="ERROR"]       .iseq-progress__bar { background: #d9534f; }
  `;
  document.head.appendChild(style);
}

// ────────────────────────────────────────────────────────────────
// 元素创建辅助
// ────────────────────────────────────────────────────────────────

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined && text !== null) e.textContent = String(text);
  return e;
}

function button(label, className, onClick) {
  const b = el('button', `iseq-btn${className ? ` ${className}` : ''}`, label);
  b.type = 'button';
  b.addEventListener('click', (ev) => {
    ev.stopPropagation();
    onClick();
  });
  return b;
}

// ────────────────────────────────────────────────────────────────
// 面板构建
// ────────────────────────────────────────────────────────────────

/**
 * 构建四行面板，返回 { root, refs }。
 * refs 中保存所有需要在 render 时更新的元素引用，避免每次查询 DOM。
 *
 * @param {object} handlers 回调集合
 * @param {Function} handlers.onBrowse
 * @param {Function} handlers.onRescan
 * @param {Function} handlers.onPrev
 * @param {Function} handlers.onNext
 * @param {Function} handlers.onQueueAll
 * @param {Function} handlers.onStop
 * @param {Function} handlers.onContinue
 * @param {Function} handlers.onRestart
 */
export function buildPanel(handlers) {
  injectStyleOnce();

  const root = el('div', 'iseq-panel');
  root.dataset.mode = 'IDLE';
  root.dataset.recovery = '';

  // ── 第 1 行：状态条 ────────────────────────────────────────
  const row1 = el('div', 'iseq-row iseq-row--status');
  const statusText = el('div', 'iseq-status-text', '就绪');
  const progressWrap = el('div', 'iseq-progress');
  const progressBar = el('div', 'iseq-progress__bar');
  progressWrap.appendChild(progressBar);
  const buttons = el('div', 'iseq-buttons');
  row1.append(statusText, progressWrap, buttons);

  // ── 第 2 行：目录行 ────────────────────────────────────────
  const row2 = el('div', 'iseq-row');
  const dirPath = el('span', 'iseq-dir-path', '（未选择目录）');
  const btnBrowse = button('Browse', '', () => handlers.onBrowse());
  const btnRescan = button('Rescan', '', () => handlers.onRescan());
  row2.append(dirPath, btnBrowse, btnRescan);

  // ── 第 3 行：导航行 ────────────────────────────────────────
  const row3 = el('div', 'iseq-row');
  const btnPrev = button('◀ Prev', '', () => handlers.onPrev());
  const navLabel = el('span', 'iseq-nav-label', '— / —');
  const btnNext = button('Next ▶', '', () => handlers.onNext());
  row3.append(btnPrev, navLabel, btnNext);

  // ── 第 4 行：缩略图行 ──────────────────────────────────────
  const row4 = el('div', 'iseq-thumbs');
  const curThumb = el('div', 'iseq-thumb');
  const curImg = el('img');
  curImg.alt = 'current';
  const curLabel = el('span', '', '');
  curThumb.append(curImg, curLabel);

  const nextThumb = el('div', 'iseq-thumb');
  const nextImg = el('img');
  nextImg.alt = 'next';
  const nextLabel = el('span', '', '');
  nextThumb.append(nextImg, nextLabel);

  row4.append(curThumb, nextThumb);

  root.append(row1, row2, row3, row4);

  const refs = {
    root,
    statusText,
    progressBar,
    buttons,
    dirPath,
    navLabel,
    curImg,
    curLabel,
    nextImg,
    nextLabel,
    btnPrev,
    btnNext,
    btnBrowse,
    btnRescan,
  };

  return { root, refs };
}

// ────────────────────────────────────────────────────────────────
// 状态条渲染（五态 + 恢复态 + 错误态）
// ────────────────────────────────────────────────────────────────

function fmtTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function clearButtons(refs) {
  while (refs.buttons.firstChild) refs.buttons.removeChild(refs.buttons.firstChild);
}

/**
 * 渲染状态条。view 由调用方（image_sequencer.js）根据 state + 快照构造。
 *
 * view 结构：
 * {
 *   mode: 'IDLE' | 'AUTO_RUNNING' | 'STOPPING' | 'ABORTED' | 'ERROR',
 *   recovery: '' | 'stopped' | 'completed',
 *   index: number,
 *   total: number,
 *   filename: string,
 *   stoppedAt: number,
 *   lastError: string,
 * }
 */
export function renderStatusBar(refs, view, handlers) {
  const { mode, recovery, index, total, filename, stoppedAt, lastError } = view;
  const cur = Number.isFinite(index) ? index : 0;
  const tot = Number.isFinite(total) ? total : 0;

  refs.root.dataset.mode = mode;
  refs.root.dataset.recovery = recovery || '';

  // 进度条
  const pct = tot > 0 ? Math.max(0, Math.min(100, Math.round((cur / tot) * 100))) : 0;
  refs.progressBar.style.width = `${pct}%`;

  // 状态文字 + 按钮
  clearButtons(refs);

  if (mode === 'IDLE' && recovery === 'stopped') {
    refs.statusText.textContent = `⏸ 上次停在第 ${cur} / ${tot} 张（${fmtTime(stoppedAt)}）`;
    refs.buttons.append(
      button('Continue', 'iseq-btn--primary', () => handlers.onContinue()),
      button('Restart', '', () => handlers.onRestart()),
    );
    return;
  }

  if (mode === 'IDLE' && recovery === 'completed') {
    refs.statusText.textContent = `✅ 上次已跑完 ${tot} 张（${fmtTime(stoppedAt)}）`;
    refs.buttons.append(button('Restart', '', () => handlers.onRestart()));
    return;
  }

  if (mode === 'IDLE') {
    refs.statusText.textContent = tot > 0 ? `就绪 · 共 ${tot} 张` : '就绪';
    refs.buttons.append(button('Queue all', 'iseq-btn--primary', () => handlers.onQueueAll()));
    return;
  }

  if (mode === 'AUTO_RUNNING') {
    const name = filename ? ` · ${filename}` : '';
    refs.statusText.textContent = `▶ 正在处理第 ${cur} / ${tot} 张${name}`;
    refs.buttons.append(button('Stop', 'iseq-btn--danger', () => handlers.onStop()));
    return;
  }

  if (mode === 'STOPPING') {
    refs.statusText.textContent = `⏳ 正在停止…（第 ${cur} 张完成后停止）`;
    const b = button('停止中…', 'iseq-btn--danger', () => { /* noop */ });
    b.disabled = true;
    refs.buttons.append(b);
    return;
  }

  if (mode === 'ABORTED') {
    refs.statusText.textContent = `⏹ 已停止在第 ${cur} / ${tot} 张`;
    refs.buttons.append(
      button('Continue', 'iseq-btn--primary', () => handlers.onContinue()),
      button('Restart', '', () => handlers.onRestart()),
    );
    return;
  }

  if (mode === 'ERROR') {
    const short = (lastError || '').slice(0, 120);
    refs.statusText.textContent = `⚠ 第 ${cur} 张出错后停止：${short}`;
    refs.buttons.append(
      button('Continue', 'iseq-btn--primary', () => handlers.onContinue()),
      button('Restart', '', () => handlers.onRestart()),
    );
    return;
  }

  // 兜底
  refs.statusText.textContent = '就绪';
  refs.buttons.append(button('Queue all', 'iseq-btn--primary', () => handlers.onQueueAll()));
}

// ────────────────────────────────────────────────────────────────
// 目录行 / 导航行 / 缩略图行 渲染
// ────────────────────────────────────────────────────────────────

export function renderDirRow(refs, dir) {
  refs.dirPath.textContent = dir || '（未选择目录）';
  refs.dirPath.title = dir || '';
}

export function renderNavRow(refs, { index, total, filename, hasPrev, hasNext }) {
  const cur = Number.isFinite(index) ? index : 0;
  const tot = Number.isFinite(total) ? total : 0;
  if (tot > 0) {
    const shown = Math.min(cur + 1, tot);
    const name = filename ? ` · ${filename}` : '';
    refs.navLabel.textContent = `第 ${shown} / ${tot} 张${name}`;
  } else {
    refs.navLabel.textContent = '— / —';
  }
  refs.btnPrev.disabled = !hasPrev;
  refs.btnNext.disabled = !hasNext;
}

export function renderThumbs(refs, { currentUrl, currentName, nextUrl, nextName }) {
  if (currentUrl) {
    refs.curImg.src = currentUrl;
    refs.curImg.style.visibility = 'visible';
  } else {
    refs.curImg.removeAttribute('src');
    refs.curImg.style.visibility = 'hidden';
  }
  refs.curLabel.textContent = currentName || '';

  if (nextUrl) {
    refs.nextImg.src = nextUrl;
    refs.nextImg.style.visibility = 'visible';
  } else {
    refs.nextImg.removeAttribute('src');
    refs.nextImg.style.visibility = 'hidden';
  }
  refs.nextLabel.textContent = nextName || '';
}

// ────────────────────────────────────────────────────────────────
// 便捷：一次性渲染全部四行
// ────────────────────────────────────────────────────────────────

/**
 * 由 image_sequencer.js 调用，传入统一的 viewModel。
 *
 * viewModel = {
 *   status: { mode, recovery, index, total, filename, stoppedAt, lastError },
 *   dir: string,
 *   nav: { index, total, filename, hasPrev, hasNext },
 *   thumbs: { currentUrl, currentName, nextUrl, nextName },
 * }
 */
export function renderAll(refs, viewModel, handlers) {
  renderStatusBar(refs, viewModel.status, handlers);
  renderDirRow(refs, viewModel.dir);
  renderNavRow(refs, viewModel.nav);
  renderThumbs(refs, viewModel.thumbs);
}