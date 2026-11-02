/**
 * ComfyUI-ImageSequencer — Timer 事件契约
 *
 * 职责边界（ARCHITECTURE.md 第 6 节）：
 * - 定义并派发三个 iseq:auto-* 事件
 * - 事件通过 document.dispatchEvent(new CustomEvent(name, { detail })) 派发
 * - 完全不碰 DOM、不读写 localStorage、不发 fetch
 *
 * V1 状态：
 * - emitAutoAbort 有完整实现，由 state.js 的 finalizeStop() 调用
 *   （V1 无 auto-queue，finalizeStop 不会被触发；但函数就位，V2 直接可用）
 * - emitAutoStart / emitAutoEnd 同样就位，V2 由 queue.js 调用
 *
 * 事件命名空间前缀固定为 iseq:，禁止改动。
 */

// ────────────────────────────────────────────────────────────────
// 事件名常量
// ────────────────────────────────────────────────────────────────

export const EVT_AUTO_START = 'iseq:auto-start';
export const EVT_AUTO_END = 'iseq:auto-end';
export const EVT_AUTO_ABORT = 'iseq:auto-abort';

// ────────────────────────────────────────────────────────────────
// 内部派发
// ────────────────────────────────────────────────────────────────

function dispatch(name, detail) {
  try {
    document.dispatchEvent(new CustomEvent(name, { detail }));
  } catch (e) {
    // 事件派发失败不应中断主流程
    console.warn(`[ImageSequencer] 派发 ${name} 失败`, e);
  }
}

// ────────────────────────────────────────────────────────────────
// 公开：三个事件的发射函数
// ────────────────────────────────────────────────────────────────

/**
 * iseq:auto-start
 * 触发时机：auto-queue 每次 app.queuePrompt() 之前（V2）
 *
 * @param {{nodeId:number, index:number, total:number}} payload
 */
export function emitAutoStart(payload) {
  dispatch(EVT_AUTO_START, {
    nodeId: payload && payload.nodeId,
    index: payload && payload.index,
    total: payload && payload.total,
  });
}

/**
 * iseq:auto-end
 * 触发时机：每次 execution_success 后（V2）
 *
 * @param {{nodeId:number, index:number, total:number, done:boolean}} payload
 */
export function emitAutoEnd(payload) {
  dispatch(EVT_AUTO_END, {
    nodeId: payload && payload.nodeId,
    index: payload && payload.index,
    total: payload && payload.total,
    done: !!(payload && payload.done),
  });
}

/**
 * iseq:auto-abort
 * 触发时机：finalizeStop() 内部，当前张 execution_success / execution_error 之后（V2）
 *
 * @param {{nodeId:number, index:number, total:number, reason:'stop'|'error', lastError:string}} payload
 */
export function emitAutoAbort(payload) {
  dispatch(EVT_AUTO_ABORT, {
    nodeId: payload && payload.nodeId,
    index: payload && payload.index,
    total: payload && payload.total,
    reason: payload && payload.reason === 'error' ? 'error' : 'stop',
    lastError: (payload && payload.lastError) || '',
  });
}