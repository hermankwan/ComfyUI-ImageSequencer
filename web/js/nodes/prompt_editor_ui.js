// © 2026 Herman Kwan | Released under the MIT License
// web/js/nodes/prompt_editor_ui.js
// Prompt sequence editor view: compact editor in the Loader lower container plus expand modal.
// @layer ui
// @version v1.1.2.20261229.1 | @date 2026-12-29 | Prompt pending clear Reload/Clear states

import { makeDialogResizable } from "../core/dialog_resize.js";
import { attachEditorFontZoom } from "../core/editor_font_zoom.js";

const BTN = "padding:3px 8px;font-size:11px;font-family:inherit;cursor:pointer;background:#333;border:1px solid #555;color:#ccc;border-radius:3px;white-space:nowrap;";
// Icon buttons match the Saver embed_text editor; controls sit directly in the lower container, fields near-black.
const ICON_BTN = "flex:0 0 auto;width:22px;height:22px;padding:0;border:none;border-radius:6px;background:transparent;color:#4da3ff;font-size:13px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;outline:none;";
// In-node toolbar is compact (18px button, 12px glyph, like the Saver
// embed_text icons) so ten icons sit quietly beside Prompts: N; the
// expand editor keeps the roomier 22px/15px size.
const ICON_BTN_COMPACT = ICON_BTN.replace("width:22px;height:22px","width:18px;height:18px").replace("border-radius:6px","border-radius:5px");
// Prompt fields share the Queuer info readout font and colour.
const INFO_FONT = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
// Colour scheme: lower container / dialog #202121, every
// box (list, name, edit, directory) #2c2c2c, fixed text #949495,
// editable text #c9c9ca.
const BOX_BG = "#2c2c2c";
const FIXED_TEXT = "#949495";
const EDIT_TEXT = "#c9c9ca";
const DIALOG_BG = "#202121";
const FIELD = `width:100%;box-sizing:border-box;background:${BOX_BG};border:1px solid #444;color:${EDIT_TEXT};border-radius:3px;padding:4px 6px;font-size:10.5px;line-height:1.4;font-family:${INFO_FONT};outline:none;`;
// Entry table columns scale with the node/modal width: number, name,
// source file. The same table (and content) serves both editors.
export const PROMPT_TABLE_COLUMNS = "12% 53% 35%";
export const PROMPT_ROW_H = 15;
const LIST_BOX = `width:100%;box-sizing:border-box;background:${BOX_BG};border:1px solid #444;color:${FIXED_TEXT};border-radius:3px;font-size:10.5px;line-height:${PROMPT_ROW_H}px;font-family:${INFO_FONT};outline:none;overflow-y:auto;overflow-x:hidden;scrollbar-width:thin;`;

function el(tag, css, text) {
  const node = document.createElement(tag);
  if (css) node.style.cssText = css;
  if (text != null) node.textContent = text;
  return node;
}

// Blue line icons (open folder / import / add / delete / save / refresh / expand).
const ICON_PATHS = {
  newfile: "M5 3h9l5 5v13H5zM14 3v5h5",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  import: "M12 3v10m0 0 4-4m-4 4-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
  add: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm7 4v8M8 12h8",
  clear: "M3 15 14 4l6 6L9 21zM7 11l6 6M4.8 16.8l1.7-1.7M6.3 18.3l1.7-1.7M7.8 19.8l1.7-1.7",
  trash: "M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m3 0-1 13a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1L6 7",
  save: "M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm3 0v5h8V3M8 21v-7h8v7",
  refresh: "M20 12a8 8 0 1 1-2.3-5.6M20 3v5h-5",
  expand: "M14 4h6v6m0-6L10 14M10 20H4v-6m0 6 10-10",
  check: "M4 12.5 9.5 18 20 6",
};
function iconBtn(name, title, compact = false) {
  const btn = el("button", compact ? ICON_BTN_COMPACT : ICON_BTN);
  btn.type = "button";
  btn.title = title;
  btn.setAttribute("aria-label", title);
  const glyph = compact ? 12 : 15;
  btn.innerHTML = `<svg width="${glyph}" height="${glyph}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICON_PATHS[name]}"/></svg>`;
  // Windows 11 style: grey rounded square on hover (and keyboard
  // focus) only; it never stays after a click.
  // Disabled icons never show the hover square.
  btn.addEventListener("mouseenter", () => { if (!btn.disabled) btn.style.background = "#3a3a3a"; });
  btn.addEventListener("mouseleave", () => { btn.style.background = "transparent"; });
  btn.addEventListener("focus", () => { if (!btn.disabled) btn.style.background = "#3a3a3a"; });
  btn.addEventListener("blur", () => { btn.style.background = "transparent"; });
  btn.addEventListener("click", () => btn.blur());
  return btn;
}


// --- Follow the current prompt during a run ---
// The Loader submits the whole prompt sequence to the Queuer once per
// frame execution; the Queuer picks the current entry by wrapping its
// 1-based frame index. The editor mirrors that pick: frame -> 0-based
// entry index, wrapping exactly like the backend.
export function promptIndexForFrame(frameIndex, count) {
  const frame = Math.floor(Number(frameIndex) || 0);
  const total = Math.floor(Number(count) || 0);
  if (frame < 1 || total < 1) return -1;
  return (frame - 1) % total;
}

// Which frame a hub event says is current, or null to leave the editor
// alone. Dispatch events (start/tick/claimed-started/hold) name the
// frame being executed; queue-end keeps the last frame; interrupt keeps
// the stopped frame; Reset (checkpoint-clear) returns to the first.
export function promptFollowFrame(eventType, payload = {}) {
  const frame = (value) => {
    const n = Math.floor(Number(value) || 0);
    return n >= 1 ? n : null;
  };
  switch (String(eventType || "")) {
    case "iseq:queue-start":
      return frame(payload.current ?? payload.startIndex ?? payload.index);
    case "iseq:queue-tick":
      return frame(payload.current ?? payload.index);
    case "iseq:prompt-claimed":
      return payload.phase === "started" ? frame(payload.index ?? payload.current) : null;
    case "iseq:hold-change":
      return frame(payload.index ?? payload.current);
    case "iseq:hold-rerun":
      return payload.phase === "started" ? frame(payload.index ?? payload.current) : null;
    case "iseq:queue-end":
      return frame(payload.total ?? payload.completed);
    case "iseq:queue-interrupt":
      return frame(payload.current ?? payload.index);
    case "iseq:checkpoint-clear":
      return 1;
    default:
      return null;
  }
}

// In-node table scroll offset anchoring the highlighted entry to the
// fifth (bottom) visible row once there are more than five entries:
// scroll so four rows precede it, clamped at both ends (the first
// four entries sit in rows 1-4; the last entry lands exactly on row
// five at maximum scroll). Five or fewer entries never scroll.
export function promptTableAnchorScrollTop(index, count, visibleRows = 5) {
  const total = Math.floor(Number(count) || 0);
  const at = Math.floor(Number(index) || 0);
  if (total <= visibleRows || at < 0) return 0;
  const maxTop = (total - visibleRows) * PROMPT_ROW_H;
  return Math.min(maxTop, Math.max(0, (at - (visibleRows - 1)) * PROMPT_ROW_H));
}

