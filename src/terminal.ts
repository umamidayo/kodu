// Integrated terminal: xterm.js front end over a native pseudo-terminal (portable-pty).
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { state, bus, updateSetting } from "./state";
import { h, icon, iconButton, clear, contextMenu, toast } from "./ui";
import { terminalTheme } from "./themes";
import { linkProvider } from "./termLinks";

export interface ShellProfile {
  id: string;
  name: string;
  path: string;
  args: string[];
  icon: string;
}

interface Term {
  id: number;
  title: string;
  icon: string;
  term: Terminal;
  fit: FitAddon;
  el: HTMLElement;
  exited: boolean;
}

const terms: Term[] = [];
// Output that arrives before its terminal is registered (the shell starts writing immediately;
// ConPTY's startup cursor query must reach xterm or the shell hangs waiting for the reply).
const early = new Map<number, string[]>();
let activeTerm: Term | null = null;
let tabsEl: HTMLElement;
let bodyEl: HTMLElement;
let panelEl: HTMLElement;
let cleanup: Promise<unknown> = Promise.resolve();
let profiles: ShellProfile[] = [];
let profilesLoaded: Promise<unknown> = Promise.resolve();
/** PTYs owned by other views (Claude Code sessions): their output goes to these handlers instead of a terminal tab. */
const external = new Map<number, { data: (d: string) => void; exit: () => void }>();

/** Routes a PTY's output to `data` (flushing anything that arrived before) and its exit to `exit`. */
export function attachPty(id: number, data: (d: string) => void, exit: () => void) {
  external.set(id, { data, exit });
  for (const d of early.get(id) ?? []) data(d);
  early.delete(id);
  return () => external.delete(id);
}

/** Resolves once leftover PTYs from before a reload are cleaned up (spawn only after this). */
export const ptyReady = () => cleanup;

export function shellProfiles() {
  return profiles;
}

function defaultProfile(): ShellProfile | undefined {
  return profiles.find((p) => p.id === state.settings["terminal.defaultProfile"]) ?? profiles[0];
}

export function initTerminal(panel: HTMLElement) {
  panelEl = panel;
  tabsEl = h("div", { class: "term-tabs" });
  bodyEl = h("div", { class: "term-body" });
  panel.append(
    h("div", { class: "panel-header" },
      h("span", { class: "panel-title" }, "TERMINAL"), tabsEl, h("span", { class: "spacer" }),
      h("span", { class: "split-btn" },
        iconButton("add", "New Terminal (Ctrl+Shift+`)", () => newTerminal()),
        iconButton("chevron-down", "Choose a terminal type", (e) => profileMenu(e), "split-arrow")),
      iconButton("trash", "Kill Terminal", () => activeTerm && killTerminal(activeTerm)),
      iconButton("chevron-down", "Hide Panel (Ctrl+`)", () => bus.emit("toggle-panel", false))),
    bodyEl,
  );

  profilesLoaded = invoke<ShellProfile[]>("list_shells").then((p) => { profiles = p; bus.emit("shell-profiles"); }).catch(() => {});
  // Shells left over from before a window reload would otherwise keep running unseen.
  cleanup = invoke("pty_kill_all").catch(() => {});
  void listen<{ id: number; data: string }>("pty-data", (e) => {
    const ext = external.get(e.payload.id);
    if (ext) return ext.data(e.payload.data);
    detectServer(e.payload.id, e.payload.data);
    const t = terms.find((t) => t.id === e.payload.id);
    if (t) t.term.write(e.payload.data);
    else {
      if (!early.has(e.payload.id)) early.set(e.payload.id, []);
      early.get(e.payload.id)!.push(e.payload.data);
    }
  });
  void listen<number>("pty-exit", (e) => {
    const ext = external.get(e.payload);
    if (ext) { external.delete(e.payload); return ext.exit(); }
    const t = terms.find((t) => t.id === e.payload);
    if (t) { t.exited = true; t.term.write("\r\n\x1b[90m[Process exited. Press any key to close.]\x1b[0m"); }
  });
  new ResizeObserver(() => fitActive()).observe(bodyEl);
  bus.on("settings", () => terms.forEach((t) => { t.term.options.fontSize = state.settings["terminal.fontSize"]; }));
  bus.on("theme", () => terms.forEach((t) => { t.term.options.theme = terminalTheme(); }));
  bus.on("terminal-insert", async (text) => {
    bus.emit("toggle-panel", true);
    if (!activeTerm) await starting;
    if (activeTerm) { void invoke("pty_write", { id: activeTerm.id, data: text as string }); activeTerm.term.focus(); }
  });
  bus.on("terminal-new", (cwd) => { void newTerminal(cwd as string); });
}

