// © 2027 Herman Kwan | Released under the MIT License
// web/js/core/dialog_resize.js
// Drag-to-resize for centred expand-editor dialogs, with remembered size.
// @layer core
// @version v1.1.0.20261227.1 | @date 2026-12-27 | Resizable expand editors; release comment polish

// Clamp a dialog size to its minimum and to the viewport (leaving a
// small margin so edges stay reachable on smaller windows).
export function clampDialogSize(width, height, {
  minWidth = 480, minHeight = 360,
  viewportWidth = 0, viewportHeight = 0,
} = {}) {
  const maxWidth = viewportWidth > 0 ? Math.max(minWidth, viewportWidth - 24) : Infinity;
  const maxHeight = viewportHeight > 0 ? Math.max(minHeight, viewportHeight - 24) : Infinity;
  return {
    width: Math.round(Math.min(maxWidth, Math.max(minWidth, Number(width) || minWidth))),
    height: Math.round(Math.min(maxHeight, Math.max(minHeight, Number(height) || minHeight))),
  };
}

function storage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

const EDGES = [
  ["n", "top:-4px;left:14px;right:14px;height:8px;cursor:ns-resize;"],
  ["s", "bottom:-4px;left:14px;right:14px;height:8px;cursor:ns-resize;"],
  ["w", "left:-4px;top:14px;bottom:14px;width:8px;cursor:ew-resize;"],
  ["e", "right:-4px;top:14px;bottom:14px;width:8px;cursor:ew-resize;"],
  ["nw", "top:-4px;left:-4px;width:16px;height:16px;cursor:nwse-resize;"],
  ["ne", "top:-4px;right:-4px;width:16px;height:16px;cursor:nesw-resize;"],
  ["sw", "bottom:-4px;left:-4px;width:16px;height:16px;cursor:nesw-resize;"],
  ["se", "bottom:-2px;right:-2px;width:18px;height:18px;cursor:nwse-resize;"],
];

