// Dispatch by provider. Only Gateway models use the Rust API key proxy.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { state } from "./state";
import { backend } from "./providers";
import { providerRequest } from "./providerRequests";

function requireGateway() {
  if (!state.settings["ai.gatewayEnabled"]) throw new Error("Vercel Gateway is off. Choose a provider in Settings → AI.");
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  prompt_tokens_details?: { cached_tokens?: number };
  cost?: number;
}

interface AiEvent {
  id: string;
  data: string | null;
  error: string | null;
  done: boolean;
}

const streams = new Map<string, { onData: (chunk: any) => void; resolve: () => void; reject: (e: Error) => void }>();
let listening: Promise<unknown> | null = null;

function ensureListener() {
  listening ??= listen<AiEvent>("ai-event", (e) => {
    const s = streams.get(e.payload.id);
    if (!s) return;
    if (e.payload.data) {
      try {
        s.onData(JSON.parse(e.payload.data));
      } catch {
        /* ignore malformed keep-alive lines */
      }
    }
    if (e.payload.error) { streams.delete(e.payload.id); s.reject(new Error(e.payload.error)); }
    else if (e.payload.done) { streams.delete(e.payload.id); s.resolve(); }
  });
  return listening;
}

/** Streams a chat completion; `onData` receives each parsed SSE chunk. */
export async function streamChat(body: Record<string, unknown>, onData: (chunk: any) => void, signal?: AbortSignal, activity?: (stage?: string) => void): Promise<void> {
  if (signal?.aborted) return;
  if (backend(String(body.model)) !== "gateway") {
    const { delta, usage, model } = await providerRequest(body, signal, activity);
    if (!signal?.aborted) onData({ choices: [{ delta }], usage, model });
    return;
  }
  requireGateway();
  await ensureListener();
  const id = crypto.randomUUID();
  const done = new Promise<void>((resolve, reject) => streams.set(id, { onData, resolve, reject }));
  const cancel = () => {
    void invoke("ai_cancel", { id }).catch(() => {});
    streams.get(id)?.resolve();
  };
  if (signal?.aborted) { streams.delete(id); return; }
  signal?.addEventListener("abort", cancel);
  void invoke("ai_stream", { id, body: { ...body, stream: true, stream_options: { include_usage: true } } })
    .catch(err => streams.get(id)?.reject(new Error(String(err))));
  try { await done; }
  finally {
    streams.delete(id);
    signal?.removeEventListener("abort", cancel);
  }
}

/** Non-streaming completion; returns the assistant text. */
export async function complete(body: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw new Error("Cancelled");
  if (backend(String(body.model)) !== "gateway") {
    const { delta } = await providerRequest(body, signal);
    recordModelStats(String(body.model), {});
    return delta.content;
  }
  requireGateway();
  const res = await invoke<any>("ai_complete", { body });
  noteUsage(String(body.model), res?.usage);
  recordModelStats(String(body.model), { cost: costOf(String(body.model), res?.usage) });
  return res?.choices?.[0]?.message?.content ?? "";
}

// ---- Pricing, cost tracking, credits ----

const pricing = new Map<string, { input: number; output: number; cacheRead?: number }>();
let modelIds: string[] = [];
let sessionCost = 0;
const costListeners = new Set<() => void>();

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  description: string;
  context: number;
  maxOutput: number;
  released?: number; // unix seconds
  knowledge?: string;
  tags: string[];
  /** USD per token */
  input: number;
  output: number;
  cacheRead?: number;
}

const infos = new Map<string, ModelInfo>();
let modelsLoading: Promise<void> | null = null;

export function loadModels(force = false): Promise<void> {
  if (!state.settings["ai.gatewayEnabled"]) return Promise.resolve();
  if (modelsLoading && !force) return modelsLoading;
  modelsLoading = (async () => {
    try {
      const res = await invoke<any>("ai_get", { path: "/models" });
      modelIds = [];
      for (const m of res.data ?? []) {
        if (m.type && m.type !== "language") continue;
        // Batch-only variants can't be used interactively.
        if (/-batch$/.test(m.id)) continue;
        modelIds.push(m.id);
        const p = m.pricing ?? {};
        const price = { input: Number(p.input ?? 0), output: Number(p.output ?? 0), cacheRead: p.input_cache_read ? Number(p.input_cache_read) : undefined };
        pricing.set(m.id, price);
        infos.set(m.id, {
          id: m.id,
          name: m.name ?? m.id,
          provider: m.owned_by ?? m.id.split("/")[0],
          description: m.description ?? "",
          context: Number(m.context_window ?? 0),
          maxOutput: Number(m.max_tokens ?? 0),
          released: m.released ? Number(m.released) : undefined,
          knowledge: m.knowledge,
          tags: m.tags ?? [],
          ...price,
        });
      }
    } catch {
      modelsLoading = null; // offline or no key; try again next time
    }
  })();
  return modelsLoading;
}

export function availableModels() {
  return modelIds;
}

