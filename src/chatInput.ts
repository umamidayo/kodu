// Chat attachments: files, folders, images and text from outside the workspace — added via @ mentions
// (with @/ path browsing), drag & drop (Kodu explorer or Windows), and paste (copied files, screenshots).
import { invoke } from "@tauri-apps/api/core";
import { fs, basename, imageMime, isImagePath, normalize, relative, resolveInRoot } from "./api";
import { state, bus } from "./state";
import { h, icon, clear, fuzzyScore, toast } from "./ui";
import { fileIconEl, folderIconEl } from "./icons";
import { searchIndex } from "./indexer";

export interface Ctx {
  kind: "file" | "selection" | "folder" | "image" | "external" | "link" | "codebase";
  path: string; // absolute path (workspace items) or a display name (external items)
  startLine?: number;
  endLine?: number;
  text?: string; // selection text, external text files/folders, or codebase hits
  dataUrl?: string; // images
  title?: string; // links: page title once fetched
  status?: "loading" | "ok" | "error"; // links
  error?: string;
}

const MAX_TEXT = 200_000;
const MAX_IMAGE_SIDE = 1600;

// ---------------- Creating attachments ----------------

/** Shrinks big images (cheaper for the model) and normalizes to a data URL. */
export async function normalizeImage(dataUrl: string): Promise<string> {
  if (dataUrl.startsWith("data:image/svg")) return dataUrl;
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = dataUrl; });
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  if (scale === 1 && dataUrl.length < 4_000_000) return dataUrl;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL(dataUrl.startsWith("data:image/png") ? "image/png" : "image/jpeg", 0.88);
}

/** Attachment for a path on disk (file, folder or image). */
export async function attachmentForPath(path: string): Promise<Ctx | null> {
  path = normalize(path);
  try {
    const { isDir } = await fs.stat(path);
    if (isDir) return { kind: "folder", path };
    if (isImagePath(path)) return { kind: "image", path, dataUrl: await normalizeImage(`data:${imageMime(path)};base64,${await fs.readBase64(path)}`) };
    return { kind: "file", path };
  } catch (err) {
    toast(`Can't attach ${basename(path)}: ${err}`, "error");
    return null;
  }
}

function readAs(file: File, as: "text" | "dataUrl"): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(r.error);
    if (as === "text") r.readAsText(file);
    else r.readAsDataURL(file);
  });
}

function looksBinary(text: string) {
  return text.slice(0, 8000).includes("\u0000");
}

/** Attachment for a File object (dropped or pasted from Windows; no path is available). */
async function attachmentForFile(file: File): Promise<Ctx | null> {
  const name = file.name || "pasted-image.png";
  if (file.type.startsWith("image/")) return { kind: "image", path: name, dataUrl: await normalizeImage(await readAs(file, "dataUrl")) };
  if (file.size > MAX_TEXT) { toast(`${name} is too large to attach (${Math.round(file.size / 1024)} KB).`, "error"); return null; }
  const text = await readAs(file, "text");
  if (looksBinary(text)) { toast(`${name} isn't a text file, so it can't be attached.`, "error"); return null; }
  return { kind: "external", path: name, text };
}

/** Reads a dropped Windows folder: a file tree plus the contents of small text files. */
async function attachmentForDirEntry(dir: FileSystemDirectoryEntry): Promise<Ctx> {
  const lines: string[] = [];
  const contents: string[] = [];
  let budget = MAX_TEXT;
  const readEntries = (d: FileSystemDirectoryEntry) => new Promise<FileSystemEntry[]>((res) => {
    const reader = d.createReader();
    const all: FileSystemEntry[] = [];
    const next = () => reader.readEntries((batch) => { if (!batch.length) res(all); else { all.push(...batch); next(); } }, () => res(all));
    next();
  });
  const walk = async (d: FileSystemDirectoryEntry, prefix: string, depth: number) => {
    for (const e of await readEntries(d)) {
      if (lines.length > 400 || /^(node_modules|\.git|dist|build|target)$/.test(e.name)) continue;
      lines.push(`${prefix}${e.name}${e.isDirectory ? "/" : ""}`);
      if (e.isDirectory && depth < 6) await walk(e as FileSystemDirectoryEntry, prefix + "  ", depth + 1);
      else if (e.isFile && budget > 0) {
        const file = await new Promise<File>((res, rej) => (e as FileSystemFileEntry).file(res, rej)).catch(() => null);
        if (file && file.size < 50_000 && !file.type.startsWith("image/")) {
          const text = await readAs(file, "text").catch(() => "");
          if (text && !looksBinary(text) && text.length < budget) {
            budget -= text.length;
            contents.push(`--- ${e.fullPath} ---\n${text}`);
          }
        }
      }
    }
  };
  await walk(dir, "", 0);
  return { kind: "external", path: `${dir.name}/`, text: `Folder tree:\n${lines.join("\n")}\n\n${contents.join("\n\n")}` };
}

