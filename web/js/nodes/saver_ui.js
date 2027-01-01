// © 2027 Herman Kwan | Released under the MIT License
// web/js/nodes/saver_ui.js
// View layer for ImageSeqSaver with Image, Status, and History tabs plus a path preview.
// @layer ui
// @version v1.1.1.20261229.1 | @date 2026-12-29 | Example line sits closer to embed_text, not tight

import {
  createNodeUIDOMBox,
  detectRenderer,
  handleWheelScroll,
  INITIAL_NODE_WIDTH,
} from "../core/dombox.js";
import { makeDialogResizable } from "../core/dialog_resize.js";
import { attachEditorFontZoom } from "../core/editor_font_zoom.js";

const INITIAL_NODE_W = INITIAL_NODE_WIDTH;
// Tab area fits the Image six rows / Status five rows; History scrolls inside.
export const SAVER_INITIAL_NODE_H = 636;
export const SAVER_INITIAL_NODE_H_LEGACY = SAVER_INITIAL_NODE_H;
const INITIAL_NODE_H = SAVER_INITIAL_NODE_H;
const INITIAL_NODE_H_LEGACY = SAVER_INITIAL_NODE_H_LEGACY;
// An empty STRING widget row grows tall in Nodes 2.0; directory stays one row.
export const SINGLE_LINE_WIDGET_H = 36;
export function pinSingleLineWidget(widget) {
  if (!widget || typeof widget !== "object") return false;
  widget.computeLayoutSize = undefined;
  widget.computeSize = (width) => [
    Number.isFinite(width) && width > 0 ? width : INITIAL_NODE_WIDTH,
    SINGLE_LINE_WIDGET_H,
  ];
  widget.options = widget.options || {};
  widget.options.getMinHeight = () => SINGLE_LINE_WIDGET_H;
  widget.options.getMaxHeight = () => SINGLE_LINE_WIDGET_H;
  widget.options.getHeight = () => SINGLE_LINE_WIDGET_H;
  return true;
}
export const EMBED_TEXT_ROW_H = 30;
export const EMBED_TEXT_TOOLTIP =
  "Embedded info. Vars: %copyright %year %user %date %time %counter %filename %source_folder %index %prompt_name %prompt (%user = OS display name)";
// Closer to embed_text, not tight: the pinned row height is the spacing in
// both renderers (Legacy margin cancels the DOM inset, Nodes 2.0 wrapper is
// capped to this row), so 20px leaves about 6px of air under the 9px text
// before the embed editor instead of the old 13px blank.
export const EXAMPLE_PREVIEW_H = 20;
// Example path display: shorten only the middle of the directory part so
// the head (output/images/...) and the complete filename stay visible.
export function truncateExamplePath(path, maxWidth = 58) {
  const text = String(path || "");
  const width = (str) => [...str].reduce((sum, ch) => sum + (ch.codePointAt(0) > 0xff ? 2 : 1), 0);
  if (!text || width(text) <= maxWidth) return text;
  const slash = text.lastIndexOf("/");
  const filename = slash >= 0 ? text.slice(slash + 1) : text;
  const dir = slash >= 0 ? text.slice(0, slash) : "";
  const marker = "/.../";
  const headBudget = maxWidth - width(filename) - marker.length;
  if (!dir || headBudget <= 0) return `.../${filename}`;
  let head = "";
  for (const ch of dir) {
    if (width(head + ch) > headBudget) break;
    head += ch;
  }
  return `${head.replace(/\/+$/, "")}${marker}${filename}`;
}

const UPPER_BG_COLOR = "#2d2d2d";
// Legacy DOM widget draw insets the element by this margin below its row top.
const LEGACY_DOM_TOP_INSET = 10;

// Pure DOM-widget offset so only the legacy inset is cancelled and Vue stays untouched.
// Legacy positions a DOM element this far below its widget row top; without
// cancelling it the element spills into the next widget row (the embed
// editor covered overwrite_mode), while the row advance itself stays correct.
// Focused tab is a view preference: node properties for the saved workflow,
// plus snapshot (member) / browser storage (general) so an unsaved reopen
// keeps it too.
export const SAVER_TAB_PROPERTY = "iseq_saver_active_tab";
export function normalizeSaverTab(raw) {
  return raw === "status" || raw === "history" ? raw : "image";
}
export function isSaverTab(raw) {
  return raw === "image" || raw === "status" || raw === "history";
}
// Tab restore priority: live snapshot section, then browser storage, then
// the saved-workflow property. A checkpoint's frozen tab is progress-era
// view state and never an input here, so a checkpoint load landing after
// the section restore cannot flip the tab back.
export function resolveSaverTabRestore({ liveTab = "", storedTab = "", propertyTab = "" } = {}) {
  if (isSaverTab(liveTab)) return liveTab;
  if (isSaverTab(storedTab)) return storedTab;
  if (isSaverTab(propertyTab)) return propertyTab;
  return "image";
}

// Last is the most recent saved file name from History, never a transient
// status string; it is n/a only when nothing has been saved yet.
export function lastSavedFilename(history) {
  const list = Array.isArray(history) ? history : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const entry = list[i];
    if (!entry || entry.status === "skipped") continue;
    const name = String(entry.fileName || entry.filename || entry.file_name || "").trim()
      || String(entry.fullPath || entry.full_path || entry.path || "").split("/").pop().trim();
    if (name) return name;
  }
  return "";
}

// Counter shows the effective next value: the internal next when it has
// advanced, otherwise the seed (so seed 0 with a widget back at 1 shows 1,
// exactly what the next save will use).
export function effectiveSaverCounterNext(internalNext, seed) {
  const next = Math.max(0, Math.floor(Number(internalNext) || 0));
  if (next > 0) return next;
  return Math.max(0, Math.floor(Number(seed) || 0));
}

export function examplePreviewMarginTop(renderer) {
  return renderer === "legacy" ? -LEGACY_DOM_TOP_INSET : 0;
}
export const embedEditorMarginTop = examplePreviewMarginTop;

// Pins the Example widget to one fixed row in every renderer.
// Older Vue frontends classify any widget carrying computeLayoutSize as a
// growable grid row and never consult computeSize or getMaxHeight for that
// track, so capping the element or its wrapper cannot stop the track itself
// stretching with spare node height. Shadowing computeLayoutSize with
// undefined removes the growable declaration and leaves the fixed
// computeSize below as the only sizing declaration; newer frontends that
// already prefer computeSize over computeLayoutSize see the same fixed row.
export function pinExamplePreviewWidget(widget) {
  if (!widget || typeof widget !== "object") return false;
  widget.serialize = false;
  widget.computeLayoutSize = undefined;
  widget.computeSize = (width) => [
    Number.isFinite(width) && width > 0 ? width : INITIAL_NODE_W,
    EXAMPLE_PREVIEW_H,
  ];
  widget.options = widget.options || {};
  widget.options.getMinHeight = () => EXAMPLE_PREVIEW_H;
  widget.options.getMaxHeight = () => EXAMPLE_PREVIEW_H;
  widget.options.getHeight = () => EXAMPLE_PREVIEW_H;
  return true;
}

