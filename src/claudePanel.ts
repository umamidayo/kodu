// Claude Code panel: the real `claude` terminal app in an editor tab (one session per tab), so every
// Claude Code feature works — slash commands, plan mode, /usage, /rewind, sub-agents, plugins.
// Kodu adds its token savers at launch: Headroom (env), the codebase index over MCP, Ponytail's level.
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { invoke } from "@tauri-apps/api/core";
import { state, bus } from "./state";
import { h, toast } from "./ui";
import { relative } from "./api";
import { terminalTheme } from "./themes";
import { linkProvider } from "./termLinks";
import { attachPty, ptyReady } from "./terminal";
import { openCustomTab, setCustomTabTitle, setCustomTabTooltip, activeFile } from "./editor";
import { claudeStatus, claudeEnv, mcpConfigFile, CODEBASE_HINT, type Report } from "./claudeCode";

interface Session {
  tabId: string;
  pty: number;
  term: Terminal;
  fit: FitAddon;
  el: HTMLElement;
  exited: boolean;
  /** Which token savers this session was launched with (shown in the tab tooltip). */
  note: string;
  detach: () => void;
}

const sessions: Session[] = [];
let lastFocused: Session | null = null;
let seq = 0;

type Spec = Awaited<ReturnType<typeof launchSpec>>;

/** Writes startup progress into the session's terminal (rewrites the current line until `done`). */
const reporter = (s: Session): Report => (msg, done) => s.term.write(`\r\x1b[2K${msg}${done ? "\r\n" : ""}`);
const seconds = (since: number) => ((performance.now() - since) / 1000).toFixed(1);

/** Builds the launch: claude.exe, its args (MCP index, prompt hint) and env (Headroom, Ponytail). Reports each step. */
async function launchSpec(root: string, extra: string[], report: Report) {
  report("Checking Claude Code…");
  const st = await claudeStatus(true);
  if (!st.path) throw new Error("Claude Code isn't installed. Install it (npm i -g @anthropic-ai/claude-code, or the native installer), or set its path in Settings → AI → Claude Code.");
  report(`✓ Claude Code ${st.version?.split(" ")[0] ?? ""}`.trimEnd(), true);
  const env = await claudeEnv(report);
  const mcp = await mcpConfigFile(root);
  report(mcp ? "✓ Codebase search: on (Kodu index)" : "· Codebase search: off (run Index: Build to enable it)", true);
  const ponytail = state.settings["claudeCode.ponytail"] ? `Ponytail (${state.settings["claudeCode.ponytailMode"] || "full"})` : "";
  if (ponytail) report(`✓ ${ponytail}`, true);
  const args = [...extra, ...(mcp ? ["--mcp-config", mcp, "--append-system-prompt", CODEBASE_HINT] : [])];
  const savers = [env.ANTHROPIC_BASE_URL ? "Headroom" : "", mcp ? "codebase_search" : "", ponytail].filter(Boolean);
  const note = savers.length ? `token savers: ${savers.join(", ")}` : "no token savers active (Settings → AI → Claude Code)";
  return { path: st.path, args, env, note };
}

async function spawn(s: Session, spec: Spec, report: Report, started: number) {
  report("Starting Claude Code…");
  await ptyReady();
  s.fit.fit();
  s.pty = await invoke<number>("pty_spawn", {
    cwd: state.root, shell: spec.path, args: spec.args,
    env: { ...spec.env, FORCE_COLOR: "1" },
    envRemove: await invoke<string[]>("claude_inherited_vars"),
    cols: s.term.cols || 100, rows: s.term.rows || 30,
  });
  s.exited = false;
  s.note = spec.note;
  setCustomTabTooltip(s.tabId, `Claude Code · ${spec.note}`);
  s.detach = attachPty(s.pty, (d) => s.term.write(d), () => {
    s.exited = true;
    s.term.write("\r\n\x1b[90m[Claude Code exited. Press Enter to continue the session, or close the tab.]\x1b[0m\r\n");
  });
  report(`\x1b[32m✓ Launched in ${seconds(started)} s\x1b[0m`, true);
}

