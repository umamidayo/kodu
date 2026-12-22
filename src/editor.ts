import { installReview } from "./floatingReview";
import "./editorReview.css";
// Monaco setup, tabs, file models, diff views and save/reload logic.
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import { fs, basename, relative, samePath, normalize, isImagePath } from "./api";
import { state, bus, store, loadSettings } from "./state";
import { h, icon, iconButton, clear, contextMenu, toast, debounce } from "./ui";
import { fileIconEl, koduMark } from "./icons";

self.MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    if (label === "json") return new JsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new CssWorker();
    if (label === "html" || label === "handlebars" || label === "razor") return new HtmlWorker();
    if (label === "typescript" || label === "javascript") return new TsWorker();
    return new EditorWorker();
  },
};

export { monaco };
// Dev builds only: lets automated UI tests drive the editor.
if (import.meta.env.DEV) (window as unknown as { __koduMonaco: typeof monaco }).__koduMonaco = monaco;

interface FileEntry {
  model: monaco.editor.ITextModel;
  savedVersion: number;
  deleted?: boolean;
}

export interface DiffAction {
  label: string;
  icon: string;
  primary?: boolean;
  run: () => void | Promise<void>;
}

interface Tab {
  id: string;
  kind: "file" | "diff" | "custom";
  title: string;
  tooltip: string;
  path?: string;
  preview?: boolean;
  viewState?: monaco.editor.ICodeEditorViewState | monaco.editor.IDiffEditorViewState | null;
  diff?: {
    original: monaco.editor.ITextModel;
    modified: monaco.editor.ITextModel;
    ownsModified: boolean;
    actions: DiffAction[];
  };
  /** Non-file tabs (e.g. the plan view): an element shown in the editor area. */
  custom?: { el: HTMLElement; icon: string; onClose?: () => void };
}

const files = new Map<string, FileEntry>();
let tabs: Tab[] = [];
let active: Tab | null = null;

export let editor: monaco.editor.IStandaloneCodeEditor;
let diffEditor: monaco.editor.IStandaloneDiffEditor;
let tabsEl: HTMLElement, crumbsEl: HTMLElement, editorEl: HTMLElement, diffEl: HTMLElement, diffBarEl: HTMLElement, welcomeEl: HTMLElement, customEl: HTMLElement;
let sideBySide = false;

const key = (p: string) => normalize(p).toLowerCase();

const EXTRA_LANGS: Record<string, string> = {
  luau: "lua", vue: "html", svelte: "html", astro: "html", mdx: "markdown", jsonc: "json", toml: "ini",
  cjs: "javascript", mjs: "javascript", cts: "typescript", mts: "typescript", gd: "python", gitignore: "shell", env: "shell",
};

function languageFor(path: string): string | undefined {
  const name = basename(path).toLowerCase();
  const ext = name.includes(".") ? name.split(".").pop()! : name;
  if (EXTRA_LANGS[ext]) return EXTRA_LANGS[ext];
  if (name === "dockerfile") return "dockerfile";
  const lang = monaco.languages.getLanguages().find((l) => l.extensions?.some((e) => e.toLowerCase() === "." + ext) || l.filenames?.some((f) => f.toLowerCase() === name));
  return lang?.id;
}

export function languageName(path: string): string {
  const id = languageFor(path) ?? "plaintext";
  return monaco.languages.getLanguages().find((l) => l.id === id)?.aliases?.[0] ?? id;
}

function editorOptions(): monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions {
  const s = state.settings;
  return {
    fontSize: s.fontSize,
    fontFamily: s.fontFamily,
    fontLigatures: true,
    wordWrap: s.wordWrap,
    minimap: { enabled: s.minimap },
    smoothScrolling: true,
    cursorSmoothCaretAnimation: "on",
    cursorBlinking: "smooth",
    bracketPairColorization: { enabled: true },
    guides: { bracketPairs: "active", indentation: true },
    renderWhitespace: "selection",
    stickyScroll: { enabled: true },
    inlineSuggest: { enabled: true, showToolbar: "onHover" },
    linkedEditing: true,
    // Drops are handled by Kodu (dnd.ts): dropping files opens them instead of inserting text.
    dragAndDrop: false,
    dropIntoEditor: { enabled: false },
    padding: { top: 6 },
    scrollBeyondLastLine: true,
    automaticLayout: true,
    "semanticHighlighting.enabled": true,
  };
}

