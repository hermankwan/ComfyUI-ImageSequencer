/**
 * ComfyUI-ImageSequencer — 状态层
 *
 * 职责边界（ARCHITECTURE.md 第 4/5 节）：
 * - 四态内存状态机：IDLE / AUTO_RUNNING / STOPPING / ABORTED
 * - localStorage 快照读写：readSnapshot / writeSnapshot / clearSnapshot / needsRecovery
 * - requestStop / finalizeStop 幂等
 * - 完全不碰 DOM（DOM 在 dom.js）
 * - 不直接发 fetch（api.js 负责）
 *
 * 事件派发通过 timer.js 的 emitAutoAbort（V1 仅有函数，V2 激活调用链）。
 */

import { emitAutoAbort } from './timer.js';

// ────────────────────────────────────────────────────────────────
// 常量
// ────────────────────────────────────────────────────────────────

export const MODE = Object.freeze({
  IDLE: 'IDLE',
  AUTO_RUNNING: 'AUTO_RUNNING',
  STOPPING: 'STOPPING',
  ABORTED: 'ABORTED',
});

export const SNAPSHOT_STATUS = Object.freeze({
  IDLE: 'IDLE',
  STOPPED: 'STOPPED',
  COMPLETED: 'COMPLETED',
});

const LS_LAST_DIR = 'ISeq.lastDir';
const LS_PROGRESS_PREFIX = 'ISeq.progress.';
const SNAPSHOT_VERSION = 1;

// ────────────────────────────────────────────────────────────────
// workflowId / nodeId → localStorage key
// ────────────────────────────────────────────────────────────────

/**
 * 取当前 workflow 的稳定标识。
 * 优先 app.graph.serialize().id（存在则用），回退 app.graph.id，再回退 'default'。
 * 该函数在每次读写时调用，不缓存。
 */
function getWorkflowId(app) {
  try {
    if (app && app.graph) {
      const s = typeof app.graph.serialize === 'function' ? app.graph.serialize() : null;
      if (s && s.id) return String(s.id);
      if (app.graph.id != null) return String(app.graph.id);
    }
  } catch (_) { /* ignore */ }
  return 'default';
}

function progressKey(app, nodeId) {
  return `${LS_PROGRESS_PREFIX}${getWorkflowId(app)}.${nodeId}`;
}

// ────────────────────────────────────────────────────────────────
// 快照读写（localStorage）
// ────────────────────────────────────────────────────────────────

/**
 * 读快照。不存在或解析失败返回 null。
 * 不做版本迁移（V1 只有 version 1）。
 */
export function readSnapshot(app, nodeId) {
  try {
    const raw = localStorage.getItem(progressKey(app, nodeId));
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return null;
    if (obj.version !== SNAPSHOT_VERSION) return null;
    // 字段兜底，避免旧数据缺字段导致下游 undefined
    return {
      version: SNAPSHOT_VERSION,
      dir: typeof obj.dir === 'string' ? obj.dir : '',
      index: Number.isFinite(obj.index) ? obj.index : 0,
      total: Number.isFinite(obj.total) ? obj.total : 0,
      status: obj.status === SNAPSHOT_STATUS.STOPPED || obj.status === SNAPSHOT_STATUS.COMPLETED
        ? obj.status
        : SNAPSHOT_STATUS.IDLE,
      stoppedAt: Number.isFinite(obj.stoppedAt) ? obj.stoppedAt : 0,
      lastError: typeof obj.lastError === 'string' ? obj.lastError : '',
      filesSignature: typeof obj.filesSignature === 'string' ? obj.filesSignature : '',
    };
  } catch (_) {
    return null;
  }
}

/**
 * 写快照。partial 中未提供的字段沿用现有快照或默认值。
 * 写失败（隐私模式 / 配额满）静默吞掉，不影响主流程。
 */
export function writeSnapshot(app, nodeId, partial) {
  const prev = readSnapshot(app, nodeId) || {};
  const next = {
    version: SNAPSHOT_VERSION,
    dir: partial.dir !== undefined ? partial.dir : (prev.dir || ''),
    index: partial.index !== undefined ? partial.index : (prev.index || 0),
    total: partial.total !== undefined ? partial.total : (prev.total || 0),
    status: partial.status !== undefined ? partial.status : (prev.status || SNAPSHOT_STATUS.IDLE),
    stoppedAt: partial.stoppedAt !== undefined ? partial.stoppedAt : (prev.stoppedAt || 0),
    lastError: partial.lastError !== undefined ? partial.lastError : (prev.lastError || ''),
    filesSignature: partial.filesSignature !== undefined
      ? partial.filesSignature
      : (prev.filesSignature || ''),
  };
  try {
    localStorage.setItem(progressKey(app, nodeId), JSON.stringify(next));
  } catch (_) { /* ignore */ }
  return next;
}

export function clearSnapshot(app, nodeId) {
  try {
    localStorage.removeItem(progressKey(app, nodeId));
  } catch (_) { /* ignore */ }
}

/**
 * 恢复判定（ARCHITECTURE.md 5.4）：
 *   snapshot !== null
 *   && status === "STOPPED"
 *   && index > 0
 *   && index < total
 */
export function needsRecovery(snapshot) {
  return !!snapshot
    && snapshot.status === SNAPSHOT_STATUS.STOPPED
    && snapshot.index > 0
    && snapshot.index < snapshot.total;
}

export function isCompletedSnapshot(snapshot) {
  return !!snapshot && snapshot.status === SNAPSHOT_STATUS.COMPLETED;
}