// Pins the embed editor DOM widget to one fixed row in every renderer.
export function pinEmbedEditorWidget(widget) {
  if (!widget || typeof widget !== "object") return false;
  widget.serialize = false;
  widget.computeLayoutSize = undefined;
  widget.computeSize = (width) => [
    Number.isFinite(width) && width > 0 ? width : INITIAL_NODE_W,
    EMBED_TEXT_ROW_H,
  ];
  widget.options = widget.options || {};
  widget.options.getMinHeight = () => EMBED_TEXT_ROW_H;
  widget.options.getMaxHeight = () => EMBED_TEXT_ROW_H;
  widget.options.getHeight = () => EMBED_TEXT_ROW_H;
  return true;
}

// The host multiline widget renders inconsistently across renderers
// (Legacy one line without copy/expand, Vue a tall box with them), so the
// visible editor is our own DOM widget and the host widget stays hidden
// as the serialized parameter the backend receives.
export function hideHostEmbedWidget(widget, tooltip) {
  if (!widget || typeof widget !== "object") return false;
  widget.hidden = true;
  widget.computeLayoutSize = undefined;
  widget.computeSize = () => [0, -4];
  widget.options = widget.options || {};
  if (tooltip) widget.options.tooltip = tooltip;
  return true;
}

// Writes editor text into the hidden host widget, the serialized source.
export function syncEmbedHostValue(hostWidget, value) {
  const text = String(value ?? "");
  if (hostWidget && hostWidget.value !== text) {
    hostWidget.value = text;
    if (typeof hostWidget.callback === "function") hostWidget.callback(text);
  }
  return text;
}

// Copies text with the async clipboard API, falling back to execCommand.
export async function copyEmbedText(text, nav, doc) {
  const value = String(text ?? "");
  const clipboard = nav?.clipboard;
  if (clipboard && typeof clipboard.writeText === "function") {
    try {
      await clipboard.writeText(value);
      return true;
    } catch {
      // Fall through to the legacy path below.
    }
  }
  if (doc && typeof doc.createElement === "function" && doc.body) {
    const area = doc.createElement("textarea");
    area.value = value;
    area.style.cssText = "position:fixed;opacity:0;pointer-events:none;";
    doc.body.appendChild(area);
    area.select?.();
    let ok = false;
    try {
      ok = doc.execCommand?.("copy") === true;
    } catch {
      ok = false;
    }
    area.remove?.();
    return ok;
  }
  return false;
}

// Places the non-serialized editor just before overwrite_mode (after the
// Example line under filename_template), so the visible order reads
// embed_text, overwrite_mode, format, quality, save_workflow last. Only
// the visible order moves: the hidden host widget keeps its backend
// position, so saved widget values still land on the same parameters.
export function placeEmbedEditorWidget(node, editorWidget, hostWidget) {
  const widgets = node?.widgets;
  if (!Array.isArray(widgets) || !editorWidget || !hostWidget) return false;
  const from = widgets.indexOf(editorWidget);
  const anchor = widgets.findIndex((w) => w?.name === "overwrite_mode");
  if (from < 0 || anchor < 0 || !widgets.includes(hostWidget)) return false;
  if (from === anchor - 1) return true;
  widgets.splice(from, 1);
  const insertAt = widgets.findIndex((w) => w?.name === "overwrite_mode");
  widgets.splice(insertAt, 0, editorWidget);
  return true;
}

function embedEl(tag, cssText, text) {
  const el = document.createElement(tag);
  if (cssText) el.style.cssText = cssText;
  if (text !== undefined) el.textContent = text;
  return el;
}

// Variables offered as one-click insert icons in the expand editor header.
// Order matches the tooltip list; each icon is a simple clear glyph.
export const EMBED_VARIABLES = Object.freeze([
  { token: "%copyright", label: "copyright symbol ©", icon: "copyright" },
  { token: "%year", label: "year", icon: "year" },
  { token: "%user", label: "user (OS display name)", icon: "user" },
  { token: "%date", label: "date", icon: "date" },
  { token: "%time", label: "time", icon: "time" },
  { token: "%counter", label: "counter", icon: "counter" },
  { token: "%filename", label: "file name", icon: "filename" },
  { token: "%source_folder", label: "source folder", icon: "folder" },
  { token: "%index", label: "index", icon: "index" },
  { token: "%prompt_name", label: "prompt name", icon: "tag" },
  { token: "%prompt", label: "prompt text", icon: "prompt" },
]);

// Inserts a variable at the textarea cursor, replacing any selection.
export function insertEmbedVariable(area, token) {
  if (!area) return false;
  const value = String(area.value ?? "");
  const start = Number.isInteger(area.selectionStart) ? area.selectionStart : value.length;
  const end = Number.isInteger(area.selectionEnd) ? area.selectionEnd : start;
  area.value = value.slice(0, start) + token + value.slice(end);
  const caret = start + token.length;
  area.focus?.();
  area.setSelectionRange?.(caret, caret);
  return true;
}

// Small stroke icon (24 viewBox) for one embed variable button.
function embedVariableIcon(kind) {
  const paths = {
    year: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/><path d="M8 16h8"/>',
    user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1.5-3.5 4-5 7-5s5.5 1.5 7 5"/>',
    date: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/><circle cx="12" cy="15" r="1.6" fill="currentColor" stroke="none"/>',
    time: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
    counter: '<path d="M9 4L7 20M17 4l-2 16M4.5 9h16M3.5 15h16"/>',
    filename: '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    index: '<path d="M10 6h10M10 12h10M10 18h10"/><path d="M4.5 5v2M3.5 7h2M4 11.5h1.5L4 14h1.8M4 17h1.8l-1 1.5 1.2 1.5"/>',
    tag: '<path d="M4 4h7l9 9-7 7-9-9z"/><circle cx="8.5" cy="8.5" r="1.6"/>',
    prompt: '<path d="M5 5h14M5 10h14M5 15h9M5 20h6"/>',
  };
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute?.("viewBox", "0 0 24 24");
  svg.setAttribute?.("width", "15");
  svg.setAttribute?.("height", "15");
  svg.setAttribute?.("fill", "none");
  svg.setAttribute?.("stroke", "currentColor");
  svg.setAttribute?.("stroke-width", "1.7");
  svg.setAttribute?.("stroke-linecap", "round");
  svg.setAttribute?.("stroke-linejoin", "round");
  svg.setAttribute?.("aria-hidden", "true");
  svg.innerHTML = paths[kind] || paths.prompt;
  return svg;
}

