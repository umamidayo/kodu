// Markdown preview: renders a .md file in an editor tab, live as you type (GitHub-flavored markdown).
// Raw HTML in the file is sanitized: formatting is kept, anything that could run code is removed.
import { invoke } from "@tauri-apps/api/core";
import { Marked, Tokens } from "marked";
import { fs, basename, dirname, join, normalize, relative, resolveInRoot, runShell } from "./api";
import { state, bus } from "./state";
import { h, icon, iconButton, debounce, escapeHtml } from "./ui";
import { monaco, getEntry, openFile, openCustomTab, setCustomTabTitle } from "./editor";

interface MdView {
  path: string;
  el: HTMLElement;
  doc: HTMLElement;
  sub: monaco.IDisposable | null;
  lastText: string | null;
}

const views = new Map<string, MdView>();
const key = (p: string) => normalize(p).toLowerCase();
const tabId = (p: string) => `md:${key(p)}`;

export function isMarkdown(path: string) {
  return /\.(md|markdown|mdown|mkd)$/i.test(path);
}

// ---------------- Rendering ----------------

function slugify(text: string) {
  return text.toLowerCase().trim().replace(/<[^>]+>/g, "").replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s+/g, "-");
}

function makeMarked() {
  const seen = new Map<string, number>();
  const m = new Marked({ gfm: true, breaks: false });
  m.use({
    renderer: {
      heading(this: any, { tokens, depth, text }: Tokens.Heading) {
        let id = slugify(text);
        const n = seen.get(id) ?? 0;
        seen.set(id, n + 1);
        if (n) id += `-${n}`;
        return `<h${depth} id="${escapeHtml(id)}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
      },
      code({ text, lang }: Tokens.Code) {
        const l = escapeHtml((lang ?? "").split(/\s/)[0]);
        return `<pre><code data-lang="${l}">${escapeHtml(text)}</code></pre>\n`;
      },
    },
  });
  return m;
}

const ALLOWED_TAGS = new Set([
  "a", "abbr", "b", "blockquote", "br", "caption", "code", "dd", "del", "details", "div", "dl", "dt", "em", "figcaption", "figure",
  "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "input", "ins", "kbd", "li", "mark", "ol", "p", "picture", "pre", "q", "s",
  "samp", "small", "source", "span", "strike", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul", "var",
]);
const ALLOWED_ATTRS = new Set(["href", "src", "srcset", "alt", "title", "width", "height", "align", "id", "colspan", "rowspan", "start", "type", "checked", "disabled", "open", "data-lang", "media", "name"]);

/** Removes scripts, event handlers, iframes, styles and dangerous URLs; keeps formatting. */
function sanitize(html: string): DocumentFragment {
  const tpl = document.createElement("template");
  tpl.innerHTML = html; // template content is inert: nothing loads or runs here
  const walk = (node: Element) => {
    for (const child of [...node.children]) {
      const tag = child.tagName.toLowerCase();
      if (!ALLOWED_TAGS.has(tag)) {
        // Drop dangerous elements entirely; unwrap unknown harmless ones (keep their text).
        if (["script", "style", "iframe", "object", "embed", "link", "meta", "base", "form", "frame", "frameset", "svg", "math", "template", "noscript"].includes(tag)) child.remove();
        else { walk(child); child.replaceWith(...child.childNodes); }
        continue;
      }
      for (const attr of [...child.attributes]) {
        const name = attr.name.toLowerCase();
        if (!ALLOWED_ATTRS.has(name)) { child.removeAttribute(attr.name); continue; }
        if (name === "href" || name === "src" || name === "srcset") {
          const v = attr.value.trim().toLowerCase();
          const okData = name !== "href" && /^data:image\/(png|gif|jpe?g|webp|avif)/.test(v);
          if (/^(javascript|vbscript|data|file):/.test(v.replace(/\s/g, "")) && !okData) {
            child.removeAttribute(attr.name);
            if (tag === "a") {
              child.classList.add("blocked-link");
              child.setAttribute("title", `Link removed for safety: it pointed to "${attr.value.trim().slice(0, 80)}", which can run code instead of opening a page.`);
            }
          }
        }
      }
      if (tag === "input" && child.getAttribute("type") !== "checkbox") child.remove();
      else if (tag === "input") child.setAttribute("disabled", "");
      walk(child);
    }
  };
  walk(tpl.content as unknown as Element);
  return tpl.content;
}

let assetPort: number | null = null;

/** Relative image paths load through the local preview server (serving the workspace). */
async function fixImages(doc: HTMLElement, mdPath: string) {
  const imgs = [...doc.querySelectorAll<HTMLImageElement | HTMLSourceElement>("img[src], source[srcset]")];
  if (!imgs.length || !state.root) return;
  assetPort ??= await invoke<number>("preview_serve", { root: state.root }).catch(() => null);
  if (!assetPort) return;
  for (const img of imgs) {
    const attr = img.hasAttribute("src") ? "src" : "srcset";
    const src = img.getAttribute(attr) ?? "";
    if (/^(https?:|data:|\/\/)/i.test(src)) continue;
    const clean = decodeURIComponent(src.split(/[?#]/)[0]);
    const abs = clean.startsWith("/") ? resolveInRoot(state.root, clean.slice(1)) : resolveInRoot(state.root, join(relative(state.root, dirname(mdPath)), clean).replace(/\\/g, "/"));
    if (!abs) continue;
    img.setAttribute(attr, `http://127.0.0.1:${assetPort}/${relative(state.root, abs).split("/").map(encodeURIComponent).join("/")}`);
  }
}

const LANG_ALIAS: Record<string, string> = { ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", py: "python", sh: "shell", bash: "shell", ps1: "powershell", rs: "rust", luau: "lua", yml: "yaml", md: "markdown", cs: "csharp", "c++": "cpp" };

async function render(v: MdView) {
  let text: string;
  const entry = getEntry(v.path);
  if (entry) text = entry.model.getValue();
  else {
    try { text = await fs.readFile(v.path); } catch (err) { text = `> Couldn't read this file: ${err}`; }
  }
  if (text === v.lastText) return;
  v.lastText = text;
  // YAML front matter isn't part of the document body.
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  const html = (await makeMarked().parse(body)) as string;
  const scroller = v.doc.parentElement!;
  const top = scroller.scrollTop;
  v.doc.replaceChildren(sanitize(html));
  scroller.scrollTop = top;
  void fixImages(v.doc, v.path);
  for (const c of v.doc.querySelectorAll<HTMLElement>("pre code[data-lang]")) {
    const lang = LANG_ALIAS[c.dataset.lang!.toLowerCase()] ?? c.dataset.lang!.toLowerCase();
    if (lang && monaco.languages.getLanguages().some((l) => l.id === lang)) void monaco.editor.colorize(c.textContent ?? "", lang, {}).then((out) => { c.innerHTML = out; });
  }
}

// ---------------- Live updates ----------------

function attach(v: MdView) {
  if (v.sub) return;
  const entry = getEntry(v.path);
  if (!entry) return;
  const update = debounce(() => void render(v), 120);
  const change = entry.model.onDidChangeContent(update);
  const gone = entry.model.onWillDispose(() => { v.sub?.dispose(); v.sub = null; v.lastText = null; void render(v); });
  v.sub = { dispose: () => { change.dispose(); gone.dispose(); } };
}

bus.on("active-editor", () => views.forEach((v) => attach(v)));
bus.on("fs-changed", (p) => {
  const paths = ((p as { paths?: string[] }).paths ?? []).map(key);
  views.forEach((v) => { if (!v.sub && paths.includes(key(v.path))) void render(v); });
});

// ---------------- Links ----------------

function onClick(v: MdView, e: MouseEvent) {
  const a = (e.target as HTMLElement).closest("a[href]");
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute("href") ?? "";
  if (href.startsWith("#")) {
    v.doc.querySelector(`[id="${CSS.escape(decodeURIComponent(href.slice(1)))}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  if (/^(https?:|mailto:)/i.test(href)) {
    if (/^[^\s'"`$;]+$/.test(href)) void runShell(state.root ?? "C:\\", `Start-Process '${href}'`);
    return;
  }
  if (!state.root) return;
  const [file, anchor] = decodeURIComponent(href).split("#");
  const target = file.startsWith("/") ? resolveInRoot(state.root, file.slice(1)) : resolveInRoot(state.root, `${relative(state.root, dirname(v.path))}/${file}`);
  if (!target) return;
  void fs.exists(target).then(async (exists) => {
    if (!exists) return;
    if (isMarkdown(target)) {
      await openMarkdownPreview(target);
      if (anchor) views.get(key(target))?.doc.querySelector(`[id="${CSS.escape(anchor)}"]`)?.scrollIntoView({ block: "start" });
    } else await openFile(target);
  });
}

// ---------------- Tab ----------------

export async function openMarkdownPreview(path: string) {
  path = normalize(path);
  let v = views.get(key(path));
  if (!v) {
    const doc = h("article", { class: "md-doc" });
    const name = basename(path);
    const el = h("div", { class: "md-view" },
      h("div", { class: "md-bar" },
        icon("markdown", "md-bar-icon"),
        h("span", { class: "md-bar-path", title: path }, state.root ? relative(state.root, path) : path),
        h("span", { class: "spacer" }),
        h("span", { class: "muted small" }, "Updates as you type"),
        iconButton("go-to-file", "Open the source file", () => openFile(path)),
        iconButton("refresh", "Refresh", () => { v!.lastText = null; void render(v!); })),
      h("div", { class: "md-scroll" }, doc));
    v = { path, el, doc, sub: null, lastText: null };
    const view = v;
    doc.addEventListener("click", (e) => onClick(view, e));
    views.set(key(path), v);
    await openCustomTab({
      id: tabId(path), title: `Preview ${name}`, tooltip: `Preview of ${path}`, icon: "open-preview", el,
      onClose: () => { view.sub?.dispose(); views.delete(key(path)); },
    });
    setCustomTabTitle(tabId(path), `Preview ${name}`);
  } else {
    await openCustomTab({ id: tabId(path), title: `Preview ${basename(path)}`, icon: "open-preview", el: v.el });
  }
  attach(v);
  await render(v);
}
