// © 2027 Herman Kwan | Released under the MIT License
// web/js/nodes/loader_pick.js
// Pure Native folder pick outcome decision for ImageSeqLoader; no DOM, no HTTP.
// @layer engine
// @version v1.1.0.20261227.1 | @date 2026-12-27 | Picked prompt file carried through; release comment polish

// --- Outcome Decision ---

function fallback(reason) {
  return { action: "fallback", dir: "", reason };
}

// One decision per pick result: load, cancelled, or fallback to the Server drawer.
export function decideNativePickOutcome(picked) {
  const dir = String(picked?.path || picked?.dir || "").trim();
  // A prompt pick names the JSON file the user chose; carry it so the
  // editor makes that file current instead of the folder's first file.
  if (picked?.ok && dir) return { action: "load", dir, file: String(picked?.file || ""), reason: "" };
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