// One-line embed editor with copy and expand buttons, identical in both
// renderers; overflow ellipsizes with no scrollbar, hover shows the full
// text, and the modal edits multi-line text in full.
export function createEmbedTextEditor({ hostWidget, tooltip, onChange } = {}) {
  const root = embedEl("div", `
    display:flex; align-items:center; gap:6px; width:100%; min-width:0;
    height:${EMBED_TEXT_ROW_H}px; max-height:${EMBED_TEXT_ROW_H}px;
    box-sizing:border-box; padding:2px 6px 2px 10px; border-radius:6px;
    background:#202121; color:#c9c9ca; font-size:11px; overflow:hidden;
  `);
  root.className = "iseq-embed-editor";
  root.title = tooltip || "";
  const label = embedEl("span", "flex:0 0 auto; color:#949495;", "embed_text");
  // A textarea cannot ellipsize, so the in-node field is a one-line
  // contenteditable: nowrap + hidden overflow + ellipsis, never a
  // scrollbar. Its value property keeps the full (possibly multi-line)
  // text; explicit newlines collapse visually to spaces on this line.
  const area = embedEl("div", `
    flex:1 1 auto; min-width:0; height:22px; max-height:22px;
    white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
    scrollbar-width:none; border:none; outline:none; background:transparent;
    color:#c9c9ca; font:inherit; line-height:22px; padding:0;
  `);
  area.className = "iseq-embed-text";
  area.contentEditable = "true";
  area.spellcheck = false;
  area.setAttribute?.("role", "textbox");
  area.setAttribute?.("aria-label", "embed_text");
  area.setAttribute?.("aria-multiline", "false");
  let currentValue = String(hostWidget?.value ?? "");
  const count = embedEl("span", "flex:0 0 auto; color:#949495; font-size:10px;");
  const updateCount = () => {
    count.textContent = `${currentValue.length} chars`;
    // Hovering the text shows it in full; empty falls back to the
    // variable hint so the field still explains itself.
    area.title = currentValue || tooltip || "";
  };
  Object.defineProperty(area, "value", {
    get: () => currentValue,
    set: (value) => {
      currentValue = String(value ?? "");
      if (area.textContent !== currentValue) area.textContent = currentValue;
      updateCount();
    },
  });
  area.textContent = currentValue;
  updateCount();
  const makeButton = (glyph, title, handler) => {
    const btn = embedEl("button", `
      flex:0 0 auto; width:22px; height:22px; padding:0; border:none;
      border-radius:6px; background:transparent; color:#4da3ff;
      font-size:12px; line-height:1; cursor:pointer; outline:none;
    `, glyph);
    // Windows 11 style: grey rounded square on hover (and keyboard
    // focus) only; it never stays after a click.
    btn.addEventListener("mouseenter", () => { if (!btn.disabled) btn.style.background = "#3a3a3a"; });
    btn.addEventListener("mouseleave", () => { btn.style.background = "transparent"; });
    btn.addEventListener("focus", () => { if (!btn.disabled) btn.style.background = "#3a3a3a"; });
    btn.addEventListener("blur", () => { btn.style.background = "transparent"; });
    btn.type = "button";
    btn.title = title;
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      handler();
      btn.blur();
    });
    return btn;
  };
  let modal = null;
  const closeModal = () => {
    modal?.remove?.();
    modal = null;
  };
  const commit = (value) => {
    area.value = String(value ?? "");
    updateCount();
    syncEmbedHostValue(hostWidget, area.value);
    onChange?.(area.value);
  };
  const openExpand = () => {
    closeModal();
    modal = embedEl("div", `
      position:fixed; inset:0; z-index:10000; display:flex;
      align-items:center; justify-content:center;
      background:rgba(0,0,0,0.55);
    `);
    modal.className = "iseq-embed-modal";
    const box = embedEl("div", `
      display:flex; flex-direction:column; gap:8px; width:min(640px,90vw);
      height:min(420px,88vh);
      padding:14px; border-radius:8px; background:#202121; color:#c9c9ca;
      box-shadow:0 12px 40px rgba(0,0,0,0.5); font-size:12px;
    `);
    // Same resize behaviour as the prompt expand editor: drag any
    // edge/corner, size remembered for the next open.
    makeDialogResizable(box, {
      storageKey: "iseq:embed-expand-size", minWidth: 440, minHeight: 300,
      label: "Resize embed_text editor",
    });
    const big = embedEl("textarea", `
      width:100%; flex:1 1 auto; min-height:0; box-sizing:border-box; resize:none;
      border:1px solid #444; border-radius:3px; background:#2c2c2c;
      color:#c9c9ca; font:inherit; line-height:1.45; padding:8px;
      outline:none;
    `);
    // Grey thin border only; focus must not add the bright system outline.
    big.addEventListener("focus", () => { big.style.borderColor = "#555"; });
    big.addEventListener("blur", () => { big.style.borderColor = "#444"; });
    big.value = area.value;
    // Ctrl+wheel zooms the embed text (remembered); plain wheel scrolls.
    attachEditorFontZoom(big, {
      storageKey: "iseq:embed-editor-font-size", defaultSize: 12, label: "embed_text editor",
    });
    // Header: label at left, variable insert icons at right.
    const header = embedEl("div", "display:flex; align-items:center; justify-content:space-between; gap:10px;");
    const heading = embedEl("div", "font-weight:600; white-space:nowrap;", "Embedded information:");
    const varRow = embedEl("div", "display:flex; align-items:center; gap:2px; flex-wrap:wrap; justify-content:flex-end;");
    for (const variable of EMBED_VARIABLES) {
      const btn = embedEl("button", `
        width:26px; height:26px; padding:0; border:none; border-radius:6px;
        background:transparent; color:#4da3ff; cursor:pointer; outline:none;
        display:inline-flex; align-items:center; justify-content:center;
        font-size:15px; line-height:1;
      `);
      btn.type = "button";
      btn.title = `Insert ${variable.token} — ${variable.label}`;
      btn.setAttribute?.("aria-label", btn.title);
      if (variable.icon === "copyright") btn.textContent = "©";
      else btn.appendChild(embedVariableIcon(variable.icon));
      btn.addEventListener("mouseenter", () => { btn.style.background = "#3a3a3a"; });
      btn.addEventListener("mouseleave", () => { btn.style.background = "transparent"; });
      btn.addEventListener("focus", () => { btn.style.background = "#3a3a3a"; });
      btn.addEventListener("blur", () => { btn.style.background = "transparent"; });
      // Keep the textarea selection while clicking the icon.
      btn.addEventListener("mousedown", (e) => e.preventDefault());
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        insertEmbedVariable(big, variable.token);
      });
      varRow.appendChild(btn);
    }
    header.append(heading, varRow);
    const row = embedEl("div", "display:flex; justify-content:flex-end; gap:8px;");
    const modalBtnCss = `
      padding:5px 16px; background:#333; border:1px solid #555;
      color:#ccc; border-radius:4px; cursor:pointer; font:inherit;
      font-size:11px; line-height:1.2;
    `;
    const cancel = embedEl("button", modalBtnCss, "Cancel");
    cancel.type = "button";
    const initialValue = big.value;
    // Explicit close only: clicking the backdrop never closes this
    // editor; Cancel / Escape ask first while the text is unsaved.
    const requestClose = () => {
      if (big.value === initialValue) { closeModal(); return; }
      const confirm = embedEl("div", `
        position:fixed; inset:0; z-index:10001; display:flex;
        align-items:center; justify-content:center;
        background:rgba(0,0,0,0.55);
      `);
      const cbox = embedEl("div", `
        display:flex; flex-direction:column; gap:8px; width:min(440px,92vw);
        padding:12px; border-radius:6px; background:#202121; color:#c9c9ca;
        border:1px solid #555; font-size:12px;
      `);
      cbox.append(embedEl("div", "font-size:13px;", "Discard unsaved changes?"));
      cbox.append(embedEl("div", "color:#949495; font-size:11px; line-height:1.5;",
        "The embed_text editor has unsaved changes. Keep editing to save them with Done, or discard them now."));
      const crow = embedEl("div", "display:flex; gap:6px;");
      const keep = embedEl("button", modalBtnCss, "Keep editing");
      const discard = embedEl("button", modalBtnCss, "Discard unsaved changes");
      keep.type = "button"; discard.type = "button";
      keep.addEventListener("click", () => confirm.remove());
      discard.addEventListener("click", () => { confirm.remove(); closeModal(); });
      confirm.addEventListener("keydown", (e) => {
        if (e.key === "Escape") { e.stopPropagation(); confirm.remove(); }
      });
      crow.append(keep, discard);
      cbox.append(crow);
      confirm.append(cbox);
      document.body.appendChild(confirm);
      keep.focus?.();
    };
    cancel.addEventListener("click", requestClose);
    const done = embedEl("button", modalBtnCss, "Done");
    for (const btn of [cancel, done]) {
      btn.addEventListener("mouseenter", () => { btn.style.background = "#444"; });
      btn.addEventListener("mouseleave", () => { btn.style.background = "#333"; });
    }
    done.type = "button";
    done.addEventListener("click", () => {
      commit(big.value);
      closeModal();
    });
    modal.addEventListener("keydown", (e) => {
      if (e.key === "Escape") requestClose();
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        commit(big.value);
        closeModal();
      }
    });
    row.append(cancel, done);
    box.append(header, big, row);
    modal.append(box);
    document.body.appendChild(modal);
    big.focus?.();
  };
  // Enter belongs to the expand editor (multi-line); paste stays plain
  // text so no markup can enter the one-line field.
  area.addEventListener("keydown", (e) => {
    if (e.key === "Enter") e.preventDefault();
  });
  area.addEventListener("paste", (e) => {
    e.preventDefault();
    const text = e.clipboardData?.getData?.("text/plain") ?? "";
    if (text && document.execCommand?.("insertText", false, text)) return;
    if (text) commit(currentValue + text);
  });
  area.addEventListener("blur", () => { area.scrollLeft = 0; });
  area.addEventListener("contextmenu", (e) => e.stopPropagation());
  const copyBtn = makeButton("⧉", "Copy to clipboard", async () => {
    const ok = await copyEmbedText(area.value, globalThis.navigator, document);
    copyBtn.textContent = ok ? "✓" : "✕";
    setTimeout(() => { copyBtn.textContent = "⧉"; }, 1200);
  });
  const expandBtn = makeButton("⤢", "Expand editor", openExpand);
  area.addEventListener("input", () => commit(String(area.textContent ?? "")));
  for (const el of [root, area]) {
    el.addEventListener("pointerdown", (e) => e.stopPropagation());
  }
  root.append(label, area, count, copyBtn, expandBtn);
  return {
    element: root,
    textarea: area,
    // Picks up values restored by configure after creation.
    syncFromHost() {
      const hostValue = String(hostWidget?.value ?? "");
      if (hostValue !== area.value && document.activeElement !== area) {
        area.value = hostValue;
        updateCount();
      }
    },
    openExpand,
    destroy() {
      closeModal();
      root.remove?.();
    },
  };
}

