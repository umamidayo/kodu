import { invoke } from "@tauri-apps/api/core";
import { bus } from "./state";

type Limit = { usedPercent: number; windowDurationMins?: number | null; resetsAt?: number | null };
type Limits = { primary?: Limit | null; secondary?: Limit | null; text?: string };
type MeteredCLI = "codex" | "gemini";
export type Quota = { detail: string; remaining?: number; reset?: number; checked?: number };

export function summarizeLimits(limits: Limits, now = Date.now()): Quota {
  // Antigravity can return a human-readable report with separate model allowances.
  // Only use an unambiguous, explicitly labelled percentage for the compact meter.
  const text = limits.text?.replace(/\x1b\[[0-9;]*m/g, "").trim();
  if (text) {
    const match = text.match(/(?:^|\s)(\d{1,3}(?:\.\d+)?)\s*%\s*(remaining|left|used)\b/i);
    if (match && text.split("%").length === 2 && Number(match[1]) <= 100) {
      const value = Number(match[1]);
      return { detail: text, remaining: /^used$/i.test(match[2]) ? 100 - value : value };
    }
    return { detail: text };
  }
  const result: Quota = { detail: "" };
  const rows: string[] = [];
  for (const w of [limits.primary, limits.secondary]) {
    if (!w || !Number.isFinite(w.usedPercent) || w.usedPercent < 0) continue;
    const reset = w.resetsAt ? w.resetsAt * 1000 : 0;
    if (reset && reset <= now) continue;
    if (reset) result.reset = Math.min(result.reset ?? Infinity, reset);
    const remaining = Math.max(0, 100 - w.usedPercent);
    result.remaining = Math.min(result.remaining ?? 100, remaining);
    const mins = w.windowDurationMins;
    const period = !mins ? "" : mins % 1440 === 0 ? mins / 1440 + "d" : mins % 60 === 0 ? mins / 60 + "h" : mins + "m";
    const when = reset ? new Date(reset).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
    rows.push([period, percentLeft(remaining) + " remaining", when && "resets " + when].filter(Boolean).join(" · "));
  }
  result.detail = rows.join("\n") || "No current quota reported.";
  return result;
}

export function percentLeft(value: number) {
  return value > 0 && value < 1 ? "<1%" : Math.floor(value) + "%";
}

// One in-memory snapshot per CLI. A path change must never reuse another account's result.
type Entry = { path: string; pending?: Promise<Quota>; quota?: Quota };
const entries = new Map<MeteredCLI, Entry>();

export function cachedQuota(provider: MeteredCLI, custom: string) {
  const entry = entries.get(provider);
  const q = entry?.path === custom ? entry.quota : undefined;
  return q?.reset && q.reset <= Date.now() ? undefined : q;
}

export function checkingQuota(provider: MeteredCLI) {
  return !!entries.get(provider)?.pending;
}

export function readQuota(provider: MeteredCLI, custom: string, force = false): Promise<Quota> {
  let entry = entries.get(provider);
  if (!entry || entry.path !== custom) {
    entry = { path: custom };
    entries.set(provider, entry);
  }
  if (entry.pending) return entry.pending;
  const q = cachedQuota(provider, custom);
  if (!force && q?.checked && Date.now() - q.checked < 180_000) return Promise.resolve(q);
  entry.pending = invoke<Limits>("provider_limits", { provider, custom })
    .then(limits => summarizeLimits(limits))
    .catch((error): Quota => ({ detail: String(error) }))
    .then(result => {
      entry.pending = undefined;
      entry.quota = { ...result, checked: Date.now() };
      if (entries.get(provider) === entry) bus.emit("provider-quota", provider);
      return entry.quota;
    });
  return entry.pending;
}
