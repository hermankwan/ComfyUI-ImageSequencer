// © 2026 Herman Kwan | Released under the MIT License
// web/js/nodes/loader_pick.js
// Pure Native folder pick outcome decision for ImageSeqLoader; no DOM, no HTTP.
// @layer engine
// @version v1.0.3.20261219.1 | @date 2026-12-17 | Stage 7.3 split Native and Server folder entries

// --- Outcome Decision ---

function fallback(reason) {
  return { action: "fallback", dir: "", reason };
}

// One decision per pick result: load, cancelled, or fallback to the Server drawer.
export function decideNativePickOutcome(picked) {
  const dir = String(picked?.path || picked?.dir || "").trim();
  if (picked?.ok && dir) return { action: "load", dir, reason: "" };
  const code = String(picked?.code || "");
  if (picked?.cancelled || code.includes("cancelled")) {
    return { action: "cancelled", dir: "", reason: "Native folder selection cancelled." };
  }
  if (picked?.ok) return fallback("Native folder picker returned no folder.");
  if (Number(picked?.status) === 404) {
    return fallback("Native folder picker is not available on this server.");
  }
  const reason = String(picked?.error || picked?.message || "").trim();
  return fallback(reason || "Native folder picker is unavailable on this server.");
}

// Thrown errors share the fallback path; the soft HTTP layer rarely throws.
export function decideNativePickError(err) {
  if (Number(err?.status) === 404) {
    return fallback("Native folder picker is not available on this server.");
  }
  return fallback(`Native folder picker failed: ${err?.message || err}`);
}