/** Attachments from a drop on the chat. */
export async function attachmentsFromDrop(e: DragEvent): Promise<Ctx[]> {
  const out: Ctx[] = [];
  const internal = e.dataTransfer?.getData("text/kodu-path");
  if (internal) {
    const a = await attachmentForPath(internal);
    return a ? [a] : [];
  }
  for (const item of [...(e.dataTransfer?.items ?? [])]) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) out.push(await attachmentForDirEntry(entry as FileSystemDirectoryEntry));
    else {
      const file = item.getAsFile();
      const a = file && (await attachmentForFile(file));
      if (a) out.push(a);
    }
  }
  return out;
}

// ---------------- Links ----------------

const fetches = new WeakMap<Ctx, Promise<void>>();
const URL_RE = /^https?:\/\/[^\s<>"]+$/i;

/** Turns fetched HTML into readable text (headings, paragraphs, lists, code), without running anything. */
export function htmlToText(html: string): { title: string; text: string } {
  const doc = new DOMParser().parseFromString(html, "text/html"); // inert: scripts don't run, nothing loads
  const title = (doc.querySelector('meta[property="og:title"]')?.getAttribute("content") || doc.title || "").trim();
  doc.querySelectorAll("script, style, noscript, svg, iframe, form, nav, footer, header, aside, [aria-hidden=true], [hidden]").forEach((n) => n.remove());
  const root = doc.querySelector("main, article, [role=main]") ?? doc.body;
  const out: string[] = [];
  const BLOCK = /^(P|DIV|SECTION|ARTICLE|LI|TR|BR|H[1-6]|PRE|BLOCKQUOTE|TABLE|UL|OL|DL|DT|DD|FIGCAPTION)$/;
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) { out.push(node.textContent ?? ""); return; }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName;
    if (tag === "PRE") { out.push(`\n\`\`\`\n${el.textContent ?? ""}\n\`\`\`\n`); return; }
    if (/^H[1-6]$/.test(tag)) out.push(`\n\n${"#".repeat(Number(tag[1]))} `);
    else if (tag === "LI") out.push("\n- ");
    else if (BLOCK.test(tag)) out.push("\n");
    el.childNodes.forEach(walk);
    if (BLOCK.test(tag)) out.push("\n");
  };
  if (root) walk(root);
  const text = out.join("").replace(/[ \t\u00a0]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return { title, text };
}

/** A link chip; its page is fetched in the background. `onUpdate` re-renders the chip when done. */
export function linkAttachment(url: string, onUpdate: () => void): Ctx {
  const c: Ctx = { kind: "link", path: url, status: "loading" };
  fetches.set(c, (async () => {
    try {
      const page = await invoke<{ status: number; content_type: string; final_url: string; body: string; truncated: boolean }>("fetch_url", { url });
      if (page.status >= 400) throw new Error(`the site answered ${page.status}`);
      if (!page.body) throw new Error(`it isn't a text page (${page.content_type || "unknown type"})`);
      if (/html/i.test(page.content_type) || /^\s*<(!doctype|html)/i.test(page.body)) {
        const { title, text } = htmlToText(page.body);
        c.title = title || undefined;
        c.text = text;
      } else c.text = page.body;
      if (c.text && c.text.length > 40_000) c.text = c.text.slice(0, 40_000) + "\n… (truncated)";
      c.status = "ok";
    } catch (err) {
      c.status = "error";
      c.error = String((err as Error).message ?? err);
    }
    onUpdate();
  })());
  return c;
}