export function initEditor(host: HTMLElement) {
  tabsEl = h("div", { class: "tabs" });
  crumbsEl = h("div", { class: "crumbs" });
  editorEl = h("div", { class: "editor-surface" });
  diffBarEl = h("div", { class: "diff-bar" });
  diffEl = h("div", { class: "editor-surface" });
  const diffWrap = h("div", { class: "diff-wrap hidden" }, diffBarEl, diffEl);
  welcomeEl = h("div", { class: "welcome" });
  customEl = h("div", { class: "custom-host hidden" });
  const tabBar = h("div", { class: "editor-tab-bar" }, tabsEl);
  host.append(tabBar, crumbsEl, h("div", { class: "editor-stack" }, editorEl, diffWrap, customEl, welcomeEl));

  editor = monaco.editor.create(editorEl, { model: null, ...editorOptions() });
  installReview(editor, editorEl.parentElement!, tabBar, activeFile);
  diffEditor = monaco.editor.createDiffEditor(diffEl, { ...editorOptions(), originalEditable: false, renderSideBySide: sideBySide, ignoreTrimWhitespace: false, renderOverviewRuler: true });

  // JS/TS: be permissive so projects without a tsconfig still get useful IntelliSense.
  const tsDefaults = (monaco as any).typescript ?? (monaco.languages as any).typescript;
  if (tsDefaults) {
    const opts = { target: 99, module: 99, moduleResolution: 2, allowJs: true, checkJs: false, jsx: 4, allowNonTsExtensions: true, esModuleInterop: true, strict: false };
    tsDefaults.typescriptDefaults?.setCompilerOptions(opts);
    tsDefaults.javascriptDefaults?.setCompilerOptions(opts);
    tsDefaults.typescriptDefaults?.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false, diagnosticCodesToIgnore: [2307, 2792, 7016] });
  }

  editor.onDidChangeCursorPosition((e) => bus.emit("cursor", e.position));
  editor.onDidChangeCursorSelection(() => bus.emit("selection"));
  bus.on("settings", () => {
    editor.updateOptions(editorOptions());
    diffEditor.updateOptions(editorOptions());
  });
  render();
}

// ---------------- Models ----------------

export function getEntry(path: string) {
  return files.get(key(path));
}

export function isDirty(path: string) {
  const e = files.get(key(path));
  return !!e && e.model.getAlternativeVersionId() !== e.savedVersion;
}

async function ensureModel(path: string): Promise<FileEntry> {
  const existing = files.get(key(path));
  if (existing) return existing;
  const text = await fs.readFile(path);
  const uri = monaco.Uri.file(path);
  const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(text, languageFor(path), uri);
  const entry: FileEntry = { model, savedVersion: model.getAlternativeVersionId() };
  model.onDidChangeContent(() => {
    scheduleTabsRender();
    if (state.settings.autoSave) scheduleAutoSave(path);
  });
  files.set(key(path), entry);
  return entry;
}

const scheduleTabsRender = debounce(() => renderTabs(), 50);
const autoSaveTimers = new Map<string, number>();
function scheduleAutoSave(path: string) {
  clearTimeout(autoSaveTimers.get(key(path)));
  autoSaveTimers.set(key(path), window.setTimeout(() => saveFile(path, true), 1000));
}

/** Current contents (unsaved edits included) — used by the AI agent. */
export async function getFileContent(path: string): Promise<string> {
  const e = files.get(key(path));
  return e ? e.model.getValue() : fs.readFile(path);
}

/** Writes new contents to disk and to the open model (undoable), keeping them in sync. */
export async function setFileContent(path: string, content: string, restoring = false) {
  const e = files.get(key(path));
  // A failed restore must leave an open, clean editor clean so the user can retry.
  if (restoring) {
    const version = e?.model.getVersionId();
    await fs.writeFile(path, content);
    if (!e || files.get(key(path)) !== e) return;
    if (e.model.getVersionId() !== version) throw new Error("The editor changed while restoring " + path);
  }
  if (e) {
    if (e.model.getValue() !== content) {
      e.model.pushEditOperations([], [{ range: e.model.getFullModelRange(), text: content }], () => null);
    }
    if (!restoring) await fs.writeFile(path, e.model.getValue());
    e.savedVersion = e.model.getAlternativeVersionId();
    e.deleted = false;
    renderTabs();
  } else {
    await fs.writeFile(path, content);
  }
}

