// AI features inside the editor: ghost-text autocomplete and inline edit (Ctrl+K).
import { monaco, editor, openDiff, closeDiff, openFile, languageName } from "./editor";
import { state, bus } from "./state";
import { relative } from "./api";
import { h, icon, toast } from "./ui";
import { complete } from "./ai";
import { backend } from "./providers";

let completionBusy = false;
let lastStatus: "idle" | "loading" | "error" = "idle";

function setStatus(s: typeof lastStatus) {
  lastStatus = s;
  bus.emit("autocomplete-status", s);
}

export function autocompleteStatus() {
  return lastStatus;
}

function stripFences(s: string) {
  return s.replace(/^\s*```[\w-]*\n?/, "").replace(/\n?```\s*$/, "");
}

export function initAutocomplete() {
  monaco.languages.registerInlineCompletionsProvider("*", {
    async provideInlineCompletions(model, position, _context, token) {
      if (!state.settings["ai.autocomplete"] || model.uri.scheme !== "file" || completionBusy) return { items: [] };
      // Debounce: wait for a typing pause; Monaco cancels the token if the user keeps typing.
      const model_ = state.settings["ai.autocompleteModel"];
      const p = backend(model_);
      if (p === "gateway" && !state.settings["ai.gatewayEnabled"]) return { items: [] };
      await new Promise((r) => setTimeout(r, p === "gateway" || p === "ollama" ? 350 : 1200));
      if (token.isCancellationRequested || completionBusy || !state.settings["ai.autocomplete"] ||
          state.settings["ai.autocompleteModel"] !== model_) return { items: [] };

      const offset = model.getOffsetAt(position);
      const prefix = model.getValueInRange(monaco.Range.fromPositions(model.getPositionAt(Math.max(0, offset - 6000)), position));
      const suffix = model.getValueInRange(monaco.Range.fromPositions(position, model.getPositionAt(offset + 2000)));
      const linePrefix = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const lineSuffix = model.getLineContent(position.lineNumber).slice(position.column - 1);
      // Don't complete in the middle of a word or when there's code right after the cursor (other than closers).
      if (/\w$/.test(linePrefix) && /^\w/.test(lineSuffix)) return { items: [] };
      if (lineSuffix.trim() && !/^[\s)\]}>;,'"`]*$/.test(lineSuffix)) return { items: [] };

      const path = model.uri.fsPath;
      completionBusy = true;
      setStatus("loading");
      const ac = new AbortController();
      const cancel = token.onCancellationRequested(() => ac.abort());
      try {
        const res = await complete({
            model: model_,
            max_tokens: 160,
            temperature: 0,
            messages: [
              { role: "system", content: "You are a code completion engine. You receive a file with a <CURSOR> marker. Reply with ONLY the exact text to insert at <CURSOR>: no explanations, no markdown fences, and never repeat code that is already before or after the cursor. Complete the current statement or the next few logical lines (at most ~8 lines). If nothing sensible should be inserted, reply with an empty message." },
              { role: "user", content: `File: ${state.root ? relative(state.root, path) : path} (${languageName(path)})\n\n${prefix}<CURSOR>${suffix}` },
            ],
        }, ac.signal);
        setStatus("idle");
        if (token.isCancellationRequested) return { items: [] };
        let text = stripFences(res);
        if (!text.trim()) return { items: [] };
        // Models sometimes echo the current line; drop the duplicated part.
        const trimmedPrefix = linePrefix.trimStart();
        if (trimmedPrefix && text.trimStart().startsWith(trimmedPrefix)) text = text.trimStart().slice(trimmedPrefix.length);
        // Don't duplicate closing characters that already follow the cursor.
        const closers = lineSuffix.trim();
        if (closers && text.trimEnd().endsWith(closers)) text = text.trimEnd().slice(0, -closers.length);
        if (!text.trim()) return { items: [] };
        return { items: [{ insertText: text, range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column) }] };
      } catch (err) {
        if (token.isCancellationRequested) { setStatus("idle"); return { items: [] }; }
        setStatus("error");
        console.warn("autocomplete failed", err);
        return { items: [] };
      } finally {
        cancel.dispose();
        completionBusy = false;
      }
    },
    disposeInlineCompletions() {},
  });
}

// ---------------- Inline edit (Ctrl+K) ----------------

let widget: HTMLElement | null = null;

