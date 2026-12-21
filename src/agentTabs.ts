// Each provider owns its interactive sign-in, history, tools and permission prompts.
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { invoke } from "@tauri-apps/api/core";
import { state, bus } from "./state";
import { h, toast, iconButton } from "./ui";
import { cleanPrompt } from "./chatHandoff";
import { relative } from "./api";
import { terminalTheme } from "./themes";
import { linkProvider } from "./termLinks";
import { attachPty, ptyReady } from "./terminal";
import { openCustomTab, setCustomTabTitle, setCustomTabTooltip, activeFile } from "./editor";
import { claudeStatus, claudeEnv, mcpConfigFile, CODEBASE_HINT, type Report } from "./claudeCode";

export const providers = {
  codex: { name: "Codex", setup: "https://developers.openai.com/codex/cli/" },
  claude: { name: "Claude Code", setup: "https://code.claude.com/docs/en/setup" },
  gemini: { name: "Gemini", setup: "https://antigravity.google/docs/getting-started/?tab=cli" },
};
export type Provider = keyof typeof providers;
export function findAgent(provider: Exclude<Provider, "claude">) {
  return invoke<{ path: string; args: string[] } | null>("agent_cli", {
    provider, custom: state.settings[`${provider}.path`] ?? "",
  });
}

interface Session {
  provider: Provider;
  root: string;
  starting: boolean;
  observer: ResizeObserver;
  tabId: string;
  pty: number;
  term: Terminal;
  fit: FitAddon;
  el: HTMLElement;
  exited: boolean;
  note: string;
  detach: () => void;
}

const sessions: Session[] = [];
let lastClaude: Session | null = null;
let seq = 0;

type Spec = Awaited<ReturnType<typeof launchSpec>>;

/** Writes startup progress into the session's terminal (rewrites the current line until `done`). */
const reporter = (s: Session): Report => (msg, done) => s.term.write(`\r\x1b[2K${msg}${done ? "\r\n" : ""}`);
const seconds = (since: number) => ((performance.now() - since) / 1000).toFixed(1);

/** Only Claude receives Kodu's MCP configuration and optional proxy settings. */
async function launchSpec({ root, provider }: Session, extra: string[], report: Report) {
  if (provider !== "claude") {
    const info = providers[provider];
    report(`Checking ${info.name}…`);
    const cli = await findAgent(provider);
    if (!cli) {
      const exe = provider === "gemini" ? "Antigravity CLI (agy.exe) or Gemini CLI" : "Codex CLI";
      throw new Error(`Couldn't find ${exe}. Set the executable in Settings → AI or install it and restart Kodu.\r\nCtrl+click for setup: ${info.setup}`);
    }
    return { ...cli, env: {}, note: cli.args[0] ?? cli.path };
  }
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
  const name = providers[s.provider].name;
  report(`Starting ${name}…`);
  const envRemove = s.provider === "claude" ? await invoke<string[]>("claude_inherited_vars") : [];
  await ptyReady();
  if (!sessions.includes(s)) return;
  s.fit.fit();
  s.pty = await invoke<number>("pty_spawn", {
    cwd: s.root, shell: spec.path, args: spec.args,
    env: { ...spec.env, FORCE_COLOR: "1" },
    envRemove,
    cols: s.term.cols || 100, rows: s.term.rows || 30,
  });
  if (!sessions.includes(s)) {
    await invoke("pty_kill", { id: s.pty });
    return;
  }
  s.exited = false;
  s.note = spec.note;
  setCustomTabTooltip(s.tabId, `${name} · ${spec.note}`);
  report(`\x1b[32m✓ Launched in ${seconds(started)} s\x1b[0m`, true);
  s.detach = attachPty(s.pty, (d) => s.term.write(d), () => {
    s.exited = true;
    void invoke("pty_kill", { id: s.pty }).catch(() => {});
    const action = s.provider === "claude" ? "continue the session" : "restart";
    s.term.write(`\r\n\x1b[90m[${name} exited. Press Enter to ${action}, or close the tab.]\x1b[0m\r\n`);
  });
}

// Never type into an authentication, trust or permissions prompt on a timer.
// Keep the text in this tab until the user sees a ready CLI prompt.
function pendingChat(s: Session, draft: string) {
  const discard = () => { bar.remove(); s.term.focus(); };
  const paste = () => {
    if (s.exited || s.starting) return toast("Wait for the CLI to start and finish signing in first.");
    const text = cleanPrompt(draft);
    // A plain terminal treats every newline as Enter.
    s.term.paste(s.term.modes.bracketedPasteMode ? text : text.replace(/\n/g, "\\n"));
    discard();
  };
  const bar = h("div", { class: "pending-chat" },
    h("span", null, "When the CLI prompt is ready, paste your chat. Press Enter to submit."),
    h("button", { class: "btn primary small", onclick: paste }, "Paste into prompt"),
    iconButton("close", "Discard pending chat", discard));
  return bar;
}

