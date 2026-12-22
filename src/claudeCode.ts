// Claude Code backend for the chat: runs the `claude` CLI headless (stream-json) and maps its
// events onto Kodu's chat messages, so tool cards, checkpoints, command approval
// and plan cards all work the same as with gateway models.
//
// Token optimizations wired in here:
// - Codebase index over MCP: Kodu's own embedding index (built via the Vercel AI Gateway) is
//   served to Claude Code as `mcp__kodu__codebase_search` (one semantic search instead of many
//   Grep/Read round-trips).
// - Headroom: an optional local proxy that compresses tool output/history before it reaches the
//   API (ANTHROPIC_BASE_URL → http://127.0.0.1:<port>).
// - Ponytail: a Claude Code plugin that keeps the agent from writing more code than needed.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { state, updateSetting } from "./state";
import { fs, relative, join } from "./api";
import { toast } from "./ui";
import type { ChatMessage, ToolCall } from "./ai";
import { checkLogin } from "./providerRequests";
import { recordClaudeLimits } from "./providerQuota";
import { indexStatus } from "./indexer";

export const CLAUDE_PREFIX = "claude-code/";
export const CLAUDE_MODELS: { id: string; name: string }[] = [
  { id: "claude-code/opus", name: "Claude Code · Opus" },
  { id: "claude-code/sonnet", name: "Claude Code · Sonnet" },
  { id: "claude-code/haiku", name: "Claude Code · Haiku" },
];

export const isClaudeModel = (id: string | undefined) => !!id && id.startsWith(CLAUDE_PREFIX);
export const claudeModelName = (id: string) => CLAUDE_MODELS.find((m) => m.id === id)?.name ?? `Claude Code · ${id.slice(CLAUDE_PREFIX.length)}`;

// ---------------- Status ----------------

export interface ClaudeStatus { path: string | null; version: string | null }
let statusCache: Promise<ClaudeStatus> | null = null;

export function claudeStatus(force = false): Promise<ClaudeStatus> {
  if (!statusCache || force) {
    statusCache = invoke<ClaudeStatus>("claude_status", { custom: state.settings["claudeCode.path"] ?? "" })
      .catch(() => ({ path: null, version: null }));
  }
  return statusCache;
}

const cli = (args: string[]) => invoke<string>("claude_cli", { custom: state.settings["claudeCode.path"] ?? "", args });

// ---------------- Ponytail ----------------

const PONYTAIL = "ponytail@ponytail";

export async function ponytailInstalled(): Promise<boolean> {
  try { return /ponytail/i.test(await cli(["plugin", "list"])); } catch { return false; }
}

/** Installs (or re-enables) the Ponytail plugin for the user's Claude Code, or disables it. */
export async function setPonytail(on: boolean): Promise<void> {
  try {
    if (on) {
      if (!(await ponytailInstalled())) {
        toast("Installing the Ponytail plugin for Claude Code…", "info");
        await cli(["plugin", "marketplace", "add", "DietrichGebert/ponytail"]).catch((e) => {
          if (!/already/i.test(String(e))) throw e;
        });
        await cli(["plugin", "install", PONYTAIL]);
      } else {
        await cli(["plugin", "enable", PONYTAIL]).catch(() => undefined); // already enabled
      }
      toast("Ponytail is on for Claude Code.", "info");
    } else {
      await cli(["plugin", "disable", PONYTAIL]).catch(() => undefined);
      toast("Ponytail is off.", "info");
    }
    await updateSetting("claudeCode.ponytail", on);
  } catch (e) {
    toast(`Ponytail: ${String(e).trim().slice(0, 300)}`, "error", 9000);
  }
}

// ---------------- Headroom ----------------

export const headroomStatus = () => invoke<boolean>("headroom_status", { port: state.settings["claudeCode.headroomPort"] || 8787 });

/** Progress sink for startup: `done` ends the line; without it the line is rewritten in place. */
export type Report = (msg: string, done?: boolean) => void;

