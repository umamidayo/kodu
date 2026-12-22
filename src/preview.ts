// Web preview: shows a local site (served from the workspace) or a dev server (proxied) in an iframe,
// in an editor tab, with a console fed by a script the Rust server injects into pages.
import { invoke } from "@tauri-apps/api/core";
import { fs, join, dirname, normalize, relative, runShell } from "./api";
import { state, bus } from "./state";
import { h, icon, iconButton, clear, toast, debounce } from "./ui";
import { openCustomTab, closeDiff } from "./editor";
import { checkPreview, forgetPreviewSnapshot, type PreviewCommand } from "./previewChecks";
export { setPreviewAttachmentHandler } from "./previewChecks";

export interface PreviewLog {
  level: string;
  text: string;
  url: string;
  time: number;
}

type Source =
  | { kind: "dir"; root: string; port: number }
  | { kind: "proxy"; upstream: string; port: number }
  | { kind: "external" };

const TAB_ID = "preview";
const DEVICES: [string, number | null][] = [["Responsive", null], ["Mobile · 375", 375], ["Tablet · 768", 768], ["Laptop · 1280", 1280]];

let source: Source | null = null;
let currentUrl = "";
let title = "";
let logs: PreviewLog[] = [];
let unseenErrors = 0;
let consoleOpen = false;
let device: number | null = null;
let closing = false;

let el: HTMLElement | null = null;
let frame: HTMLIFrameElement;
let address: HTMLInputElement;
let originChip: HTMLElement;
let consoleEl: HTMLElement;
let consoleBtn: HTMLButtonElement;
let viewport: HTMLElement;
let loadingEl: HTMLElement;
let deviceSel: HTMLSelectElement;
let revision = 0;

const origin = () => (source && source.kind !== "external" ? `http://127.0.0.1:${source.port}` : "");

export function initPreview() {
  window.addEventListener("message", (e) => {
    const d = e.data;
    if (!d || d.__kodu !== 1 || !source || source.kind === "external" || e.origin !== origin()) return;
    if (d.type === "nav") {
      // Only the top page's navigation updates the address bar.
      if (e.source === frame?.contentWindow) {
        if (typeof d.url !== "string" || !d.url.startsWith(origin() + "/")) return;
        revision++;
        currentUrl = d.url;
        title = d.title ?? "";
        renderAddress();
      }
    } else if (d.type === "log") {
      logs.push({ level: d.level, text: String(d.text ?? "").slice(0, 4000), url: d.url, time: Date.now() });
      if (logs.length > 500) logs.splice(0, logs.length - 500);
      if (d.level === "error" && !consoleOpen) unseenErrors++;
      renderConsole();
    }
  });
  // Plain sites reload when their files change; dev servers do their own hot reload.
  const reloadSoon = debounce(() => reloadPreview(), 250);
  bus.on("fs-changed", (p) => {
    if (source?.kind !== "dir") return;
    const root = source.root.toLowerCase() + "\\";
    const paths = (p as { paths: string[] }).paths ?? [];
    if (paths.some((x) => x.toLowerCase().startsWith(root) && !/\\(node_modules|\.git)\\/i.test(x))) reloadSoon();
  });
}

function build() {
  frame = h("iframe", { class: "preview-frame", allow: "clipboard-read; clipboard-write; fullscreen; geolocation; camera; microphone; autoplay" });
  frame.addEventListener("load", () => { revision++; loadingEl.classList.add("hidden"); });
  address = h("input", { class: "preview-address", spellcheck: false, placeholder: "/ or http://localhost:5173" });
  address.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") navigate(address.value.trim());
    if (e.key === "Escape") { renderAddress(); address.blur(); }
  });
  originChip = h("span", { class: "preview-origin" });
  consoleBtn = h("button", { class: "icon-btn console-btn", title: "Console", onclick: () => { consoleOpen = !consoleOpen; unseenErrors = 0; renderConsole(); } }, icon("debug-console"));
  deviceSel = h("select", { class: "select", title: "Viewport width" }, ...DEVICES.map(([l, w]) => h("option", { value: String(w ?? ""), selected: w === device }, l)));
  deviceSel.addEventListener("change", () => { device = deviceSel.value ? Number(deviceSel.value) : null; applyDevice(); });
  consoleEl = h("div", { class: "preview-console hidden" });
  loadingEl = h("div", { class: "preview-loading hidden" }, icon("loading", "codicon-modifier-spin"));
  viewport = h("div", { class: "preview-viewport" }, frame, loadingEl);
  el = h("div", { class: "preview" },
    h("div", { class: "preview-bar" },
      iconButton("arrow-left", "Back", () => frame.contentWindow?.postMessage({ __koduCmd: "back" }, "*")),
      iconButton("arrow-right", "Forward", () => frame.contentWindow?.postMessage({ __koduCmd: "forward" }, "*")),
      iconButton("refresh", "Reload (Ctrl+R in preview)", () => reloadPreview(true)),
      h("div", { class: "preview-address-wrap" }, originChip, address),
      deviceSel,
      iconButton("device-camera", "Review a local preview screenshot or attach to chat", () => manualCheck("screenshot")),
      iconButton("list-tree", "Review the local page structure for chat", () => manualCheck("snapshot")),
      consoleBtn,
      iconButton("link-external", "Open in your browser", () => openExternal()),
      iconButton("close", "Close preview", () => closePreview())),
    viewport,
    consoleEl,
  );
  applyDevice();
}