/** Called by the file watcher. Reloads open, unmodified files whose contents changed on disk. */
export async function reloadFromDisk(paths: string[]) {
  for (const p of paths) {
    const e = files.get(key(p));
    if (!e) continue;
    try {
      const deleted = !(await fs.exists(p));
      if (files.get(key(p)) !== e) continue;
      if (!!e.deleted !== deleted) {
        e.deleted = deleted;
        scheduleTabsRender();
      }
      if (deleted || isDirty(p)) continue;
      const version = e.model.getVersionId();
      const text = await fs.readFile(p);
      if (files.get(key(p)) !== e || e.model.getVersionId() !== version || isDirty(p)) continue;
      if (text !== e.model.getValue()) {
        e.model.pushEditOperations([], [{ range: e.model.getFullModelRange(), text }], () => null);
        e.savedVersion = e.model.getAlternativeVersionId();
      }
    } catch {
      /* unreadable now; ignore */
    }
  }
}

/**
 * Save hygiene, applied as one undoable edit: trim trailing whitespace (never in Markdown, where two
 * trailing spaces are a line break) and end the file with a newline. On auto-save, lines with a cursor
 * are left alone so it can't eat the space you just typed or move the cursor.
 */
function tidyBeforeSave(model: monaco.editor.ITextModel, auto: boolean) {
  const s = state.settings;
  const markdown = model.getLanguageId() === "markdown" || /\.(md|mdx|markdown)$/i.test(model.uri.path);
  const trim = s["files.trimTrailingWhitespace"] && !markdown;
  if (!trim && !s["files.insertFinalNewline"]) return;
  const cursorLines = new Set(auto && editor.getModel() === model ? (editor.getSelections() ?? []).map((sel) => sel.positionLineNumber) : []);
  const edits: monaco.editor.IIdentifiedSingleEditOperation[] = [];
  const lines = model.getLineCount();
  if (trim) {
    for (let n = 1; n <= lines; n++) {
      if (cursorLines.has(n)) continue;
      const text = model.getLineContent(n);
      const end = text.search(/[ \t]+$/);
      if (end >= 0) edits.push({ range: new monaco.Range(n, end + 1, n, text.length + 1), text: "" });
    }
  }
  if (s["files.insertFinalNewline"] && !cursorLines.has(lines) && model.getValueLength() > 0 && model.getLineContent(lines) !== "") {
    const col = model.getLineMaxColumn(lines);
    edits.push({ range: new monaco.Range(lines, col, lines, col), text: model.getEOL() });
  }
  if (!edits.length) return;
  model.pushStackElement();
  model.pushEditOperations(editor.getModel() === model ? editor.getSelections() : null, edits, () => null);
  model.pushStackElement();
}

/** `auto` = triggered by auto-save while you may still be typing. */
export async function saveFile(path: string, auto = false) {
  const e = files.get(key(path));
  if (!e) return;
  try {
    if (state.settings.formatOnSave && active?.path && samePath(active.path, path)) {
      await editor.getAction("editor.action.formatDocument")?.run();
    }
    tidyBeforeSave(e.model, auto);
    await fs.writeFile(path, e.model.getValue());
    e.savedVersion = e.model.getAlternativeVersionId();
    e.deleted = false;
    renderTabs();
    bus.emit("saved", path);
    if (samePath(path, state.settingsPath)) await loadSettings();
  } catch (err) {
    toast(`Could not save ${basename(path)}: ${err}`, "error");
  }
}

export async function saveActive() {
  if (active?.kind === "file" && active.path) await saveFile(active.path);
  else if (active?.kind === "diff" && active.diff && !active.diff.ownsModified) {
    const entry = [...files.entries()].find(([, f]) => f.model === active!.diff!.modified);
    if (entry) await saveFile(entry[1].model.uri.fsPath);
  }
}

/** True when any open file has unsaved edits. */
export function hasUnsaved() {
  for (const [, e] of files) if (e.model.getAlternativeVersionId() !== e.savedVersion) return true;
  return false;
}

export async function saveAll() {
  for (const [, e] of files) if (e.model.getAlternativeVersionId() !== e.savedVersion) await saveFile(e.model.uri.fsPath);
}

