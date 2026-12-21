// Merge conflict resolver: parses conflict markers in open files, adds CodeLens
// actions (Accept Current/Incoming/Both, Compare, Resolve with AI), decorations
// and a top banner with a "Mark as resolved" action.
import { monaco, editor, activeFile, openDiff } from "./editor";
import { state, bus } from "./state";
import { complete } from "./ai";
import { modelFor } from "./modelPicker";
import { git as runGit, relative } from "./api";
import { h, icon, toast, debounce } from "./ui";

export interface Conflict {
  /** 1-based lines. */
  startLine: number; // <<<<<<<
  baseLine?: number; // ||||||| (diff3)
  sepLine: number; // =======
  endLine: number; // >>>>>>>
  ours: string;
  theirs: string;
  base?: string;
}

const RE_START = /^<{7}.*$/;
const RE_BASE = /^\|{7}.*$/;
const RE_SEP = /^={7}$/;
const RE_END = /^>{7}.*$/;

export function parseConflicts(text: string): Conflict[] {
  const lines = text.split("\n");
  const out: Conflict[] = [];
  let start = 0, base: string[] | null = null, ours: string[] = [], theirs: string[] = [], sep = 0, stage: 0 | 1 | 2 | 3 = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (stage === 0 && RE_START.test(line)) {
      stage = 1; start = i + 1; base = null; ours = []; theirs = [];
    } else if (stage === 1 && RE_BASE.test(line)) {
      stage = 2; base = [];
    } else if ((stage === 1 || stage === 2) && RE_SEP.test(line)) {
      stage = 3; sep = i + 1;
    } else if (stage === 3 && RE_END.test(line)) {
      out.push({ startLine: start, sepLine: sep, endLine: i + 1, ours: ours.join("\n"), theirs: theirs.join("\n"), base: base?.join("\n") });
      stage = 0;
    } else if (stage === 1) ours.push(line);
    else if (stage === 2) base!.push(line);
    else if (stage === 3) theirs.push(line);
  }
  return out;
}

// ---------------- Decorations + CodeLens ----------------

const oursDeco: monaco.editor.IModelDecorationOptions = { isWholeLine: true, className: "merge-ours", linesDecorationsClassName: "merge-ours-mark" };
const theirsDeco: monaco.editor.IModelDecorationOptions = { isWholeLine: true, className: "merge-theirs", linesDecorationsClassName: "merge-theirs-mark" };

let decorations: monaco.editor.IEditorDecorationsCollection | null = null;
let registered = false;

export function initMergeConflicts() {
  if (registered) return;
  registered = true;
  monaco.languages.registerCodeLensProvider("*", {
    provideCodeLenses(model) {
      const conflicts = parseConflicts(model.getValue());
      return { lenses: conflicts.flatMap((c) => lensesFor(model, c)), dispose() {} };
    },
  });
  const rescan = debounce(() => { scan(); }, 300);
  editor.onDidChangeModelContent(() => rescan());
  bus.on("active-editor", () => scan());
}

function scan() {
  const m = editor.getModel();
  if (!m) return;
  const conflicts = parseConflicts(m.getValue());
  updateDecorations(conflicts);
  updateBanner(conflicts);
}

function updateDecorations(conflicts: Conflict[]) {
  decorations ??= editor.createDecorationsCollection([]);
  const ids: monaco.editor.IModelDeltaDecoration[] = [];
  for (const c of conflicts) {
    ids.push({ range: new monaco.Range(c.startLine + 1, 1, c.sepLine - 1, 1), options: oursDeco });
    ids.push({ range: new monaco.Range(c.sepLine + 1, 1, c.endLine - 1, 1), options: theirsDeco });
  }
  decorations.set(ids);
}

function lensesFor(model: monaco.editor.ITextModel, c: Conflict): monaco.languages.CodeLens[] {
  const cmds: [string, () => void][] = [
    ["Accept Current", () => resolve(model, c, "ours")],
    ["Accept Incoming", () => resolve(model, c, "theirs")],
    ["Accept Both", () => resolve(model, c, "both")],
    ["Compare", () => compare(model, c)],
    ["Resolve with AI", () => void resolveAI(model, [c])],
  ];
  return cmds.map(([label, run], i) => ({
    range: new monaco.Range(c.startLine, 1, c.startLine, 1),
    command: { id: "kodu.merge", title: (i ? " · " : "") + label, run },
  }));
}

type Pick = "ours" | "theirs" | "both";

/** Applies a resolution as a single undoable edit. */
function resolve(model: monaco.editor.ITextModel, c: Conflict, pick: Pick) {
  const body = pick === "ours" ? c.ours : pick === "theirs" ? c.theirs : `${c.ours}\n${c.theirs}`;
  const text = (body ? body + "\n" : "");
  const start = model.getPositionAt(offsetAt(model, c.startLine));
  const end = model.getPositionAt(offsetAt(model, c.endLine + 1));
  model.pushEditOperations([], [{ range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column), text }], () => null);
}

