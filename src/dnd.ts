// Drag & drop for the whole window.
//  - Files/folders dragged in from Windows arrive through Tauri's native drop events (with real paths).
//  - Items dragged from Kodu's explorer use a pointer-based drag (HTML5 drag & drop is off on Windows
//    while native drops are enabled).
// Drop targets: AI chat (attach), explorer folder (copy/move into), terminal (insert path), anywhere else (open).
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { invoke } from "@tauri-apps/api/core";
import { fs, basename, dirname, join, normalize, samePath } from "./api";
import { state, bus } from "./state";
import { h, icon, toast } from "./ui";

type Source = "os" | "explorer";
type Target =
  | { kind: "chat"; el: Element }
  | { kind: "folder"; el: Element; dir: string }
  | { kind: "terminal"; el: Element }
  | { kind: "editor"; el: Element }
  | { kind: "none" };

let hint: HTMLElement | null = null;
let label: HTMLElement | null = null;

function targetAt(x: number, y: number, source: Source, paths: string[]): Target {
  const el = document.elementFromPoint(x, y);
  if (!el || el.closest(".overlay, .context-menu")) return { kind: "none" };
  const chat = el.closest(".chat");
  if (chat) return { kind: "chat", el: chat };
  const row = el.closest<HTMLElement>(".tree .row");
  if (row && state.root) {
    const dir = row.dataset.dir === "1" ? row.dataset.path! : dirname(row.dataset.path!);
    return movable(dir, source, paths) ? { kind: "folder", el: row.dataset.dir === "1" ? row : el.closest(".tree")!, dir } : { kind: "none" };
  }
  const tree = el.closest(".tree");
  if (tree && state.root) return movable(state.root, source, paths) ? { kind: "folder", el: tree, dir: state.root } : { kind: "none" };
  const panel = el.closest(".panel");
  if (panel) return { kind: "terminal", el: panel };
  const editorArea = el.closest(".editor-host, .center");
  if (editorArea) return { kind: "editor", el: el.closest(".editor-host") ?? editorArea };
  return { kind: "none" };
}

/** Explorer items can't be moved into their own folder or into themselves. */
function movable(dir: string, source: Source, paths: string[]) {
  if (source === "os") return true;
  return paths.every((p) => !samePath(dirname(p), dir) && !normalize(dir).toLowerCase().startsWith(normalize(p).toLowerCase()));
}

async function describe(t: Target, source: Source, paths: string[]): Promise<string> {
  const what = paths.length === 1 ? basename(paths[0]) : `${paths.length} items`;
  switch (t.kind) {
    case "chat": return `Attach ${what} to the chat`;
    case "folder": return `${source === "os" ? "Copy" : "Move"} ${what} into ${basename(t.dir)}`;
    case "terminal": return `Insert path${paths.length > 1 ? "s" : ""} into the terminal`;
    case "editor": {
      if (paths.length === 1 && (await fs.stat(paths[0]).catch(() => null))?.isDir) return `Open folder ${what}`;
      return `Open ${what}`;
    }
    default: return "";
  }
}

let describeSeq = 0;
function showHint(t: Target, x: number, y: number, source: Source, paths: string[]) {
  if (t.kind === "none") return hideHint();
  hint ??= document.body.appendChild(h("div", { class: "dnd-hint" }));
  label ??= document.body.appendChild(h("div", { class: "dnd-label" }));
  const r = t.el.getBoundingClientRect();
  Object.assign(hint.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, display: "block" });
  hint.classList.toggle("row", t.kind === "folder" && t.el.classList.contains("row"));
  label.style.display = "flex";
  label.style.left = `${x + 14}px`;
  label.style.top = `${y + 16}px`;
  const seq = ++describeSeq;
  void describe(t, source, paths).then((text) => {
    if (seq === describeSeq && label) label.replaceChildren(icon(t.kind === "chat" ? "sparkle" : t.kind === "folder" ? "folder" : t.kind === "terminal" ? "terminal" : "go-to-file"), text);
  });
}

function hideHint() {
  describeSeq++;
  if (hint) hint.style.display = "none";
  if (label) label.style.display = "none";
}