/** Updates open tabs/models after a file or folder was renamed or deleted from the explorer. */
export function handlePathMoved(from: string, to: string | null) {
  const fromKey = key(from);
  for (const tab of [...tabs]) {
    if (tab.kind !== "file" || !tab.path) continue;
    const k = key(tab.path);
    if (k === fromKey || k.startsWith(fromKey + "\\")) {
      if (!to) {
        const e = files.get(k);
        if (e && !isDirty(tab.path)) closeTab(tab, true);
        else if (e) e.deleted = true;
      } else {
        const newPath = to + tab.path.slice(from.length);
        const old = files.get(k);
        if (old && !isDirty(tab.path)) {
          const vs = tab === active ? editor.saveViewState() : tab.viewState;
          old.model.dispose();
          files.delete(k);
          tab.path = newPath;
          tab.title = basename(newPath);
          tab.id = "file:" + key(newPath);
          tab.viewState = vs;
          if (tab === active) { active = null; void activate(tab); }
        }
      }
    }
  }
  renderTabs();
}

// ---------------- Tabs ----------------

export interface OpenOptions {
  line?: number;
  col?: number;
  endCol?: number;
  preview?: boolean;
  focus?: boolean;
}

export async function openFile(path: string, opts: OpenOptions = {}) {
  path = normalize(path);
  if (isImagePath(path)) {
    const { openImage } = await import("./imageView"); // images open in a viewer tab, not the text editor
    return openImage(path);
  }
  let tab = tabs.find((t) => t.kind === "file" && t.path && samePath(t.path, path));
  if (!tab) {
    try {
      await ensureModel(path);
    } catch (err) {
      toast(`${basename(path)}: ${err}`, "error");
      return;
    }
    tab = { id: "file:" + key(path), kind: "file", title: basename(path), tooltip: path, path, preview: opts.preview };
    const previewIdx = opts.preview ? tabs.findIndex((t) => t.preview && !(t.path && isDirty(t.path))) : -1;
    if (previewIdx >= 0) {
      const old = tabs[previewIdx];
      tabs[previewIdx] = tab;
      disposeTab(old);
    } else {
      const idx = active ? tabs.indexOf(active) + 1 : tabs.length;
      tabs.splice(idx, 0, tab);
    }
  } else if (!opts.preview) tab.preview = false;
  await activate(tab);
  if (opts.line) {
    const pos = { lineNumber: opts.line, column: opts.col ?? 1 };
    editor.setPosition(pos);
    if (opts.endCol) editor.setSelection(new monaco.Selection(opts.line, opts.col ?? 1, opts.line, opts.endCol));
    editor.revealPositionInCenterIfOutsideViewport(pos);
  }
  if (opts.focus !== false) editor.focus();
  persistSession();
}

export interface DiffOptions {
  id: string;
  title: string;
  tooltip?: string;
  original: string;
  /** Either a file path (opens the live, editable file model) or literal text (read-only). */
  modifiedPath?: string;
  modifiedText?: string;
  languagePath: string;
  actions?: DiffAction[];
}

export async function openDiff(o: DiffOptions) {
  const lang = languageFor(o.languagePath);
  let modified: monaco.editor.ITextModel;
  let ownsModified = true;
  if (o.modifiedPath) {
    const e = await ensureModel(o.modifiedPath);
    modified = e.model;
    ownsModified = false;
  } else modified = monaco.editor.createModel(o.modifiedText ?? "", lang);
  const original = monaco.editor.createModel(o.original, lang);

  let tab = tabs.find((t) => t.id === o.id);
  if (tab?.diff) {
    tab.diff.original.dispose();
    if (tab.diff.ownsModified) tab.diff.modified.dispose();
    tab.diff = { original, modified, ownsModified, actions: o.actions ?? [] };
    tab.viewState = null;
    if (active === tab) active = null;
  } else {
    tab = { id: o.id, kind: "diff", title: o.title, tooltip: o.tooltip ?? o.title, diff: { original, modified, ownsModified, actions: o.actions ?? [] } };
    const idx = active ? tabs.indexOf(active) + 1 : tabs.length;
    tabs.splice(idx, 0, tab);
  }
  await activate(tab);
}

