// © 2026 Herman Kwan | Released under the MIT License
// web/js/core/editor_font_zoom.js
// Ctrl+mouse-wheel text zoom for prompt and embed editors, size remembered.
// @layer core
// @version v1.1.0.20261227.1 | @date 2026-12-27 | Legacy key fallback; release comment polish

export const EDITOR_FONT_MIN = 9;
export const EDITOR_FONT_MAX = 24;

export function clampEditorFontSize(size, {
  defaultSize = 11,
  minSize = EDITOR_FONT_MIN,
  maxSize = EDITOR_FONT_MAX,
} = {}) {
  const fallback = Number.isFinite(Number(defaultSize)) ? Number(defaultSize) : 11;
  const value = Number.isFinite(Number(size)) ? Number(size) : fallback;
  return Math.min(maxSize, Math.max(minSize, Math.round(value * 2) / 2));
}

function storage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

// Attach Ctrl/Cmd+wheel zoom to one or more text fields sharing one
// remembered size. A plain wheel is left completely alone so the field
// (or its panel) keeps scrolling; only the modified wheel is consumed,
// which also stops it zooming the canvas behind an in-node editor.
export function attachEditorFontZoom(elements, {
  storageKey,
  legacyStorageKey = "",
  defaultSize = 11,
  minSize = EDITOR_FONT_MIN,
  maxSize = EDITOR_FONT_MAX,
  label = "editor",
} = {}) {
  const fields = (Array.isArray(elements) ? elements : [elements])
    .filter((field) => field?.style && field.addEventListener);
  const options = { defaultSize, minSize, maxSize };
  let size = clampEditorFontSize(defaultSize, options);
  if (storageKey) {
    try {
      let saved = storage()?.getItem(storageKey);
      if ((saved == null || saved === "") && legacyStorageKey) {
        saved = storage()?.getItem(legacyStorageKey);
      }
      if (saved != null && saved !== "") size = clampEditorFontSize(saved, options);
    } catch { /* corrupted/unavailable storage: keep the default */ }
  }
  const hint = `Ctrl + mouse wheel: zoom ${label} text (${minSize}–${maxSize}px, remembered). Plain wheel scrolls.`;
  const apply = (next, remember = false) => {
    size = clampEditorFontSize(next, options);
    for (const field of fields) {
      field.style.fontSize = `${size}px`;
      const base = field.dataset?.iseqFontZoomTitle ?? field.title ?? "";
      if (field.dataset) field.dataset.iseqFontZoomTitle = base;
      field.title = base ? `${base}\n${hint} Current: ${size}px.` : `${hint} Current: ${size}px.`;
    }
    if (remember && storageKey) {
      try { storage()?.setItem(storageKey, String(size)); } catch { /* private mode */ }
    }
    return size;
  };
  const onWheel = (event) => {
    if (!event.ctrlKey && !event.metaKey) return;
    const delta = Number(event.deltaY) || 0;
    if (!delta) return;
    event.preventDefault();
    event.stopPropagation();
    // One step per wheel notch; line/page delta modes count the same.
    apply(size + (delta < 0 ? 1 : -1), true);
  };
  for (const field of fields) {
    field.addEventListener("wheel", onWheel, { passive: false });
  }
  apply(size);
  return { apply, getSize: () => size };
}