/** Waits for a link's page to finish loading (used right before sending). */
export function linkReady(c: Ctx) {
  return fetches.get(c) ?? Promise.resolve();
}

let plainPaste = false;
/** Ctrl+Shift+V pastes a link as plain text instead of attaching it. */
export function notePlainPaste(e: KeyboardEvent) {
  plainPaste = e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "v";
}

/** Attachments from a paste: links, copied files, screenshots, or a file copied in Kodu's explorer. Null = paste normally. */
export async function attachmentsFromPaste(e: ClipboardEvent, onUpdate: () => void = () => {}): Promise<Ctx[] | null> {
  const data = e.clipboardData;
  if (!data) return null;
  const text = data.getData("text/plain");
  const wasPlain = plainPaste;
  plainPaste = false;
  if (!wasPlain && URL_RE.test(text.trim()) && text.trim().length < 2000 && !data.files.length) {
    e.preventDefault();
    return [linkAttachment(text.trim(), onUpdate)];
  }
  if (state.copiedPath && text === state.copiedPath) {
    e.preventDefault();
    const a = await attachmentForPath(state.copiedPath);
    return a ? [a] : [];
  }
  const files = [...data.files];
  if (!files.length) return null;
  e.preventDefault();
  const out: Ctx[] = [];
  for (const f of files) {
    const a = await attachmentForFile(f);
    if (a) out.push(a);
  }
  return out;
}

// ---------------- Sending ----------------

/** Text added to the user's message for an attachment (images are sent separately). */
export async function contextText(c: Ctx, readFile: (p: string) => Promise<string>): Promise<string> {
  const root = state.root!;
  const rel = (p: string) => relative(root, p);
  switch (c.kind) {
    case "selection":
      return `<selection path="${rel(c.path)}" lines="${c.startLine}-${c.endLine}">\n${c.text}\n</selection>`;
    case "file":
      return `<attached_file path="${rel(c.path)}">\n${capText(await readFile(c.path).catch((e) => `Error: ${e}`))}\n</attached_file>`;
    case "folder": {
      const relDir = rel(c.path);
      const prefix = relDir === "." ? "" : relDir + "/";
      const files = (await workspaceFiles()).filter((f) => f.startsWith(prefix));
      const shown = files.slice(0, 400).map((f) => f.slice(prefix.length));
      return `<attached_folder path="${relDir}" files="${files.length}">\n${shown.join("\n")}${files.length > 400 ? `\n… and ${files.length - 400} more` : ""}\n</attached_folder>\n(The folder's files are listed above; read the ones you need with read_file.)`;
    }
    case "image":
      return `<attached_image name="${isExternal(c) ? c.path : rel(c.path)}" />`;
    case "external":
      return `<attached_file name="${c.path}" source="outside the workspace">\n${capText(c.text ?? "")}\n</attached_file>`;
    case "codebase":
      return `<codebase_search query-based results (semantic index)>\n${capText(c.text ?? "")}\n</codebase_search>\n(Semantic hits above; read the files for full context.)`;
    case "link":
      await linkReady(c);
      return c.status === "ok"
        ? `<attached_link url="${c.path}"${c.title ? ` title="${c.title.replace(/"/g, "'")}"` : ""}>\n${c.text ?? ""}\n</attached_link>`
        : `<attached_link url="${c.path}" note="Kodu couldn't fetch this page${c.error ? `: ${c.error.replace(/"/g, "'")}` : ""}" />`;
  }
}

function capText(s: string) {
  return s.length > 60_000 ? s.slice(0, 60_000) + "\n… (truncated)" : s;
}

function isExternal(c: Ctx) {
  return !/^[a-zA-Z]:\\/.test(c.path);
}

// ---------------- Chips ----------------