/** Opens (or focuses) a tab that shows an arbitrary element in the editor area. */
export async function openCustomTab(o: { id: string; title: string; tooltip?: string; icon: string; el: HTMLElement; onClose?: () => void }) {
  let tab = tabs.find((t) => t.id === o.id);
  if (!tab) {
    tab = { id: o.id, kind: "custom", title: o.title, tooltip: o.tooltip ?? o.title, custom: { el: o.el, icon: o.icon, onClose: o.onClose } };
    const idx = active ? tabs.indexOf(active) + 1 : tabs.length;
    tabs.splice(idx, 0, tab);
  }
  await activate(tab);
}

export function closeCustomTab(id: string) {
  const tab = tabs.find((t) => t.id === id);
  if (tab) void closeTab(tab, true);
}

export function setCustomTabTooltip(id: string, tooltip: string) {
  const tab = tabs.find((t) => t.id === id);
  if (!tab || tab.tooltip === tooltip) return;
  tab.tooltip = tooltip;
  renderTabs();
}

export function setCustomTabTitle(id: string, title: string, tooltip?: string) {
  const tab = tabs.find((t) => t.id === id);
  if (!tab || tab.title === title) return;
  tab.title = title;
  tab.tooltip = tooltip ?? title;
  if (tab === active) render(); // also refreshes the window title
  else renderTabs();
}

export function isTabOpen(id: string) {
  return tabs.some((t) => t.id === id);
}

export function closeDiff(id: string) {
  const tab = tabs.find((t) => t.id === id);
  if (tab) closeTab(tab, true);
}

async function activate(tab: Tab) {
  if (active === tab) { render(); return; }
  if (active?.kind === "file") active.viewState = editor.saveViewState();
  else if (active?.kind === "diff") active.viewState = diffEditor.saveViewState();
  active = tab;
  if (tab.kind === "file" && tab.path) {
    const e = await ensureModel(tab.path);
    editor.setModel(e.model);
    if (tab.viewState) editor.restoreViewState(tab.viewState as monaco.editor.ICodeEditorViewState);
  } else if (tab.custom) {
    // Custom tabs stay attached and are only hidden, so a preview page keeps its state between tab switches.
    if (tab.custom.el.parentElement !== customEl) customEl.append(tab.custom.el);
    for (const child of customEl.children) child.classList.toggle("hidden", child !== tab.custom.el);
  } else if (tab.diff) {
    diffEditor.setModel({ original: tab.diff.original, modified: tab.diff.modified });
    diffEditor.getModifiedEditor().updateOptions({ readOnly: tab.diff.ownsModified });
    if (tab.viewState) diffEditor.restoreViewState(tab.viewState as monaco.editor.IDiffEditorViewState);
  }
  render();
  bus.emit("active-editor");
}

function disposeTab(tab: Tab) {
  if (tab.custom) {
    tab.custom.onClose?.();
    tab.custom.el.remove();
    return;
  }
  if (tab.kind === "file" && tab.path) {
    const stillOpen = tabs.some((t) => t !== tab && t.path && samePath(t.path, tab.path!));
    const usedByDiff = tabs.some((t) => t.diff && !t.diff.ownsModified && t.diff.modified === files.get(key(tab.path!))?.model);
    if (!stillOpen && !usedByDiff) {
      files.get(key(tab.path))?.model.dispose();
      files.delete(key(tab.path));
    }
  } else if (tab.diff) {
    tab.diff.original.dispose();
    if (tab.diff.ownsModified) tab.diff.modified.dispose();
    else {
      // Release the file model if no file tab is showing it.
      const entry = [...files.entries()].find(([, f]) => f.model === tab.diff!.modified);
      if (entry && !tabs.some((t) => t !== tab && t.kind === "file" && t.path && key(t.path) === entry[0]) && entry[1].model.getAlternativeVersionId() === entry[1].savedVersion) {
        entry[1].model.dispose();
        files.delete(entry[0]);
      }
    }
  }
}

export async function closeTab(tab: Tab, force = false) {
  if (!force && tab.kind === "file" && tab.path && isDirty(tab.path)) {
    const choice = await saveChoice(tab.title);
    if (choice === "cancel") return;
    if (choice === "save") await saveFile(tab.path);
  }
  const idx = tabs.indexOf(tab);
  if (idx < 0) return;
  if (tab.kind === "file" && tab.path) rememberClosed(tab, idx);
  tabs.splice(idx, 1);
  if (active === tab) {
    if (tab.kind === "diff") diffEditor.setModel(null);
    active = null;
    const next = tabs[Math.min(idx, tabs.length - 1)];
    if (next) await activate(next);
    else { editor.setModel(null); render(); bus.emit("active-editor"); }
  }
  disposeTab(tab);
  renderTabs();
  persistSession();
}