// Moves the non-serialized Example widget right under filename_template.
export function placeExamplePreviewWidget(node, previewWidget) {
  const widgets = node?.widgets;
  if (!Array.isArray(widgets) || !previewWidget) return false;
  const from = widgets.indexOf(previewWidget);
  const anchor = widgets.findIndex((w) => w?.name === "filename_template");
  if (from < 0 || anchor < 0) return false;
  if (from === anchor + 1) return true;
  widgets.splice(from, 1);
  const insertAt = widgets.findIndex((w) => w?.name === "filename_template") + 1;
  widgets.splice(insertAt, 0, previewWidget);
  return true;
}

// Restores the visible widget order after a renderer hot switch remounts
// DOM widgets (they can land at the end of the list): Example hugs
// filename_template, the embed editor sits before overwrite_mode, and the
// hidden host widget keeps its backend position for serialization.
export function reorderSaverWidgets(node, previewWidget, editorWidget, hostWidget) {
  let ok = true;
  if (previewWidget) ok = placeExamplePreviewWidget(node, previewWidget) && ok;
  if (editorWidget && hostWidget) {
    ok = placeEmbedEditorWidget(node, editorWidget, hostWidget) && ok;
  }
  return ok;
}

export const SAVER_IMAGE_FIELD_OPTIONS = Object.freeze([
  { key: "file_name", label: "Name" },
  { key: "file_type", label: "Type" },
  { key: "location", label: "Location" },
  { key: "full_path", label: "Full Path" },
  { key: "resolution", label: "Resolution" },
  { key: "file_size", label: "Size" },
  { key: "created", label: "Created" },
  { key: "color_mode", label: "Color Mode" },
]);

export const SAVER_STATUS_FIELD_OPTIONS = Object.freeze([
  { key: "status_text", label: "Last" },
  { key: "saved_count", label: "Saved" },
  { key: "skipped_count", label: "Skipped" },
  { key: "completed_count", label: "Completed" },
  { key: "completed_text", label: "Progress" },
  { key: "index", label: "Index" },
  { key: "counter", label: "Counter" },
  { key: "total_text", label: "Total" },
  { key: "overwrite_mode", label: "Mode" },
  { key: "format", label: "Format" },
  { key: "quality", label: "Quality" },
  { key: "save_workflow", label: "Workflow" },
  { key: "extra_info", label: "Extra" },
]);

// --- DOM Builders & Row Renderer ---

function textOrFallback(val, fallback) {
  if (val === undefined || val === null) return fallback;
  const s = String(val).trim();
  return s !== "" ? s : fallback;
}

function makeTab(label, tabKey) {
  const tab = document.createElement("button");
  tab.type = "button";
  tab.dataset.tab = tabKey;
  tab.textContent = label;
  tab.style.cssText = `
    position: relative;
    flex: 0 0 auto;
    padding: 4px 12px 5px 12px;
    border-radius: 5px 5px 0 0;
    border: 1px solid transparent;
    background: transparent;
    color: #8f8f8f;
    font-family: inherit;
    font-size: 11px;
    line-height: 1.2;
    cursor: pointer;
    white-space: nowrap;
  `;
  return tab;
}

function makePanel(className) {
  const panel = document.createElement("div");
  panel.className = className;
  panel.style.cssText = `
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding-top: 2px;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    scrollbar-color: #4a4a4a transparent;
  `;
  return panel;
}

