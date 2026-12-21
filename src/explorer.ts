// File explorer tree with lazy-loaded folders, git decorations and a context menu.
import { fs, DirEntry, basename, dirname, join, relative, samePath, normalize } from "./api";
import { state, bus } from "./state";
import { h, icon, iconButton, clear, contextMenu, inputBox, confirmBox, toast, debounce } from "./ui";
import { openFile, handlePathMoved, activeFile } from "./editor";
import { fileIconEl, folderIconEl } from "./icons";
import { startExplorerDrag, consumeDragClick } from "./dnd";

const children = new Map<string, DirEntry[]>();
const expanded = new Set<string>();
let selected: string | null = null;
let gitStatus = new Map<string, string>(); // relative path -> status letter
let treeEl: HTMLElement;
let titleEl: HTMLElement;
// Click-vs-rebuild guard: set from pointerdown through click on the tree.
let pointerDown = false;
let renderPending = false;
/** Files cut or copied in the explorer, waiting for Ctrl+V. */
let clip: { path: string; cut: boolean } | null = null;
/** Type-to-jump buffer: letters typed in quick succession. */
let typed = "";
let typedAt = 0;

const k = (p: string) => normalize(p).toLowerCase();

export function initExplorer(host: HTMLElement) {
  titleEl = h("span", { class: "view-title-text" }, "No folder");
  const header = h("div", { class: "view-header" },
    titleEl,
    h("span", { class: "spacer" }),
    iconButton("new-file", "New File", () => state.root && newEntry(selectedDir(), false)),
    iconButton("new-folder", "New Folder", () => state.root && newEntry(selectedDir(), true)),
    iconButton("refresh", "Refresh", () => refreshAll()),
    iconButton("collapse-all", "Collapse All (Ctrl+Shift+Left)", () => collapseAll()),
  );
  treeEl = h("div", { class: "tree", tabIndex: 0 });
  treeEl.addEventListener("keydown", onKey);
  // Keep the original row mounted through click, which fires AFTER pointerup.
  // A release outside the tree or a drag may produce no click at all.
  let releaseTimer: number | undefined;
  const finishPointer = () => {
    window.clearTimeout(releaseTimer);
    pointerDown = false;
    if (renderPending) render();
  };
  treeEl.addEventListener("pointerdown", () => {
    window.clearTimeout(releaseTimer);
    pointerDown = true;
  });
  window.addEventListener("pointerup", () => {
    if (pointerDown) releaseTimer = window.setTimeout(finishPointer, 0);
  }, true);
  window.addEventListener("click", finishPointer);
  window.addEventListener("pointercancel", finishPointer, true);
  window.addEventListener("blur", finishPointer);
  treeEl.addEventListener("contextmenu", (e) => {
    if (e.target === treeEl && state.root) { e.preventDefault(); showMenu(e, { name: basename(state.root), path: state.root, is_dir: true }); }
  });
  host.append(header, treeEl);

  const refreshFiles = debounce(() => refreshAll(), 150);
  bus.on("fs-changed", (payload) => {
    const change = payload as { git?: boolean; paths?: string[] } | undefined;
    // Git-only updates are handled by the in-place decorations below.
    if (change?.git && change.paths?.length === 0) return;
    refreshFiles();
  });
  bus.on("git-status", (s) => {
    gitStatus = s as Map<string, string>;
    // Update the existing rows in place; a full render() rebuilds row elements and
    // can swallow the click that's in progress (explorer rows were unresponsive
    // right after visiting the Source Control panel).
    if (treeEl && treeEl.querySelectorAll(".row[data-path]").length) refreshGitDecorations();
    else render();
  });
  // Follow the active file: select it and expand its folders, without switching sidebar panels.
  bus.on("active-editor", () => {
    const af = activeFile();
    if (!af || !state.settings["explorer.autoReveal"] || (selected && samePath(selected, af.path))) return;
    void reveal(af.path, false);
  });
  bus.on("reveal", (p) => reveal(p as string));
  bus.on("explorer-move", (m) => { const { from, to } = m as { from: string; to: string }; void move(from, to); });
}