export function closeActive() {
  if (active) void closeTab(active);
}

// ---- Reopen closed editors (Ctrl+Shift+T) ----
const closedTabs: { path: string; index: number; viewState: Tab["viewState"] }[] = [];

function rememberClosed(tab: Tab, index: number) {
  const viewState = tab === active ? editor.saveViewState() : tab.viewState;
  const i = closedTabs.findIndex((c) => samePath(c.path, tab.path!));
  if (i >= 0) closedTabs.splice(i, 1);
  closedTabs.push({ path: tab.path!, index, viewState });
  if (closedTabs.length > 20) closedTabs.shift();
}

/** Reopens the most recently closed file tab where it was, with its cursor and scroll position. */
export async function reopenClosed() {
  while (closedTabs.length) {
    const c = closedTabs.pop()!;
    if (tabs.some((t) => t.path && samePath(t.path, c.path))) continue;
    if (!(await fs.exists(c.path))) continue;
    await ensureModel(c.path).catch(() => null);
    if (!getEntry(c.path)) continue;
    const tab: Tab = { id: "file:" + key(c.path), kind: "file", title: basename(c.path), tooltip: c.path, path: c.path, viewState: c.viewState };
    tabs.splice(Math.min(c.index, tabs.length), 0, tab);
    await activate(tab);
    editor.focus();
    persistSession();
    return;
  }
  toast("No recently closed editors.", "info", 1500);
}

/** Alt+1…9: switches to tab N (9 = the last tab). */
export function activateTabAt(n: number) {
  const tab = n >= 9 ? tabs.at(-1) : tabs[n - 1];
  if (tab) void activate(tab);
}

async function closeTabs(list: Tab[]) {
  for (const t of list) await closeTab(t);
}

export async function closeAll() {
  for (const t of [...tabs]) await closeTab(t);
}

export function cycleTab(dir: 1 | -1) {
  if (!tabs.length) return;
  const idx = active ? tabs.indexOf(active) : 0;
  void activate(tabs[(idx + dir + tabs.length) % tabs.length]);
}

function saveChoice(name: string): Promise<"save" | "discard" | "cancel"> {
  return new Promise((resolve) => {
    const done = (v: "save" | "discard" | "cancel") => { overlay.remove(); resolve(v); };
    const save = h("button", { class: "btn primary", onclick: () => done("save") }, "Save");
    const overlay = h("div", { class: "overlay center" },
      h("div", { class: "dialog" },
        h("div", { class: "dialog-msg" }, `Do you want to save the changes you made to ${name}?`),
        h("div", { class: "dialog-actions" },
          h("button", { class: "btn", onclick: () => done("cancel") }, "Cancel"),
          h("button", { class: "btn", onclick: () => done("discard") }, "Don't Save"),
          save)));
    overlay.addEventListener("keydown", (e) => { if (e.key === "Escape") done("cancel"); e.stopPropagation(); });
    document.body.append(overlay);
    save.focus();
  });
}

export function hasDirtyFiles() {
  return [...files.values()].some((e) => e.model.getAlternativeVersionId() !== e.savedVersion);
}

export function activeFile(): { path: string; model: monaco.editor.ITextModel; selection: monaco.Selection | null } | null {
  if (active?.kind !== "file" || !active.path) return null;
  const model = editor.getModel();
  if (!model) return null;
  return { path: active.path, model, selection: editor.getSelection() };
}

export function openFilePaths(): string[] {
  return tabs.filter((t) => t.kind === "file" && t.path).map((t) => t.path!);
}

export function focusEditor() {
  if (active?.kind === "diff") diffEditor.getModifiedEditor().focus();
  else editor.focus();
}

/** Triggers a Monaco handler (undo, redo, clipboard and other actions) on the visible editor. */
export function triggerEditor(handlerId: string) {
  const ed = active?.kind === "diff" ? diffEditor.getModifiedEditor() : editor;
  if (!ed.getModel()) return;
  ed.focus();
  ed.trigger("menu", handlerId, null);
}