function applyDevice() {
  deviceSel.value = String(device ?? "");
  frame.style.width = device ? `${device}px` : "100%";
  viewport.classList.toggle("device", !!device);
}

/** Opens `spec` (absolute file/folder path, or URL) in the preview. */
export async function openPreview(spec: string) {
  try {
    let url: string;
    if (/^https?:\/\//i.test(spec)) {
      const u = new URL(spec);
      if (u.protocol === "http:" && /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i.test(u.hostname)) {
        const port = await invoke<number>("preview_proxy", { target: spec });
        source = { kind: "proxy", upstream: `http://${u.host.replace("0.0.0.0", "localhost")}`, port };
        url = `http://127.0.0.1:${port}${u.pathname}${u.search}${u.hash}`;
      } else {
        source = { kind: "external" };
        url = spec;
      }
    } else {
      const path = normalize(spec);
      const root = await siteRoot(path);
      const port = await invoke<number>("preview_serve", { root });
      source = { kind: "dir", root, port };
      const rel = path.toLowerCase() === root.toLowerCase() ? "" : relative(root, path);
      url = `http://127.0.0.1:${port}/${rel.split("/").map(encodeURIComponent).join("/")}`;
    }
    logs = [];
    unseenErrors = 0;
    if (!el) build();
    currentUrl = url;
    show();
    load(url);
    renderAddress();
    renderConsole();
  } catch (err) {
    toast(`Couldn't open preview: ${err}`, "error");
  }
}

