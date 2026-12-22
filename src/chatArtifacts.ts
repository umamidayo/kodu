import { save } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { staticSvg, vectorImage, vectorPng } from "./vectorAsset";
import { fs } from "./api";
import { h, icon, iconButton, inputBox, toast } from "./ui";
import { designHeader, fileName, previewSource, revision, type Design, type Versions } from "./chatDesign";
import "./chatArtifacts.css";

type Message = { role: string; content?: string | null };
type Selection = { id: string; revision: number };
export type DesignChat = { messages: Message[]; design?: Selection };

const tokens = new WeakMap<Message, { content: string; blocks: { lang: string; text: string }[] }>();

// Markdown is already tokenized by the chat renderer. Cache just the blocks
// used for revision history, never live frames or a second serialized copy.
export function designBlocks(m: Message, lex: (s: string) => { type: string; lang?: string; text?: string }[]) {
  const text = m.content || "";
  const prior = tokens.get(m);
  if (prior?.content === text) return prior.blocks;
  const blocks = text.includes("kodu-") ? lex(text).flatMap(t =>
    t.type === "code" && t.lang && t.text && designHeader(t.lang) ? [{ lang: t.lang, text: t.text }] : []) : [];
  tokens.set(m, { content: text, blocks });
  return blocks;
}

export async function exportText(name: string, text: string) {
  try {
    const path = await save({ defaultPath: name, title: "Save a copy" });
    if (path) {
      await fs.writeFile(path, name.endsWith(".svg") ? staticSvg(text) : text);
      toast("Saved " + path, "success");
    }
  } catch (e) { toast(String(e), "error"); }
}

async function exportCopy(name: string, source: string, format: "pdf" | "docx" | "png") {
  try {
    const path = await save({ title: "Save a copy", defaultPath: name.replace(/\.\w+$/, "") + "." + format,
      filters: [{ name: format.toUpperCase(), extensions: [format] }] });
    if (!path) return;
    const content = format === "png" ? await vectorPng(source) :
      await (await import("./reportExport")).exportReport(format, source, /\.md$/i.test(name));
    await invoke("write_export", { path, content });
    toast("Saved " + path, "success");
  } catch (e) { toast(String(e), "error"); }
}

export function specialBlock(lang: string) {
  return designHeader(lang) || fileName(lang) || lang.trim() === "kodu-options";
}

type Pick = (d: Design | undefined, prompt: string) => void;
export function renderArtifacts(body: HTMLElement, chat: DesignChat, message: Message, pick: Pick,
  blocks: (m: Message) => { lang: string; text: string }[]) {
  const placeholders = [...body.querySelectorAll<HTMLElement>("[data-kodu-block]")];
  if (!placeholders.length) return;
  const versions: Versions = new Map();
  const variants = new Map<string, Design>();
  for (const m of chat.messages) {
    if (m.role !== "assistant") continue;
    for (const block of blocks(m)) {
      const d = revision(versions, block.lang, block.text);
      if (d && m === message) variants.set(d.id, d);
    }
    if (m === message) break;
  }
  let grouped = false;
  for (const node of placeholders) {
    const lang = node.dataset.koduBlock!;
    const text = node.textContent || "";
    const name = fileName(lang);
    if (name) {
      const files = h("div", { class: "design-tools" }, h("button", { class: "btn design-download", onclick: () => exportText(name, text) },
        icon("cloud-download"), "Save " + name));
      if (/\.(md|txt)$/i.test(name)) {
        for (const format of ["pdf", "docx"] as const) files.append(h("button", {
          class: "btn small", title: "Export as " + format.toUpperCase(), onclick: () => exportCopy(name, text, format),
        }, format.toUpperCase()));
      }
      node.replaceWith(files);
    } else if (lang === "kodu-options") {
      const list = text.split(/\r?\n/).map(x => x.trim()).filter(Boolean).slice(0, 8);
      node.replaceWith(h("div", { class: "design-tabs" }, ...list.map(x =>
        h("button", { class: "btn small", onclick: () => pick(undefined, x) }, x))));
    } else if (variants.size) {
      if (grouped) node.remove();
      else node.replaceWith(designCard([...variants.values()], versions, chat, pick));
      grouped = true;
    }
  }
}

