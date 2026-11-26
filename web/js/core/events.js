// web/js/core/events.js
// Centralized custom event bus for ComfyUI-ImageSequencer frontend modules.

export const ISEQ_EVENTS = Object.freeze({
  QUEUE_START: 'iseq:queue-start',
  QUEUE_TICK: 'iseq:queue-tick',
  QUEUE_END: 'iseq:queue-end',
});

export const ISeqEvents = {
  emit(eventName, detail = undefined) {
    if (typeof eventName !== 'string' || !eventName) return;
    const event = new CustomEvent(eventName, { detail });
    window.dispatchEvent(event);
  },

  on(eventName, callback) {
    if (typeof eventName !== 'string' || !eventName || typeof callback !== 'function') return;
    window.addEventListener(eventName, callback);
  },

  off(eventName, callback) {
    if (typeof eventName !== 'string' || !eventName || typeof callback !== 'function') return;
    window.removeEventListener(eventName, callback);
  },
};