export function modelInfo(id: string): ModelInfo | undefined {
  return infos.get(id);
}

export function allModelInfos(): ModelInfo[] {
  return [...infos.values()];
}

// ---- Per-model measurements from your own usage (speed, spend) ----

export interface ModelStats {
  calls: number;
  ttftMs: number; // running average, time to first token
  tps: number; // running average, output tokens per second
  tpsN: number;
  cost: number;
}

const STATS_KEY = "kodu:modelStats";
export function allModelStats() {
  return readJson<Record<string, ModelStats>>(STATS_KEY, {});
}
function readJson<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) ?? "") as T; } catch { return fallback; }
}

export function modelStats(id: string): ModelStats | undefined {
  return readJson<Record<string, ModelStats>>(STATS_KEY, {})[id];
}

export function recordModelStats(id: string, s: { ttftMs?: number; outTokens?: number; genMs?: number; cost?: number }) {
  const all = readJson<Record<string, ModelStats>>(STATS_KEY, {});
  const cur = all[id] ?? { calls: 0, ttftMs: 0, tps: 0, tpsN: 0, cost: 0 };
  cur.calls++;
  if (s.ttftMs !== undefined) cur.ttftMs += (s.ttftMs - cur.ttftMs) / cur.calls;
  if (s.outTokens && s.genMs && s.genMs > 300 && s.outTokens > 20) {
    cur.tpsN++;
    cur.tps += (s.outTokens / (s.genMs / 1000) - cur.tps) / cur.tpsN;
  }
  cur.cost += s.cost ?? 0;
  all[id] = cur;
  try { localStorage.setItem(STATS_KEY, JSON.stringify(all)); } catch { /* quota */ }
}

// ---- Whether your account can use a model (free tier restrictions) ----

export type Access = "ok" | "restricted" | "unavailable";
const ACCESS_KEY = "kodu:modelAccess";
const ACCESS_TTL = 3 * 24 * 3600 * 1000;

export function modelAccess(id: string): Access | undefined {
  const e = readJson<Record<string, { s: Access; at: number }>>(ACCESS_KEY, {})[id];
  return e && Date.now() - e.at < ACCESS_TTL ? e.s : undefined;
}

export function setModelAccess(id: string, s: Access) {
  const all = readJson<Record<string, { s: Access; at: number }>>(ACCESS_KEY, {});
  all[id] = { s, at: Date.now() };
  try { localStorage.setItem(ACCESS_KEY, JSON.stringify(all)); } catch { /* quota */ }
}

export function accessFromError(err: unknown): Access | null {
  const msg = String(err);
  if (/free tier|RestrictedModels|top-up|paid credits/i.test(msg)) return "restricted";
  if (/404|not found|no_providers_available|unknown model/i.test(msg)) return "unavailable";
  return null;
}

/** Sends a tiny request to see whether the model works with your account (costs a tiny fraction of a cent). */
export async function checkAccess(id: string): Promise<Access> {
  requireGateway();
  let s: Access = "ok";
  try {
    await invoke<any>("ai_complete", { body: { model: id, max_tokens: 16, messages: [{ role: "user", content: "Reply with OK." }] } });
  } catch (err) {
    s = accessFromError(err) ?? "ok"; // other errors (e.g. parameter limits) still mean the model is reachable
  }
  setModelAccess(id, s);
  return s;
}

export function costOf(model: string, usage?: Usage | null): number {
  if (!usage) return 0;
  // The gateway reports the exact billed cost; fall back to list pricing otherwise.
  if (typeof usage.cost === "number") return usage.cost;
  const p = pricing.get(model);
  if (!p) return 0;
  const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
  return (usage.prompt_tokens - cached) * p.input + cached * (p.cacheRead ?? p.input) + usage.completion_tokens * p.output;
}

export function noteUsage(model: string, usage?: Usage | null) {
  const c = costOf(model, usage);
  if (c > 0) {
    sessionCost += c;
    costListeners.forEach((fn) => fn());
  }
  return c;
}

export function getSessionCost() {
  return sessionCost;
}

export function onCost(fn: () => void) {
  costListeners.add(fn);
}

export async function getCredits(): Promise<{ balance: number; used: number } | null> {
  if (!state.settings["ai.gatewayEnabled"]) return null;
  try {
    const r = await invoke<any>("ai_get", { path: "/credits" });
    return { balance: Number(r.balance), used: Number(r.total_used) };
  } catch {
    return null;
  }
}

/** Dev builds only: "Developer: Simulate First Run" makes Kodu act as if no key is set, to test onboarding. */
export const simulatingFirstRun = () => import.meta.env.DEV && localStorage.getItem("kodu:dev:simulateNoKey") === "true";
export const hasKey = async () => !simulatingFirstRun() && invoke<boolean>("ai_key_status");
export const setKey = (key: string) => invoke<void>("ai_set_key", { key });

export function formatCost(c: number) {
  if (c === 0) return "$0";
  if (c < 0.01) return `$${c.toFixed(4)}`;
  return `$${c.toFixed(2)}`;
}