// Only one card can run at a time. A second frame is created only for an
// explicit side-by-side comparison. A hidden or detached card is suspended.
let suspend: (() => void) | undefined;
export function suspendDesigns() { suspend?.(); }

function designCard(variants: Design[], versions: Versions, chat: DesignChat, pick: Pick) {
  const card = h("section", { class: "design-card", "aria-label": "Design preview" });
  let active = variants.find(d => chat.design?.id === d.id) ?? variants[0];
  let view: "idle" | "code" | "run" = "idle";
  let compare: Design | undefined;
  let expanded = false;
  const side = h("aside", { class: "design-side", "aria-label": "Mockup preview" });
  let chatHost: HTMLElement | null = null;
  const modal = h("dialog", { class: "design-modal", "aria-label": "Compare designs", oncancel: () => stop() });
  const slot = h("div", null, card);
  let generation = 0;
  const button = (text: string, fn: () => void, accent = false) =>
    h("button", { class: "btn small" + (accent ? " primary" : ""), onclick: fn }, text);
  const stop = () => {
    observer.disconnect();
    hostObserver.disconnect();
    chatHost?.classList.remove("with-design");
    chatHost = null;
    document.removeEventListener("visibilitychange", hidden);
    document.removeEventListener("keydown", escape);
    if (suspend === stop) suspend = undefined;
    view = "idle"; expanded = false; compare = undefined; draw();
  };
  const hidden = () => { if (document.hidden) stop(); };
  const escape = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) { e.stopPropagation(); stop(); } };
  const hostObserver = new MutationObserver(() => {
    if (chatHost?.matches(".collapsed,.chat-minimized,.history-open")) stop();
  });
  const observer = new IntersectionObserver(entries => {
    if (!card.isConnected || entries.at(-1)?.isIntersecting === false) stop();
  });
  function open(next: typeof view) {
    if (suspend !== stop) suspendDesigns();
    suspend = stop;
    chatHost ??= slot.closest<HTMLElement>(".chat");
    if (chatHost) {
      chatHost.classList.add("with-design");
      hostObserver.observe(chatHost, { attributes: true, attributeFilter: ["class"] });
    }
    view = next;
    document.addEventListener("visibilitychange", hidden);
    document.addEventListener("keydown", escape);
    draw();
    observer.observe(card);
  }
  async function mount(d: Design, host: HTMLElement, gen: number) {
    try {
      if (view === "code") { host.append(h("pre", null, d.code)); return; }
      if (d.code.length > 200_000) throw new Error("Preview exceeds 200,000 characters. Open the source instead.");
      if (d.type === "svg") {
        const image = await vectorImage(d.code, d.title);
        if (gen === generation) host.append(image);
        return;
      }
      const source = d.type === "jsx" ? (await import("./designJsx")).jsxDocument(d.code) : d.code;
      if (gen !== generation) return;
      const frame = h("iframe", { title: d.title, referrerPolicy: "no-referrer" });
      frame.setAttribute("sandbox", "allow-scripts");
      frame.setAttribute("allow", "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'");
      // The outer frame restricts even navigations the inner document tries to
      // make to a remote URL. Both frames have opaque origins.
      const doc = previewSource(source).replaceAll("&", "&amp;").replaceAll('"', "&quot;");
      frame.srcdoc = '<meta http-equiv="Content-Security-Policy" content="frame-src about:"><style>body{margin:0}iframe{border:0;width:100%;height:100vh;display:block}</style><iframe sandbox="allow-scripts" srcdoc="' + doc + '"></iframe>';
      host.append(frame);
    } catch (e) { host.append(h("pre", null, String(e))); }
  }
  function draw() {
    const gen = ++generation;
    if (!expanded && modal.open) { modal.close(); modal.remove(); }
    if (view === "idle") {
      side.remove();
      slot.append(card);
    } else {
      if (slot.contains(card)) slot.replaceChildren(button("Close mockup preview", stop));
      if (expanded && !modal.open) {
        side.remove();
        document.body.append(modal);
        modal.append(card);
        modal.showModal();
      } else if (!expanded && !side.isConnected) {
        side.append(card);
        document.body.append(side);
      }
    }
    card.classList.toggle("is-expanded", expanded);
    const list = versions.get(active.id)!;
    const tabs = h("div", { class: "design-tabs" }, ...variants.map(d => button(d.title, () => {
      active = d; compare = undefined; if (view === "idle") open("run"); else draw();
    }, d.id === active.id)));
    const rev = h("select", { "aria-label": "Design revision", onchange: () => {
      active = list[Number(rev.value)]; compare = undefined; draw();
    } }, ...list.map(d => h("option", { value: String(d.revision - 1), selected: d === active }, "v" + d.revision)));
    const selected = chat.design?.id === active.id && chat.design.revision === active.revision;
    const tools = h("div", { class: "design-tools" }, rev,
      button(view === "run" ? "View code" : "Preview", () => open(view === "run" ? "code" : "run")),
      view === "idle" && button("View code", () => open("code")),
      iconButton("save", "Save a copy", () => exportText(active.id + "." + active.type, active.code)),
      active.type === "svg" && button("Save PNG", () => { void exportCopy(active.id, active.code, "png"); }),
      iconButton(expanded ? "screen-normal" : "screen-full", expanded ? "Collapse" : "Expand", () => {
        expanded = !expanded; compare = undefined; open(view === "idle" ? "run" : view);
      }), view !== "idle" && iconButton("close", "Stop preview", stop));
    if (view !== "idle") {
      const alternatives = [...variants.filter(d => d.id !== active.id), ...list.filter(d => d !== active)];
      if (alternatives.length) {
        const split = h("select", { "aria-label": "Compare with", onchange: () => {
          compare = alternatives[Number(split.value)]; draw();
        } }, h("option", { value: "-1" }, "Compare with…"), ...alternatives.map((d, i) =>
          h("option", { value: String(i), selected: compare === d }, d.title + " v" + d.revision)));
        tools.append(split);
      }
    }
    const stage = h("div", { class: "design-stage" });
    if (view === "idle") stage.append(h("span", null, icon("browser"), " Preview opens beside chat"));
    else for (const d of compare ? [active, compare] : [active]) {
      const pane = h("div", { class: "design-pane" });
      stage.append(pane);
      void mount(d, pane, gen);
    }
    const actions = h("div", { class: "design-tools" },
      button(selected ? "Selected · Use again" : "Use this design", () => {
        stop();
        pick(active, "Implement " + active.title + " (" + active.id + " v" + active.revision + ") in this project.");
      }, true),
      button("Request changes", async () => {
        const d = active;
        stop();
        const note = await inputBox({ title: "What should change in " + d.title + "?" });
        if (note) pick(d, "Revise " + d.id + " v" + d.revision + " in chat. " + note);
      }),
      view === "run" && button("Annotate", () => {
        if (stage.querySelector(".design-annotation")) {
          stage.querySelectorAll(".design-annotation").forEach(el => el.remove());
          return;
        }
        const designs = compare ? [active, compare] : [active];
        stage.querySelectorAll<HTMLElement>(".design-pane").forEach((pane, i) => {
          const d = designs[i];
          const overlay = h("button", { class: "design-annotation", title: "Click the area to change. Select Annotate again to cancel.",
            onclick: async (e: MouseEvent) => {
              const rect = overlay.getBoundingClientRect();
              const x = Math.round((e.clientX - rect.x) / rect.width * 100);
              const y = Math.round((e.clientY - rect.y) / rect.height * 100);
              const location = e.detail ? " at " + x + "% from the left and " + y + "% from the top of the " +
                Math.round(rect.width) + " × " + Math.round(rect.height) + " preview" : "";
              stop();
              const note = await inputBox({ title: "Feedback for " + d.title + location });
              if (note) pick(d, "Revise " + d.id + " v" + d.revision + " in chat. Feedback" + location + " — " + note);
            } }, "Click an area to comment");
          pane.append(overlay);
        });
      }));
    card.replaceChildren(tabs, tools, stage, actions);
  }
  draw();
  return slot;
}