async function perform(t: Target, paths: string[], source: Source) {
  if (!paths.length) return;
  switch (t.kind) {
    case "chat":
      bus.emit("chat-attach-paths", paths);
      break;
    case "folder":
      if (source === "explorer") {
        for (const p of paths) bus.emit("explorer-move", { from: p, to: join(t.dir, basename(p)) });
      } else {
        let copied = 0;
        for (const p of paths) {
          try {
            await invoke<string>("copy_path", { from: p, to: join(t.dir, basename(p)) });
            copied++;
          } catch (err) {
            toast(`Couldn't copy ${basename(p)}: ${err}`, "error");
          }
        }
        if (copied) toast(`Copied ${copied === 1 ? basename(paths[0]) : `${copied} items`} into ${basename(t.dir)}`, "success", 2500);
      }
      break;
    case "terminal":
      bus.emit("terminal-insert", paths.map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(" "));
      break;
    case "editor": {
      const stats = await Promise.all(paths.map((p) => fs.stat(p).catch(() => null)));
      const dirs = paths.filter((_, i) => stats[i]?.isDir);
      const files = paths.filter((_, i) => stats[i] && !stats[i]!.isDir);
      if (dirs.length && !files.length && (!state.root || !samePath(dirs[0], state.root))) bus.emit("open-root", dirs[0]);
      for (const f of files.slice(0, 20)) bus.emit("open-path", f);
      if (dirs.length && files.length) toast("Folders were skipped. Drop a folder on its own to open it as the workspace.");
      break;
    }
  }
}

// ---------------- Files from Windows (native drop events) ----------------

export function initDnd() {
  // Belt and braces: the page itself must never handle a drop by navigating to the file.
  for (const type of ["dragover", "drop"]) window.addEventListener(type, (e) => e.preventDefault());
  // Kodu does its own dragging; a native browser drag (text, links, images) can get stuck while native
  // file drops are enabled, freezing a drag image over the window and swallowing clicks. Never start one.
  window.addEventListener("dragstart", (e) => e.preventDefault(), true);

  let osPaths: string[] = [];
  void getCurrentWebview().onDragDropEvent((e) => {
    const p = e.payload;
    if (p.type === "leave") return hideHint();
    const x = p.position.x / window.devicePixelRatio;
    const y = p.position.y / window.devicePixelRatio;
    if (p.type === "enter") osPaths = p.paths;
    const t = targetAt(x, y, "os", osPaths);
    if (p.type === "drop") {
      hideHint();
      void perform(t, p.paths.length ? p.paths : osPaths, "os");
    } else showHint(t, x, y, "os", osPaths);
  });
}

// ---------------- Dragging from Kodu's explorer ----------------

let justDragged = false;

/** True right after a drag ended (so the row's click handler doesn't also fire). */
export function consumeDragClick() {
  const v = justDragged;
  justDragged = false;
  return v;
}

/** Call from a row's pointerdown; turns into a drag once the pointer moves a few pixels. */
export function startExplorerDrag(e: PointerEvent, path: string) {
  if (e.button !== 0) return;
  const sx = e.clientX, sy = e.clientY;
  let dragging = false;
  let ghost: HTMLElement | null = null;
  const paths = [path];

  const move = (ev: PointerEvent) => {
    if (!dragging && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
    if (!dragging) {
      dragging = true;
      document.body.classList.add("dnd-active");
      ghost = document.body.appendChild(h("div", { class: "dnd-ghost" }, icon("file"), basename(path)));
    }
    ghost!.style.left = `${ev.clientX + 12}px`;
    ghost!.style.top = `${ev.clientY + 4}px`;
    ghost!.style.display = "none"; // keep it from being hit-tested
    showHint(targetAt(ev.clientX, ev.clientY, "explorer", paths), ev.clientX, ev.clientY, "explorer", paths);
    ghost!.style.display = "";
  };
  const end = (ev: PointerEvent | null) => {
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointermove", moveCheck, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", cancel, true);
    window.removeEventListener("blur", cancel);
    window.removeEventListener("keydown", esc, true);
    document.body.classList.remove("dnd-active");
    ghost?.remove();
    hideHint();
    if (!dragging) return;
    justDragged = true;
    setTimeout(() => { justDragged = false; }, 0);
    if (ev) {
      if (ghost) ghost.style.display = "none";
      void perform(targetAt(ev.clientX, ev.clientY, "explorer", paths), paths, "explorer");
    }
  };
  const up = (ev: PointerEvent) => end(ev);
  const esc = (ev: KeyboardEvent) => { if (ev.key === "Escape") { ev.stopPropagation(); end(null); } };
  // If the button is released somewhere we can't see (outside the window, over a preview), cancel the drag.
  const cancel = () => end(null);
  const moveCheck = (ev: PointerEvent) => { if (dragging && ev.buttons === 0) end(null); };
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointermove", moveCheck, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener("blur", cancel);
  window.addEventListener("keydown", esc, true);
}