/** Env vars for Claude Code: routes through Headroom when it's enabled and reachable, sets Ponytail's level. */
export async function claudeEnv(report: Report = () => {}): Promise<Record<string, string>> {
  const env: Record<string, string> = {};
  if (state.settings["claudeCode.headroom"] && !state.settings["ai.planOnly"]) {
    const port = state.settings["claudeCode.headroomPort"] || 8787;
    const t0 = performance.now();
    const elapsed = () => ((performance.now() - t0) / 1000).toFixed(0);
    // A cold start loads Headroom's Python packages, which can take tens of seconds: show a live counter.
    const tick = () => report(`Headroom proxy: starting on port ${port}… ${elapsed()} s (a cold start can take 10–60 s)`);
    tick();
    const timer = setInterval(tick, 1000);
    try {
      const started = await invoke<boolean>("headroom_ensure", { port });
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      report(started ? `✓ Headroom proxy started in ${secs} s` : `✓ Headroom proxy already running`, true);
      env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${port}`;
      env.HEADROOM_TELEMETRY = "off";
    } catch (e) {
      report(`✗ Headroom unavailable, continuing without it: ${String(e)}`, true);
    } finally {
      clearInterval(timer);
    }
  }
  const mode = state.settings["claudeCode.ponytailMode"];
  if (state.settings["claudeCode.ponytail"] && mode) env.PONYTAIL_DEFAULT_MODE = mode;
  return env;
}

// ---------------- Config files ----------------

const HOOK_MATCHER = "Bash|PowerShell|Edit|MultiEdit|Write|NotebookEdit|ExitPlanMode|WebFetch|WebSearch|mcp__.*";

async function configDir(): Promise<string> {
  const base = join(await fs.configDir(), "claude-code");
  await fs.createDir(base).catch(() => undefined);
  return base;
}

/** MCP config serving Kodu's codebase index to Claude Code, or null when off / no index is built. */
export async function mcpConfigFile(root: string): Promise<string | null> {
  if (!state.settings["claudeCode.codebaseSearch"]) return null;
  const index = await indexStatus(root);
  if (!index?.chunks || index.model !== state.settings["ai.indexModel"]) return null;
  const exe = await invoke<string>("claude_exe");
  // One file per workspace, so sessions in different windows don't overwrite each other's root.
  const name = `mcp-${[...root.toLowerCase()].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7).toString(16)}.json`;
  const file = join(await configDir(), name);
  await fs.writeFile(file, JSON.stringify({ mcpServers: { kodu: { command: exe, args: ["--mcp-index", root] } } }, null, 2));
  return file;
}

/** System-prompt addition steering Claude Code to the semantic index when it is available. */
export const CODEBASE_HINT = "For conceptual questions about this codebase (where/how something is done), call mcp__kodu__codebase_search first: one semantic search over an embedded index instead of many Grep/Read calls. Use Grep for exact strings.";

async function configFiles(root: string): Promise<{ settings: string; mcp: string | null }> {
  const [exe, [port, token], base] = await Promise.all([
    invoke<string>("claude_exe"),
    invoke<[number, string]>("claude_bridge"),
    configDir(),
  ]);
  const settings = join(base, "settings.json");
  await fs.writeFile(settings, JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: HOOK_MATCHER, hooks: [{ type: "command", command: `"${exe}" --claude-hook ${port} ${token}`, timeout: 3600 }] }],
    },
  }, null, 2));
  return { settings, mcp: await mcpConfigFile(root) };
}

// ---------------- Tool mapping ----------------

/** Claude Code tool → the Kodu tool card that shows it (same names as Kodu's own agent). */
function mapTool(name: string, i: any, root: string): [string, Record<string, unknown>] {
  const rel = (p: unknown) => (typeof p === "string" && p ? relative(root, p) : "");
  switch (name) {
    case "Read": return ["read_file", { path: rel(i.file_path), start_line: i.offset, end_line: i.offset && i.limit ? i.offset + i.limit - 1 : undefined }];
    case "Edit": return ["edit_file", { path: rel(i.file_path), old_string: i.old_string, new_string: i.new_string, replace_all: i.replace_all }];
    case "MultiEdit": return ["edit_file", {
      path: rel(i.file_path),
      old_string: (i.edits ?? []).map((e: any) => e.old_string).join("\n…\n"),
      new_string: (i.edits ?? []).map((e: any) => e.new_string).join("\n…\n"),
    }];
    case "Write": return ["write_file", { path: rel(i.file_path), content: i.content }];
    case "NotebookEdit": return ["edit_file", { path: rel(i.notebook_path), old_string: "", new_string: i.new_source }];
    case "Bash": case "PowerShell": return ["run_command", { command: i.command, purpose: i.description }];
    case "Grep": return ["search_files", { query: i.pattern, path: rel(i.path) }];
    case "Glob": return ["find_files", { pattern: i.pattern }];
    case "LS": return ["list_dir", { path: rel(i.path) }];
    case "WebFetch": return ["web_fetch", { url: i.url }];
    case "WebSearch": return ["web_search", { query: i.query }];
    case "TodoWrite": return ["todo_write", { todos: (i.todos ?? []).map((t: any) => ({ content: t.content, status: t.status })) }];
    case "ExitPlanMode": {
      const plan = String(i.plan ?? "");
      return ["propose_plan", { title: plan.match(/^#+\s*(.+)$/m)?.[1]?.trim() || "Plan", plan }];
    }
    case "mcp__kodu__codebase_search": return ["codebase_search", i];
    default: return [name, i];
  }
}

const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const COMMAND_TOOLS = new Set(["Bash", "PowerShell"]);

// ---------------- Hooks ----------------

type Decision = "allow" | "deny";
type HookHandler = (payload: any) => Promise<{ decision: Decision; reason?: string } | null>;
/** Hook handlers of live runs, keyed by Claude session id (several chats can run at once). */
const hookHandlers = new Map<string, HookHandler>();
let hookListening = false;

function ensureHookListener() {
  if (hookListening) return;
  hookListening = true;
  void listen<{ req: number; payload: any }>("claude-hook", async (e) => {
    const { req, payload } = e.payload;
    let reply: unknown = null;
    try {
      const handler = hookHandlers.get(payload?.session_id);
      const d = handler ? await handler(payload) : null;
      if (d) reply = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: d.decision, permissionDecisionReason: d.reason ?? "" } };
    } catch (err) {
      reply = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `Kodu error: ${err}` } };
    }
    await invoke("claude_hook_reply", { req, reply });
  });
}

// ---------------- Runs ----------------

export type ClaudeMsg = ChatMessage & { replyModel?: string; reportedModel?: string; tokens?: import("./chatActivity").Tokens; reasoning?: string; cost?: number; error?: string; imageReads?: string[] };

export interface ClaudeTurn {
  root: string;
  mode: "agent" | "plan" | "ask";
  model: string;
  /** The transcript to append to (the chat's messages). */
  msgs: ClaudeMsg[];
  onImages?: (result: ClaudeMsg, images: { path: string; dataUrl: string }[]) => void;
  /** User message text (with Kodu's attached context) and images as data URLs. */
  text: string;
  images?: string[];
  /** Claude session to resume; when absent, `history` is sent as background. */
  session?: string;
  history?: string;
  signal: AbortSignal;
  render: () => void;
  activity?: (stage?: string, tool?: ToolCall) => void;
  redirected?: () => boolean;
  /** Asks the user to approve a command shown on the card with this call id. */
  approveCommand: (callId: string, command: string) => Promise<boolean>;
  /** Asks the user to approve a non-Kodu MCP tool call. */
  approveTool: (callId: string) => Promise<boolean>;
  /** Records a file's content before the agent changes it (for checkpoints). */
  track: (absPath: string, original: string | null) => Promise<void>;
  onSession: (id: string) => void;
}

const APPEND_PROMPT = [
  "Before using tools, briefly tell the user what you plan to do. Give short, concrete progress updates at milestones and before long commands. Skip repetitive narration and private reasoning.",
  "You are running inside the Kodu IDE on Windows. File edits apply immediately. Kodu handles command approvals separately.",
  "Be economical with context: read only the parts of files you need, prefer targeted searches, and avoid re-reading files you already have.",
].join(" ");

function userContent(text: string, images: string[] = []) {
  const blocks: unknown[] = [{ type: "text", text }];
  for (const url of images) {
    const m = url.match(/^data:([^;]+);base64,(.*)$/);
    if (m) blocks.push({ type: "image", source: { type: "base64", media_type: m[1], data: m[2] } });
  }
  return JSON.stringify({ type: "user", message: { role: "user", content: blocks } });
}

const resultText = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => (b?.type === "text" ? b.text : b?.type === "image" ? "[image]" : "")).join("\n") : "";

/** Runs one user turn through Claude Code, appending assistant/tool messages to `t.msgs`. */
export async function runClaudeTurn(t: ClaudeTurn): Promise<void> {
  const custom = state.settings["claudeCode.path"] ?? "";
  const turnStart = t.msgs.length;
  await checkLogin("claude");
  if (t.signal.aborted) return;
  ensureHookListener();
  const id = crypto.randomUUID();
  const [{ settings, mcp }, env] = await Promise.all([configFiles(t.root), claudeEnv()]);
  const alias = t.model.slice(CLAUDE_PREFIX.length) || "sonnet";
  const sys = mcp ? `${APPEND_PROMPT} ${CODEBASE_HINT}` : APPEND_PROMPT;
  const args = [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
    ...(alias === "default" ? [] : ["--model", alias]),
    "--permission-mode", t.mode === "plan" ? "plan" : "default",
    "--settings", settings,
    "--append-system-prompt", sys,
    ...(t.session ? ["--resume", t.session] : []),
    ...(mcp ? ["--mcp-config", mcp] : []),
    ...(t.mode === "ask" ? ["--disallowedTools", "Edit", "MultiEdit", "Write", "NotebookEdit", "Bash", "PowerShell"] : []),
  ];
  const prompt = !t.session && t.history ? `<earlier_conversation>\n${t.history}\n</earlier_conversation>\n\n${t.text}` : t.text;

  let session = t.session ?? "";
  let assistant: ClaudeMsg | null = null;
  let curMsgId = ""; // API message the current assistant UIMsg belongs to
  const partial = new Set<string>(); // message ids whose text arrived as deltas
  const blockCall = new Map<number, ToolCall>(); // content-block index → tool call (current message)
  const calls = new Map<string, { call: ToolCall; name: string }>();
  let planStop = false;
  let gotResult = false;
  let stopped = false;

  // A family name echoed back by the CLI does not resolve a version.
  const reportedId = (id: unknown) => typeof id === "string" && id && !/^(default|opus|haiku|sonnet|<synthetic>)$/.test(id) ? id : undefined;
  let sessionModel: string | undefined;
  const newAssistant = () => {
    assistant = { replyModel: t.model, reportedModel: sessionModel, role: "assistant", content: "", tool_calls: [] };
    t.msgs.push(assistant);
    blockCall.clear();
    return assistant;
  };
  const addCall = (a: ClaudeMsg, toolId: string, name: string, input: any) => {
    let entry = calls.get(toolId);
    if (!entry) {
      const call: ToolCall = { id: toolId, type: "function", function: { name: mapTool(name, {}, t.root)[0], arguments: "" } };
      (a.tool_calls ??= []).push(call);
      entry = { call, name };
      calls.set(toolId, entry);
    }
    if (input && Object.keys(input).length) entry.call.function.arguments = JSON.stringify(mapTool(name, input, t.root)[1]);
    t.activity?.(undefined, entry.call);
    return entry.call;
  };

  const hook: HookHandler = async (p) => {
    const name: string = p.tool_name ?? "";
    const input = p.tool_input ?? {};
    const callId: string = p.tool_use_id ?? "";
    if (callId && !calls.has(callId)) addCall(assistant ?? newAssistant(), callId, name, input);
    if (t.redirected?.()) return { decision: "deny", reason: "The user sent new instructions. Stop before taking another action." };
    if (EDIT_TOOLS.has(name)) {
      if (t.mode !== "agent") return { decision: "deny", reason: `${t.mode === "ask" ? "Ask" : "Plan"} mode is read-only in Kodu.` };
      const path = String(input.file_path ?? input.notebook_path ?? "");
      if (path) {
        const original = await invoke<string | null>("read_checkpoint_file", { root: t.root, path });
        await t.track(path.replace(/\//g, "\\"), original);
        t.render();
      }
      return { decision: "allow" };
    }
    if (COMMAND_TOOLS.has(name)) {
      if (t.mode !== "agent") return { decision: "deny", reason: "Commands are disabled in this mode. Ask the user to switch Kodu to Agent mode." };
      const ok = await t.approveCommand(callId, String(input.command ?? ""));
      return ok ? { decision: "allow" } : { decision: "deny", reason: "The user declined to run this command." };
    }
    if (name === "ExitPlanMode") {
      planStop = true;
      return { decision: "deny", reason: "The plan is now shown to the user in Kodu for review (they can build, edit or revise it). Stop here and wait; do not call more tools." };
    }
    if (name.startsWith("mcp__") && !name.startsWith("mcp__kodu__")) {
      const ok = await t.approveTool(callId);
      return ok ? { decision: "allow" } : { decision: "deny", reason: "The user declined this tool call." };
    }
    return { decision: "allow" }; // web tools and Kodu's own index search
  };

  const handle = (e: any) => {
    if (e.parent_tool_use_id) return; // sub-agent (Task) internals: its result card covers it
    if ((e.type === "rate_limit_event" || (e.type === "assistant" || e.type === "result") && (e.usage_report || e.rate_limits))
      && custom === (state.settings["claudeCode.path"] ?? "")) recordClaudeLimits(custom, e);
    t.activity?.();
    switch (e.type) {
      case "rate_limit_event": return;
      case "system":
        if (e.subtype === "init" && e.session_id) {
          t.activity?.("Session started");
          sessionModel = reportedId(e.model);
          session = e.session_id;
          hookHandlers.set(session, hook);
          t.onSession(session);
        }
        break;
      case "stream_event": {
        const ev = e.event ?? {};
        if (ev.type === "message_start") {
          t.activity?.("Preparing a response");
          const a = newAssistant();
          a.reportedModel = reportedId(ev.message?.model) ?? a.reportedModel;
          curMsgId = ev.message?.id ?? "";
          partial.add(curMsgId);
        } else if (ev.type === "content_block_start" && assistant && ev.content_block?.type === "tool_use") {
          blockCall.set(ev.index, addCall(assistant, ev.content_block.id, ev.content_block.name, null));
        } else if (ev.type === "content_block_delta" && assistant) {
          const d = ev.delta ?? {};
          if (d.type === "text_delta") {
            if (!assistant.content) t.activity?.("Writing reply");
            assistant.content = (assistant.content ?? "") + d.text;
          }
          else if (d.type === "thinking_delta") assistant.reasoning = (assistant.reasoning ?? "") + d.thinking;
        }
        break;
      }
      case "assistant": {
        const m = e.message ?? {};
        const same = !!assistant && !!m.id && m.id === curMsgId;
        const a = same ? assistant! : newAssistant();
        a.reportedModel = reportedId(m.model) ?? a.reportedModel;
        curMsgId = m.id ?? "";
        const full = !partial.has(curMsgId); // no deltas: take text from the complete blocks
        for (const b of m.content ?? []) {
          if (b.type === "tool_use") addCall(a, b.id, b.name, b.input ?? {});
          else if (full && b.type === "text") a.content = (a.content ?? "") + b.text;
          else if (full && b.type === "thinking" && b.thinking) a.reasoning = (a.reasoning ?? "") + b.thinking;
        }
        break;
      }
      case "user": {
        t.activity?.("Reviewing tool results");
        for (const b of Array.isArray(e.message?.content) ? e.message.content : []) {
          if (b?.type !== "tool_result") continue;
          let out = resultText(b.content);
          if (b.is_error) out = out.startsWith("Error") ? out : `Error: ${out}`;
          const result: ClaudeMsg = { role: "tool", tool_call_id: b.tool_use_id, content: out };
          t.msgs.push(result);
          const entry = calls.get(b.tool_use_id);
          if (!b.is_error && entry?.name === "Read" && Array.isArray(b.content)) {
            const path = JSON.parse(entry.call.function.arguments || "{}").path;
            const images = b.content.filter((part: any) => part?.type === "image" && part.source?.type === "base64"
              && /^image\/(png|jpe?g|gif|webp)$/.test(part.source.media_type) && typeof part.source.data === "string")
              .map((part: any) => ({ path: path || "Image", dataUrl: "data:" + part.source.media_type + ";base64," + part.source.data }));
            if (images.length) {
              result.imageReads = images.map((image: { path: string }) => image.path);
              t.onImages?.(result, images);
            }
          }
          if (planStop && entry?.name === "ExitPlanMode") {
            // The plan card is up; end the turn instead of letting the model carry on.
            result.content = "Plan shown to the user for review.";
            stopped = true;
            void invoke("claude_cancel", { id });
          }
        }
        assistant = null;
        if (!stopped && t.redirected?.()) {
          stopped = true;
          void invoke("claude_cancel", { id });
        }
        break;
      }
      case "result": {
        gotResult = true;
        if (e.session_id) t.onSession(e.session_id);
        const last = t.msgs.slice(turnStart).findLast(m => m.role === "assistant");
        const models = Object.keys(e.modelUsage ?? {});
        if (last && !last.reportedModel && models.length === 1 && models[0].startsWith("claude-"))
          last.reportedModel = models[0];
        if (last && e.usage && typeof e.usage.input_tokens === "number") {
          const u = e.usage;
          last.tokens = {
            input: u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
            output: u.output_tokens ?? 0, cached: u.cache_read_input_tokens,
          };
        }
        if (e.is_error && e.subtype !== "success") {
          const target = last ?? newAssistant();
          target.error = String(e.result || e.subtype || "Claude Code failed");
        } else if (e.is_error && e.result && last) {
          last.error = String(e.result);
        }
        break;
      }
    }
    t.render();
  };

  await new Promise<void>((resolve, reject) => {
    const unlisteners: (() => void)[] = [];
    const done = (err?: Error) => {
      unlisteners.forEach((u) => u());
      if (session) hookHandlers.delete(session);
      t.signal.removeEventListener("abort", onAbort);
      err ? reject(err) : resolve();
    };
    const onAbort = () => { stopped = true; void invoke("claude_cancel", { id }); };
    t.signal.addEventListener("abort", onAbort);
    Promise.all([
      listen<{ id: string; line: string }>("claude-line", (ev) => {
        if (ev.payload.id !== id) return;
        try { handle(JSON.parse(ev.payload.line)); } catch { /* non-JSON noise */ }
      }),
      listen<{ id: string; code: number | null; stderr: string }>("claude-exit", (ev) => {
        if (ev.payload.id !== id) return;
        const { code, stderr } = ev.payload;
        if (!gotResult && !stopped && code !== 0) {
          const msg = stderr.trim().split("\n").slice(-6).join("\n") || `Claude Code exited with code ${code}`;
          done(new Error(/login|auth|credential/i.test(msg) ? `${msg}\n\nRun \`claude\` once in a terminal and use /login to sign in.` : msg));
        } else done();
      }),
    ]).then((us) => {
      unlisteners.push(...us);
      return invoke("claude_run", { id, custom, cwd: t.root, args, input: userContent(prompt, t.images), env });
    }).catch((e) => done(new Error(String(e))));
  });

  // Drop empty assistant shells (e.g. redacted thinking-only messages).
  for (let i = t.msgs.length - 1; i >= turnStart; i--) {
    const m = t.msgs[i];
    if (m.role === "assistant" && !m.content && !m.tool_calls?.length && !m.reasoning && !m.error && !m.cost) t.msgs.splice(i, 1);
    else if (m.role === "assistant" && !m.tool_calls?.length) delete m.tool_calls;
  }
}

/** Plain-text recap of earlier turns, for a chat that has no Claude session yet. */
export function historyText(msgs: { role: string; content: string | null; display?: string }[], max = 30_000): string {
  const parts: string[] = [];
  for (const m of msgs) {
    if (m.role === "user") parts.push(`User: ${m.display ?? m.content ?? ""}`);
    else if (m.role === "assistant" && m.content) parts.push(`Assistant: ${m.content}`);
  }
  let s = parts.join("\n\n");
  if (s.length > max) s = "…" + s.slice(-max);
  return s;
}