function renderRows(panelEl, items, fallback) {
  const list = Array.isArray(items) ? items : [];
  const nextRows = list
    .filter((item) => item && typeof item === "object")
    .map((item, idx) => {
      const label = textOrFallback(item.label, textOrFallback(item.key, fallback));
      const val = textOrFallback(item.value, fallback);
      const color = idx === 0 ? "#cccccc" : "#9e9e9e";

      const row = document.createElement("div");
      row.className = "iseq-saver-row";
      row.style.cssText = `
        flex: 0 0 auto;
        display: flex;
        align-items: baseline;
        gap: 6px;
        color: ${color};
        font-family: inherit;
        font-size: 11px;
        line-height: 1.35;
        min-width: 0;
      `;
      row.title = `${label}: ${val}`;

      const keyEl = document.createElement("span");
      keyEl.style.cssText = "flex: 0 0 auto; color: #9e9e9e; white-space: nowrap;";
      keyEl.textContent = `${label}:`;

      const valEl = document.createElement("span");
      valEl.style.cssText = `
        flex: 1 1 auto;
        min-width: 0;
        color: ${color};
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      `;
      valEl.textContent = val;

      row.append(keyEl, valEl);
      return row;
    });

  panelEl.replaceChildren(...nextRows);
}

function styleTabVisual(tabEl, active) {
  if (active) {
    tabEl.style.background = "#283848";
    tabEl.style.borderColor = "#4a90d9";
    tabEl.style.borderBottomColor = "transparent";
    tabEl.style.color = "#9cc7f0";
    tabEl.style.fontWeight = "600";
    tabEl.style.zIndex = "2";
  } else {
    tabEl.style.background = "transparent";
    tabEl.style.borderColor = "transparent";
    tabEl.style.borderBottomColor = "transparent";
    tabEl.style.color = "#8f8f8f";
    tabEl.style.fontWeight = "400";
    tabEl.style.zIndex = "1";
  }
}

function createFieldPopupMenu(node, getCurrentFields, onToggleField, onBulkAction, onClosePopup) {
  const popup = document.createElement("div");
  popup.className = "iseq-saver-field-popup";
  popup.style.cssText = `
    position: fixed;
    z-index: 99999;
    min-width: 184px;
    max-width: 228px;
    max-height: calc(100vh - 16px);
    overflow: hidden;
    overscroll-behavior: contain;
    background: #23272e;
    border: 1px solid #4a90d9;
    border-radius: 6px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55);
    padding: 5px 0;
    color: #d6dde6;
    font-family: inherit;
    font-size: 10.5px;
    line-height: 1.25;
    display: none;
  `;

  let activeTabKey = "image";
  let dirtySinceOpen = false;

  const hide = (persistIfDirty = true) => {
    const wasVisible = popup.style.display === "block";
    popup.style.display = "none";
    if (wasVisible && persistIfDirty && dirtySinceOpen) {
      dirtySinceOpen = false;
      onClosePopup?.();
    }
  };

  const renderPopupContent = () => {
    const options =
      activeTabKey === "status" ? SAVER_STATUS_FIELD_OPTIONS : SAVER_IMAGE_FIELD_OPTIONS;
    const fieldsMap = getCurrentFields?.() || {};

    const header = document.createElement("div");
    header.style.cssText = `
      padding: 2px 9px 5px 9px;
      margin-bottom: 3px;
      border-bottom: 1px solid #353b45;
      color: #9cc7f0;
      font-weight: 600;
      font-size: 10px;
      letter-spacing: 0.2px;
    `;
    header.textContent =
      activeTabKey === "status" ? "Status Info Fields" : "Image Info Fields";

    const listEl = document.createElement("div");
    listEl.style.cssText = "display: flex; flex-direction: column; gap: 1px;";

    for (const opt of options) {
      const checked = Boolean(fieldsMap[opt.key]);
      const row = document.createElement("label");
      row.style.cssText = `
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 2px 9px;
        cursor: pointer;
        user-select: none;
        font-size: 10.5px;
        background: ${checked ? "rgba(74, 144, 217, 0.14)" : "transparent"};
        color: ${checked ? "#eef3f8" : "#aeb6c2"};
      `;
      row.addEventListener("mouseenter", () => {
        row.style.background = "rgba(74, 144, 217, 0.24)";
      });
      row.addEventListener("mouseleave", () => {
        row.style.background = checked ? "rgba(74, 144, 217, 0.14)" : "transparent";
      });

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = checked;
      cb.style.cssText = "margin: 0; width: 12px; height: 12px; cursor: pointer; accent-color: #4a90d9;";

      cb.addEventListener("change", (ev) => {
        ev.stopPropagation();
        dirtySinceOpen = true;
        onToggleField?.(opt.key, cb.checked, activeTabKey);
        renderPopupContent();
      });

      const txt = document.createElement("span");
      txt.textContent = opt.label;
      txt.style.cssText = "flex: 1; overflow: hidden; text-overflow: ellipsis;";

      row.append(cb, txt);
      listEl.append(row);
    }

    const divider = document.createElement("div");
    divider.style.cssText = "height: 1px; background: #353b45; margin: 4px 0;";

    const makeActionBtn = (label, actionId, closeAfter = false) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = label;
      btn.style.cssText = `
        display: block;
        width: 100%;
        text-align: left;
        padding: 2px 9px;
        border: none;
        background: transparent;
        color: #c2cbd6;
        font-family: inherit;
        font-size: 10px;
        line-height: 1.3;
        cursor: pointer;
      `;
      btn.addEventListener("mouseenter", () => {
        btn.style.background = "rgba(255, 255, 255, 0.07)";
      });
      btn.addEventListener("mouseleave", () => {
        btn.style.background = "transparent";
      });
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        dirtySinceOpen = false;
        onBulkAction?.(actionId, activeTabKey, options);
        renderPopupContent();
        if (closeAfter) hide(false);
      });
      return btn;
    };

    const actionsEl = document.createElement("div");
    actionsEl.append(
      makeActionBtn("Select all in tab", "select_tab", false),
      makeActionBtn("Apply to all in workflow", "apply_workflow", true),
      makeActionBtn("Reset to default", "reset_default", false),
      makeActionBtn("Save as global default", "save_default", true),
    );

    popup.replaceChildren(header, listEl, divider, actionsEl);
  };

  const openAt = (tabKey, clientX, clientY) => {
    if (node._iseqSaverUiDisposed) return;
    activeTabKey = tabKey === "status" ? "status" : "image";
    dirtySinceOpen = false;
    renderPopupContent();
    popup.style.display = "block";

    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    const rect = popup.getBoundingClientRect();
    const x = Math.max(8, Math.min(Number(clientX) || 0, vw - (rect.width || 190) - 8));
    const y = Math.max(8, Math.min(Number(clientY) || 0, vh - (rect.height || 260) - 8));
    popup.style.left = `${x}px`;
    popup.style.top = `${y}px`;
  };

  // The fixed popup lives outside the dombox so it needs the same manual wheel scrolling.
  const onPopupWheel = (e) => handleWheelScroll(e, popup);
  popup.addEventListener("wheel", onPopupWheel, { passive: false, capture: true });
  popup.addEventListener("pointerdown", (e) => e.stopPropagation());
  popup.addEventListener("mousedown", (e) => e.stopPropagation());
  popup.addEventListener("click", (e) => e.stopPropagation());
  popup.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });

  const handleOutsideInteraction = (e) => {
    if (popup.style.display !== "block") return;
    if (!popup.contains(e.target)) {
      hide(true);
    }
  };

  const onDocKeyDown = (e) => {
    if (e.key === "Escape" && popup.style.display === "block") {
      hide(true);
    }
  };

  document.addEventListener("pointerdown", handleOutsideInteraction, true);
  document.addEventListener("mousedown", handleOutsideInteraction, true);
  document.addEventListener("contextmenu", handleOutsideInteraction, true);
  document.addEventListener("keydown", onDocKeyDown, true);
  document.body.append(popup);

  return {
    openAt,
    hide,
    destroy: () => {
      popup.removeEventListener("wheel", onPopupWheel, { capture: true });
      document.removeEventListener("pointerdown", handleOutsideInteraction, true);
      document.removeEventListener("mousedown", handleOutsideInteraction, true);
      document.removeEventListener("contextmenu", handleOutsideInteraction, true);
      document.removeEventListener("keydown", onDocKeyDown, true);
      popup.remove();
    },
  };
}

