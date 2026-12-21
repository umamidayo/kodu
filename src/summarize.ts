// Context summarization: replaces old turns with a compact summary when a chat
// outgrows the model's context window. The full history stays in the UI; only
// what is sent to the API shrinks.
import { complete, modelInfo } from "./ai";
import { state } from "./state";

/** Rough token estimate (chars/4). Corrected by real usage on the next request. */
export function estimateTokens(text: string) {
  return Math.ceil(text.length / 4);
}

/**
 * Largest prompt (system + history) we let a request grow to before compacting.
 * The model's window is NOT the right limit on its own: 1M-token models would
 * otherwise resend ~500k tokens on every agent step (and Haiku-class pricing
 * jumps above 100k-token prompts). `ai.contextMaxTokens` caps it absolutely.
 */
export function promptLimit(model: string): number {
  const info = modelInfo(model);
  const context = info?.context || 128_000;
  // Leave room for the reply inside the window (reply size is capped so a
  // 128k max-output model doesn't eat the whole budget).
  const reply = Math.min(info?.maxOutput || 8_000, 32_000);
  const windowLimit = Math.floor(context * (state.settings["ai.contextReserve"] ?? 0.6)) - reply;
  const cap = state.settings["ai.contextMaxTokens"] || 80_000;
  return Math.max(8_000, Math.min(windowLimit, cap));
}

/** Tokens we may spend on history: the prompt limit minus the system prompt. */
export function contextBudget(model: string, sys: string): number {
  return Math.max(4_000, promptLimit(model) - estimateTokens(sys));
}

export interface SummableMsg {
  role: string;
  content: string | null;
  tool_call_id?: string;
  tool_calls?: unknown[];
}

/**
 * Where the summarized range may end: the start of the last assistant tool-call
 * group. Everything before it (older groups, earlier user requests, nudges) is
 * safe to fold into a summary; everything after — the last assistant call, its
 * tool results, and any trailing message — stays verbatim so no tool call is
 * left dangling and the model keeps its immediate working context. Cutting at
 * an assistant-with-tools boundary keeps request pairing intact.
 */
export function summarizableLimit(msgs: SummableMsg[]): number {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === "assistant" && m.tool_calls?.length) return i;
    if (m.role === "user") break; // a user message after the last tool group (no groups at all)
  }
  // No tool groups: fall back to the last user message (its request stays verbatim).
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === "user") return i;
  return 0;
}

/** Builds the summarizer prompt; asks only for what the future needs to know. */
function summaryPrompt(chunk: SummableMsg[]): string {
  const transcript = chunk.map((m) => {
    const tcs = (m.tool_calls as { function: { name: string; arguments: string } }[] | undefined)
      ?.map((t) => `[tool call ${t.function.name}(${(t.function.arguments || "").slice(0, 200)})]`).join(" ") ?? "";
    return `${m.role}${tcs ? " " + tcs : ""}: ${m.content ?? ""}`;
  }).join("\n\n");
  return `Condense this software-engineering transcript for continued work. Keep: decisions made and why; every file touched and how (path:line where known); tool results still relevant (command outputs, error messages, search hits); tasks done vs pending; open questions. Drop small talk and repeated file dumps. Be specific and under 1200 words.\n\n<transcript>\n${transcript}\n</transcript>\n\nReply with ONLY the summary.`;
}

/** Cache so repeated API calls in one run don't re-summarize the same range. */
const cache = new Map<string, string>();

export function cacheKey(msgs: SummableMsg[]): string {
  return msgs.map((m) => `${m.role[0]}${m.content?.length ?? 0}`).join("|");
}

export function getCachedSummary(msgs: SummableMsg[]): string | undefined {
  const key = cacheKey(msgs);
  return cache.has(key) ? cache.get(key) : undefined;
}

/** Summarizes old turns with the edit model (non-streaming). `prev` folds an existing summary into a rolling one. */
export async function summarizeMessages(msgs: SummableMsg[], prev = ""): Promise<string | null> {
  const key = state.settings["ai.summaryModel"] + "|" + prev + "|" + cacheKey(msgs);
  const hit = cache.get(key);
  if (hit) return hit;
  const text = msgs.map((m) => (m.content ?? "")).join("\n");
  if (!text.trim() && !prev) return null;
  const out = await complete({
    model: state.settings["ai.summaryModel"],
    max_tokens: 2_000,
    messages: [{ role: "user", content: prev + summaryPrompt(msgs) }],
  });
  const summary = out.trim();
  if (!summary) return null;
  cache.set(key, summary);
  return summary;
}

/** Approximate saved tokens, for the hint line. */
export function tokensSaved(msgs: SummableMsg[]) {
  return msgs.reduce((s, m) => s + estimateTokens(m.content ?? ""), 0);
}

/**
 * Estimated tokens the given message list would consume, mirroring what
 * `apiMessages` actually sends: contents plus serialized tool-call arguments.
 */
export function estimateMessagesTokens(msgs: SummableMsg[]): number {
  return msgs.reduce((s, m) => {
    const calls = (m.tool_calls as { function: { arguments: string } }[] | undefined)
      ?.reduce((t, c) => t + estimateTokens(c.function.arguments || ""), 0) ?? 0;
    return s + estimateTokens(m.content ?? "") + calls + 4; // per-message envelope overhead
  }, 0);
}

/** The model window and Kodu's earlier compaction threshold are distinct. */
export function contextUsage(model: string, sys: string, msgs: SummableMsg[]) {
  const used = estimateTokens(sys) + estimateMessagesTokens(msgs);
  const budget = promptLimit(model);
  const capacity = modelInfo(model)?.context;
  const pct = capacity && capacity > 0 ? Math.min(100, Math.floor(used * 100 / capacity)) : null;
  return { used, budget, capacity, pct };
}