export function chipLabel(c: Ctx) {
  if (c.kind === "codebase") return "codebase";
  if (c.kind === "link") {
    if (c.title) return c.title.length > 48 ? c.title.slice(0, 46) + "…" : c.title;
    try {
      const u = new URL(c.path);
      const rest = (u.pathname + u.search).replace(/\/$/, "");
      return u.hostname.replace(/^www\./, "") + (rest.length > 28 ? rest.slice(0, 26) + "…" : rest);
    } catch { return c.path; }
  }
  if (c.kind === "selection") return `${basename(c.path)}:${c.startLine}-${c.endLine}`;
  if (c.kind === "folder") return `${basename(c.path)}/`;
  return basename(c.path.replace(/\/$/, "")) + (c.path.endsWith("/") ? "/" : "");
}

export function chipIcon(c: Ctx): HTMLElement {
  if (c.kind === "codebase") return icon("database");
  if (c.kind === "link") return c.status === "loading" ? icon("loading", "codicon-modifier-spin") : c.status === "error" ? icon("warning", "chip-warn") : icon("link");
  if (c.kind === "image" && c.dataUrl) return h("img", { class: "chip-thumb", src: c.dataUrl, alt: "" });
  if (c.kind === "folder" || c.path.endsWith("/")) return folderIconEl(basename(c.path.replace(/\/$/, "")), false);
  if (c.kind === "selection") return icon("selection");
  return fileIconEl(basename(c.path));
}

export function chipTitle(c: Ctx): string {
  if (c.kind !== "link") return c.path;
  if (c.status === "loading") return `${c.path}\nFetching the page…`;
  if (c.status === "error") return `${c.path}\nCouldn't fetch this page (${c.error}). The AI will only get the URL.`;
  return `${c.title ? c.title + "\n" : ""}${c.path}\n${(c.text?.length ?? 0).toLocaleString()} characters of page text will be sent`;
}

export function sameCtx(a: Ctx, b: Ctx) {
  return a.kind === b.kind && a.path.toLowerCase() === b.path.toLowerCase() && a.startLine === b.startLine;
}

// ---------------- @ mentions ----------------

let fileCache: string[] | null = null;
bus.on("fs-changed", () => { fileCache = null; });

async function workspaceFiles(): Promise<string[]> {
  if (!state.root) return [];
  fileCache ??= await fs.listFiles(state.root, 200_000).catch(() => []);
  return fileCache;
}

interface Suggestion {
  rel: string; // workspace-relative, folders end with "/"
  isDir: boolean;
  /** Special non-file suggestions, e.g. "@codebase". */
  special?: "codebase";
}