function offsetAt(model: monaco.editor.ITextModel, line: number): number {
  if (line > model.getLineCount()) return model.getValueLength();
  return model.getOffsetAt({ lineNumber: line, column: 1 });
}

/** Compare the two sides of one conflict in the shared diff editor. */
async function compare(_model: monaco.editor.ITextModel, c: Conflict) {
  const af = activeFile();
  const path = af?.path ?? "";
  await openDiff({
    id: `merge:${path}:${c.startLine}`,
    title: `Conflict (ours ↔ theirs)`,
    tooltip: path,
    original: c.ours + "\n",
    modifiedText: c.theirs + "\n",
    languagePath: path,
  });
}

// ---------------- AI resolution ----------------

/** Context lines shown to the model around each conflict. */
function contextBlock(model: monaco.editor.ITextModel, c: Conflict, ctx = 30): string {
  const lines = model.getValue().split("\n");
  const from = Math.max(0, c.startLine - 1 - ctx);
  const to = Math.min(lines.length, c.endLine + ctx);
  return lines.slice(from, to).map((l, i) => `${from + i + 1}\t${l}`).join("\n");
}

async function resolveAI(model: monaco.editor.ITextModel, conflicts: Conflict[]) {
  const af = activeFile();
  if (!af) return;
  const lang = model.getLanguageId();
  const multi = conflicts.length > 1;
  const blocks = conflicts.map((c) => `<conflict lines="${c.startLine}-${c.endLine}">\n<<<<<<< ours\n${c.ours}\n${c.base !== undefined ? `||||||| base\n${c.base}\n` : ""}=======\n${c.theirs}\n>>>>>>> theirs\n</conflict>`).join("\n\n");
  const prompt = `Merge the conflict${multi ? "s" : ""} in this ${lang} file. Produce the correctly merged code.
${multi ? "Return ALL merged conflicts, each as:\n<<<<<<< line-number-of-conflict\n<merged code>\n>>>>>>>" : "Return ONLY the merged code for this conflict, no markers, no explanation."}

Context (line numbers included):

${contextBlock(model, conflicts[0])}

${blocks}`;
  toast("Asking the model to resolve…");
  try {
    const out = await complete({ model: modelFor("edit"), messages: [{ role: "user", content: prompt }], max_tokens: 2000 });
    const text = out.trim();
    if (!text) return toast("The model returned nothing.", "error");
    if (multi) {
      // Parse "<<<<<<< N ... >>>>>>>" blocks keyed by conflict start line.
      const parts = [...text.matchAll(/^<{5,} ?(\d+)?\n([\s\S]*?)\n>{5,}.*$/gm)];
      const byStart = new Map<number, string>();
      for (const p of parts) if (p[1]) byStart.set(Number(p[1]), p[2]);
      for (const c of conflicts) {
        const merged = byStart.get(c.startLine);
        if (merged !== undefined) resolve(model, { ...c, ours: merged, theirs: "" }, "ours");
      }
      toast(`Merged ${byStart.size} of ${conflicts.length} conflicts. Review before committing.`, "success", 6000);
    } else {
      const cleaned = text.replace(/^```[\w-]*\n?/, "").replace(/```\n?$/, "").replace(/\n$/, "");
      resolve(model, { ...conflicts[0], ours: cleaned, theirs: "" }, "ours");
    }
  } catch (err) {
    toast(`AI resolve failed: ${err}`, "error");
  }
}

// ---------------- Banner ----------------

/** Floating banner with the remaining count and AI-resolve action. */
let bannerEl: HTMLElement | null = null;

function ensureBanner() {
  if (bannerEl) return bannerEl;
  bannerEl = h("div", { class: "merge-banner hidden" });
  document.querySelector(".editor-surface")?.prepend(bannerEl);
  return bannerEl;
}

function updateBanner(conflicts: Conflict[]) {
  const el = ensureBanner();
  const path = activeFile()?.path;
  if (!path || !conflicts.length) {
    el.classList.add("hidden");
    return;
  }
  el.classList.remove("hidden");
  el.replaceChildren(
    icon("git-merge"),
    h("span", null, `${conflicts.length} conflict${conflicts.length > 1 ? "s" : ""} in this file`),
    h("span", { class: "spacer" }),
    h("button", { class: "btn small", onclick: () => void resolveAI(editor.getModel()!, conflicts) }, icon("sparkle"), " Resolve all with AI"));
}

async function markResolved(path: string) {
  if (!state.root) return;
  try {
    await runGit(state.root, ["add", relative(state.root, path)]);
    toast("Marked as resolved.", "success");
    bus.emit("fs-changed");
  } catch (err) {
    toast(`git add failed: ${err}`, "error");
  }
}

/** Marks one or all conflicted files as resolved (git add). Called from git.ts. */
export async function markConflictsResolved(paths: string[]) {
  for (const p of paths) await markResolved(p);
}

export { updateBanner, scan as rescanConflicts };