// Entry table: alternating row shading (one light grey, one none),
// plain number (no dot), selection highlight distinct from both.
// Rows are {number, name, file}; onSelect(index) fires on click/keys.
function createPromptTable({ heightCss, onSelect, anchorBottom = false }) {
  const element = el("div", LIST_BOX + heightCss);
  element.tabIndex = 0;
  element.setAttribute("role", "listbox");
  let rows = [];
  let selectedIndex = -1;
  const render = (nextRows, nextSelected) => {
    rows = nextRows || [];
    selectedIndex = nextSelected;
    element.replaceChildren();
    rows.forEach((row, i) => {
      const isSelected = i === selectedIndex;
      const rowEl = el("div",
        `display:grid;grid-template-columns:${PROMPT_TABLE_COLUMNS};height:${PROMPT_ROW_H}px;line-height:${PROMPT_ROW_H}px;cursor:pointer;` +
        (isSelected
          ? "background:#2d4a6b;color:#e6edf3;"
          : i % 2 === 1 ? "background:#343434;" : "background:transparent;"));
      rowEl.setAttribute("role", "option");
      rowEl.setAttribute("aria-selected", isSelected ? "true" : "false");
      const cellCss = "padding:0 6px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;min-width:0;";
      const num = el("span", cellCss, String(row.number));
      const name = el("span", cellCss, row.name || "(unnamed)");
      name.title = row.name || "";
      const file = el("span", cellCss, row.file || "");
      file.title = row.file || "";
      rowEl.append(num, name, file);
      rowEl.addEventListener("click", () => onSelect?.(i));
      element.append(rowEl);
    });
  };
  const scrollTo = (index) => {
    if (index < 0) return;
    // In-node: always anchor the highlighted entry to the fifth
    // visible row (manual click, run follow, add, delete alike).
    if (anchorBottom) {
      element.scrollTop = promptTableAnchorScrollTop(index, rows.length);
      return;
    }
    const top = index * PROMPT_ROW_H;
    const view = element.clientHeight || PROMPT_ROW_H * 5;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + PROMPT_ROW_H > element.scrollTop + view) {
      element.scrollTop = top + PROMPT_ROW_H - view;
    }
  };
  element.addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
    ev.preventDefault();
    const next = Math.min(rows.length - 1,
      Math.max(0, selectedIndex + (ev.key === "ArrowDown" ? 1 : -1)));
    if (rows.length && next !== selectedIndex) onSelect?.(next);
  });
  return { element, render, scrollTo };
}

// Fixed-length path label: only an overflowing path is shortened, to
// as much of its start as fits + "..." + the complete final folder
// ("/prompts" always shows in full); no slash-segment logic. The full
// path stays in the tooltip.
export function truncatePathLabel(path, limit = 34) {
  const clean = String(path || "").replace(/\\/g, "/").replace(/\/+$/, "");
  // Display width, not character count: CJK folder names render about
  // twice as wide, so counting characters let the CSS ellipsis cut the
  // final folder. Only the middle is shortened; the complete final
  // folder always shows, even if it alone exceeds the limit.
  const width = (text) => [...text].reduce((sum, ch) =>
    sum + (ch.codePointAt(0) >= 0x1100 ? 2 : 1), 0);
  if (width(clean) <= limit) return clean;
  const tail = clean.slice(clean.lastIndexOf("/"));
  let budget = Math.max(0, limit - width(tail) - 3);
  let head = "";
  for (const ch of clean) {
    const w = width(ch);
    if (w > budget) break;
    head += ch; budget -= w;
  }
  return `${head}...${tail}`;
}

