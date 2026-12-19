// web/js/nodes/queuer_total.js
// Pure Queuer total readout text shared by the logic layer and its tests.
// @layer engine
// @version v1.0.2.20261218.12 | @date 2026-12-18 | Simplified total: max or auto, no cap number

// (auto) means max_total is unconnected; a wired limit always reads as max.
export function formatQueuerTotalText({ total = 0, connected = false } = {}) {
  const safeTotal = Math.max(0, Math.floor(Number(total) || 0));
  return connected ? `Total: ${safeTotal} (max)` : `Total: ${safeTotal} (auto)`;
}
