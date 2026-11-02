/**
 * ComfyUI-ImageSequencer — auto-queue（V2 实现，V1 空壳）
 *
 * 职责边界（ARCHITECTURE.md 第 4/6 节，V2 激活）：
 * - 监听 ComfyUI 的 execution_success / execution_error
 * - 检查当前节点的 state.mode 是否为 AUTO_RUNNING / STOPPING
 * - AUTO_RUNNING 且未到末张 → emitAutoStart → app.queuePrompt() 下一张
 * - AUTO_RUNNING 且到末张 → finishAll + emitAutoEnd(done:true) → 回 IDLE
 * - STOPPING 且当前张结束 → finalizeStop(...) → 回 ABORTED → emitAutoAbort
 *
 * V1 状态：
 * - 本文件是空壳，导出 installQueueHook / uninstallQueueHook 两个函数
 * - installQueueHook 在 V1 中不挂任何监听器，只返回 false（表示"未启用"）
 * - image_sequencer.js 的 onExecuted 在 V1 承担"手动逐张推进 index"的职责，
 *   不调用本模块
 * - V2 接入时：installQueueHook 挂监听器，image_sequencer.js 的 onExecuted
 *   把 index 推进逻辑委托给 queue.js
 *
 * 全局 hook flag（ARCHITECTURE.md 与项目交接摘要）：
 *   app._ISeqQueueHookInstalled  ——  全局单例，避免重复挂载
 *   区别于原版 Sequential Image Loader 的 _SeqLoaderQueueHookInstalled
 */

export const HOOK_FLAG = '_ISeqQueueHookInstalled';

// ────────────────────────────────────────────────────────────────
// V1 空壳：不做任何事
// ────────────────────────────────────────────────────────────────

/**
 * 安装 auto-queue 监听器。
 *
 * V1 实现：直接返回 false，不挂任何监听器。
 * V2 实现（伪代码，供参考）：
 *
 *   if (app[HOOK_FLAG]) return false;
 *   app[HOOK_FLAG] = true;
 *
 *   const onSuccess = (msg) => { ... }
 *   const onError   = (msg) => { ... }
 *   api.addEventListener('execution_success', onSuccess);
 *   api.addEventListener('execution_error',   onError);
 *
 *   保存 unsubscribe 句柄供 uninstallQueueHook 使用
 *   return true;
 *
 * @param {object} app          ComfyUI app 实例
 * @param {object} ctx          节点上下文（node.__iseq）
 * @returns {boolean}           是否成功安装（V1 永远 false）
 */
export function installQueueHook(app, ctx) { // eslint-disable-line no-unused-vars
  return false;
}

/**
 * 卸载 auto-queue 监听器。
 *
 * V1 实现：no-op。
 * V2 实现：清 app[HOOK_FLAG]、移除监听器。
 *
 * @param {object} app
 * @returns {boolean}           是否成功卸载（V1 永远 false）
 */
export function uninstallQueueHook(app) { // eslint-disable-line no-unused-vars
  return false;
}

// ────────────────────────────────────────────────────────────────
// V2 预留：事件顺序约束的注释（不在 V1 执行）
// ────────────────────────────────────────────────────────────────

/*
V2 接入时，必须遵守 ARCHITECTURE.md 6.4 的事件顺序：

  最后一张成功：
    emitAutoEnd({ done: true })
    —— 不发 emitAutoAbort

  中途 Stop：
    emitAutoEnd({ done: false })
    emitAutoAbort({ reason: 'stop' })
    —— 顺序固定，先 end 再 abort

  出错停止：
    emitAutoEnd({ done: false })
    emitAutoAbort({ reason: 'error', lastError: <msg> })

状态转移（ARCHITECTURE.md 4.2）：
  AUTO_RUNNING + execution_success + 非末张 → emitAutoStart + queuePrompt
  AUTO_RUNNING + execution_success + 末张   → finishAll + emitAutoEnd(done:true) → IDLE
  AUTO_RUNNING + execution_error            → 视同 Stop，走 finalizeStop(false, err)
  STOPPING     + execution_success          → finalizeStop(true)  → ABORTED
  STOPPING     + execution_error            → finalizeStop(false, err) → ABORTED

注意：V2 必须在每次 queuePrompt 之前 emitAutoStart，
      并确保 state.index 与即将处理的图片 index 一致。
*/