/** Re-runs format, find, etc. on the visible editor. */
export function runEditorAction(id: string) {
  const ed = active?.kind === "diff" ? diffEditor.getModifiedEditor() : editor;
  ed.focus();
  void ed.getAction(id)?.run();
}

export function persistSession() {
  if (!state.root) return;
  store.set(`session:${key(state.root)}`, {
    open: tabs.filter((t) => t.kind === "file").map((t) => t.path),
    active: active?.kind === "file" ? active.path : null,
  });
}

export async function restoreSession() {
  if (!state.root) return;
  const s = store.get<{ open: string[]; active: string | null }>(`session:${key(state.root)}`, { open: [], active: null });
  for (const p of s.open) {
    if (await fs.exists(p)) {
      await ensureModel(p).catch(() => null);
      if (getEntry(p)) tabs.push({ id: "file:" + key(p), kind: "file", title: basename(p), tooltip: p, path: p });
    }
  }
  const target = tabs.find((t) => s.active && t.path && samePath(t.path, s.active)) ?? tabs[0];
  if (target) await activate(target);
  else render();
}

export async function resetForNewRoot() {
  for (const t of [...tabs]) disposeTab(t);
  tabs = [];
  active = null;
  editor.setModel(null);
  diffEditor.setModel(null);
  render();
}

// ---------------- Rendering ----------------

function render() {
  const showDiff = active?.kind === "diff";
  editorEl.classList.toggle("hidden", active?.kind !== "file");
  customEl.classList.toggle("hidden", active?.kind !== "custom");
  (diffEl.parentElement as HTMLElement).classList.toggle("hidden", !showDiff);
  welcomeEl.classList.toggle("hidden", !!active);
  if (!active) renderWelcome();
  if (showDiff) renderDiffBar();
  // Ensure the active file tab is present in the tabs array. In some edge cases the editor
  // shows a file model while its corresponding tab was removed, which leaves the editor
  // visible without any tab in the tabs bar. Re-add the active file tab if missing so the
  // tabs UI stays in sync with the visible editor.
  if (active?.kind === "file" && active.path) {
    const activePath = active.path;
    if (!tabs.some((t) => t.kind === "file" && t.path && samePath(t.path, activePath))) tabs.push(active);
  }
  renderTabs();
  renderCrumbs();
  const title = active ? `${active.title} — ` : "";
  document.title = `${title}${state.root ? basename(state.root) + " — " : ""}Kodu`;
  bus.emit("title", document.title);
}

let lastActiveTab: string | undefined;
function renderTabs() {
  const changed = lastActiveTab !== active?.id;
  lastActiveTab = active?.id;
  clear(tabsEl);
  for (const tab of tabs) {
    const dirty = tab.kind === "file" && tab.path && isDirty(tab.path);
    const deleted = tab.kind === "file" && tab.path && files.get(key(tab.path))?.deleted;
    const el = h("div", {
      class: `tab ${tab === active ? "active" : ""} ${tab.preview ? "preview-tab" : ""} ${dirty ? "dirty" : ""} ${deleted ? "deleted" : ""}`,
      title: tab.tooltip,
      onmousedown: (e: MouseEvent) => {
        if (e.button === 1) { e.preventDefault(); void closeTab(tab); }
        // Activating re-renders the strip, which would swallow the click on the X: leave the X to its own handler.
        else if (e.button === 0 && !(e.target as HTMLElement).closest(".tab-close")) void activate(tab);
      },
      ondblclick: () => { tab.preview = false; renderTabs(); },
      oncontextmenu: (e: MouseEvent) => {
        e.preventDefault();
        contextMenu(e.clientX, e.clientY, [
          { label: "Close", keybinding: "Ctrl+W", action: () => closeTab(tab) },
          { label: "Close Others", action: () => closeTabs(tabs.filter((t) => t !== tab)) },
          { label: "Close to the Right", action: () => closeTabs(tabs.slice(tabs.indexOf(tab) + 1)) },
          { label: "Close Saved", action: () => closeTabs(tabs.filter((t) => !(t.kind === "file" && t.path && isDirty(t.path)))) },
          { label: "Close All", action: () => closeAll() },
          ...(tab.preview ? [{ label: "Keep Open", action: () => { tab.preview = false; renderTabs(); } }] : []),
          { label: "Reopen Closed Editor", keybinding: "Ctrl+Shift+T", action: () => void reopenClosed() },
          ...(tab.path ? ["-" as const,
            { label: "Copy Path", action: () => navigator.clipboard.writeText(tab.path!) },
            { label: "Copy Relative Path", action: () => navigator.clipboard.writeText(state.root ? relative(state.root, tab.path!) : tab.path!) },
            { label: "Reveal in Explorer", action: () => bus.emit("reveal", tab.path) }] : []),
        ]);
      },
    },
      tab.custom ? icon(tab.custom.icon, "tab-icon") : tab.kind === "diff" ? icon("diff", "tab-icon") : fileIconEl(tab.title),
      h("span", { class: "tab-title" }, tab.title),
      h("span", { class: "tab-close" }, dirty ? h("span", { class: "dirty-dot" }) : null, iconButton("close", "Close (Ctrl+W)", () => closeTab(tab))),
    );
    if (changed && tab === active) el.classList.add("tab-enter");
    tabsEl.append(el);
    if (tab === active) requestAnimationFrame(() => el.scrollIntoView({ block: "nearest", inline: "nearest" }));
  }
}

