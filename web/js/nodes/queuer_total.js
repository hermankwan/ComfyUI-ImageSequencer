// © 2026 Herman Kwan | Released under the MIT License
// web/js/nodes/queuer_total.js
// Pure Queuer total readout text shared by the logic layer and its tests.
// @layer engine
// @version v1.0.3.20261220.7 | @date 2026-12-20 | Unresolved connected slot keeps its previous count

// (auto) means max_total is unconnected; a wired limit always reads as max.
export function formatQueuerTotalText({ total = 0, connected = false } = {}) {
  const safeTotal = Math.max(0, Math.floor(Number(total) || 0));
  return connected ? `Total: ${safeTotal} (max)` : `Total: ${safeTotal} (auto)`;
}

// Slot counts are semicolon separated; Total follows a pipe separator.
export function formatQueuerSlotSummary({ slotCounts = [0, 0, 0], total = 0, connected = false } = {}) {
  const counts = [0, 1, 2].map((i) =>
    Math.max(0, Math.floor(Number(slotCounts?.[i]) || 0)),
  );
  const totalText = formatQueuerTotalText({ total, connected });
  return `Slot: i1/s1=${counts[0]}; i2/s2=${counts[1]}; i3/s3=${counts[2]} | ${totalText}`;
}

// A still-connected slot whose count cannot be resolved on a restore or
// connection resync (an external passthrough source, a Loader still
// restoring) keeps its previous count while progress exists, so the
// total never collapses under an interrupted run. A disconnected slot
// or an authoritative resync (sequence changed, Rescan) drops to zero.
export function preserveUnresolvedSlotCounts({
  slotCounts = [0, 0, 0],
  previousSlotCounts = [0, 0, 0],
  connectedSlots = [false, false, false],
  hasProgress = false,
} = {}) {
  return [0, 1, 2].map((i) => {
    const count = Math.max(0, Math.floor(Number(slotCounts?.[i]) || 0));
    const previous = Math.max(0, Math.floor(Number(previousSlotCounts?.[i]) || 0));
    if (count === 0 && previous > 0 && connectedSlots?.[i] && hasProgress) return previous;
    return count;
  });
}
