// Problems: reads Monaco markers for any file (closed files included, via a temporary
// model + language worker), and drives the `get_problems` agent tool plus the
// status-bar problems quick-pick.
import { activeFile, editor, getFileContent, monaco, openFile } from "./editor";
import { state } from "./state";
import { pick } from "./palette";
import { relative, join } from "./api";
import { toast } from "./ui";
import type { Ctx } from "./chatInput";

export interface Problem {
  path: string;
  line: number;
  col: number;
  severity: "error" | "warning" | "info";
  message: string;
  code?: string;
  source?: string;
}

const WORKER_LANGS = new Set(["typescript", "javascript", "json", "css", "scss", "less", "html"]);

function langFor(path: string): string | undefined {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const byExt: Record<string, string> = {
    ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
    js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
    json: "json", jsonc: "json", css: "css", scss: "scss", less: "less", html: "html", htm: "html",
  };
  return byExt[ext];
}

function sevOf(s: monaco.MarkerSeverity): Problem["severity"] {
  return s >= monaco.MarkerSeverity.Error ? "error" : s >= monaco.MarkerSeverity.Warning ? "warning" : "info";
}

function problem(path: string, m: monaco.editor.IMarkerData, owner?: string): Problem {
  return {
    path: state.root ? relative(state.root, path) : path,
    line: m.startLineNumber, col: m.startColumn,
    severity: sevOf(m.severity), message: m.message,
    code: typeof m.code === "object" ? m.code.value : String(m.code ?? ""),
    source: m.source || owner,
  };
}

/** All markers of open models, plus (optionally) a specific closed file's. */
export function openProblems(): Problem[] {
  const out: Problem[] = [];
  for (const m of monaco.editor.getModelMarkers({})) {
    const path = m.resource.fsPath || m.resource.path;
    out.push(problem(path, m, m.owner));
  }
  return out.sort((a, b) => (a.severity === b.severity ? a.path.localeCompare(b.path) : a.severity === "error" ? -1 : b.severity === "error" ? 1 : 0));
}

/** Gets diagnostics for a file that may not be open. Creates a temporary model so the language worker computes them. */
export async function fileProblems(path: string, waitMs = 1600): Promise<Problem[]> {
  const lang = langFor(path);
  if (!lang || !WORKER_LANGS.has(lang)) return [];
  const text = await getFileContent(path);
  const displayPath = state.root ? relative(state.root, path) : path;
  // Reuse the open model when we can; its markers are already up to date.
  const existing = monaco.editor.getModel(monaco.Uri.file(path));
  const temp = existing ? null : monaco.editor.createModel(text, lang, monaco.Uri.file(path));
  try {
    if (existing) return openProblems().filter((p) => samePath(p, displayPath));
    const before = monaco.editor.getModelMarkers({}).filter((m) => sameResource(m, path)).length;
    // The worker computes diagnostics asynchronously; poll until they appear or time out.
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 120));
      const now = monaco.editor.getModelMarkers({}).filter((m) => sameResource(m, path)).length;
      if (now > 0 || (now === 0 && before > 0)) break;
    }
    return openProblems().filter((p) => samePath(p, displayPath));
  } finally {
    temp?.dispose();
  }
}

const samePath = (p: Problem, path: string) => p.path.replace(/\\/g, "/").toLowerCase() === path.replace(/\\/g, "/").toLowerCase();

function sameResource(m: monaco.editor.IMarker, path: string) {
  const p = (m.resource.fsPath || m.resource.path).replace(/\\/g, "/").toLowerCase();
  return p === path.replace(/\\/g, "/").toLowerCase();
}

/** Formats problems as `path:line:col severity message (code)` lines for the agent tool. */
export function formatProblems(list: Problem[], max = 50): string {
  if (!list.length) return "No problems found.";
  return list.slice(0, max).map((p) =>
    `${p.path}:${p.line}:${p.col} ${p.severity}: ${p.message}${p.code ? ` (${p.code})` : ""}${p.source ? ` [${p.source}]` : ""}`
  ).join("\n") + (list.length > max ? `\n… and ${list.length - max} more` : "");
}

/** Tool implementation: one file, or the whole workspace. */
export async function getProblems(a: { path?: string; severity?: string }): Promise<string> {
  if (a.path) {
    if (!langFor(a.path)) return "Diagnostics unavailable for this file type.";
    const list = filterSev(await fileProblems(a.path), a.severity);
    return list.length ? formatProblems(list) : `No problems found in ${a.path}.`;
  }
  const list = filterSev(openProblems(), a.severity);
  if (!list.length) return "No problems found in open files.";
  return formatProblems(list, 30);
}

function filterSev(list: Problem[], severity?: string): Problem[] {
  if (!severity || severity === "all") return list;
  if (severity === "error") return list.filter((p) => p.severity === "error");
  return list.filter((p) => p.severity !== "info");
}