// ────────────────────────────────────────────────────────────────
// lastDir（上次浏览目录，纯前端记忆）
// ────────────────────────────────────────────────────────────────

export function readLastDir() {
  try {
    return localStorage.getItem(LS_LAST_DIR) || '';
  } catch (_) {
    return '';
  }
}

export function writeLastDir(dir) {
  try {
    if (dir) localStorage.setItem(LS_LAST_DIR, dir);
    else localStorage.removeItem(LS_LAST_DIR);
  } catch (_) { /* ignore */ }
}

// ────────────────────────────────────────────────────────────────
// 四态状态机
// ────────────────────────────────────────────────────────────────

/**
 * 创建一个节点绑定的状态机实例。
 * 不持久化 mode；F5 后新建实例，mode 回 IDLE。
 *
 * 字段：
 *   mode       — MODE 之一
 *   nodeId     — 节点 id
 *   index      — 当前张 index（由外部同步写入，state 不主动读 widget）
 *   total      — 总张数
 *   lastError  — 最近一次错误信息（finalizeStop(false, err) 时写入）
 */
export function createState(app, nodeId) {
  return {
    app,
    nodeId,
    mode: MODE.IDLE,
    index: 0,
    total: 0,
    lastError: '',
  };
}

/**
 * IDLE → AUTO_RUNNING。
 * 仅 IDLE 下生效，其余 no-op。
 * 同时按 5.3 写入 IDLE 快照（index=0 时）。
 */
export function beginAutoRun(state, { index, total, dir } = {}) {
  if (state.mode !== MODE.IDLE) return false;
  state.mode = MODE.AUTO_RUNNING;
  if (Number.isFinite(index)) state.index = index;
  if (Number.isFinite(total)) state.total = total;
  state.lastError = '';
  if (state.index === 0) {
    writeSnapshot(state.app, state.nodeId, {
      dir: dir || '',
      index: 0,
      total: state.total,
      status: SNAPSHOT_STATUS.IDLE,
      stoppedAt: 0,
      lastError: '',
    });
  }
  return true;
}

/**
 * AUTO_RUNNING → STOPPING。
 * 幂等：非 AUTO_RUNNING 下调用是 no-op。
 * 不写快照、不发事件（ARCHITECTURE.md 4.3 / 7.3）。
 */
export function requestStop(state) {
  if (state.mode !== MODE.AUTO_RUNNING) return false;
  state.mode = MODE.STOPPING;
  return true;
}

/**
 * STOPPING → ABORTED。
 * 仅 STOPPING 下生效，重复调用 no-op。
 * 内部顺序固定：写快照 → 置 ABORTED → 发 iseq:auto-abort。
 *
 * @param {boolean} success  当前张是否成功
 * @param {string}  [error]  失败时的错误信息
 * @param {object}  [ctx]    { total, dir, index } 用于快照与事件 payload
 */
export function finalizeStop(state, success, error, ctx = {}) {
  if (state.mode !== MODE.STOPPING) return false;

  const total = Number.isFinite(ctx.total) ? ctx.total : state.total;
  const curIndex = Number.isFinite(ctx.index) ? ctx.index : state.index;
  const dir = ctx.dir || '';
  const lastError = success ? '' : (error || '');

  // 1. 写快照（5.3：成功 index+1，失败保持当前 index）
  const snapIndex = success ? Math.min(curIndex + 1, total || curIndex + 1) : curIndex;
  writeSnapshot(state.app, state.nodeId, {
    dir,
    index: snapIndex,
    total,
    status: SNAPSHOT_STATUS.STOPPED,
    stoppedAt: Date.now(),
    lastError,
  });

  // 2. 置 ABORTED
  state.mode = MODE.ABORTED;
  state.lastError = lastError;
  state.index = curIndex;
  state.total = total;

  // 3. 发事件（V2 生效；V1 timer.js 只定义不派发逻辑，但函数会派发 CustomEvent，
  //    没有监听者时无害）
  emitAutoAbort({
    nodeId: state.nodeId,
    index: curIndex,
    total,
    reason: success ? 'stop' : 'error',
    lastError,
  });

  return true;
}

/**
 * 最后一张成功：AUTO_RUNNING → IDLE，写 COMPLETED 快照。
 * 仅 AUTO_RUNNING 下生效。
 */
export function finishAll(state, { total, dir } = {}) {
  if (state.mode !== MODE.AUTO_RUNNING) return false;
  const t = Number.isFinite(total) ? total : state.total;
  writeSnapshot(state.app, state.nodeId, {
    dir: dir || '',
    index: t,
    total: t,
    status: SNAPSHOT_STATUS.COMPLETED,
    stoppedAt: 0,
    lastError: '',
  });
  state.mode = MODE.IDLE;
  state.index = t;
  state.total = t;
  state.lastError = '';
  return true;
}

/**
 * ABORTED / IDLE → IDLE。
 * 用于 Continue / Restart 点击后重置状态。
 * Continue 时不清快照；Restart 时由调用方先 clearSnapshot。
 */
export function resetToIdle(state, { index, total } = {}) {
  state.mode = MODE.IDLE;
  if (Number.isFinite(index)) state.index = index;
  if (Number.isFinite(total)) state.total = total;
  state.lastError = '';
  return true;
}

// ────────────────────────────────────────────────────────────────
// 便捷：从 widget 值同步 state 的 index/total（不改变 mode）
// ────────────────────────────────────────────────────────────────

export function syncIndex(state, index) {
  if (Number.isFinite(index)) state.index = index;
}

export function syncTotal(state, total) {
  if (Number.isFinite(total)) state.total = total;
}