export async function setRoot(root: string | null) {
  generation++; counts.clear();
  children.clear();
  expanded.clear();
  selected = null;
  if (!root) { titleEl.textContent = "No folder"; render(); return; }
  titleEl.textContent = basename(root).toUpperCase();
  expanded.add(k(root));
  await load(root);
  render();
}

// Count direct files only. Limit background reads to folders near the viewport.
const counts = new Map<string, number>();
let generation = 0;
let running = 0;
const waiting = new Set<HTMLElement>();
function pumpCounts() {
  while (running < 3 && waiting.size) {
    const el = waiting.values().next().value!;
    waiting.delete(el);
    if (!el.isConnected) continue;
    const dir = el.dataset.folder!;
    const epoch = generation;
    running++;
    fs.readDir(dir).then(entries => {
      if (epoch !== generation) return;
      const count = entries.filter(item => !item.is_dir).length;
      counts.set(k(dir), count);
      el.textContent = String(count);
    }).catch(() => {}).finally(() => { running--; pumpCounts(); });
  }
}
const visibleFolders = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const el = entry.target as HTMLElement;
    if (entry.isIntersecting) {
      waiting.add(el);
      visibleFolders.unobserve(el);
    }
  }
  pumpCounts();
}, { rootMargin: "80px" });

function folderCount(path: string) {
  const count = counts.get(k(path));
  const el = h("span", { class: "folder-count", "data-folder": path, title: "Files directly in this folder" }, count?.toString() ?? "");
  if (count === undefined) visibleFolders.observe(el);
  return el;
}

async function load(dir: string) {
  try {
    const entries = await fs.readDir(dir);
    children.set(k(dir), entries);
    counts.set(k(dir), entries.filter(item => !item.is_dir).length);
  } catch {
    children.delete(k(dir));
  }
}

async function refreshAll() {
  generation++; counts.clear();
  if (!state.root) return;
  await Promise.all([...expanded].map((d) => children.has(d) || d === k(state.root!) ? load(findPath(d) ?? d) : null));
  render();
}

function findPath(lowerKey: string): string | null {
  if (state.root && k(state.root) === lowerKey) return state.root;
  for (const list of children.values()) for (const e of list) if (k(e.path) === lowerKey) return e.path;
  return null;
}

async function toggle(dir: string) {
  if (expanded.has(k(dir))) expanded.delete(k(dir));
  else {
    expanded.add(k(dir));
    if (!children.has(k(dir))) await load(dir);
  }
  render();
}