/** The folder to serve: the nearest folder (up to the workspace root) that has an index.html. */
async function siteRoot(path: string): Promise<string> {
  const isDir = !/\.[a-z0-9]+$/i.test(path) && (await fs.readDir(path).then(() => true).catch(() => false));
  let dir = isDir ? path : dirname(path);
  const stop = state.root ? normalize(state.root).toLowerCase() : "";
  let candidate = dir;
  while (dir.toLowerCase().startsWith(stop) && stop) {
    if (await fs.exists(join(dir, "index.html"))) candidate = dir;
    if (dir.toLowerCase() === stop) break;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return candidate;
}

function load(url: string) {
  forgetPreviewSnapshot();
  revision++;
  loadingEl.classList.remove("hidden");
  frame.src = "about:blank";
  requestAnimationFrame(() => { frame.src = url; });
}

function navigate(input: string) {
  if (!input) return;
  if (/^https?:\/\//i.test(input)) {
    if (source?.kind === "proxy" && input.toLowerCase().startsWith(source.upstream.toLowerCase())) load(origin() + input.slice(source.upstream.length));
    else void openPreview(input);
    return;
  }
  if (!source || source.kind === "external") return void openPreview(input);
  load(origin() + (input.startsWith("/") ? input : "/" + input));
}

export function reloadPreview(force = false) {
  if (!el || !source) return;
  if (force) logs.push({ level: "info", text: "— reloaded —", url: currentUrl, time: Date.now() });
  load(currentUrl || frame.src);
}

function show() {
  void openCustomTab({ id: TAB_ID, title: "Preview", icon: "globe", el: el!, onClose: () => { if (!closing) closePreview(); } });
}

export function closePreview() {
  if (!el) return;
  forgetPreviewSnapshot();
  frame.src = "about:blank";
  closing = true;
  closeDiff(TAB_ID);
  closing = false;
  el.remove();
  el = null;
  source = null;
}

function displayUrl() {
  if (!source) return "";
  if (source.kind === "external") return currentUrl;
  const o = origin();
  return currentUrl.startsWith(o) ? currentUrl.slice(o.length) || "/" : currentUrl;
}

function renderAddress() {
  if (!el) return;
  if (document.activeElement !== address) address.value = displayUrl();
  originChip.textContent = !source ? "" : source.kind === "dir" ? `📁 ${source.root.split("\\").pop()}` : source.kind === "proxy" ? source.upstream.replace(/^http:\/\//, "") : "";
  originChip.title = !source ? "" : source.kind === "dir" ? `Serving ${source.root} on ${origin()} (reloads when files change)` : source.kind === "proxy" ? `Dev server ${source.upstream}, shown through ${origin()}` : "External site (console not available)";
  originChip.classList.toggle("hidden", !originChip.textContent);
  frame.title = title;
}

function renderConsole() {
  if (!el) return;
  const errors = logs.filter((l) => l.level === "error").length;
  consoleBtn.classList.toggle("on", consoleOpen);
  consoleBtn.replaceChildren(icon("debug-console"), errors ? h("span", { class: `console-badge ${unseenErrors ? "new" : ""}` }, String(errors)) : "");
  consoleBtn.title = `Console (${errors} error${errors === 1 ? "" : "s"})`;
  consoleEl.classList.toggle("hidden", !consoleOpen);
  if (!consoleOpen) return;
  clear(consoleEl);
  const list = h("div", { class: "console-list" });
  for (const l of logs.slice(-300)) {
    list.append(h("div", { class: `console-line ${l.level}` },
      icon(l.level === "error" ? "error" : l.level === "warn" ? "warning" : "chevron-right"),
      h("span", { class: "console-text" }, l.text)));
  }
  if (!logs.length) list.append(h("div", { class: "muted small console-empty" }, source?.kind === "external" ? "The console isn't available for external sites." : "No console output yet."));
  consoleEl.append(
    h("div", { class: "console-head" },
      h("span", null, "Console"), h("span", { class: "spacer" }),
      errors ? h("button", { class: "btn small primary", title: "Send these errors to the AI agent to fix", onclick: () => fixWithAi() }, icon("sparkle"), " Fix with AI") : null,
      iconButton("clear-all", "Clear console", () => { logs = []; renderConsole(); })),
    list);
  list.scrollTop = list.scrollHeight;
}

function fixWithAi() {
  const errs = logs.filter((l) => l.level === "error").slice(-15).map((l) => l.text).join("\n");
  const where = source?.kind === "proxy" ? source.upstream + displayUrl() : displayUrl();
  bus.emit("chat-send", `The page in the preview (${where}) has these errors:\n\`\`\`\n${errs}\n\`\`\`\nFind the cause and fix it. Use preview_console with reload: true to check the fix.`);
}

function openExternal() {
  const url = source?.kind === "proxy" ? source.upstream + displayUrl() : currentUrl;
  if (/^https?:\/\/[^\s'"`$;]+$/.test(url)) void runShell(state.root ?? "C:\\", `Start-Process '${url}'`);
}

// ---- For the AI agent ----

function manualCheck(action: "screenshot" | "snapshot") {
  void previewCheck({ action }, true).catch(error => toast(String(error), "error"));
}

export async function previewCheck(command: PreviewCommand, manual = false): Promise<string> {
  if (!source || source.kind === "external" || !el || !currentUrl.startsWith(origin() + "/"))
    throw Error("Open a local workspace page or localhost dev server in Preview first.");
  const start = revision, original = source, root = state.root, startFrame = frame;
  const current = () => revision === start && source === original && state.root === root && startFrame === frame && !!el;
  return checkPreview(command, {
    frame, viewport, origin: origin(), url: previewInfo().url, current,
    resize(width) { device = width; applyDevice(); },
    show,
  }, manual);
}

export function previewInfo() {
  return { open: !!el && !!source, url: source?.kind === "proxy" ? source.upstream + displayUrl() : displayUrl(), title };
}

export function formatPreviewLogs(errorsOnly: boolean): string {
  const info = previewInfo();
  if (!info.open) return "No preview is open.";
  if (source?.kind === "external") return `Preview shows ${info.url}. Console output isn't available for external sites.`;
  const list = logs.filter((l) => !errorsOnly || l.level === "error" || l.level === "warn").slice(-80);
  const errors = logs.filter((l) => l.level === "error").length;
  const lines = list.map((l) => `[${l.level}] ${l.text.slice(0, 600)}`);
  return `Preview URL: ${info.url}${title ? ` (title: ${title})` : ""}\n${errors} error(s) in the console.\n${lines.length ? lines.join("\n") : "(no console output)"}`;
}

export function previewOpen() {
  return !!el;
}