function renderCrumbs() {
  clear(crumbsEl);
  if (active?.kind !== "file" || !active.path) { crumbsEl.classList.add("hidden"); return; }
  crumbsEl.classList.remove("hidden");
  const rel = state.root ? relative(state.root, active.path) : active.path;
  const parts = rel.split(/[\\/]/);
  parts.forEach((p, i) => {
    if (i) crumbsEl.append(icon("chevron-right", "crumb-sep"));
    crumbsEl.append(h("span", { class: "crumb" }, p));
  });
  if (/\.(md|markdown|html?)$/i.test(active.path)) {
    const path = active.path;
    crumbsEl.append(h("span", { class: "spacer" }),
      h("button", { class: "crumb-action", title: "Open Preview (Ctrl+Shift+V)", onclick: () => bus.emit("preview-open", path) }, icon("open-preview"), " Preview"));
  }
}

function renderDiffBar() {
  clear(diffBarEl);
  const d = active!.diff!;
  diffBarEl.append(
    h("span", { class: "diff-title" }, icon("diff"), " ", active!.tooltip),
    h("span", { class: "spacer" }),
    ...d.actions.map((a) => h("button", { class: `btn small ${a.primary ? "primary" : ""}`, onclick: () => a.run() }, icon(a.icon), " ", a.label)),
    iconButton("arrow-up", "Previous change", () => diffEditor.goToDiff("previous")),
    iconButton("arrow-down", "Next change", () => diffEditor.goToDiff("next")),
    iconButton(sideBySide ? "book" : "split-horizontal", sideBySide ? "Switch to inline view" : "Switch to side-by-side view", () => {
      sideBySide = !sideBySide;
      diffEditor.updateOptions({ renderSideBySide: sideBySide });
      renderDiffBar();
    }),
  );
}

function renderWelcome() {
  clear(welcomeEl);
  const keys: [string, string][] = [
    ["Quick open file", "Ctrl+P"], ["Command palette", "Ctrl+Shift+P"], ["Toggle AI chat", "Ctrl+L"], ["Inline AI edit", "Ctrl+K"],
    ["Search in files", "Ctrl+Shift+F"], ["Source control", "Ctrl+Shift+G"], ["Toggle terminal", "Ctrl+`"], ["Toggle sidebar", "Ctrl+B"],
  ];
  welcomeEl.append(
    h("div", { class: "welcome-inner" },
      h("div", { class: "welcome-logo" }, koduMark("logo-mark"), h("span", null, "Kodu")),
      state.root ? null : h("div", { class: "welcome-actions" },
        h("div", { class: "welcome-buttons" },
          h("button", { class: "btn primary", onclick: () => bus.emit("open-folder") }, icon("folder-opened"), " Open Folder"),
          h("button", { class: "btn", onclick: () => bus.emit("get-started") }, icon("rocket"), " Get Started")),
        ...store.get<string[]>("recent", []).slice(0, 8).map((r) =>
          h("a", { class: "recent", onclick: () => bus.emit("open-root", r), title: r }, icon("folder"), h("span", null, basename(r)), h("span", { class: "muted" }, r)))),
      h("div", { class: "welcome-keys" }, ...keys.map(([label, k]) => h("div", { class: "key-row" }, h("span", null, label), h("kbd", null, k)))),
    ),
  );
}