/** Selects a path in the tree, expanding its parent folders. `showView` also switches the sidebar to the explorer. */
export async function reveal(path: string, showView = true) {
  if (!state.root || !samePath(path.slice(0, state.root.length), state.root)) return;
  let dir = dirname(path);
  const chain: string[] = [];
  while (dir.length >= state.root.length && !samePath(dir, state.root)) {
    chain.unshift(dir);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  for (const d of chain) {
    expanded.add(k(d));
    if (!children.has(k(d))) await load(d);
  }
  selected = path;
  render();
  treeEl.querySelector(".row.selected")?.scrollIntoView({ block: "nearest" });
  if (showView) bus.emit("show-view", "explorer");
}

function selectedDir(): string {
  if (!selected) return state.root!;
  const entry = findEntry(selected);
  return entry?.is_dir ? selected : dirname(selected);
}

function findEntry(path: string): DirEntry | undefined {
  for (const list of children.values()) {
    const e = list.find((x) => samePath(x.path, path));
    if (e) return e;
  }
}

function statusFor(path: string, isDir: boolean): string | null {
  if (!state.root || !gitStatus.size) return null;
  const rel = relative(state.root, path);
  if (!isDir) return gitStatus.get(rel) ?? null;
  const prefix = rel + "/";
  for (const [p, s] of gitStatus) if (p.startsWith(prefix)) return s === "D" ? "M" : s;
  return null;
}

/**
 * Re-applies git status classes to the rows already in the DOM instead of
 * rebuilding the tree. Rebuilding on every `git-status` (e.g. when the Source
 * Control panel opens) replaces row elements between pointerdown and click and
 * swallows the first click on a file.
 */
function refreshGitDecorations() {
  if (!treeEl || !state.root) return;
  for (const row of treeEl.querySelectorAll<HTMLElement>(".row[data-path]")) {
    const path = row.dataset.path!;
    const isDir = row.dataset.dir === "1";
    const st = statusFor(path, isDir);
    const cls = row.classList;
    // Remove previous git-* classes, add the current one.
    for (const c of [...cls]) if (c.startsWith("git-")) cls.remove(c);
    if (st) cls.add("git-" + st);
    cls.toggle("dim", basename(path).startsWith("."));
  }
}

function render() {
  // Never rebuild the tree while a mouse button is down: replacing row elements
  // between pointerdown and click swallows the click (files wouldn't open on
  // the first click after visiting another sidebar panel). Defer instead.
  if (pointerDown) { renderPending = true; return; }
  renderPending = false;
  visibleFolders.disconnect(); waiting.clear();
  clear(treeEl);
  if (!state.root) {
    treeEl.append(h("div", { class: "empty-view" }, h("p", null, "You have not yet opened a folder."), h("button", { class: "btn primary", onclick: () => bus.emit("open-folder") }, "Open Folder")));
    return;
  }
  const frag = document.createDocumentFragment();
  const walk = (dir: string, depth: number) => {
    for (const e of children.get(k(dir)) ?? []) {
      const isOpen = expanded.has(k(e.path));
      const st = statusFor(e.path, e.is_dir);
      const row = h("div", {
        class: `row ${selected && samePath(selected, e.path) ? "selected" : ""} ${st ? "git-" + st : ""} ${e.name.startsWith(".") ? "dim" : ""}`,
        style: `padding-left:${8 + depth * 12}px`,
        title: e.path,
        "data-path": e.path,
        "data-dir": e.is_dir ? "1" : "0",
        // Drag rows onto a folder (move), the chat (attach), the editor (open) or the terminal (insert path).
        onpointerdown: (ev: PointerEvent) => startExplorerDrag(ev, e.path),
        onclick: () => {
          if (consumeDragClick()) return;
          selected = e.path;
          if (e.is_dir) void toggle(e.path);
          else { render(); void openFile(e.path, { preview: true, focus: false }); }
        },
        ondblclick: () => { if (!e.is_dir) void openFile(e.path); },
        oncontextmenu: (ev: MouseEvent) => { ev.preventDefault(); selected = e.path; render(); showMenu(ev, e); },
      },
        e.is_dir ? icon(isOpen ? "chevron-down" : "chevron-right", "twisty") : h("span", { class: "twisty" }),
        e.is_dir ? folderIconEl(e.name, isOpen) : fileIconEl(e.name),
        h("span", { class: "row-label" }, e.name),
        st ? h("span", { class: "git-badge" }, e.is_dir ? "•" : st) : null,
        e.is_dir ? folderCount(e.path) : null,
      );
      frag.append(row);
      if (e.is_dir && isOpen) walk(e.path, depth + 1);
    }
  };
  walk(state.root, 0);
  treeEl.append(frag);
}

function showMenu(e: MouseEvent, entry: DirEntry) {
  const dir = entry.is_dir ? entry.path : dirname(entry.path);
  const isRoot = state.root && samePath(entry.path, state.root);
  contextMenu(e.clientX, e.clientY, [
    { label: "New File…", icon: "new-file", action: () => newEntry(dir, false) },
    { label: "New Folder…", icon: "new-folder", action: () => newEntry(dir, true) },
    "-",
    ...(entry.is_dir || /\.(html?|md|markdown)$/i.test(entry.name) ? [{ label: "Open Preview", icon: /\.(md|markdown)$/i.test(entry.name) ? "open-preview" : "globe", action: () => bus.emit("preview-open", entry.path) }] : []),
    { label: "Add to AI Chat", icon: "sparkle", action: () => bus.emit("chat-add-file", entry.path) },
    { label: "Open in Terminal", icon: "terminal", action: () => bus.emit("terminal-new", dir) },
    { label: "Open in File Explorer", icon: "folder-opened", action: () => fs.showInExplorer(entry.path).catch((err) => toast(String(err), "error")) },
    { label: "Find in Folder…", icon: "search", action: () => bus.emit("search-in", state.root ? relative(state.root, dir) : "") },
    "-",
    ...(isRoot ? [] : [{ label: "Cut", keybinding: "Ctrl+X", icon: "files", action: () => cutEntry(entry.path) }]),
    { label: "Copy", keybinding: "Ctrl+C", icon: "copy", action: () => copyEntry(entry.path) },
    ...(clip ? [{ label: `Paste ${basename(clip.path)}`, keybinding: "Ctrl+V", icon: "clippy", action: () => void paste(dir) }] : []),
    ...(isRoot ? [] : [{ label: "Duplicate", icon: "copy", action: () => void duplicate(entry.path) }]),
    "-",
    { label: "Copy Path", action: () => navigator.clipboard.writeText(entry.path) },
    { label: "Copy Relative Path", action: () => navigator.clipboard.writeText(state.root ? relative(state.root, entry.path) : entry.path) },
    ...(isRoot ? [] : ["-" as const,
      { label: "Rename…", icon: "edit", keybinding: "F2", action: () => rename(entry.path) },
      { label: "Delete", icon: "trash", keybinding: "Del", danger: true, action: () => remove(entry.path) }]),
  ]);
}

async function newEntry(dir: string, folder: boolean) {
  const name = await inputBox({ title: folder ? "New folder name" : "New file name", placeholder: folder ? "folder or nested/path" : "file.ts or nested/path/file.ts" });
  if (!name) return;
  const path = join(dir, ...name.split(/[\\/]/));
  try {
    if (await fs.exists(path)) return toast(`${name} already exists`, "error");
    if (folder) await fs.createDir(path);
    else await fs.writeFile(path, "");
    expanded.add(k(dir));
    await load(dir);
    if (!folder) await openFile(path);
    await reveal(path);
  } catch (err) {
    toast(String(err), "error");
  }
}

async function rename(path: string) {
  const name = await inputBox({ title: "Rename", value: basename(path), selectBaseName: true });
  if (!name || name === basename(path)) return;
  await move(path, join(dirname(path), name));
}

async function move(from: string, to: string) {
  try {
    await fs.rename(from, to);
    handlePathMoved(from, to);
    selected = to;
    await refreshAll();
  } catch (err) {
    toast(String(err), "error");
  }
}

async function remove(path: string) {
  if (!(await confirmBox(`Delete "${basename(path)}" permanently?`, "Delete", true))) return;
  try {
    await fs.remove(path);
    handlePathMoved(path, null);
    selected = null;
    await refreshAll();
  } catch (err) {
    toast(String(err), "error");
  }
}

/** Copies a file/folder: Ctrl+V in the explorer pastes a copy, pasting into the AI chat attaches it (other apps get its path as text). */
function copyEntry(path: string) {
  state.copiedPath = path;
  clip = { path, cut: false };
  void navigator.clipboard.writeText(path);
  toast(`Copied ${basename(path)}. Paste it into a folder (Ctrl+V) or into the AI chat to attach it.`, "info", 2500);
}

function cutEntry(path: string) {
  clip = { path, cut: true };
  toast(`Cut ${basename(path)}. Select a folder and press Ctrl+V to move it there.`, "info", 2500);
}

async function copyTo(from: string, dir: string) {
  try {
    // copy_path picks a free name ("name copy.ext", "name copy 2.ext", …) and returns it.
    const to = await fs.copy(from, join(dir, basename(from)));
    expanded.add(k(dir));
    await refreshAll();
    await reveal(to, false);
  } catch (err) {
    toast(String(err), "error");
  }
}

async function paste(dir: string) {
  if (!clip) return;
  const { path, cut } = clip;
  if (!(await fs.exists(path))) { clip = null; return toast(`${basename(path)} no longer exists.`, "error"); }
  if (!cut) return copyTo(path, dir);
  if (samePath(dirname(path), dir)) { clip = null; return; } // moving into its own folder is a no-op
  if (samePath(dir.slice(0, path.length), path)) return toast("Can't move a folder into itself.", "error");
  clip = null;
  expanded.add(k(dir));
  await move(path, join(dir, basename(path)));
  await reveal(join(dir, basename(path)), false);
}

const duplicate = (path: string) => copyTo(path, dirname(path));

function rowsInView() {
  return [...treeEl.querySelectorAll<HTMLElement>(".row[data-path]")];
}

function select(path: string) {
  selected = path;
  render();
  treeEl.querySelector(".row.selected")?.scrollIntoView({ block: "nearest" });
}

function onKey(e: KeyboardEvent) {
  if (!state.root) return;
  const rows = rowsInView();
  if (!selected) {
    if (rows.length && ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) { e.preventDefault(); select(rows[0].dataset.path!); }
    return;
  }
  const idx = rows.findIndex((r) => samePath(r.dataset.path!, selected!));
  const moveBy = (delta: number) => {
    const next = rows[Math.max(0, Math.min(rows.length - 1, idx + delta))];
    if (next) select(next.dataset.path!);
  };
  const entry = findEntry(selected);
  const isOpenDir = !!entry?.is_dir && expanded.has(k(entry.path));
  const parent = dirname(selected);
  const parentInTree = !samePath(parent, state.root) && !samePath(selected, state.root);
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();

  if (ctrl && !e.shiftKey && key === "c") { e.preventDefault(); copyEntry(selected); }
  else if (ctrl && !e.shiftKey && key === "x") { e.preventDefault(); cutEntry(selected); }
  else if (ctrl && !e.shiftKey && key === "v") { e.preventDefault(); void paste(selectedDir()); }
  else if (e.key === "F2") { e.preventDefault(); void rename(selected); }
  else if (e.key === "Delete") { e.preventDefault(); void remove(selected); }
  else if (e.key === "Enter") {
    e.preventDefault();
    if (entry?.is_dir) void toggle(entry.path);
    else if (entry) void openFile(entry.path);
  } else if (e.key === " ") {
    e.preventDefault();
    if (entry && !entry.is_dir) void openFile(entry.path, { preview: true, focus: false });
    else if (entry) void toggle(entry.path);
  } else if (e.key === "ArrowRight") {
    // Right / Ctrl+Right: expand a folder; plain Right on an open folder steps into it.
    e.preventDefault();
    if (entry?.is_dir && !isOpenDir) void toggle(entry.path);
    else if (isOpenDir && !ctrl) moveBy(1);
  } else if (e.key === "ArrowLeft") {
    // Left / Ctrl+Left: collapse an open folder; otherwise go to the parent (Ctrl+Left also collapses it).
    // Ctrl+Shift+Left collapses everything.
    e.preventDefault();
    if (ctrl && e.shiftKey) { collapseAll(); return; }
    if (isOpenDir) { void toggle(entry!.path); return; }
    if (!parentInTree) return;
    if (ctrl) expanded.delete(k(parent));
    select(parent);
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); moveBy(e.key === "ArrowDown" ? 1 : -1); }
  else if (e.key === "Home") { e.preventDefault(); moveBy(-rows.length); }
  else if (e.key === "End") { e.preventDefault(); moveBy(rows.length); }
  else if (e.key === "PageDown" || e.key === "PageUp") {
    e.preventDefault();
    const page = Math.max(1, Math.floor(treeEl.clientHeight / (rows[0]?.offsetHeight || 32)) - 1);
    moveBy(e.key === "PageDown" ? page : -page);
  } else if (e.key.length === 1 && !ctrl && !e.altKey && /\S/.test(e.key)) {
    // Type to jump: select the next row whose name starts with the typed letters.
    const now = Date.now();
    typed = now - typedAt > 700 ? key : typed + key;
    typedAt = now;
    const start = typed.length === 1 ? idx + 1 : idx; // a repeated first letter cycles through matches
    for (let i = 0; i < rows.length; i++) {
      const r = rows[(start + i) % rows.length];
      if (basename(r.dataset.path!).toLowerCase().startsWith(typed)) { select(r.dataset.path!); break; }
    }
  }
}

function collapseAll() {
  expanded.clear();
  if (state.root) expanded.add(k(state.root));
  const top = selected && state.root ? relative(state.root, selected).split("/")[0] : null;
  if (top && state.root) selected = join(state.root, top);
  render();
}
