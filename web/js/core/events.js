// Centralized custom event bus for ComfyUI-ImageSequencer frontend modules.

import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";

export const ISEQ_EVENTS = Object.freeze({
  QUEUE_START: "iseq:queue-start",
  QUEUE_TICK: "iseq:queue-tick",
  QUEUE_STOPPING: "iseq:queue-stopping",
  QUEUE_END: "iseq:queue-end",
  QUEUE_INTERRUPT: "iseq:queue-interrupt",
  SEQUENCE_CHANGED: "iseq:sequence-changed",
});

function getBridgeBus() {
  const bus = app?.api || api || null;
  if (!bus || bus === window || typeof bus.dispatchEvent !== "function") {
    return null;
  }
  return bus;
}

export const ISeqEvents = {
  emit(eventName, detail = undefined) {
    if (typeof eventName !== "string" || !eventName || typeof window === "undefined") {
      return;
    }
    window.dispatchEvent(new CustomEvent(eventName, { detail }));

    const bridge = getBridgeBus();
    if (bridge) {
      try {
        bridge.dispatchEvent(new CustomEvent(eventName, { detail }));
      } catch (_) {}
    }
  },

  on(eventName, callback) {
    if (
      typeof eventName !== "string" ||
      !eventName ||
      typeof callback !== "function" ||
      typeof window === "undefined"
    ) {
      return;
    }
    window.addEventListener(eventName, callback);
  },

  off(eventName, callback) {
    if (
      typeof eventName !== "string" ||
      !eventName ||
      typeof callback !== "function" ||
      typeof window === "undefined"
    ) {
      return;
    }
    window.removeEventListener(eventName, callback);
  },
};