/** Inline suggestion list for "@" mentions. Type @name to search, @/ or @folder/ to browse. */
export function initMentions(input: HTMLTextAreaElement, host: HTMLElement, onPick: (c: Ctx) => void) {
  const popup = h("div", { class: "mention-popup hidden" });
  host.append(popup);
  let items: Suggestion[] = [];
  let sel = 0;
  let token: { start: number; query: string } | null = null;
  let seq = 0;

  const close = () => { token = null; popup.classList.add("hidden"); };

  const currentToken = () => {
    const upto = input.value.slice(0, input.selectionStart);
    const m = upto.match(/(^|\s)@([^\s@]*)$/);
    return m ? { start: upto.length - m[2].length - 1, query: m[2] } : null;
  };

  async function update() {
    token = currentToken();
    if (!token || !state.root) return close();
    const my = ++seq;
    const q = token.query.replace(/\\/g, "/");
    let list: Suggestion[];
    if (q.includes("/")) {
      // Path browsing: "@/" = workspace root, "@src/comp" = entries in src/ starting with "comp".
      const dirPart = q.slice(0, q.lastIndexOf("/") + 1).replace(/^\//, "");
      const filter = q.slice(q.lastIndexOf("/") + 1).toLowerCase();
      const abs = resolveInRoot(state.root, dirPart || ".");
      const entries = abs ? await fs.readDir(abs).catch(() => []) : [];
      list = entries
        .filter((e) => !filter || e.name.toLowerCase().includes(filter))
        .sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || (filter ? Number(!a.name.toLowerCase().startsWith(filter)) - Number(!b.name.toLowerCase().startsWith(filter)) : 0))
        .map((e) => ({ rel: dirPart + e.name + (e.is_dir ? "/" : ""), isDir: e.is_dir }));
    } else {
      const files = await workspaceFiles();
      const dirs = new Set<string>();
      for (const f of files) {
        const parts = f.split("/");
        for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/") + "/");
      }
      const all: Suggestion[] = [
        { rel: "codebase", isDir: false, special: "codebase" },
        ...[...dirs].map((d) => ({ rel: d, isDir: true })),
        ...files.map((f) => ({ rel: f, isDir: false })),
      ];
      list = q
        ? all.map((s) => ({ s, score: fuzzyScore(q, s.rel.replace(/\/$/, "")) })).filter((x) => x.score > 0).sort((a, b) => b.score + (b.s.isDir ? 0.5 : 0) - a.score - (a.s.isDir ? 0.5 : 0)).map((x) => x.s)
        : all.filter((s) => s.special || !s.rel.slice(0, -1).includes("/")).sort((a, b) => Number(b.isDir) - Number(a.isDir));
    }
    if (my !== seq) return;
    items = list.slice(0, 60);
    sel = 0;
    draw();
  }

  function draw() {
    clear(popup);
    if (!token) return;
    popup.classList.remove("hidden");
    popup.append(h("div", { class: "mention-head" }, token.query.includes("/") ? "Browse" : "Files & folders", h("span", { class: "spacer" }),
      h("span", { class: "muted" }, "↑↓ select · Enter attach · Tab open folder · / browse")));
    if (!items.length) popup.append(h("div", { class: "mention-empty muted" }, "No matches"));
    items.forEach((s, i) => {
      const name = s.rel.replace(/\/$/, "").split("/").pop()!;
      const dir = s.rel.slice(0, s.rel.replace(/\/$/, "").length - name.length);
      popup.append(h("div", { class: `mention-item ${i === sel ? "selected" : ""}`, onmousedown: (e: MouseEvent) => { e.preventDefault(); sel = i; choose(false); } },
        s.isDir ? folderIconEl(name, false) : fileIconEl(name),
        h("span", { class: "mention-name" }, name + (s.isDir ? "/" : "")),
        h("span", { class: "mention-dir muted" }, dir)));
    });
    popup.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }

  async function choose(browse: boolean) {
    const s = items[sel];
    if (!s || !token || !state.root) return;
    const end = input.selectionStart;
    if (s.special === "codebase") {
      // @codebase: attach the top semantic hits for the query text after the mention.
      const after = input.value.slice(end).split("\n")[0].trim();
      const query = after || input.value.slice(0, token.start).trim().split(/\s+/).pop() || "";
      input.value = input.value.slice(0, token.start) + input.value.slice(end);
      input.setSelectionRange(token.start, token.start);
      close();
      const hits = await searchIndex(query || "overview", 8);
      if (!hits) return toast("Codebase index not built. Run \"Index: Build\" first.", "error");
      onPick({ kind: "codebase", path: "codebase", text: hits.map((h) => `<codebase_hit path="${h.path}" lines="${h.start}-${h.end}" score="${h.score.toFixed(2)}">\n${h.text}\n</codebase_hit>`).join("\n\n") });
      input.dispatchEvent(new Event("input"));
      return;
    }
    if (s.isDir && browse) {
      // Tab on a folder: keep typing inside it ("@src/").
      const text = `@${s.rel}`;
      input.value = input.value.slice(0, token.start) + text + input.value.slice(end);
      input.setSelectionRange(token.start + text.length, token.start + text.length);
      return update();
    }
    input.value = input.value.slice(0, token.start) + input.value.slice(end);
    input.setSelectionRange(token.start, token.start);
    close();
    const abs = resolveInRoot(state.root, s.rel.replace(/\/$/, "") || ".");
    if (!abs) return;
    const a = s.isDir ? { kind: "folder" as const, path: abs } : await attachmentForPath(abs);
    if (a) onPick(a);
    input.dispatchEvent(new Event("input"));
  }

  input.addEventListener("input", () => void update());
  input.addEventListener("click", () => void update());
  input.addEventListener("blur", () => setTimeout(close, 150));
  input.addEventListener("keydown", (e) => {
    if (!token || popup.classList.contains("hidden")) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopImmediatePropagation();
      sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + items.length) % Math.max(1, items.length);
      draw();
    } else if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
      if (!items.length) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      void choose(e.key === "Tab");
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
    }
  }, true);
}