export async function openAgentSession(provider: Provider, extra: string[] = [], draft?: string) {
  const name = providers[provider].name;
  const root = state.root;
  if (!root) return toast(`Open a workspace folder before starting ${name}.`, "error");
  const tabId = `${provider}-${++seq}`;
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
  const terminalHost = h("div", { class: "agent-terminal-body" });
  const el = h("div", { class: "agent-term" }, terminalHost);
  const observer = new ResizeObserver(() => {
    if (!el.offsetParent) return;
    try {
      fit.fit();
      if (!s.exited) void invoke("pty_resize", { id: s.pty, cols: term.cols, rows: term.rows }).catch(() => {});
    } catch { /* not laid out yet */ }
  });
  const s: Session = { provider, root, observer, starting: false, tabId, pty: -1, term, fit, el, exited: true, note: "starting…", detach: () => {} };
  if (draft) el.prepend(pendingChat(s, draft));
  sessions.push(s);

  const write = (data: string) => { if (!s.exited) void invoke("pty_write", { id: s.pty, data }); };
  term.onData((data) => {
    if (s.exited) {
      if (data === "\r") void launch(s, provider === "claude" && s.pty >= 0 ? ["--continue"] : extra);
      return;
    }
    write(data);
  });
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown") return true;
    // Shift+Enter: newline in the prompt (what /terminal-setup binds in VS Code).
    if (provider === "claude" && e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); write("\x1b\r"); return false; }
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
    const label = title.trim() || name;
    const t = label.startsWith(name) ? label : `${name} · ${label}`;
    setCustomTabTitle(tabId, t, `${t}\n${s.note}`);
  });
  if (provider === "claude") el.addEventListener("focusin", () => { lastClaude = s; });

  // The tab opens before anything slow happens, so the startup steps are visible from the first click.
  await openCustomTab({ id: tabId, title: name, tooltip: `${name} · starting…`, icon: "sparkle", el, onClose: () => close(s) });
  if (!sessions.includes(s)) return;
  term.open(terminalHost);
  term.registerLinkProvider(linkProvider(term, root));
  observer.observe(terminalHost);
  requestAnimationFrame(() => { if (el.offsetParent) term.focus(); });
  await launch(s, extra);
  return s;
}

async function launch(s: Session, extra: string[]) {
  if (s.starting) return;
  s.starting = true;
  s.detach();
  const report = reporter(s);
  const started = performance.now();
  try {
    await spawn(s, await launchSpec(s, extra, report), report, started);
  } catch (err) {
    if (!sessions.includes(s)) return;
    report(`\x1b[31m✗ ${String((err as Error).message ?? err)}\x1b[0m`, true);
    report("\x1b[90mPress Enter to retry, or close the tab.\x1b[0m", true);
  } finally {
    s.starting = false;
  }
}

function close(s: Session) {
  s.observer.disconnect();
  s.detach();
  if (!s.exited) void invoke("pty_kill", { id: s.pty }).catch(() => {});
  s.term.dispose();
  sessions.splice(sessions.indexOf(s), 1);
  if (lastClaude === s) lastClaude = null;
}

/** Types text into the most recent Claude Code session (opening one if none), without sending it. */
export async function sendToClaude(text: string) {
  const available = (x: Session) => x.provider === "claude" && x.root === state.root && !x.exited;
  let s = lastClaude && available(lastClaude) ? lastClaude : sessions.find(available);
  if (!s) {
    const opened = await openAgentSession("claude");
    if (!opened || !available(opened)) return;
    s = opened;
    await new Promise((r) => setTimeout(r, 1500)); // let the prompt come up
  }
  if (!sessions.includes(s) || !available(s)) return;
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

export const inAgentTerm = (el: EventTarget | null) => !!(el as HTMLElement | null)?.closest?.(".agent-term");

bus.on("active-editor", () => {
  const current = sessions.find(s => s.el.offsetParent);
  if (current) requestAnimationFrame(() => { if (current.el.offsetParent) current.term.focus(); });
});

bus.on("settings", () => sessions.forEach((s) => { s.term.options.fontSize = state.settings["terminal.fontSize"]; }));
bus.on("theme", () => sessions.forEach((s) => { s.term.options.theme = terminalTheme(); }));