// --- History Virtual List ---

const HISTORY_ROW_H = 22;

function historyTimeText(entry) {
  // One format for every row: HH:MM:SS from epoch ms, parsing legacy
  // locale date strings instead of showing them verbatim.
  let ms = Number(entry?.savedAt ?? entry?.saved_at) || 0;
  if (!(ms > 0)) ms = Date.parse(String(entry?.saved_at || entry?.created || "")) || 0;
  if (ms > 0) {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  return "";
}

// Only the visible window of history rows exists in the DOM.
function createHistoryView(node) {
  const panel = document.createElement("div");
  panel.className = "iseq-saver-panel-history";
  panel.style.cssText = `
    flex: 1 1 auto;
    min-height: 0;
    display: none;
    flex-direction: column;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain;
    position: relative;
    scrollbar-width: thin;
    scrollbar-color: #4a4a4a transparent;
  `;
  const spacer = document.createElement("div");
  spacer.style.cssText = "position: relative; flex: 0 0 auto; width: 100%;";
  const empty = document.createElement("div");
  empty.textContent = "No saved files yet.";
  empty.style.cssText = "padding: 6px 2px; color: #8f8f8f; font-size: 11px;";
  panel.append(spacer, empty);

  let entries = [];
  let signature = "";

  const renderWindow = () => {
    const scrollTop = panel.scrollTop || 0;
    const viewH = panel.clientHeight || 220;
    const start = Math.max(0, Math.floor(scrollTop / HISTORY_ROW_H) - 4);
    const end = Math.min(entries.length, Math.ceil((scrollTop + viewH) / HISTORY_ROW_H) + 4);
    spacer.style.height = `${entries.length * HISTORY_ROW_H}px`;
    empty.style.display = entries.length ? "none" : "block";
    const rows = [];
    for (let i = start; i < end; i += 1) {
      const entry = entries[i];
      const missing = entry.missing === true;
      const row = document.createElement("div");
      row.className = "iseq-saver-history-row";
      row.title = `${entry.fullPath || entry.path || entry.fileName || ""}${missing ? " (missing)" : ""}\nClick name: open image. Right-click: open folder.`;
      row.style.cssText = `
        position: absolute;
        left: 0; right: 0;
        top: ${i * HISTORY_ROW_H}px;
        height: ${HISTORY_ROW_H}px;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 0 2px;
        font-size: 11px;
        line-height: 1.2;
        color: ${missing ? "#666666" : "#c8c8c8"};
        opacity: ${missing ? "0.55" : "1"};
        cursor: pointer;
        white-space: nowrap;
        overflow: hidden;
      `;
      const seq = document.createElement("span");
      seq.style.cssText = "flex: 0 0 auto; color: #8fb8dd; min-width: 34px;";
      seq.textContent = `#${entry.seq || entry.step || i + 1}`;
      const name = document.createElement("a");
      name.href = "#";
      name.style.cssText = `flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: ${missing ? "#666666" : "#9cc7f0"}; text-decoration: ${missing ? "line-through" : "underline"}; text-underline-offset: 2px;`;
      name.textContent = entry.fileName || entry.filename || "";
      name.title = missing ? "Missing file" : "Open image";
      name.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!missing) node.onSaverHistoryOpenFile?.(entry);
      });
      const time = document.createElement("span");
      time.style.cssText = "flex: 0 0 auto; color: #8f8f8f; font-size: 10px;";
      time.textContent = historyTimeText(entry);
      row.addEventListener("click", (e) => {
        e.stopPropagation();
        node.onSaverHistorySelect?.(entry);
      });
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        node.onSaverHistoryOpenFolder?.(entry);
      });
      row.append(seq, name, time);
      rows.push(row);
    }
    spacer.replaceChildren(...rows);
  };

  panel.addEventListener("scroll", () => renderWindow());
  return {
    panel,
    render(history) {
      const list = Array.isArray(history) ? [...history].reverse() : [];
      const nextSignature = `${list.length}|${list[0]?.seq || 0}:${list[0]?.savedAt || 0}|${list.filter((e) => e.missing).length}|${list[list.length - 1]?.savedAt || 0}`;
      entries = list;
      if (nextSignature !== signature) {
        signature = nextSignature;
        renderWindow();
      }
    },
    refresh: renderWindow,
  };
}

// --- Node UI Setup ---

