// Command palette (Ctrl+Shift+P), quick open (Ctrl+P) and generic pickers.
import { fs, join, relDir } from "./api";
import { state, bus } from "./state";
import { h, icon, clear, fuzzyScore } from "./ui";
import { openFile, focusEditor, activeFile, editor } from "./editor";
import { fileIconEl } from "./icons";

export interface Command {
  id: string;
  label: string;
  keybinding?: string;
  run: () => void | Promise<void>;
}

const commands: Command[] = [];
const recentCommands: string[] = [];
let fileCache: string[] | null = null;

export function registerCommand(c: Command) {
  commands.push(c);
}

export function getCommand(id: string): Command | undefined {
  return commands.find((c) => c.id === id);
}

export function runCommand(id: string) {
  void commands.find((c) => c.id === id)?.run();
}

export function invalidateFileCache() {
  fileCache = null;
}

interface PickItem {
  label: string;
  description?: string;
  detail?: string;
  icon?: string;
  iconEl?: () => HTMLElement;
  keybinding?: string;
}

/** Generic filterable picker. Resolves with the chosen item, or null. */
export function pick<T extends PickItem>(items: T[] | ((q: string) => T[]), opts: { placeholder: string; value?: string; onQuery?: (q: string) => T | null }): Promise<T | null> {
  return new Promise((resolve) => {
    const input = h("input", { class: "quick-input-field", placeholder: opts.placeholder, value: opts.value ?? "", spellcheck: false });
    const list = h("div", { class: "quick-list" });
    const box = h("div", { class: "quick-input" }, input, list);
    const overlay = h("div", { class: "overlay" }, box);
    let shown: T[] = [];
    let sel = 0;
    const done = (v: T | null) => { overlay.remove(); resolve(v); if (!v) focusEditor(); };

    const update = () => {
      const q = input.value;
      if (typeof items === "function") shown = items(q);
      else shown = q ? items.map((it) => ({ it, s: fuzzyScore(q, it.label + " " + (it.description ?? "")) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.it) : items;
      shown = shown.slice(0, 200);
      sel = 0;
      draw();
    };
    const draw = () => {
      clear(list);
      shown.forEach((it, i) => {
        list.append(h("div", { class: `quick-item ${i === sel ? "selected" : ""}`, onmousedown: (e: MouseEvent) => { e.preventDefault(); done(it); } },
          it.iconEl ? it.iconEl() : it.icon ? icon(it.icon) : null,
          h("span", { class: "quick-label" }, it.label),
          it.description ? h("span", { class: "quick-desc" }, it.description) : null,
          it.keybinding ? h("kbd", null, it.keybinding) : null));
      });
      if (!shown.length) list.append(h("div", { class: "quick-empty" }, "No matching results"));
      list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
    };
    input.addEventListener("input", update);
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(shown.length - 1, sel + 1); draw(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
      else if (e.key === "Enter") {
        e.preventDefault();
        const custom = opts.onQuery?.(input.value);
        done(custom ?? shown[sel] ?? null);
      } else if (e.key === "Escape") done(null);
    });
    overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) done(null); });
    document.body.append(overlay);
    input.focus();
    input.select();
    update();
  });
}

/** Monaco's built-in editor actions (Sort Lines, Transform to Uppercase, Fold All, …) as palette commands. */
function editorActions(): Command[] {
  if (!activeFile()) return [];
  const own = new Set(commands.map((c) => c.label.toLowerCase()));
  return editor.getSupportedActions()
    .filter((a) => a.label && !own.has(a.label.toLowerCase()))
    .map((a) => ({ id: "monaco:" + a.id, label: `Editor: ${a.label}`, run: () => { focusEditor(); void a.run(); } }));
}

export async function showCommandPalette() {
  const extra = editorActions();
  const all = [...commands, ...extra];
  const isEditor = (c: Command) => c.id.startsWith("monaco:");
  const items = all
    .sort((a, b) => {
      const ra = recentCommands.indexOf(a.id), rb = recentCommands.indexOf(b.id);
      if (ra !== rb) return (ra < 0 ? 999 : ra) - (rb < 0 ? 999 : rb);
      if (isEditor(a) !== isEditor(b)) return isEditor(a) ? 1 : -1; // Kodu's own commands first
      return a.label.localeCompare(b.label);
    })
    .map((c) => ({ label: c.label, keybinding: c.keybinding, id: c.id }));
  const chosen = await pick(items, { placeholder: "Type a command" });
  if (!chosen) return;
  const prev = recentCommands.indexOf(chosen.id);
  if (prev >= 0) recentCommands.splice(prev, 1);
  recentCommands.unshift(chosen.id);
  void all.find((c) => c.id === chosen.id)?.run();
}

export async function pickFile(placeholder = "Search files by name (append :line to go to a line)"): Promise<{ path: string; line?: number } | null> {
  if (!state.root) { bus.emit("open-folder"); return null; }
  if (!fileCache) fileCache = await fs.listFiles(state.root, 200_000);
  const files = fileCache;
  const toItems = (q: string) => {
    const [query] = q.split(":");
    const scored = query
      ? files.map((f) => ({ f, s: fuzzyScore(query.replace(/\\/g, "/"), f) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 100).map((x) => x.f)
      : files.slice(0, 100);
    return scored.map((f) => {
      const name = f.split("/").pop()!;
      return { label: name, description: relDir(f), iconEl: () => fileIconEl(name), rel: f };
    });
  };
  let lineFromQuery: number | undefined;
  const chosen = await pick(toItems, {
    placeholder,
    onQuery: (q) => { const m = q.match(/:(\d+)$/); lineFromQuery = m ? Number(m[1]) : undefined; return null; },
  });
  if (!chosen) return null;
  return { path: join(state.root, ...chosen.rel.split("/")), line: lineFromQuery };
}

export async function quickOpen() {
  const res = await pickFile();
  if (res) await openFile(res.path, { line: res.line });
}

bus.on("fs-changed", () => invalidateFileCache());