// Make a centred dialog panel resizable by dragging any edge/corner.
// The panel sits in a flex-centred overlay, so a translate offset keeps
// the opposite edge fixed while the dragged edge follows the pointer.
// Size (not position) is remembered in localStorage under storageKey;
// the bottom-right grip is keyboard-focusable (arrow keys resize,
// Shift for larger steps, Home restores the default size).
export function makeDialogResizable(panel, {
  storageKey, minWidth = 480, minHeight = 360, label = "Resize editor",
} = {}) {
  if (!panel?.style || typeof document === "undefined") return null;
  panel.style.position = "relative";
  panel.style.boxSizing = "border-box";
  let offsetX = 0;
  let offsetY = 0;
  const viewport = () => ({
    viewportWidth: globalThis.innerWidth || 0,
    viewportHeight: globalThis.innerHeight || 0,
  });
  const apply = (width, height) => {
    const size = clampDialogSize(width, height, { minWidth, minHeight, ...viewport() });
    panel.style.width = `${size.width}px`;
    panel.style.height = `${size.height}px`;
    panel.style.maxWidth = "calc(100vw - 24px)";
    panel.style.maxHeight = "calc(100vh - 24px)";
    return size;
  };
  const remember = (size) => {
    if (!storageKey) return;
    try { storage()?.setItem(storageKey, JSON.stringify(size)); } catch { /* private mode */ }
  };
  const currentSize = () => {
    const rect = panel.getBoundingClientRect?.();
    return {
      width: rect?.width || parseFloat(panel.style.width) || minWidth,
      height: rect?.height || parseFloat(panel.style.height) || minHeight,
    };
  };
  // Restore the remembered size before first paint of the dialog.
  if (storageKey) {
    try {
      const saved = JSON.parse(storage()?.getItem(storageKey) || "null");
      if (saved?.width && saved?.height) apply(saved.width, saved.height);
    } catch { /* corrupted value: keep the default size */ }
  }
  const setOffset = () => {
    panel.style.transform = offsetX || offsetY
      ? `translate(${Math.round(offsetX)}px, ${Math.round(offsetY)}px)` : "";
  };
  // Resize by a pointer/keyboard delta for one edge set ("e", "se", …),
  // keeping the opposite edge fixed; returns the applied size.
  const resizeBy = (edge, dx, dy, start) => {
    let { width, height } = start;
    if (edge.includes("e")) width += dx;
    if (edge.includes("w")) width -= dx;
    if (edge.includes("s")) height += dy;
    if (edge.includes("n")) height -= dy;
    const size = apply(width, height);
    const appliedDx = edge.includes("e") ? size.width - start.width
      : edge.includes("w") ? start.width - size.width : 0;
    const appliedDy = edge.includes("s") ? size.height - start.height
      : edge.includes("n") ? start.height - size.height : 0;
    offsetX = start.offsetX + appliedDx / 2;
    offsetY = start.offsetY + appliedDy / 2;
    setOffset();
    return size;
  };

  for (const [edge, css] of EDGES) {
    const handle = document.createElement("div");
    handle.className = "iseq-dialog-resize-handle";
    handle.style.cssText =
      `position:absolute;z-index:5;touch-action:none;user-select:none;outline:none;${css}`;
    if (edge === "se") {
      // Visible grip: two diagonal lines in the corner.
      handle.innerHTML =
        '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" ' +
        'style="position:absolute;right:2px;bottom:2px;display:block">' +
        '<path d="M11 5 5 11M11 9 9 11" stroke="#777" stroke-width="1.4" ' +
        'stroke-linecap="round" fill="none"/></svg>';
      handle.tabIndex = 0;
      handle.title = `${label} (drag, or arrow keys)`;
      handle.setAttribute?.("role", "separator");
      handle.setAttribute?.("aria-label", `${label}. Drag, or use arrow keys. Home restores the default size.`);
      handle.addEventListener("focus", () => { handle.style.background = "rgba(77,163,255,0.25)"; });
      handle.addEventListener("blur", () => { handle.style.background = "transparent"; });
      handle.addEventListener("keydown", (ev) => {
        const step = ev.shiftKey ? 40 : 12;
        const start = { ...currentSize(), offsetX, offsetY };
        let handled = true;
        if (ev.key === "ArrowRight") remember(resizeBy("e", step, 0, start));
        else if (ev.key === "ArrowLeft") remember(resizeBy("e", -step, 0, start));
        else if (ev.key === "ArrowDown") remember(resizeBy("s", 0, step, start));
        else if (ev.key === "ArrowUp") remember(resizeBy("s", 0, -step, start));
        else if (ev.key === "Home") {
          panel.style.width = ""; panel.style.height = "";
          offsetX = 0; offsetY = 0; setOffset();
          try { storage()?.removeItem(storageKey); } catch { /* ignore */ }
        } else handled = false;
        if (handled) { ev.preventDefault(); ev.stopPropagation(); }
      });
    } else {
      handle.setAttribute?.("aria-hidden", "true");
    }
    handle.addEventListener("pointerdown", (ev) => {
      if (ev.button != null && ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      const start = { ...currentSize(), offsetX, offsetY };
      const startX = ev.clientX || 0;
      const startY = ev.clientY || 0;
      let last = start;
      handle.setPointerCapture?.(ev.pointerId);
      const onMove = (moveEv) => {
        last = resizeBy(edge, (moveEv.clientX || 0) - startX,
          (moveEv.clientY || 0) - startY, start);
      };
      const onUp = () => {
        handle.removeEventListener?.("pointermove", onMove);
        handle.removeEventListener?.("pointerup", onUp);
        handle.removeEventListener?.("pointercancel", onUp);
        remember(last);
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
    });
    panel.appendChild(handle);
  }
  return { apply, currentSize };
}