// ---------------- / commands ----------------

export interface SlashItem {
  name: string;
  description: string;
  /** Placeholder for the arguments, shown after the name. */
  hint?: string;
  /** "built-in" or where the command file lives. */
  source: string;
}

/**
 * Suggestion list for "/" commands, shown while the message starts with "/name".
 * Picking one inserts "/name " so arguments can follow; Enter then sends it.
 */
export function initSlashCommands(input: HTMLTextAreaElement, host: HTMLElement, list: () => Promise<SlashItem[]>) {
  const popup = h("div", { class: "mention-popup slash-popup hidden" });
  host.append(popup);
  let items: SlashItem[] = [];
  let sel = 0;
  let open = false;
  let seq = 0;

  const close = () => { open = false; popup.classList.add("hidden"); };
  /** The command being typed: only at the very start of the message, before any space. */
  const query = () => input.value.slice(0, input.selectionStart).match(/^\/([\w-]*)$/)?.[1] ?? null;

  async function update() {
    const q = query();
    if (q === null) return close();
    const my = ++seq;
    const all = await list();
    if (my !== seq) return;
    const lq = q.toLowerCase();
    items = (lq
      ? all.map((c) => ({ c, score: c.name.toLowerCase().startsWith(lq) ? 1000 - c.name.length : fuzzyScore(lq, c.name) }))
          .filter((x) => x.score > 0).sort((a, b) => b.score - a.score).map((x) => x.c)
      : all
    ).slice(0, 50);
    sel = 0;
    open = true;
    draw();
  }

  function draw() {
    clear(popup);
    popup.classList.remove("hidden");
    popup.append(h("div", { class: "mention-head" }, "Commands", h("span", { class: "spacer" }),
      h("span", { class: "muted" }, "↑↓ select · Enter/Tab insert · Esc close")));
    if (!items.length) {
      popup.append(h("div", { class: "mention-empty muted" }, "No matching commands. Add .md files to .kodu/commands or .claude/commands."));
    }
    items.forEach((c, i) => {
      popup.append(h("div", { class: `mention-item ${i === sel ? "selected" : ""}`, title: c.description, onmousedown: (e: MouseEvent) => { e.preventDefault(); sel = i; choose(); } },
        h("span", { class: "mention-name slash-name" }, "/" + c.name),
        c.hint ? h("span", { class: "slash-hint muted" }, c.hint) : null,
        h("span", { class: "mention-dir muted" }, c.description),
        h("span", { class: "spacer" }),
        h("span", { class: "slash-source muted" }, c.source)));
    });
    popup.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }

  function choose() {
    const c = items[sel];
    if (!c) return;
    const end = input.selectionStart;
    const text = `/${c.name} `;
    input.value = text + input.value.slice(end).replace(/^\S*/, "").replace(/^ /, "");
    input.setSelectionRange(text.length, text.length);
    close();
    input.dispatchEvent(new Event("input"));
  }

  input.addEventListener("input", () => void update());
  input.addEventListener("click", () => void update());
  input.addEventListener("blur", () => setTimeout(close, 150));
  input.addEventListener("keydown", (e) => {
    if (!open) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopImmediatePropagation();
      sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + items.length) % Math.max(1, items.length);
      draw();
    } else if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
      if (!items.length) return close(); // let Enter send the text as typed
      e.preventDefault();
      e.stopImmediatePropagation();
      choose();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
    }
  }, true);
}
