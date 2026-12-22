// Status bar pickers for the active file: indentation, line endings and language mode (like VS Code).
import * as monaco from "monaco-editor";
import { activeFile, editor, languageName, runEditorAction } from "./editor";
import { pick } from "./palette";
import { bus, state } from "./state";
import { indexProgress, indexStatus } from "./indexer";
import { icon } from "./ui";

/** Refresh each status item on its own events, independently of the full toolbar. */
export function initEditorStatus(sbPos: HTMLElement, sbProblems: HTMLElement, sbIndex: HTMLElement) {
  function renderDiagnostics() {
    const markers = monaco.editor.getModelMarkers({});
    let errors = 0, warnings = 0;
    for (const marker of markers) {
      if (marker.severity === monaco.MarkerSeverity.Error) errors++;
      if (marker.severity === monaco.MarkerSeverity.Warning) warnings++;
    }
    sbProblems.replaceChildren(icon("error"), ` ${errors} `, icon("warning"), ` ${warnings}`);
  }

  // A single movement often emits both cursor and selection events.
  let positionPending = false;
  function schedulePosition() {
    if (positionPending) return;
    positionPending = true;
    requestAnimationFrame(() => {
      positionPending = false;
      const af = activeFile();
      if (!af) return;
      const p = editor.getPosition();
      const sel = af.selection;
      const selLen = sel && !sel.isEmpty() ? af.model.getValueLengthInRange(sel) : 0;
      sbPos.textContent = `Ln ${p?.lineNumber ?? 1}, Col ${p?.column ?? 1}${selLen ? ` (${selLen} selected)` : ""}`;
    });
  }

  let indexView = 0;
  function renderIndexStatus() {
    const view = ++indexView;
    const prog = indexProgress();
    sbIndex.classList.toggle("hidden", !state.root);
    if (!state.root) return;
    if (prog && !prog.finished) {
      sbIndex.replaceChildren(icon("database", "codicon-modifier-spin"), ` Indexing ${prog.total ? `${Math.min(prog.done, prog.total)}/${prog.total}` : "…"}`);
      sbIndex.title = "Building the codebase index (click to cancel)";
      return;
    }
    void indexStatus().then((s) => {
      if (view !== indexView) return;
      if (!s) {
        sbIndex.replaceChildren(icon("database"), " Index off");
        sbIndex.title = "No codebase index — run \"Index: Build\" to embed the workspace for semantic search";
        return;
      }
      const stale = s.model !== state.settings["ai.indexModel"];
      sbIndex.replaceChildren(icon("database"), stale ? " Rebuild index" : ` ${s.chunks}`);
      sbIndex.title = stale ? "Embedding model changed. Rebuild the codebase index." :
        `Codebase index: ${s.chunks} chunks over ${s.files} files (${s.model})`;
    });
  }

  bus.on("cursor", schedulePosition);
  bus.on("selection", schedulePosition);
  bus.on("active-editor", schedulePosition);
  bus.on("index-progress", renderIndexStatus);
  monaco.editor.onDidChangeMarkers(renderDiagnostics);
  renderDiagnostics();
  renderIndexStatus();
  schedulePosition();
}

/** Models whose language was picked by hand (the label then shows Monaco's name for it). */
const overridden = new WeakSet<monaco.editor.ITextModel>();

export function indentLabel(model: monaco.editor.ITextModel) {
  const o = model.getOptions();
  return o.insertSpaces ? `Spaces: ${o.indentSize ?? o.tabSize}` : `Tab Size: ${o.tabSize}`;
}

export const eolLabel = (model: monaco.editor.ITextModel) => (model.getEOL() === "\r\n" ? "CRLF" : "LF");

export function languageLabel(path: string, model: monaco.editor.ITextModel) {
  if (!overridden.has(model)) return languageName(path);
  const id = model.getLanguageId();
  return monaco.languages.getLanguages().find((l) => l.id === id)?.aliases?.[0] ?? id;
}

export async function pickIndentation() {
  const af = activeFile();
  if (!af) return;
  const o = af.model.getOptions();
  type Item = { label: string; description?: string; run: () => void };
  const sizes = (spaces: boolean): Item[] => [2, 4, 8].map((n) => ({
    label: spaces ? `Indent using spaces: ${n}` : `Indent using tabs: tab size ${n}`,
    description: o.insertSpaces === spaces && o.tabSize === n ? "current" : undefined,
    run: () => af.model.updateOptions({ insertSpaces: spaces, tabSize: n, indentSize: n }),
  }));
  const items: Item[] = [
    ...sizes(true), ...sizes(false),
    { label: "Detect indentation from content", run: () => runEditorAction("editor.action.detectIndentation") },
    { label: "Convert indentation to spaces", run: () => runEditorAction("editor.action.indentationToSpaces") },
    { label: "Convert indentation to tabs", run: () => runEditorAction("editor.action.indentationToTabs") },
  ];
  (await pick(items, { placeholder: `Indentation (now: ${indentLabel(af.model)})` }))?.run();
}

export async function pickEol() {
  const af = activeFile();
  if (!af) return;
  const items = [
    { label: "LF", description: "Unix, macOS and most tools", seq: monaco.editor.EndOfLineSequence.LF },
    { label: "CRLF", description: "Windows", seq: monaco.editor.EndOfLineSequence.CRLF },
  ];
  const chosen = await pick(items, { placeholder: `Line endings (now: ${eolLabel(af.model)}). Changing them marks the file as edited` });
  if (chosen && chosen.label !== eolLabel(af.model)) af.model.pushEOL(chosen.seq);
}

export async function pickLanguage() {
  const af = activeFile();
  if (!af) return;
  const current = af.model.getLanguageId();
  const items = monaco.languages.getLanguages()
    .map((l) => ({ label: l.aliases?.[0] ?? l.id, description: l.id === current ? `${l.id} (current)` : l.id, id: l.id }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const chosen = await pick(items, { placeholder: "Select language mode for this file" });
  if (!chosen) return;
  monaco.editor.setModelLanguage(af.model, chosen.id);
  overridden.add(af.model);
  editor.focus();
}
