// Status bar pickers for the active file: indentation, line endings and language mode (like VS Code).
import * as monaco from "monaco-editor";
import { activeFile, editor, languageName, runEditorAction } from "./editor";
import { pick } from "./palette";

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