/** Opens a new Claude Code session tab. `extra` are CLI args, e.g. ["--continue"]. */
export async function openClaudeSession(extra: string[] = []) {
  if (!state.root) return toast("Open a folder first: Claude Code works in the workspace folder.", "error");
  const started = performance.now();
  const tabId = `claude-${++seq}`;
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
  const el = h("div", { class: "claude-term" });
  const s: Session = { tabId, pty: -1, term, fit, el, exited: true, note: "starting…", detach: () => {} };
  sessions.push(s);

  const write = (data: string) => { if (!s.exited) void invoke("pty_write", { id: s.pty, data }); };
  term.onData((data) => {
    if (s.exited) {
      if (data === "\r") void restart(s);
      return;
    }
    write(data);
  });
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown") return true;
    // Shift+Enter: newline in the prompt (what /terminal-setup binds in VS Code).
    if (e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); write("\x1b\r"); return false; }
    // Ctrl+C copies a selection; without one it goes to Claude Code (interrupt / exit).
    if (e.ctrlKey && !e.shiftKey && e.key === "c" && term.hasSelection()) { void navigator.clipboard.writeText(term.getSelection()); term.clearSelection(); return false; }
    // Ctrl+V pastes text (bracketed); with no text on the clipboard Claude Code reads it itself (images).
    if (e.ctrlKey && !e.shiftKey && e.key === "v") {
      e.preventDefault();
      void navigator.clipboard.readText().then((t) => (t ? term.paste(t) : write("\x16"))).catch(() => write("\x16"));
      return false;
    }
    return true;
  });
  term.onTitleChange((title) => {
    const t = title.trim() || "Claude Code";
    setCustomTabTitle(tabId, t, `${t}\n${s.note}`);
  });
  el.addEventListener("focusin", () => { lastFocused = s; });

  // The tab opens before anything slow happens, so the startup steps are visible from the first click.
  await openCustomTab({ id: tabId, title: "Claude Code", tooltip: "Claude Code · starting…", icon: "sparkle", el, onClose: () => close(s) });
  term.open(el);
  term.registerLinkProvider(linkProvider(term, state.root));
  new ResizeObserver(() => {
    if (!el.offsetParent) return;
    try {
      fit.fit();
      if (!s.exited) void invoke("pty_resize", { id: s.pty, cols: term.cols, rows: term.rows }).catch(() => {});
    } catch { /* not laid out yet */ }
  }).observe(el);

  const report = reporter(s);
  try {
    const spec = await launchSpec(state.root, extra, report);
    await spawn(s, spec, report, started);
  } catch (err) {
    report(`\x1b[31m✗ ${String((err as Error).message ?? err)}\x1b[0m`, true);
    report("\x1b[90mPress Enter to retry, or close the tab.\x1b[0m", true);
  }
  lastFocused = s;
  requestAnimationFrame(() => term.focus());
}

async function restart(s: Session) {
  s.detach();
  const report = reporter(s);
  const started = performance.now();
  report("Continuing the session…", true);
  try {
    await spawn(s, await launchSpec(state.root!, ["--continue"], report), report, started);
  } catch (err) {
    report(`\x1b[31m✗ ${String((err as Error).message ?? err)}\x1b[0m`, true);
  }
}

function close(s: Session) {
  s.detach();
  if (!s.exited) void invoke("pty_kill", { id: s.pty }).catch(() => {});
  s.term.dispose();
  sessions.splice(sessions.indexOf(s), 1);
  if (lastFocused === s) lastFocused = sessions[sessions.length - 1] ?? null;
}

/** Types text into the most recent Claude Code session (opening one if none), without sending it. */
export async function sendToClaude(text: string) {
  let s = lastFocused && sessions.includes(lastFocused) && !lastFocused.exited ? lastFocused : sessions.find((x) => !x.exited);
  if (!s) {
    await openClaudeSession();
    s = sessions[sessions.length - 1];
    if (!s) return;
    await new Promise((r) => setTimeout(r, 1500)); // let the prompt come up
  }
  await openCustomTab({ id: s.tabId, title: "Claude Code", icon: "sparkle", el: s.el });
  s.term.paste(text);
  s.term.focus();
}

/** Adds the active file (or its selected lines) to the Claude prompt as an @-mention. */
export async function addSelectionToClaude() {
  const af = activeFile();
  if (!af || !state.root) return toast("Open a file first.", "error");
  const rel = relative(state.root, af.path);
  const sel = af.selection;
  const ref = sel && !sel.isEmpty()
    ? `@${rel}#L${sel.startLineNumber}${sel.endLineNumber !== sel.startLineNumber ? `-${sel.endLineNumber}` : ""} `
    : `@${rel} `;
  await sendToClaude(ref);
}

/** True when keyboard focus is inside a Claude Code session (Kodu leaves most shortcuts to it). */
export const inClaudeTerm = (el: EventTarget | null) => !!(el as HTMLElement | null)?.closest?.(".claude-term");

bus.on("settings", () => sessions.forEach((s) => { s.term.options.fontSize = state.settings["terminal.fontSize"]; }));
bus.on("theme", () => sessions.forEach((s) => { s.term.options.theme = terminalTheme(); }));