export type FixProblem = (text: string, ctx: Ctx[]) => void;

function requestFix(fix: FixProblem, p: Problem, model?: monaco.editor.ITextModel) {
  const ctx: Ctx[] = [];
  if (model) {
    // Read only a small window of the live buffer, including unsaved changes.
    const offset = model.getOffsetAt({ lineNumber: p.line, column: p.col });
    const start = model.getPositionAt(Math.max(offset - 1600, model.getOffsetAt({ lineNumber: Math.max(1, p.line - 3), column: 1 })));
    const last = Math.min(model.getLineCount(), p.line + 3);
    const end = model.getPositionAt(Math.min(offset + 1600, model.getOffsetAt({ lineNumber: last, column: model.getLineMaxColumn(last) })));
    ctx.push({ kind: "selection", path: model.uri.fsPath, startLine: start.lineNumber, endLine: end.lineNumber,
      text: model.getValueInRange(monaco.Range.fromPositions(start, end)) });
  }
  const code = [p.source, p.code].filter(Boolean).join(" ");
  fix(`Fix this ${p.severity} in ${p.path}:${p.line}:${p.col}${code ? " (" + code + ")" : ""}\n${p.message}\n\nCheck the current code first and verify the fix.`, ctx);
}

/** Monaco renders isAI actions directly in the diagnostic hover and in Quick Fix. */
export function initProblemFixes(fix: FixProblem) {
  const id = "kodu.fixProblem";
  const title = "Fix with AI";
  monaco.editor.registerCommand(id, (_, modelId: string, version: number, marker: monaco.editor.IMarkerData) => {
    editor.trigger(id, "editor.action.hideHover", null);
    const file = activeFile();
    if (!file || file.model.id !== modelId || file.model.getVersionId() !== version ||
        !monaco.editor.getModelMarkers({ resource: file.model.uri }).some(m =>
          monaco.Range.equalsRange(m, marker) && m.message === marker.message && m.severity === marker.severity)) {
      return toast("The diagnostic changed. Open it again to request a fix.");
    }
    requestFix(fix, problem(file.path, marker), file.model);
  });
  monaco.languages.registerCodeActionProvider("*", {
    provideCodeActions(model, range, context) {
      if (!context.markers.length || model.uri.scheme !== "file" || activeFile()?.model !== model) return;
      // Adjacent markers can touch the requested range. Prefer the exact hovered one.
      const exact = context.markers.filter(m => monaco.Range.equalsRange(m, range));
      const [marker] = (exact.length ? exact : context.markers)
        .filter(m => m.severity >= monaco.MarkerSeverity.Warning)
        .sort((a, b) => b.severity - a.severity);
      if (!marker) return;
      return {
        actions: [{ title, kind: "quickfix", isAI: true, diagnostics: [marker],
          command: { id, title, arguments: [model.id, model.getVersionId(), marker] } }],
        dispose() {},
      };
    },
  }, { providedCodeActionKinds: ["quickfix"] });
}

// ---------------- Status-bar quick-pick ----------------

/** The problems picker behind the status-bar item; "Fix with AI" sends the selection to the agent. */
export async function showProblems(sendFix: FixProblem) {
  const list = openProblems();
  if (!list.length) return;
  const items = list.slice(0, 100).map((p, i) => ({
    label: `${p.severity === "error" ? "✖" : "⚠"} ${p.message}`,
    description: `${p.path}:${p.line}:${p.col}`,
    detail: p.code,
    id: i,
  }));
  const chosen = await pick([
    ...items,
    { label: "Fix all problems with AI", description: "", icon: "sparkle", id: -1 },
  ], { placeholder: `${list.length} problem${list.length > 1 ? "s" : ""} in open files` });
  if (!chosen) return;
  if (chosen.id === -1) {
    sendFix(`Fix these problems in open files:\n${formatProblems(list, 20)}`, []);
    return;
  }
  const p = list[chosen.id];
  const fix = await pick([
    { label: "Go to problem", description: `${p.path}:${p.line}`, icon: "go-to-file", id: 0 },
    { label: "Fix with AI", description: "", icon: "sparkle", id: 1 },
  ], { placeholder: p.message });
  if (!fix) return;
  if (fix.id === 0) {
    const abs = state.root ? join(state.root!, ...p.path.split("/")) : p.path;
    void openFile(abs, { line: p.line, col: p.col });
  } else {
    requestFix(sendFix, p);
  }
}

/** Adds the "Fix with AI" lightbulb-style entry after an edit; called from agent.ts. */
export function problemSummary(list: Problem[]): string {
  const errors = list.filter((p) => p.severity === "error").length;
  const warnings = list.filter((p) => p.severity === "warning").length;
  return `${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}`;
}