export function setupSaverUI(nodeType) {
  const origNodeCreated = nodeType.prototype.onNodeCreated;
  const origOnRemoved = nodeType.prototype.onRemoved;
  const origOnConfigure = nodeType.prototype.onConfigure;

  nodeType.prototype.onConfigure = function () {
    const ret = origOnConfigure ? origOnConfigure.apply(this, arguments) : undefined;
    // Restored widget values land after creation; mirror them in the editor.
    this._iseqSaverEmbedEditor?.syncFromHost?.();
    this._iseqSaverApplyTab?.(normalizeSaverTab(this.properties?.[SAVER_TAB_PROPERTY]));
    return ret;
  };

  nodeType.prototype.onNodeCreated = function () {
    const ret = origNodeCreated ? origNodeCreated.apply(this, arguments) : undefined;
    const node = this;

    if (node._iseqSaverUiInitialized) return ret;
    node._iseqSaverUiInitialized = true;
    node._iseqSaverUiDisposed = false;

    // One quiet Example line under filename_template, above embed_text.
    const previewLine = document.createElement("div");
    previewLine.className = "iseq-saver-preview";
    previewLine.style.cssText = `
      display: flex;
      gap: 5px;
      align-items: flex-start;
      width: 100%;
      min-width: 0;
      height: ${EXAMPLE_PREVIEW_H}px;
      max-height: ${EXAMPLE_PREVIEW_H}px;
      flex: 0 0 auto;
      margin: 0;
      padding: 1px 10px 9px 10px;
      box-sizing: border-box;
      color: #8a8a8a;
      font-size: 9px;
      line-height: 1.3;
      white-space: nowrap;
      overflow: hidden;
    `;
    const previewLabel = document.createElement("span");
    previewLabel.textContent = "Example:";
    previewLabel.style.cssText = "flex: 0 0 auto; color: #7d7d7d;";
    const previewPath = document.createElement("span");
    previewPath.style.cssText =
      "flex: 1 1 auto; min-width: 0; overflow: hidden; white-space: nowrap;";
    previewLine.append(previewLabel, previewPath);
    let appliedPreviewMarginTop = null;
    let appliedEmbedMarginTop = null;
    let cappedPreviewWrapper = null;
    let lastRenderer = null;
    let previewWidget = null;
    let embedEditorWidget = null;
    const layoutTimers = [];
    const embedWidget = Array.isArray(node.widgets)
      ? node.widgets.find((w) => w?.name === "embed_text")
      : null;
    if (embedWidget) hideHostEmbedWidget(embedWidget, EMBED_TEXT_TOOLTIP);
    const embedEditor = embedWidget
      ? createEmbedTextEditor({
          hostWidget: embedWidget,
          tooltip: EMBED_TEXT_TOOLTIP,
          onChange: () => node.setDirtyCanvas?.(true, true),
        })
      : null;
    node._iseqSaverEmbedEditor = embedEditor;
    // A pin counts as lost when the host reattached a growable declaration
    // or replaced computeSize with a different row height after creation.
    const pinLost = (widget, rowH) =>
      typeof widget.computeLayoutSize === "function" ||
      widget.computeSize?.(INITIAL_NODE_W)?.[1] !== rowH;
    // Re-applied on draw/render: configure restores the host value after
    // creation and a renderer hot switch remounts DOM widgets.
    const applyEmbedSync = (renderer) => {
      if (!embedWidget || node._iseqSaverUiDisposed) return;
      if (!embedWidget.hidden) hideHostEmbedWidget(embedWidget, EMBED_TEXT_TOOLTIP);
      embedEditor?.syncFromHost();
      if (embedEditorWidget && pinLost(embedEditorWidget, EMBED_TEXT_ROW_H)) {
        pinEmbedEditorWidget(embedEditorWidget);
      }
      // Cancel the legacy DOM top inset or the editor covers overwrite_mode.
      if (embedEditor?.element && renderer) {
        const marginTop = `${embedEditorMarginTop(renderer)}px`;
        if (appliedEmbedMarginTop !== marginTop) {
          appliedEmbedMarginTop = marginTop;
          embedEditor.element.style.marginTop = marginTop;
        }
      }
    };
    // Re-checked on draw/render and on renderer change so a hot switch
    // re-hugs the Example line and restores widget order without a refresh.
    const applyPreviewOffset = (force = false) => {
      if (node._iseqSaverUiDisposed) return;
      const renderer = detectRenderer({
        liteGraph: globalThis.LiteGraph,
        app: globalThis.app ?? globalThis.window?.app,
        hostEl: previewLine,
      });
      const rendererChanged = lastRenderer !== null && renderer !== lastRenderer;
      if (rendererChanged || force || lastRenderer === null) {
        lastRenderer = renderer;
        // Stale margins from the other renderer never survive a switch:
        // the legacy -10px inset cancel pulled Example under
        // filename_template after switching to Nodes 2.0.
        appliedPreviewMarginTop = null;
        appliedEmbedMarginTop = null;
        reorderSaverWidgets(node, previewWidget, embedEditorWidget, embedWidget);
        if (previewWidget) pinExamplePreviewWidget(previewWidget);
        if (embedEditorWidget) pinEmbedEditorWidget(embedEditorWidget);
        node.setDirtyCanvas?.(true, true);
        if (rendererChanged) {
          // Vue remounts DOM widgets asynchronously; reapply once the new
          // rows exist so order, pins, and margins land on the real DOM.
          for (const delay of [50, 250]) {
            layoutTimers.push(setTimeout(() => applyPreviewOffset(true), delay));
          }
        }
      }
      const marginTop = `${examplePreviewMarginTop(renderer)}px`;
      if (appliedPreviewMarginTop !== marginTop) {
        appliedPreviewMarginTop = marginTop;
        previewLine.style.marginTop = marginTop;
      }
      // Re-pin if the frontend reattached a growable sizing declaration.
      if (previewWidget && pinLost(previewWidget, EXAMPLE_PREVIEW_H)) {
        pinExamplePreviewWidget(previewWidget);
      }
      // Belt and braces: also cap the per-widget row wrapper itself.
      // The track classification above is what actually stops the blank.
      const wrapper = renderer === "vue" ? previewLine.parentElement : null;
      const nodeEl = wrapper?.closest?.(".lg-node, [data-node-id]");
      const rowWrapper = wrapper && nodeEl && wrapper !== nodeEl ? wrapper : null;
      if (cappedPreviewWrapper && cappedPreviewWrapper !== rowWrapper) {
        for (const prop of ["flex", "min-height", "max-height", "overflow"]) {
          cappedPreviewWrapper.style.removeProperty(prop);
        }
        cappedPreviewWrapper = null;
      }
      applyEmbedSync(renderer);
      if (rowWrapper) {
        cappedPreviewWrapper = rowWrapper;
        rowWrapper.style.setProperty("flex", "0 0 auto");
        rowWrapper.style.setProperty("min-height", "0px");
        rowWrapper.style.setProperty("max-height", `${EXAMPLE_PREVIEW_H}px`);
        rowWrapper.style.setProperty("overflow", "hidden");
      }
    };
    if (typeof node.addDOMWidget === "function") {
      previewWidget = node.addDOMWidget("iseq_saver_preview", "iseq_saver_preview", previewLine, {
        serialize: false,
        hideOnZoom: false,
        getValue() {
          return "";
        },
        setValue() {},
        getMinHeight: () => EXAMPLE_PREVIEW_H,
        // The max cap stops older Vue frontends treating the row as growable.
        getMaxHeight: () => EXAMPLE_PREVIEW_H,
        getHeight: () => EXAMPLE_PREVIEW_H,
        onDraw() {
          applyPreviewOffset();
        },
      });
      if (previewWidget) {
        // Pin before the node joins the graph so the first Vue widget
        // mapping already sees a fixed row, never a growable one.
        pinExamplePreviewWidget(previewWidget);
        placeExamplePreviewWidget(node, previewWidget);
      }
    }
    if (embedEditor && typeof node.addDOMWidget === "function") {
      embedEditorWidget = node.addDOMWidget(
        "iseq_embed_text_editor",
        "iseq_embed_text_editor",
        embedEditor.element,
        {
          serialize: false,
          hideOnZoom: false,
          getValue() {
            return String(embedWidget?.value ?? "");
          },
          setValue(value) {
            syncEmbedHostValue(embedWidget, value);
            embedEditor.syncFromHost();
          },
          getMinHeight: () => EMBED_TEXT_ROW_H,
          getMaxHeight: () => EMBED_TEXT_ROW_H,
          getHeight: () => EMBED_TEXT_ROW_H,
          onDraw() {
            applyPreviewOffset();
          },
        },
      );
      if (embedEditorWidget) {
        pinEmbedEditorWidget(embedEditorWidget);
        placeEmbedEditorWidget(node, embedEditorWidget, embedWidget);
      }
    }
    applyPreviewOffset();

    pinSingleLineWidget((node.widgets || []).find((w) => w?.name === "directory"));
    const dombox = createNodeUIDOMBox(node, {
      widgetName: "iseq_saver_dombox",
      initialWidth: INITIAL_NODE_W,
      initialHeight: INITIAL_NODE_H,
      initialHeightVue: INITIAL_NODE_H,
      initialHeightLegacy: INITIAL_NODE_H_LEGACY,
      boxBg: "#252525",
      upperDOM: { visible: true, flex: false },
      lowerDOM: { visible: true, flex: true },
      flushUpper: true,
      // Tab bar stays visible while each panel scrolls below this floor.
      minHeight: 130,
      // Hot switch: reorder/repin Example and embed rows for the new renderer.
      onRendererChange: () => applyPreviewOffset(true),
    });

    const { upperDOM, lowerDOM } = dombox;
    upperDOM.style.background = UPPER_BG_COLOR;
    upperDOM.style.padding = "6px 10px 0 10px";
    upperDOM.style.gap = "0px";
    upperDOM.style.overflow = "hidden";

    lowerDOM.style.flexDirection = "column";
    lowerDOM.style.alignItems = "stretch";
    lowerDOM.style.justifyContent = "flex-start";
    lowerDOM.style.gap = "6px";
    lowerDOM.style.padding = "8px 10px";
    lowerDOM.style.background = "#202121";
    // Panels scroll internally so record count never grows the node.
    lowerDOM.style.overflowY = "hidden";
    lowerDOM.style.overflowX = "hidden";

    const tabBar = document.createElement("div");
    tabBar.className = "iseq-saver-tabs";
    tabBar.style.cssText = `
      flex: 0 0 auto;
      display: flex;
      align-items: flex-end;
      gap: 2px;
      padding: 0 2px;
      border-bottom: none;
    `;

    const imageTab = makeTab("Image", "image");
    const statusTab = makeTab("Status", "status");
    const historyTab = makeTab("History", "history");
    tabBar.append(imageTab, statusTab, historyTab);
    upperDOM.append(tabBar);

    const imagePanel = makePanel("iseq-saver-panel-image");
    const statusPanel = makePanel("iseq-saver-panel-status");
    const historyView = createHistoryView(node);
    lowerDOM.append(imagePanel, statusPanel, historyView.panel);

    let activeTab = normalizeSaverTab(node.properties?.[SAVER_TAB_PROPERTY]);
    const applyTabState = (tabKey, { notify = true } = {}) => {
      if (node._iseqSaverUiDisposed) return;
      const previousTab = activeTab;
      activeTab = normalizeSaverTab(tabKey);
      node.properties = node.properties || {};
      node.properties[SAVER_TAB_PROPERTY] = activeTab;
      imagePanel.style.display = activeTab === "image" ? "flex" : "none";
      statusPanel.style.display = activeTab === "status" ? "flex" : "none";
      historyView.panel.style.display = activeTab === "history" ? "flex" : "none";
      styleTabVisual(imageTab, activeTab === "image");
      styleTabVisual(statusTab, activeTab === "status");
      styleTabVisual(historyTab, activeTab === "history");
      if (activeTab === "history") historyView.refresh();
      if (notify && activeTab !== previousTab) node._iseqSaverTabChanged?.(activeTab);
    };

    const popup = createFieldPopupMenu(
      node,
      () => node._iseqSaverFieldCfg?.fields || {},
      (fieldKey, checked, tabKey) => {
        applyTabState(tabKey);
        node.onSaverFieldToggle?.(fieldKey, checked);
      },
      (actionId, tabKey, options) => {
        applyTabState(tabKey);
        node.onSaverFieldsBulkAction?.(actionId, options);
      },
      () => {
        node.onSaverFieldsPopupClose?.();
      },
    );

    const bindContextMenu = (el, tabKey) => {
      const handler = (e) => {
        if (node._iseqSaverUiDisposed) return;
        e.preventDefault();
        e.stopPropagation();
        applyTabState(tabKey);
        popup.openAt(tabKey, e.clientX, e.clientY);
      };
      el.addEventListener("contextmenu", handler);
      return () => el.removeEventListener("contextmenu", handler);
    };

    const onImageTabClick = (e) => {
      e.stopPropagation();
      applyTabState("image");
    };
    const onStatusTabClick = (e) => {
      e.stopPropagation();
      applyTabState("status");
    };
    const onHistoryTabClick = (e) => {
      e.stopPropagation();
      applyTabState("history");
      node.onSaverHistoryOpen?.();
    };

    imageTab.addEventListener("click", onImageTabClick);
    statusTab.addEventListener("click", onStatusTabClick);
    historyTab.addEventListener("click", onHistoryTabClick);

    const unbindImgTabCtx = bindContextMenu(imageTab, "image");
    const unbindStatusTabCtx = bindContextMenu(statusTab, "status");
    const unbindImgPanelCtx = bindContextMenu(imagePanel, "image");
    const unbindStatusPanelCtx = bindContextMenu(statusPanel, "status");

    node._iseqSaverUiCleanup = () => {
      node._iseqSaverUiDisposed = true;
      for (const timer of layoutTimers.splice(0)) clearTimeout(timer);
      embedEditor?.destroy?.();
      node._iseqSaverEmbedEditor = null;
      if (embedEditorWidget && Array.isArray(node.widgets)) {
        const idx = node.widgets.indexOf(embedEditorWidget);
        if (idx >= 0) node.widgets.splice(idx, 1);
      }
      if (previewWidget && Array.isArray(node.widgets)) {
        const idx = node.widgets.indexOf(previewWidget);
        if (idx >= 0) node.widgets.splice(idx, 1);
      }
      previewLine.remove();
      imageTab.removeEventListener("click", onImageTabClick);
      statusTab.removeEventListener("click", onStatusTabClick);
      historyTab.removeEventListener("click", onHistoryTabClick);
      unbindImgTabCtx();
      unbindStatusTabCtx();
      unbindImgPanelCtx();
      unbindStatusPanelCtx();
      popup.destroy();
    };

    node.renderSaverUI = function (vm = {}) {
      if (node._iseqSaverUiDisposed) return;
      applyPreviewOffset();
      if (vm.activeTab === "image" || vm.activeTab === "status" || vm.activeTab === "history") {
        applyTabState(vm.activeTab, { notify: false });
      }
      const fallback = textOrFallback(vm.naText, "n/a");
      renderRows(imagePanel, vm.imageItems, fallback);
      renderRows(statusPanel, vm.statusItems, fallback);
      historyView.render(vm.history);
      const fullPreview = textOrFallback(vm.previewPath, fallback);
      const maxWidth = previewPath.clientWidth > 0
        ? Math.max(24, Math.floor(previewPath.clientWidth / 5.2)) : 58;
      previewPath.textContent = truncateExamplePath(fullPreview, maxWidth);
      previewLine.title = `${fullPreview}\n${vm.previewTooltip || ""}`;
      void activeTab;
    };

    node._iseqSaverApplyTab = (tabKey) => applyTabState(tabKey, { notify: false });
    applyTabState(activeTab, { notify: false });
    node.renderSaverUI({});
    return ret;
  };

  nodeType.prototype.onRemoved = function () {
    if (typeof this._iseqSaverUiCleanup === "function") {
      this._iseqSaverUiCleanup();
      this._iseqSaverUiCleanup = null;
    }
    this._iseqSaverUiDisposed = true;
    this._iseqUIDOMBox?.destroy?.();
    if (origOnRemoved) origOnRemoved.apply(this, arguments);
  };
}