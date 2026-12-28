// © 2026 Herman Kwan | Released under the MIT License
// web/js/nodes/queuer_total.js
// Pure Queuer total readout text shared by the logic layer and its tests.
// @layer engine
// @version v1.1.0.20261227.1 | @date 2026-12-27 | Queuer info lines; release comment polish

// (auto) means the total input is unconnected; a wired limit reads as max.
export function formatQueuerTotalText({ total = 0, connected = false } = {}) {
  const safeTotal = Math.max(0, Math.floor(Number(total) || 0));
  return connected ? `Total: ${safeTotal} (max)` : `Total: ${safeTotal} (auto)`;
}

// Slot counts are semicolon separated; the prompt count follows a pipe.
// Total sits on the Index line below, since it includes the prompts.
// Each slot reads sN for a sequence list or iN for an image tensor; an
// empty or unresolved slot reads sN= 0.
export function formatQueuerSlotSummary({
  slotCounts = [0, 0, 0, 0, 0],
  slotKinds = [],
  promptCount = 0,
} = {}) {
  const parts = [0, 1, 2, 3, 4].map((i) => {
    const count = Math.max(0, Math.floor(Number(slotCounts?.[i]) || 0));
    const prefix = slotKinds?.[i] === "image" ? "i" : "s";
    return `${prefix}${i + 1}= ${count}`;
  });
  const prompts = Math.max(0, Math.floor(Number(promptCount) || 0));
  return `Slot: ${parts.join("; ")} | Prompts: ${prompts}`;
}

// A still-connected slot whose count cannot be resolved on a restore or
// connection resync (an external passthrough source, a Loader still
// restoring) keeps its previous count while progress exists, so the
// total never collapses under an interrupted run. A disconnected slot
// or an authoritative resync (sequence changed, Rescan) drops to zero.
export function preserveUnresolvedSlotCounts({
  slotCounts = [0, 0, 0, 0, 0],
  previousSlotCounts = [0, 0, 0, 0, 0],
  connectedSlots = [false, false, false, false, false],
  hasProgress = false,
} = {}) {
  return [0, 1, 2, 3, 4].map((i) => {
    const count = Math.max(0, Math.floor(Number(slotCounts?.[i]) || 0));
    const previous = Math.max(0, Math.floor(Number(previousSlotCounts?.[i]) || 0));
    if (count === 0 && previous > 0 && connectedSlots?.[i] && hasProgress) return previous;
    return count;
  });
}