// State: {dir, files:[{name,items,error}], items, total, error}
// Actions via onAction(action, payload): refresh | save {file, items} | browse-dir {dir} | pick-dir {dir} | select-folder
export function createPromptEditor({ onAction } = {}) {
  const root = el("div", "display:flex;flex-direction:column;gap:5px;width:100%;height:100%;min-width:0;flex:1 1 auto;min-height:0;box-sizing:border-box;");
  const header = el("div", "display:flex;align-items:center;gap:3px;");
  const title = el("span", `flex:1 1 auto;color:${FIXED_TEXT};font-size:11.5px;`, "Prompts: 0");
  title.title = "Prompt JSON in its own folder (separate from the image directory): prompts.json (many) and/or single-prompt .json files, merged in order. Connect PROMPTS to the Queuer prompts input.";
  const btnOpen = iconBtn("folder", "Select prompts folder (Native picker)", true);
  const btnImport = iconBtn("import", "Import external prompts: paste text or pick a .txt/.csv/.json file; converted to prompts.json", true);
  const btnAdd = iconBtn("add", "Add entry", true);
  const btnDelete = iconBtn("trash", "Delete selected entry (edit only; Save writes the file)", true);
  const btnClear = iconBtn("clear", "Clear loaded prompts (Reload restores them; Clear again to remove permanently)", true);
  const btnNew = iconBtn("newfile", "New prompt file (blank, valid format)", true);
  const btnSave = iconBtn("save", "Save prompts to the original file(s)", true);
  const btnRefresh = iconBtn("refresh", "Reload prompts from disk (pick up external edits to the JSON files)", true);
  const btnExpand = iconBtn("expand", "Expand editor", true);
  header.append(title, btnOpen, btnNew, btnImport, btnAdd, btnDelete, btnSave, btnRefresh, btnClear, btnExpand);

  // Exactly five entries tall (5 x 15px rows + borders, no sixth-row
  // sliver); only the prompt field below flexes with warnings.
  const listTable = createPromptTable({
    heightCss: "flex:0 0 77px;height:77px;min-height:77px;",
    anchorBottom: true,
    onSelect: (index) => selectEntry(index),
  });
  const list = listTable.element;

  // Split/join-on-save toggles live only in the expand editor
  // toolbar: split spreads one consolidated file into named
  // files, join gathers every file back into prompts.json. The
  // in-node toolbar carries neither. Tooltips are Herman's exact
  // wording and never change with state; the filled background marks
  // the on state, opacity marks disabled.
  const SPLIT_TOOLTIP = "Split into <name>.json files on Save (original file is deleted), by default all entries stay in one file.";
  const JOIN_TOOLTIP = "Join all files as entries into the prompts.json on Save (original files are deleted).";
  const paintFileToggle = (btn, on) => {
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.style.background = on && !btn.disabled ? "#2d4a6b" : "transparent";
    btn.style.borderColor = on && !btn.disabled ? "#4da3ff" : "transparent";
    btn.style.color = on && !btn.disabled ? "#ffffff" : "#4da3ff";
  };
  const makeFileToggle = (kind, isOn, repaint) => {
    const btn = el("button",
      "flex:0 0 auto;box-sizing:border-box;width:22px;height:22px;padding:0;border:1px solid transparent;border-radius:6px;background:transparent;color:#4da3ff;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;outline:none;");
    btn.type = "button";
    btn.title = kind === "split" ? SPLIT_TOOLTIP : JOIN_TOOLTIP;
    btn.setAttribute("aria-label", btn.title);
    // Split: four arrows out from a centre square. Join: four arrows
    // in to a centre dot (Herman's reference).
    btn.innerHTML = kind === "split"
      ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 9.5h5v5h-5z"/><path d="M8 8 3.5 3.5M3.5 7V3.5H7M16 8l4.5-4.5M20.5 7V3.5H17M8 16l-4.5 4.5M3.5 17v3.5H7M16 16l4.5 4.5M20.5 17v3.5H17"/></svg>`
      : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v6m0 0-2.5-2.5M12 9l2.5-2.5M12 21v-6m0 0-2.5 2.5M12 15l2.5 2.5M3 12h6m0 0L6.5 9.5M9 12l-2.5 2.5M21 12h-6m0 0 2.5-2.5M15 12l2.5 2.5"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/></svg>`;
    btn.addEventListener("mouseenter", () => {
      if (!btn.disabled && !isOn()) btn.style.background = "#3a3a3a";
    });
    btn.addEventListener("mouseleave", repaint);
    btn.addEventListener("focus", () => {
      if (!btn.disabled && !isOn()) btn.style.background = "#3a3a3a";
    });
    btn.addEventListener("blur", repaint);
    return btn;
  };
  const nameInput = el("input", FIELD);
  nameInput.placeholder = "name (file name for the generated image)";
  const promptInput = el("textarea", FIELD + "flex:1 1 0;min-height:72px;resize:none;");
  promptInput.placeholder = "prompt (multi-line)";
  // In-node fields keep the fixed FIELD size: font zoom is expand-only
  // so enlarging the expand editor never grows the node editor.
  // Right-click in these two fields gets the browser native text menu,
  // exactly like the expand editor: stop the contextmenu event from
  // bubbling to the host canvas/node menu, but never preventDefault,
  // or the native menu itself would be suppressed. Scoped to the edit
  // fields only; right-click elsewhere on the node keeps host behaviour.
  for (const field of [nameInput, promptInput]) {
    field.addEventListener("contextmenu", (ev) => ev.stopPropagation());
  }
  // Message row: a transient notice (failed import/save/refresh) is
  // dismissible and never disables the editor; a persistent warning
  // (checkpoint mismatch) and a blocking load error share the row.
  const noteRow = el("div", "flex:0 0 auto;display:none;align-items:flex-start;gap:4px;");
  const note = el("span", "flex:1 1 auto;color:#e57373;font-size:10px;overflow-wrap:anywhere;");
  const btnDismiss = el("button",
    "flex:0 0 auto;width:16px;height:16px;padding:0;border:none;border-radius:50%;background:transparent;color:#999;font-size:10px;line-height:1;cursor:pointer;outline:none;",
    "\u2715");
  btnDismiss.type = "button";
  btnDismiss.title = "Dismiss";
  btnDismiss.setAttribute("aria-label", "Dismiss message");
  btnDismiss.addEventListener("mouseenter", () => { btnDismiss.style.background = "#4a4a4a"; btnDismiss.style.color = "#fff"; });
  btnDismiss.addEventListener("mouseleave", () => { btnDismiss.style.background = "transparent"; btnDismiss.style.color = "#999"; });
  noteRow.append(note, btnDismiss);
  root.append(header, list, nameInput, promptInput, noteRow);

  let state = { dir: "", promptFile: "", files: [], items: [], total: 0, error: "", warning: "", notice: "", pendingPrompt: false };
  let entries = []; // merged view entries with file ownership
  let selected = -1;
  // Unsaved edits (typed, added, deleted) pause follow-current until a
  // save/refresh reloads the entries; focus in name/edit pauses it too.
  let dirty = false;
  const dirtyFiles = new Set();
  let modalDirty = false;
  let modalApi = null;

  const rebuildEntries = () => {
    entries = [];
    for (const file of state.files || []) {
      (file.items || []).forEach((item, index) => {
        entries.push({ file: file.name, index, name: item.name || "", prompt: item.prompt || "" });
      });
    }
  };

  const renderList = () => {
    if (selected >= entries.length) selected = entries.length - 1;
    listTable.render(
      entries.map((entry, i) => ({ number: i + 1, name: entry.name, file: entry.file })),
      selected,
    );
    const current = entries[selected];
    nameInput.value = current?.name || "";
    promptInput.value = current?.prompt || "";
    // Only a blocking load error (no usable files) disables editing;
    // a transient notice or persistent warning never does.
    const editable = Boolean(state.dir) && !state.error;
    for (const control of [nameInput, promptInput, btnAdd, btnDelete, btnSave]) {
      control.disabled = !editable;
      control.style.opacity = editable ? "1" : "0.5";
      // A button disabled under the pointer loses its hover square.
      if (!editable && control.tagName === "BUTTON") control.style.background = "transparent";
    }
    // Reload re-reads disk while loaded and restores pending prompts
    // while empty-after-Clear; Clear stays usable on a blocking load
    // error and again while pending (second Clear is permanent).
    const canRefresh = editable || Boolean(state.pendingPrompt);
    btnRefresh.disabled = !canRefresh;
    btnRefresh.style.opacity = canRefresh ? "1" : "0.5";
    if (!canRefresh) btnRefresh.style.background = "transparent";
    btnRefresh.title = state.pendingPrompt && !state.dir
      ? "Reload cleared prompts"
      : "Reload prompts from disk (pick up external edits to the JSON files)";
    btnRefresh.setAttribute("aria-label", btnRefresh.title);
    const canClear = Boolean(state.dir || state.pendingPrompt);
    btnClear.disabled = !canClear;
    btnClear.style.opacity = canClear ? "1" : "0.5";
    if (!canClear) btnClear.style.background = "transparent";
    btnClear.title = state.pendingPrompt && !state.dir
      ? "Clear cleared prompts permanently"
      : "Clear loaded prompts (Reload restores them; Clear again to remove permanently)";
    btnClear.setAttribute("aria-label", btnClear.title);
    title.textContent = `Prompts: ${state.dir ? entries.length : 0}`; // live: unsaved adds/deletes count at once
    // A join warning is stale once the folder is already joined
    // (one file left): clear it silently instead of leaving it under
    // the in-node editor after a successful join.
    if ((state.files || []).length < 2 &&
        /at least two prompt files are needed to join/.test(state.notice || "")) {
      state = { ...state, notice: "" };
    }
    const message = state.notice || state.warning || state.error || "";
    note.textContent = message;
    note.style.color = !state.notice && state.warning && !state.error ? "#ffb74d" : "#e57373";
    btnDismiss.style.display = state.notice ? "" : "none";
    noteRow.style.display = message ? "flex" : "none";
  };

  // A transient notice clears on dismiss or on the next user action;
  // success paths also clear it via setState({notice: ""}).
  const clearNotice = () => {
    if (!state.notice) return;
    state = { ...state, notice: "" };
    renderList();
  };
  btnDismiss.addEventListener("click", clearNotice);
  const commitFields = () => {
    const current = entries[selected];
    if (!current) return;
    current.name = nameInput.value.trim();
    current.prompt = promptInput.value;
  };

  // Manual selection during a run overrides follow until the next
  // dispatched frame moves it again.
  const selectEntry = (index) => {
    clearNotice();
    commitFields();
    selected = index;
    renderList();
    listTable.scrollTo(selected);
    const file = entries[selected]?.file || "";
    if (file && file !== state.promptFile) {
      state = { ...state, promptFile: file };
      void onAction?.("select-file", { file });
    }
  };
  const markDirty = () => {
    commitFields(); dirty = true;
    if (entries[selected]?.file) dirtyFiles.add(entries[selected].file);
  };
  nameInput.addEventListener("input", markDirty);
  promptInput.addEventListener("input", markDirty);
  btnRefresh.addEventListener("click", () => {
    clearNotice();
    void onAction?.("refresh", { restorePending: true });
  });

  // Unsaved-edit guard shared by every prompt dialog: clicking outside
  // a dialog never closes it (a stray click must not lose typed text);
  // only an explicit Close/Cancel/Escape asks, and only when dirty.
  const confirmDiscard = (what, onDiscard) => {
    const overlay = el("div", "position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:10004;display:flex;align-items:center;justify-content:center;");
    const panel = el("div", `width:min(440px,92vw);background:${DIALOG_BG};border:1px solid #555;border-radius:6px;display:flex;flex-direction:column;padding:12px;gap:8px;color:${EDIT_TEXT};font-family:inherit;`);
    panel.append(el("span", "font-size:13px;", "Discard unsaved changes?"));
    panel.append(el("span", `font-size:11px;color:${FIXED_TEXT};line-height:1.5;`,
      `${what} has unsaved changes. Keep editing to save them, or discard them now.`));
    const row = el("div", "display:flex;gap:6px;");
    const btnKeep = el("button", BTN, "Keep editing");
    const btnDiscard = el("button", BTN, "Discard unsaved changes");
    btnKeep.type = "button"; btnDiscard.type = "button";
    btnKeep.addEventListener("click", () => overlay.remove());
    btnDiscard.addEventListener("click", () => { overlay.remove(); onDiscard?.(); });
    overlay.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") { ev.stopPropagation(); overlay.remove(); }
    });
    row.append(btnKeep, btnDiscard);
    panel.append(row);
    overlay.append(panel);
    document.body.append(overlay);
    btnKeep.focus();
  };
  const cleanJsonName = (value) => {
    let name = String(value || "").trim().replace(/\\/g, "/").split("/").pop().trim();
    if (name && !name.toLowerCase().endsWith(".json")) name += ".json";
    return name;
  };
  const nextPromptFileName = () => {
    const taken = new Set((state.files || []).map((f) => String(f.name).toLowerCase()));
    if (!taken.has("prompts.json")) return "prompts.json";
    for (let i = 2; ; i += 1) if (!taken.has(`prompts_${i}.json`)) return `prompts_${i}.json`;
  };
  // New file dialog: folder + file name are editable, so a new JSON
  // can land in the current folder or another one. Creating onto an
  // existing name first warns, then offers explicit overwrite.
  const openFileDialog = ({ titleText, defaultFile, primaryText, onPrimary }) => {
    const overlay = el("div", "position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:10002;display:flex;align-items:center;justify-content:center;");
    const panel = el("div", `width:min(560px,92vw);background:${DIALOG_BG};border:1px solid #555;border-radius:6px;display:flex;flex-direction:column;padding:12px;gap:8px;color:${EDIT_TEXT};font-family:inherit;`);
    panel.append(el("span", "font-size:13px;", titleText));
    const dirInput = el("input", FIELD + "flex:1 1 auto;min-width:0;"); dirInput.value = state.dir || "";
    dirInput.placeholder = "Prompt folder (full path)";
    // Native folder picker beside the path: choosing only fills this
    // field (the loaded prompt folder changes on Create, not on pick),
    // so a new file can land elsewhere without hand-typing the path.
    const dirRow = el("div", "display:flex;gap:6px;align-items:stretch;");
    // A real square button (like the Queuer checkpoint disk button):
    // 28x28, and the row stretches the path field to the same height.
    // The yellow folder keeps its own aspect ratio -- never squeezed.
    const btnPickDir = el("button",
      "flex:0 0 28px;width:28px;height:28px;box-sizing:border-box;padding:0;margin:0;display:grid;place-items:center;background:#2b3138;border:1px solid #49525e;border-radius:4px;cursor:pointer;outline:none;");
    btnPickDir.type = "button";
    btnPickDir.title = "Select prompt folder (Native picker)";
    btnPickDir.setAttribute("aria-label", btnPickDir.title);
    btnPickDir.innerHTML = `<svg width="19" height="15" viewBox="0 0 24 19" preserveAspectRatio="xMidYMid meet" style="display:block" aria-hidden="true"><path d="M1.5 3.5A1.5 1.5 0 0 1 3 2h5.2l2.3 2.6H21a1.5 1.5 0 0 1 1.5 1.5v2.4H1.5z" fill="#d9a521"/><path d="M1.5 8.5h21l-1.8 7.3A1.8 1.8 0 0 1 19 17.2H3.4a1.8 1.8 0 0 1-1.7-1.4z" fill="#ffca28"/><path d="M1.5 8.5h21l-.4 1.7H1.9z" fill="#ffe082"/></svg>`;
    btnPickDir.addEventListener("mouseenter", () => { if (!btnPickDir.disabled) btnPickDir.style.background = "#343c45"; });
    btnPickDir.addEventListener("mouseleave", () => { btnPickDir.style.background = "#2b3138"; });
    btnPickDir.addEventListener("focus", () => { if (!btnPickDir.disabled) btnPickDir.style.background = "#343c45"; });
    btnPickDir.addEventListener("blur", () => { btnPickDir.style.background = "#2b3138"; });
    dirRow.append(dirInput, btnPickDir);
    // The name is edited without its extension; a fixed .json suffix
    // sits at the right of the field and cleanJsonName re-adds it.
    const fileRow = el("div", "display:flex;align-items:stretch;");
    const fileInput = el("input", FIELD + "flex:1 1 auto;min-width:0;border-radius:3px 0 0 3px;");
    fileInput.value = String(defaultFile || "prompts.json").replace(/\.json$/i, "");
    fileInput.placeholder = "File name";
    const fileSuffix = el("span",
      `display:flex;align-items:center;padding:0 8px;background:${BOX_BG};border:1px solid #444;border-left:none;border-radius:0 3px 3px 0;color:${FIXED_TEXT};font-size:10.5px;font-family:${INFO_FONT};`,
      ".json");
    fileInput.addEventListener("blur", () => {
      fileInput.value = fileInput.value.trim().replace(/\.json$/i, "");
    });
    fileRow.append(fileInput, fileSuffix);
    const note2 = el("span", "flex:1 1 auto;color:#e57373;font-size:11px;overflow-wrap:anywhere;");
    const row = el("div", "display:flex;gap:6px;align-items:center;flex-wrap:wrap;");
    const btnPrimary = el("button", BTN, primaryText);
    const btnCancel = el("button", BTN, "Cancel");
    let confirmOverwrite = false;
    const values = () => ({ dir: dirInput.value.trim(), file: cleanJsonName(fileInput.value) });
    const run = async (handler, extra = {}) => {
      const v = values();
      if (!v.dir) { note2.textContent = "Choose or type a prompt folder first."; return; }
      if (!v.file || v.file === ".json") { note2.textContent = "Type a .json file name."; return; }
      const res = await handler({ ...v, ...extra });
      if (res === true || res?.ok === true) { overlay.remove(); return; }
      note2.textContent = res?.error || "Save failed.";
      if (/already exists/i.test(note2.textContent) && !confirmOverwrite) {
        confirmOverwrite = true;
        btnPrimary.textContent = "Overwrite this file";
      }
    };
    btnPickDir.addEventListener("click", async () => {
      btnPickDir.disabled = true;
      btnPickDir.style.opacity = "0.5";
      btnPickDir.style.background = "#2b3138";
      btnPickDir.style.cursor = "default";
      try {
        const res = await onAction?.("pick-new-file-folder", { dir: dirInput.value.trim() });
        if (res?.ok && res.dir) {
          dirInput.value = res.dir;
          note2.textContent = "";
          confirmOverwrite = false;
          btnPrimary.textContent = primaryText;
          fileInput.focus(); fileInput.select();
        } else if (!res?.cancelled) {
          note2.textContent = res?.error || "Native folder picker is unavailable on this server; type the prompt folder instead.";
        }
      } finally {
        btnPickDir.disabled = false;
        btnPickDir.style.opacity = "1";
        btnPickDir.style.cursor = "pointer";
      }
    });
    const initialDir = dirInput.value;
    const initialFile = fileInput.value;
    const requestCancel = () => {
      const changed = dirInput.value !== initialDir ||
        fileInput.value.trim().replace(/\.json$/i, "") !== initialFile;
      if (changed) confirmDiscard("This new-file dialog", () => overlay.remove());
      else overlay.remove();
    };
    btnPrimary.addEventListener("click", () => void run(onPrimary, { overwrite: confirmOverwrite }));
    btnCancel.addEventListener("click", requestCancel);
    overlay.addEventListener("keydown", (ev) => { if (ev.key === "Escape") requestCancel(); });
    row.append(btnPrimary, btnCancel, note2);
    panel.append(
      el("span", `font-size:11px;color:${FIXED_TEXT};`, "Prompt folder:"), dirRow,
      el("span", `font-size:11px;color:${FIXED_TEXT};`, "File name:"), fileRow, row,
    );
    overlay.append(panel);
    document.body.append(overlay);
    fileInput.focus(); fileInput.select();
  };
  const openNewFile = (onDone) => openFileDialog({
    titleText: "New prompt file | blank valid prompts JSON, then Add entries",
    defaultFile: nextPromptFileName(),
    primaryText: "Create file",
    onPrimary: async ({ dir, file, overwrite }) => {
      const res = await onAction?.("new-file", { dir, file, overwrite });
      if (res === true || res?.ok === true) await onDone?.(file);
      return res;
    },
  });
  const openImport = (onDone) => {
    const overlay = el("div", "position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:10001;display:flex;align-items:center;justify-content:center;");
    const panel = el("div", `width:min(640px,92vw);background:${DIALOG_BG};border:1px solid #555;border-radius:6px;display:flex;flex-direction:column;padding:12px;gap:8px;color:${EDIT_TEXT};font-family:inherit;`);
    panel.append(el("span", "font-size:13px;", "Import prompts"));
    const area = el("textarea", FIELD + "height:220px;resize:vertical;");
    area.placeholder = "Paste prompts here, one per line — or separate entries with a blank line or ---.";
    const fileRow = el("div", "display:flex;gap:6px;align-items:center;");
    const fileInput = el("input", "display:none;");
    fileInput.type = "file"; fileInput.accept = ".txt,.csv,.json,text/plain,text/csv,application/json";
    const btnPickFile = el("button", BTN, "Pick a file (.txt / .csv / .json)…");
    btnPickFile.title = "CSV: name,prompt | JSON: array or {prompts:[...]}";
    const fileName = el("span", `font-size:11px;color:${FIXED_TEXT};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`, "No file selected");
    let filename = "";
    btnPickFile.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      filename = file.name;
      fileName.textContent = filename;
      area.value = await file.text();
    });
    fileRow.append(btnPickFile, fileName, fileInput);
    const row2 = el("div", "display:flex;gap:6px;align-items:center;");
    const btnAppend = el("button", BTN, "Append to prompts.json");
    const btnReplace = el("button", BTN, "Replace prompts.json");
    const btnCancel = el("button", BTN, "Cancel");
    const note2 = el("span", "flex:1 1 auto;color:#e57373;font-size:11px;overflow-wrap:anywhere;");
    const doImport = async (mode) => {
      const res = await onAction?.("import", { text: area.value, filename, mode });
      const ok = res === true || res?.ok === true;
      if (ok) { overlay.remove(); await onDone?.(); }
      // Failure keeps this dialog (and the loaded prompts) intact so
      // the text can be fixed and retried; Cancel leaves no stuck state.
      else note2.textContent = res?.error || "Import failed.";
    };
    const requestCancel = () => {
      if (area.value || filename) {
        confirmDiscard("This import dialog", () => overlay.remove());
      } else overlay.remove();
    };
    btnAppend.addEventListener("click", () => { void doImport("append"); });
    btnReplace.addEventListener("click", () => { void doImport("replace"); });
    btnCancel.addEventListener("click", requestCancel);
    overlay.addEventListener("keydown", (ev) => { if (ev.key === "Escape") requestCancel(); });
    row2.append(btnAppend, btnReplace, btnCancel, note2);
    panel.append(area, fileRow, row2);
    overlay.append(panel);
    document.body.append(overlay);
    area.focus();
  };
  btnImport.addEventListener("click", () => { clearNotice(); openImport(); });
  btnAdd.addEventListener("click", () => {
    clearNotice();
    commitFields();
    const owner = (state.files || []).find((f) => f.name === state.promptFile && f.format === "multi");
    entries.push({ file: owner?.name || "prompts.json", index: -1, name: "", prompt: "" });
    dirty = true;
    dirtyFiles.add(entries[entries.length - 1].file);
    selected = entries.length - 1;
    renderList();
    listTable.scrollTo(selected);
    nameInput.focus();
  });
  btnDelete.addEventListener("click", () => {
    clearNotice();
    if (selected < 0) return;
    dirtyFiles.add(entries[selected].file);
    entries.splice(selected, 1);
    dirty = true;
    selected = Math.min(selected, entries.length - 1);
    renderList();
    listTable.scrollTo(selected);
  });
  const saveAll = async () => {
    commitFields();
    // Group by owning file; new entries land in prompts.json. A file left
    // with no entries is saved empty (prompts.json) or kept (single files
    // must hold exactly one entry, so an emptied single is an error).
    const byFile = new Map();
    for (const entry of entries) {
      if (!byFile.has(entry.file)) byFile.set(entry.file, []);
      byFile.get(entry.file).push({ name: entry.name, prompt: entry.prompt });
    }
    for (const file of state.files || []) {
      if (!byFile.has(file.name)) byFile.set(file.name, []);
    }
    const formatOf = (file) =>
      (state.files || []).find((f) => f.name === file)?.format ||
      (file.toLowerCase() === "prompts.json" ? "multi" : "single");
    for (const [file, items] of byFile) {
      if (formatOf(file) !== "multi" && items.length !== 1) {
        state = { ...state, notice: `${file}: a single-prompt file holds exactly one entry; delete the file itself to remove it.` };
        renderList();
        return false;
      }
      const res = await onAction?.("save", { file, items });
      if (!(res === true || res?.ok === true)) return false;
    }
    dirty = false;
    dirtyFiles.clear();
    return true;
  };
  btnNew.addEventListener("click", () => { clearNotice(); commitFields(); openNewFile(() => btnAdd.focus()); });
  btnSave.addEventListener("click", () => {
    clearNotice();
    void saveAll();
  });
  // Clear unloads the prompt folder (Prompts: 0, snapshot folder/file
  // cleared); the JSON files on disk are never deleted. Unsaved edits
  // would be discarded, so only then ask first.
  const requestClearPrompts = (onDone) => {
    const doClear = async () => {
      const res = await onAction?.("clear-prompts");
      if (res === true || res?.ok === true) { dirty = false; modalDirty = false; await onDone?.(); }
    };
    if (!dirty && !modalDirty) { void doClear(); return; }
    const overlay = el("div", "position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:10003;display:flex;align-items:center;justify-content:center;");
    const panel = el("div", `width:min(440px,92vw);background:${DIALOG_BG};border:1px solid #555;border-radius:6px;display:flex;flex-direction:column;padding:12px;gap:8px;color:${EDIT_TEXT};font-family:inherit;`);
    panel.append(el("span", "font-size:13px;", "Clear loaded prompts?"));
    panel.append(el("span", `font-size:11px;color:${FIXED_TEXT};line-height:1.5;`,
      state.pendingPrompt && !state.dir
        ? "The cleared prompts are removed permanently and unsaved edits are discarded. The JSON files stay on disk."
        : "The prompt folder is unloaded (Prompts: 0) and unsaved edits are discarded. Reload restores the prompts; Clear again removes them permanently. The JSON files stay on disk."));
    const row = el("div", "display:flex;gap:6px;");
    const btnConfirm = el("button", BTN, "Clear loaded prompts");
    const btnCancel = el("button", BTN, "Cancel");
    btnConfirm.addEventListener("click", () => { overlay.remove(); void doClear(); });
    btnCancel.addEventListener("click", () => overlay.remove());
    overlay.addEventListener("keydown", (ev) => { if (ev.key === "Escape") overlay.remove(); });
    row.append(btnConfirm, btnCancel);
    panel.append(row);
    overlay.append(panel);
    document.body.append(overlay);
    btnCancel.focus();
  };
  btnClear.addEventListener("click", () => { clearNotice(); requestClearPrompts(); });

  // --- Expand modal: file list left, entries of the picked file right ---
  let modal = null;
  const openModal = (preferredFile = "") => {
    closeModal();
    modal = el("div", "position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:10000;display:flex;align-items:center;justify-content:center;");
    const panel = el("div", `width:min(760px,92vw);height:min(560px,88vh);background:${DIALOG_BG};border:1px solid #555;border-radius:6px;display:flex;flex-direction:column;padding:12px;gap:8px;color:${EDIT_TEXT};font-family:inherit;`);
    // Drag any edge/corner to resize (grip bottom-right, arrow keys
    // when focused); the size is remembered for the next open.
    makeDialogResizable(panel, {
      storageKey: "iseq:prompt-expand-size", minWidth: 560, minHeight: 420,
      label: "Resize prompt editor",
    });
    const head = el("div", "display:flex;align-items:center;gap:8px;");
    const headTitle = el("span", `flex:1 1 auto;font-size:13px;color:${FIXED_TEXT};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`,
      `Prompt editor | ${state.dir || "no folder selected"}`);
    headTitle.title = state.dir || "";
    head.append(headTitle);
    // Host-style close: plain X, grey circle behind it on hover/focus.
    const btnClose = el("button",
      "flex:0 0 auto;width:28px;height:28px;padding:0;border:none;border-radius:50%;background:transparent;color:#ccc;font-size:13px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;outline:none;",
      "\u2715");
    btnClose.type = "button";
    btnClose.title = "Close";
    btnClose.setAttribute("aria-label", "Close");
    const closeHover = (on) => { btnClose.style.background = on ? "#4a4a4a" : "transparent"; btnClose.style.color = on ? "#fff" : "#ccc"; };
    btnClose.addEventListener("mouseenter", () => closeHover(true));
    btnClose.addEventListener("mouseleave", () => closeHover(false));
    btnClose.addEventListener("focus", () => closeHover(true));
    btnClose.addEventListener("blur", () => closeHover(false));
    head.append(btnClose);
    const body = el("div", "display:flex;gap:10px;flex:1 1 auto;min-height:0;");
    const fileList = el("div", "flex:0 0 250px;width:250px;max-width:250px;display:flex;flex-direction:column;gap:6px;min-height:0;box-sizing:border-box;");
    // Toolbar row: current path on the left, icon buttons on the right;
    // same height as the entry toolbar so both boxes below align.
    const treeHead = el("div", "display:flex;align-items:center;gap:2px;height:22px;flex:0 0 22px;");
    const pathLabel = el("div",
      `flex:1 1 auto;min-width:0;font-size:11.5px;color:${FIXED_TEXT};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`,
      "Prompt folder:");
    const btnNative = iconBtn("folder", "Select prompts folder (Native picker)");
    const btnUse = iconBtn("check", "Use this folder as the prompts folder");
    treeHead.append(pathLabel, btnNative, btnUse);
    const treeBox = el("div", `flex:1 1 auto;min-height:0;display:flex;flex-direction:column;background:${BOX_BG};border:1px solid #444;border-radius:3px;box-sizing:border-box;overflow:hidden;`);
    const pathRow = el("div",
      `flex:0 0 auto;padding:4px 6px;background:#343434;color:#c9c9ca;font-size:10.5px;font-family:${INFO_FONT};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border-bottom:1px solid #444;`,
      state.dir ? truncatePathLabel(state.dir, 36) : "Select a folder");
    pathRow.title = state.dir || "";
    const tree = el("div", "flex:1 1 auto;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:2px;padding:4px;box-sizing:border-box;");
    treeBox.append(pathRow, tree);
    fileList.append(treeHead, treeBox);
    // Switching file/folder replaces the edited entries, so it asks
    // first while modal edits are unsaved (browsing folders alone does
    // not replace them and stays free).
    const guardModalDirty = (action) => {
      if (modalDirty) confirmDiscard("The expand prompt editor", action);
      else action();
    };
    let browseDir = state.dir || "";
    let browseParent = null;
    let treeButtons = [];
    // The file being edited stays highlighted in the tree (hover is
    // transient); only in the loaded prompt folder, where it is current.
    const paintTreeSelection = () => {
      for (const entry of treeButtons) {
        const active = !entry.isDir && entry.inLoaderDir &&
          entry.name === (currentFile?.name || state.promptFile);
        entry.btn.style.background = active ? "#2d4a6b" : "transparent";
        entry.btn.style.color = active ? "#e6edf3" : FIXED_TEXT;
        if (active) entry.btn.setAttribute("aria-current", "true");
        else entry.btn.removeAttribute("aria-current");
      }
    };
    const norm = (v) => String(v || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const renderTree = (res) => {
      tree.replaceChildren();
      treeButtons = [];
      if (!res?.ok) {
        tree.append(el("span", "color:#e57373;font-size:11px;line-height:1.4;overflow-wrap:anywhere;",
          res?.error || "Could not list this folder."));
        return;
      }
      browseDir = res.dir || browseDir;
      browseParent = res.parent || null;
      // Current path sits in a lighter row at the top of the directory
      // box; only the middle is shortened, head and the complete final
      // folder (e.g. /prompts) always show. Full path in the tooltip.
      pathRow.textContent = browseDir ? truncatePathLabel(browseDir, 36) : "Select a folder";
      pathRow.title = browseDir;
      const inLoaderDir = norm(browseDir) === norm(state.dir);
      if (browseParent) {
        // Parent navigation is the first directory row (folder + ...),
        // like a file manager, not a toolbar arrow.
        const parentBtn = el("button",
          `flex:0 0 auto;min-height:22px;line-height:1.5;text-align:left;padding:3px 6px;font-size:11px;font-family:inherit;cursor:pointer;background:transparent;border:none;border-radius:3px;color:${FIXED_TEXT};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`,
          "\u{1F4C1} ...");
        parentBtn.type = "button";
        parentBtn.title = "Up to parent folder";
        parentBtn.setAttribute("aria-label", "Up to parent folder");
        parentBtn.addEventListener("mouseenter", () => { parentBtn.style.background = "#2d4a6b"; });
        parentBtn.addEventListener("mouseleave", () => { parentBtn.style.background = "transparent"; });
        parentBtn.addEventListener("click", () => { void navigate(browseParent); });
        tree.append(parentBtn);
      }
      for (const item of res.items || []) {
        const isDir = Boolean(item.is_dir);
        const btn = el("button",
          `flex:0 0 auto;min-height:22px;line-height:1.5;text-align:left;padding:3px 6px;font-size:11px;font-family:inherit;cursor:pointer;background:transparent;border:none;border-radius:3px;color:${FIXED_TEXT};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`,
          isDir ? `\u{1F4C1} ${item.name}` : `\u{1F4C4} ${item.name}`);
        btn.type = "button";
        btn.title = isDir ? item.path : item.name;
        btn.addEventListener("mouseenter", () => { btn.style.background = "#2d4a6b"; });
        btn.addEventListener("mouseleave", () => paintTreeSelection());
        treeButtons.push({ btn, name: item.name, isDir, inLoaderDir });
        btn.addEventListener("click", async () => {
          if (isDir) { await navigate(item.path); return; }
          guardModalDirty(async () => {
          if (inLoaderDir) {
            let file = (state.files || []).find((f) => f.name === item.name);
            if (!file) {
              // The tree can list a JSON created after this modal's
              // state loaded (e.g. a just-created blank file); refresh
              // instead of silently refusing to select/open it.
              await onAction?.("refresh");
              file = (state.files || []).find((f) => f.name === item.name);
            }
            if (file) pickFile(file);
            return;
          }
          const ok = await onAction?.("pick-dir", { dir: browseDir });
          if (ok) {
            syncHeadTitle();
            const file = (state.files || []).find((f) => f.name === item.name);
            if (file) pickFile(file);
            await navigate(browseDir);
          }
          });
        });
        tree.append(btn);
      }
      paintTreeSelection();
      if (!(res.items || []).length) {
        tree.append(el("span", `color:${FIXED_TEXT};font-size:11px;line-height:1.4;`,
          "No subfolders or prompt JSON files here. Click \u2713 to use this folder, then Add an entry to create prompts.json."));
      }
    };
    const navigate = async (dir) => {
      renderTree(await onAction?.("browse-dir", { dir: dir || "" }));
    };
    const syncHeadTitle = () => {
      headTitle.textContent = `Prompt editor | ${state.dir || "no folder selected"}`;
      headTitle.title = state.dir || "";
    };
    btnUse.addEventListener("click", () => {
      if (!browseDir || norm(browseDir) === norm(state.dir)) return;
      guardModalDirty(async () => {
      const ok = await onAction?.("pick-dir", { dir: browseDir });
      if (!ok) return;
      syncHeadTitle();
      const first = (state.files || [])[0];
      if (first) pickFile(first); else renderEntries();
      await navigate(browseDir);
      });
    });
    btnNative.addEventListener("click", () => guardModalDirty(async () => {
      // Native prompt picker; on success the tree jumps to the picked
      // folder in place. Cancel/fallback stays in this tree (the
      // fallback for an unavailable native picker), never input.
      const outcome = await onAction?.("select-folder");
      if (outcome?.action !== "load" || !outcome.dir) return;
      syncHeadTitle();
      const picked = (state.files || []).find((f) => f.name === outcome.file) ||
        (state.files || [])[0];
      if (picked) pickFile(picked); else renderEntries();
      await navigate(outcome.dir);
    }));
    const right = el("div", "flex:1 1 auto;display:flex;flex-direction:column;gap:6px;min-width:0;min-height:0;");
    // Entry toolbar on the same row height as the directory toolbar;
    // icons at the top-right of the entry list box below.
    const entryHead = el("div", "display:flex;align-items:center;gap:6px;height:22px;flex:0 0 22px;");
    const mTitle = el("span",
      `flex:0 0 auto;color:${FIXED_TEXT};font-size:11.5px;white-space:nowrap;`,
      `Prompts: ${state.total || 0}`);
    const mNote = el("span",
      "flex:1 1 auto;min-width:0;color:#e57373;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;");
    const mImport = iconBtn("import", "Import external prompts: paste text or pick a .txt/.csv/.json file; converted to prompts.json");
    const mAdd = iconBtn("add", "Add entry");
    const mDelete = iconBtn("trash", "Delete selected entry (edit only; Save writes the file)");
    const mNew = iconBtn("newfile", "New prompt file (blank, valid format)");
    const mSave = iconBtn("save", "Save this prompt file (or split/join the prompt files when a split/join toggle is on)");
    const mClear = iconBtn("clear", "Clear loaded prompts (Reload restores them; Clear again to remove permanently)");
    entryHead.append(mTitle, mNote, mNew, mImport);
    // Draggable splitter between the entry table and the edit fields:
    // table height is remembered, the prompt field flexes to fill.
    const LIST_H_KEY = "iseq:prompt-expand-list-height";
    const clampListH = (h) => Math.min(480, Math.max(47, Math.round(h) || 92));
    let listH = 92;
    try { listH = clampListH(Number(localStorage.getItem(LIST_H_KEY))); } catch { /* storage unavailable */ }
    const entryTable = createPromptTable({
      heightCss: `flex:0 0 ${listH}px;height:${listH}px;min-height:47px;`,
      onSelect: (index) => {
        commitModal();
        currentIndex = index;
        renderEntries();
        entryTable.scrollTo(currentIndex);
      },
    });
    const entryList = entryTable.element;
    const mName = el("input", FIELD);
    mName.placeholder = "name";
    const mPrompt = el("textarea", FIELD + "flex:1 1 auto;min-height:0;resize:none;");
    mPrompt.placeholder = "prompt (multi-line)";
    // Expand-only zoom with its own remembered size; the legacy shared
    // key is read once as a fallback so a size chosen before font zoom is
    // kept here, while the in-node editor stays at the fixed default.
    attachEditorFontZoom([mName, mPrompt], {
      storageKey: "iseq:prompt-expand-editor-font-size",
      legacyStorageKey: "iseq:prompt-editor-font-size",
      defaultSize: 10.5, label: "prompt expand editor",
    });
    const splitter = el("div",
      "flex:0 0 6px;height:6px;margin:-2px 0;cursor:row-resize;display:flex;align-items:center;justify-content:center;outline:none;border-radius:3px;");
    splitter.tabIndex = 0;
    splitter.setAttribute("role", "separator");
    splitter.setAttribute("aria-orientation", "horizontal");
    splitter.title = "Drag to resize the entry list (arrow keys when focused, Home resets)";
    splitter.setAttribute("aria-label", splitter.title);
    const splitterBar = el("div", "width:44px;height:3px;border-radius:2px;background:#555;");
    splitter.append(splitterBar);
    const applyListH = (h, remember = true) => {
      listH = clampListH(h);
      entryList.style.flex = `0 0 ${listH}px`;
      entryList.style.height = `${listH}px`;
      splitter.setAttribute("aria-valuenow", String(listH));
      if (remember) { try { localStorage.setItem(LIST_H_KEY, String(listH)); } catch { /* storage unavailable */ } }
    };
    splitter.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      const startY = ev.clientY; const startH = listH;
      splitter.setPointerCapture?.(ev.pointerId);
      const move = (e2) => applyListH(startH + e2.clientY - startY, false);
      const up = () => {
        splitter.removeEventListener("pointermove", move);
        splitter.removeEventListener("pointerup", up);
        applyListH(listH);
      };
      splitter.addEventListener("pointermove", move);
      splitter.addEventListener("pointerup", up);
    });
    splitter.addEventListener("keydown", (ev) => {
      const step = ev.shiftKey ? 30 : 15;
      if (ev.key === "ArrowDown") { ev.preventDefault(); applyListH(listH + step); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); applyListH(listH - step); }
      else if (ev.key === "Home") {
        ev.preventDefault(); applyListH(92, false);
        try { localStorage.removeItem(LIST_H_KEY); } catch { /* storage unavailable */ }
      }
    });
    splitter.addEventListener("mouseenter", () => { splitterBar.style.background = "#888"; });
    splitter.addEventListener("mouseleave", () => { splitterBar.style.background = "#555"; });
    splitter.addEventListener("focus", () => { splitterBar.style.background = "#888"; });
    splitter.addEventListener("blur", () => { splitterBar.style.background = "#555"; });
    applyListH(listH, false);
    // Split/join toggles in the expand toolbar only: split between
    // Import and Add entry, join at its right. One at a time.
    let splitOn = false;
    let joinOn = false;
    let modalSaving = false;
    const paintToggles = () => {
      paintFileToggle(mSplit, splitOn);
      paintFileToggle(mJoin, joinOn);
    };
    const setSplit = (on) => {
      splitOn = Boolean(on);
      if (splitOn) joinOn = false;
      paintToggles();
    };
    const setJoin = (on) => {
      joinOn = Boolean(on);
      if (joinOn) splitOn = false;
      paintToggles();
    };
    const mSplit = makeFileToggle("split", () => splitOn, paintToggles);
    const mJoin = makeFileToggle("join", () => joinOn, paintToggles);
    entryHead.append(mSplit, mJoin, mAdd, mDelete, mSave, mClear);
    right.append(entryHead, entryList, splitter, mName, mPrompt);
    body.append(fileList, right);
    panel.append(head, body);
    modal.append(panel);
    document.body.append(modal);

    let currentFile = null;
    let currentItems = [];
    let modalError = "";
    let currentIndex = -1;
    // Global merged index of this file's first entry, for follow/close
    // mapping back to the in-node merged list. Expand row numbers
    // themselves restart at 1 per file (it edits one file at a time).
    const fileOffset = () => {
      let offset = 0;
      for (const file of state.files || []) {
        if (file === currentFile || file.name === currentFile?.name) break;
        offset += (file.items || []).length;
      }
      return offset;
    };
    const renderEntries = () => {
      if (currentIndex >= currentItems.length) currentIndex = currentItems.length - 1;
      entryTable.render(
        currentItems.map((item, i) => ({
          number: i + 1, name: item.name, file: currentFile?.name || "",
        })),
        currentIndex,
      );
      // Live merged total: saved total, with this file's unsaved
      // adds/deletes applied at once (not only after Save/select).
      const savedHere = ((state.files || []).find((f) => f.name === currentFile?.name)?.items || []).length;
      const liveTotal = Math.max(0, (state.total || 0) - savedHere + currentItems.length);
      mTitle.textContent = `Prompts: ${liveTotal}`;
      mName.value = currentItems[currentIndex]?.name || "";
      mPrompt.value = currentItems[currentIndex]?.prompt || "";
      const editable = Boolean(currentFile) && !currentFile.error;
      for (const c of [mName, mPrompt, mAdd, mDelete, mSave]) {
        c.disabled = !editable;
        c.style.opacity = editable ? "1" : "0.5";
        if (!editable && c.tagName === "BUTTON") c.style.background = "transparent";
      }
      const canSplit = editable && !modalSaving && currentFile?.format === "multi" && currentItems.length > 0;
      mSplit.disabled = !canSplit;
      if (!canSplit && splitOn && !modalSaving) setSplit(false);
      mSplit.style.opacity = canSplit ? "1" : "0.4";
      mSplit.style.cursor = canSplit ? "pointer" : "default";
      // Join needs at least two valid prompt files in the loaded
      // folder and at least one entry between them (live count).
      const canJoin = editable && !modalSaving && Boolean(state.dir) && !state.error &&
        (state.files || []).length >= 2 &&
        (state.files || []).every((f) => !f.error) && liveTotal > 0;
      mJoin.disabled = !canJoin;
      if (!canJoin && joinOn && !modalSaving) setJoin(false);
      // Already joined (or otherwise unjoinable): the join toggle is
      // off/disabled above, and any stale join warning clears with it.
      if (!canJoin && /at least two prompt files are needed to join/.test(modalError)) {
        modalError = "";
      }
      mJoin.style.opacity = canJoin ? "1" : "0.4";
      mJoin.style.cursor = canJoin ? "pointer" : "default";
      paintToggles();
      if (modalSaving) { mSave.disabled = true; mSave.style.opacity = "0.5"; }
      const canClear = Boolean(state.dir || state.pendingPrompt);
      mClear.disabled = !canClear;
      mClear.style.opacity = canClear ? "1" : "0.5";
      if (!canClear) mClear.style.background = "transparent";
      mClear.title = state.pendingPrompt && !state.dir
        ? "Clear cleared prompts permanently"
        : "Clear loaded prompts (Reload restores them; Clear again to remove permanently)";
      mClear.setAttribute("aria-label", mClear.title);
      mNote.textContent = modalError || (currentFile?.error
        ? `${currentFile.name}: ${currentFile.error} (not editable)`
        : "");
      mNote.title = mNote.textContent;
    };
    const commitModal = () => {
      const item = currentItems[currentIndex];
      if (!item) return;
      item.name = mName.value.trim();
      item.prompt = mPrompt.value;
    };
    const pickFile = (file) => {
      commitModal();
      currentFile = file;
      currentItems = (file.items || []).map((i) => ({ name: i.name || "", prompt: i.prompt || "" }));
      currentIndex = currentItems.length ? 0 : -1;
      modalDirty = false;
      modalError = "";
      setSplit(false);
      setJoin(false);
      if (file.name && file.name !== state.promptFile) {
        state = { ...state, promptFile: file.name };
        void onAction?.("select-file", { file: file.name });
      }
      renderEntries();
      paintTreeSelection();
    };
    mSplit.addEventListener("click", () => {
      modalError = "";
      setSplit(!splitOn);
      if (splitOn) modalDirty = true;
      renderEntries();
    });
    mJoin.addEventListener("click", () => {
      modalError = "";
      setJoin(!joinOn);
      if (joinOn) modalDirty = true;
      renderEntries();
    });
    mImport.addEventListener("click", () => guardModalDirty(() => { clearNotice(); openImport(async () => {
      syncHeadTitle();
      const file = (state.files || []).find((f) => f.name === "prompts.json") || (state.files || [])[0];
      if (file) pickFile(file); else renderEntries();
      await navigate(browseDir);
    }); }));
    const markModalDirty = () => { commitModal(); modalDirty = true; };
    mName.addEventListener("input", markModalDirty);
    mPrompt.addEventListener("input", markModalDirty);
    mAdd.addEventListener("click", () => {
      commitModal();
      currentItems.push({ name: "", prompt: "" });
      modalDirty = true;
      currentIndex = currentItems.length - 1;
      renderEntries();
      entryTable.scrollTo(currentIndex);
      mName.focus();
    });
    mDelete.addEventListener("click", () => {
      if (currentIndex < 0) return;
      currentItems.splice(currentIndex, 1);
      modalDirty = true;
      currentIndex = Math.min(currentIndex, currentItems.length - 1);
      renderEntries();
    });
    mNew.addEventListener("click", () => guardModalDirty(() => {
      commitModal();
      openNewFile(async (file) => {
        syncHeadTitle();
        let created = (state.files || []).find((f) => f.name === file);
        if (!created) {
          await onAction?.("refresh");
          created = (state.files || []).find((f) => f.name === file);
        }
        if (created) pickFile(created); else renderEntries();
        await navigate(state.dir || browseDir);
      });
    }));
    mSave.addEventListener("click", async () => {
      // One Save at a time: a second click while a split/join is in
      // flight would re-send the stale file list after the first
      // request already collapsed/expanded the folder.
      if (modalSaving) return;
      commitModal();
      if (!currentFile) return;
      modalSaving = true;
      renderEntries();
      try {
      if (splitOn) {
        const selectedName = currentItems[currentIndex]?.name || "";
        const res = await onAction?.("split-save", {
          file: currentFile.name,
          items: currentItems,
          selectedFile: selectedName ? `${selectedName}.json` : "",
        });
        if (res?.ok) {
          modalDirty = false;
          modalError = "";
          setSplit(false);
          // State was refreshed by the action; open the selected
          // entry's new file and repaint the tree (original gone).
          const next = (state.files || []).find((f) => f.name === res.file) ||
            (state.files || [])[0];
          if (next) pickFile(next); else renderEntries();
          await navigate(state.dir || browseDir);
        } else {
          modalError = res?.error || "Split failed; nothing was changed.";
          renderEntries();
        }
        return;
      }
      if (joinOn && (state.files || []).length < 2) {
        // Already joined: turn join off silently (no warning) and
        // fall through to a plain save of the current file.
        setJoin(false);
        modalError = "";
        clearNotice();
      }
      if (joinOn) {
        const res = await onAction?.("join-save", {
          file: currentFile.name,
          items: currentItems,
          files: (state.files || []).map((f) => f.name),
        });
        if (res?.ok) {
          modalDirty = false;
          modalError = "";
          setJoin(false);
          // State was refreshed by the action; open prompts.json and
          // repaint the tree (the original files are gone).
          const next = (state.files || []).find((f) => f.name === "prompts.json") ||
            (state.files || [])[0];
          if (next) pickFile(next); else renderEntries();
          await navigate(state.dir || browseDir);
        } else {
          modalError = res?.error || "Join failed; nothing was changed.";
          renderEntries();
        }
        return;
      }
      const res = await onAction?.("save", { file: currentFile.name, items: currentItems });
      if (res === true || res?.ok === true) { modalDirty = false; modalError = ""; }
      else { modalError = res?.error || "Save failed."; renderEntries(); }
      } finally {
        modalSaving = false;
        renderEntries();
      }
    });
    mClear.addEventListener("click", () => {
      clearNotice();
      requestClearPrompts(() => {
        currentFile = null;
        currentItems = [];
        currentIndex = -1;
        syncHeadTitle();
        renderEntries();
      });
    });
    modalApi = {
      isFocused: () => document.activeElement === mName || document.activeElement === mPrompt,
      globalIndex: () => (currentIndex >= 0 ? fileOffset() + currentIndex : -1),
      currentFileName: () => currentFile?.name || "",
      applyFollow: (globalIndex) => {
        const entry = entries[globalIndex];
        if (!entry) return;
        if (currentFile?.name !== entry.file) {
          const file = (state.files || []).find((f) => f.name === entry.file);
          if (!file) return;
          pickFile(file);
        }
        currentIndex = Math.min(entry.index, currentItems.length - 1);
        renderEntries();
        entryTable.scrollTo(currentIndex);
      },
    };
    // Explicit close only: clicking outside the panel (the backdrop)
    // never closes the editor, so a stray click cannot lose typed
    // text. X / Escape ask first while edits are unsaved.
    const requestCloseModal = () => {
      commitModal();
      if (modalDirty) confirmDiscard("The expand prompt editor", closeModal);
      else closeModal();
    };
    btnClose.addEventListener("click", requestCloseModal);
    modal.addEventListener("keydown", (ev) => { if (ev.key === "Escape") requestCloseModal(); });
    const selectedEntry = entries[selected];
    const first = (state.files || []).find((f) => f.name === preferredFile) ||
      (state.files || []).find((f) => f.name === state.promptFile) ||
      (selectedEntry && (state.files || []).find((f) => f.name === selectedEntry.file)) ||
      (state.files || [])[0];
    if (first) {
      pickFile(first);
      if (!preferredFile && selectedEntry && first.name === selectedEntry.file) {
        currentIndex = Math.min(selectedEntry.index, currentItems.length - 1);
        renderEntries();
        entryTable.scrollTo(currentIndex);
      }
    } else renderEntries();
    void navigate(state.dir || "");
  };
  const closeModal = () => {
    const globalIndex = modalApi?.globalIndex() ?? -1;
    const currentFileName = modalApi?.currentFileName() || "";
    modal?.remove();
    modal = null;
    modalApi = null;
    modalDirty = false;
    if (globalIndex >= 0 && entries.length) {
      selected = Math.min(globalIndex, entries.length - 1);
      renderList();
      listTable.scrollTo(selected);
    } else if (currentFileName && currentFileName === state.promptFile &&
        !entries.some((entry) => entry.file === currentFileName)) {
      // Closing on a blank current file keeps the blank editor; it
      // must not fall back to the previous file's selected entry.
      selected = -1;
      renderList();
    }
  };
  const openEditor = async () => {
    clearNotice();
    commitFields();
    const open = async () => { await onAction?.("refresh"); openModal(); };
    // Refreshing reloads entries from disk; unsaved in-node edits
    // would be discarded, so ask first instead of losing them.
    if (dirty) confirmDiscard("The in-node prompt editor", () => void open());
    else await open();
  };
  btnExpand.addEventListener("click", openEditor);
  btnOpen.addEventListener("click", async () => {
    clearNotice();
    // Folder icon opens the native prompt-folder picker directly;
    // only an unavailable/remote picker falls back to the expand tree.
    const outcome = await onAction?.("select-folder");
    if (outcome?.action === "fallback") await openEditor();
  });

  return {
    element: root,
    setState(next) {
      state = { ...state, ...(next || {}) };
      // A reload (files/items present) replaces entries, so unsaved
      // edits are gone with them; a notice-only update keeps dirty.
      if (next && ("files" in next || "items" in next)) { dirty = false; dirtyFiles.clear(); }
      rebuildEntries();
      if (next && ("files" in next || "promptFile" in next) && state.promptFile) {
        const idx = entries.findIndex((entry) => entry.file === state.promptFile);
        // A just-created blank file has no entry to select yet: clear
        // the old selection instead of leaving the previous file's
        // entry in the name/prompt fields. Add then creates its first
        // entry in the new file (state.promptFile is its owner).
        if ("promptFile" in next) selected = idx;
        else if (idx >= 0 && selected < 0) selected = idx;
      }
      // A named current file with no entries yet (just created/picked
      // blank JSON) stays blank; auto-selecting entry 0 would put the
      // previous/template file's entry back in the fields.
      if (selected < 0 && entries.length && !state.promptFile) selected = 0;
      renderList();
    },
    // Mirror the Queuer's current frame in both editors. Paused while
    // the user has unsaved edits or focus in a name/edit field, so it
    // never overwrites typing; a manual click overrides until the next
    // dispatched frame. Pure view move: no save, no snapshot write, no
    // parameter change.
    followPrompt(frameIndex) {
      const index = promptIndexForFrame(frameIndex, entries.length);
      if (index < 0 || dirty || modalDirty) return false;
      const active = document.activeElement;
      if (active === nameInput || active === promptInput || modalApi?.isFocused()) {
        return false;
      }
      selected = index;
      renderList();
      listTable.scrollTo(selected);
      modalApi?.applyFollow(index);
      return true;
    },
    dispose: closeModal,
  };
}