export function inlineEdit() {
  const model = editor.getModel();
  const sel = editor.getSelection();
  if (!model || !sel || model.uri.scheme !== "file") return toast("Open a file to use inline edit.");
  widget?.remove();

  // With no selection, generate code at the cursor; otherwise rewrite the selected lines.
  const range = sel.isEmpty() ? new monaco.Range(sel.startLineNumber, sel.startColumn, sel.startLineNumber, sel.startColumn)
    : new monaco.Range(sel.startLineNumber, 1, sel.endLineNumber, sel.endColumn === 1 && sel.endLineNumber > sel.startLineNumber ? 1 : model.getLineMaxColumn(sel.endLineNumber));
  const host = editor.getDomNode()!;
  const pos = editor.getScrolledVisiblePosition({ lineNumber: range.startLineNumber, column: 1 });
  const input = h("input", { class: "inline-edit-input", placeholder: sel.isEmpty() ? "Generate code… (Enter to submit, Esc to cancel)" : "Edit selection… (Enter to submit, Esc to cancel)", spellcheck: false });
  const status = h("span", { class: "inline-edit-status muted small" }, state.settings["ai.editModel"].split("/").pop()!);
  widget = h("div", { class: "inline-edit" }, icon("sparkle"), input, status);
  widget.style.top = `${Math.max(4, (pos?.top ?? 0) - 40)}px`;
  host.parentElement!.append(widget);
  const deco = editor.createDecorationsCollection(sel.isEmpty() ? [] : [{ range, options: { isWholeLine: true, className: "inline-edit-range" } }]);
  input.focus();

  const close = () => { widget?.remove(); widget = null; deco.clear(); editor.focus(); };
  input.addEventListener("keydown", async (e) => {
    e.stopPropagation();
    if (e.key === "Escape") return close();
    if (e.key !== "Enter" || !input.value.trim()) return;
    input.disabled = true;
    status.replaceChildren(icon("loading", "codicon-modifier-spin"), " Generating…");
    try {
      const replacement = await generateEdit(model, range, input.value.trim());
      close();
      await showEditDiff(model, range, replacement);
    } catch (err) {
      input.disabled = false;
      status.textContent = "Failed";
      toast(`Inline edit failed: ${err}`, "error");
    }
  });
}

async function generateEdit(model: monaco.editor.ITextModel, range: monaco.Range, instruction: string): Promise<string> {
  const path = model.uri.fsPath;
  const before = model.getValueInRange(new monaco.Range(Math.max(1, range.startLineNumber - 80), 1, range.startLineNumber, range.startColumn));
  const after = model.getValueInRange(new monaco.Range(range.endLineNumber, range.endColumn, Math.min(model.getLineCount(), range.endLineNumber + 40), 1e9));
  const selected = model.getValueInRange(range);
  const text = await complete({
    model: state.settings["ai.editModel"],
    messages: [
      { role: "system", content: "You are an expert programmer making a precise edit inside a file. Reply with ONLY the code that should replace the <SELECTION> block (or be inserted at it if empty): no explanations, no markdown fences, no surrounding code that is outside the selection. Preserve the file's indentation and style." },
      { role: "user", content: `File: ${state.root ? relative(state.root, path) : path} (${languageName(path)})\n\n${before}<SELECTION>${selected}</SELECTION>${after}\n\nInstruction: ${instruction}` },
    ],
  });
  let out = stripFences(text);
  if (selected.endsWith("\n") && !out.endsWith("\n")) out += "\n";
  return out;
}

async function showEditDiff(model: monaco.editor.ITextModel, range: monaco.Range, replacement: string) {
  const original = model.getValue();
  const versionAtRequest = model.getAlternativeVersionId();
  const startOffset = model.getOffsetAt(range.getStartPosition());
  const endOffset = model.getOffsetAt(range.getEndPosition());
  const modified = original.slice(0, startOffset) + replacement + original.slice(endOffset);
  const path = model.uri.fsPath;
  const id = `inline-edit:${path}`;
  await openDiff({
    id, title: "AI Edit", tooltip: `${state.root ? relative(state.root, path) : path} — proposed AI edit`, original, modifiedText: modified, languagePath: path,
    actions: [
      { label: "Reject", icon: "discard", run: async () => { closeDiff(id); await openFile(path); } },
      { label: "Accept", icon: "check", primary: true, run: async () => {
        if (model.isDisposed() || model.getAlternativeVersionId() !== versionAtRequest) {
          toast("The file changed since the edit was generated; please run inline edit again.", "error");
          return;
        }
        closeDiff(id);
        await openFile(path);
        editor.pushUndoStop();
        editor.executeEdits("kodu-inline-edit", [{ range, text: replacement, forceMoveMarkers: true }]);
        editor.pushUndoStop();
      } },
    ],
  });
}