// Dev servers print their address ("Local: http://localhost:5173/"); offer to open it in the preview.
const tails = new Map<number, string>();
const offered = new Set<string>();
function detectServer(id: number, data: string) {
  const text = (tails.get(id) ?? "") + data.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
  tails.set(id, text.slice(-300));
  for (const m of text.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{2,5}\/?[^\s'"<>)\]]*/gi)) {
    if (m.index! + m[0].length >= text.length) continue; // may still be arriving; wait for what follows
    const url = m[0].replace(/[.,;:]+$/, "");
    const key = `${id}|${url}`;
    if (offered.has(key)) continue;
    offered.add(key);
    toast(`Dev server running at ${url}`, "info", 20000, { label: "Open Preview", run: () => bus.emit("preview-open", url) });
  }
}

function fitActive() {
  if (!activeTerm || !panelEl.offsetParent) return;
  try {
    activeTerm.fit.fit();
    void invoke("pty_resize", { id: activeTerm.id, cols: activeTerm.term.cols, rows: activeTerm.term.rows }).catch(() => {});
  } catch {
    /* not visible yet */
  }
}

function profileMenu(e: MouseEvent) {
  const def = defaultProfile();
  contextMenu(e.clientX, e.clientY, [
    ...profiles.map((p) => ({ label: p.name + (p === def ? "  (default)" : ""), icon: p.icon, action: () => newTerminal(undefined, p.id) })),
    "-" as const,
    ...profiles.filter((p) => p !== def).map((p) => ({ label: `Make ${p.name} the default`, action: async () => { await updateSetting("terminal.defaultProfile", p.id); toast(`New terminals will open ${p.name}`, "info", 2000); } })),
  ]);
}

/** Opens a terminal in `cwd` (default: workspace root) using a shell profile id (default: the user's default). */
let starting: Promise<void> | undefined;

export async function newTerminal(cwd?: string, profileId?: string) {
  // Register the launch before showing the panel so it won't start a second shell.
  const launch = starting = startShell(cwd, profileId);
  try {
    bus.emit("toggle-panel", true);
    await launch;
  } finally {
    if (starting === launch) starting = undefined;
  }
}

async function startShell(cwd?: string, profileId?: string) {
  const dir = cwd ?? state.root ?? "C:\\";
  await profilesLoaded;
  const profile = profiles.find((p) => p.id === profileId) ?? defaultProfile();
  const term = new Terminal({
    fontFamily: state.settings.fontFamily,
    fontSize: state.settings["terminal.fontSize"],
    cursorBlink: true,
    allowProposedApi: true,
    allowTransparency: true,
    scrollback: 10000,
    theme: terminalTheme(),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const el = h("div", { class: "term-instance" });
  bodyEl.append(el);
  term.open(el);
  term.registerLinkProvider(linkProvider(term, dir));
  let id: number;
  try {
    await cleanup; // never let the startup cleanup kill this new shell
    fit.fit();
    id = await invoke<number>("pty_spawn", { cwd: dir, shell: profile?.path ?? "powershell.exe", args: profile?.args ?? [], cols: term.cols || 80, rows: term.rows || 24 });
  } catch (err) {
    term.write(`\x1b[31mFailed to start shell: ${err}\x1b[0m`);
    return;
  }
  const t: Term = { id, title: profile?.name ?? "Terminal", icon: profile?.icon ?? "terminal", term, fit, el, exited: false };
  term.onData((data) => {
    if (t.exited) { void killTerminal(t); return; }
    void invoke("pty_write", { id, data });
  });
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown") return true;
    // Ctrl+C copies when there is a selection; otherwise it is sent to the shell as SIGINT.
    if (e.ctrlKey && e.key === "c" && term.hasSelection()) { void navigator.clipboard.writeText(term.getSelection()); term.clearSelection(); return false; }
    if (e.ctrlKey && e.key === "v") {
      e.preventDefault();
      void navigator.clipboard.readText().then((text) => invoke("pty_write", { id, data: text }));
      return false;
    }
    return true;
  });
  terms.push(t);
  for (const data of early.get(id) ?? []) term.write(data);
  early.delete(id);
  activate(t);
}

function activate(t: Term) {
  activeTerm = t;
  for (const x of terms) x.el.classList.toggle("hidden", x !== t);
  renderTabs();
  requestAnimationFrame(() => { fitActive(); t.term.focus(); });
}

async function killTerminal(t: Term) {
  await invoke("pty_kill", { id: t.id }).catch(() => {});
  t.term.dispose();
  t.el.remove();
  terms.splice(terms.indexOf(t), 1);
  if (activeTerm === t) {
    activeTerm = terms[terms.length - 1] ?? null;
    if (activeTerm) activate(activeTerm);
    else bus.emit("toggle-panel", false);
  }
  renderTabs();
}

function renderTabs() {
  clear(tabsEl);
  terms.forEach((t, i) => {
    tabsEl.append(h("div", { class: `term-tab ${t === activeTerm ? "active" : ""}`, onclick: () => activate(t) },
      icon(t.icon), ` ${i + 1}: ${t.title}`,
      iconButton("close", "Kill", () => killTerminal(t))));
  });
}

/** Called when the panel becomes visible. */
export function onPanelShown() {
  if (!terms.length && !starting) void newTerminal();
  else if (activeTerm) requestAnimationFrame(() => { fitActive(); activeTerm!.term.focus(); });
}

export async function killAllTerminals() {
  for (const t of [...terms]) await killTerminal(t);
}
