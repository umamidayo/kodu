import { invoke } from "@tauri-apps/api/core";
import { bus } from "./state";

type Limit = { usedPercent: number; windowDurationMins?: number | null; resetsAt?: number | null };
type ClaudeRow = {
  kind: string; group?: string; percent: number; is_active?: boolean; resets_at?: string | null;
  scope?: { model?: { display_name?: string }; surface?: { display_name?: string } };
};
type Limits = { primary?: Limit | null; secondary?: Limit | null; text?: string; limits?: ClaudeRow[] };
type MeteredCLI = "codex" | "gemini" | "claude";
export type Quota = { detail: string; remaining?: number; reset?: number; checked?: number; warning?: string };

/** Claude's structured /usage report contains percentages used, ISO resets and
 * a server-selected active meter. Never infer quota from session token counts. */
function claudeWindows(rows: ClaudeRow[], now: number): Quota {
  const result: Quota = { detail: "" };
  const details: string[] = [];
  let shared: number | undefined;
  for (const row of rows) {
    if (!row || typeof row.kind !== "string" || !Number.isFinite(row.percent) || row.percent < 0 || row.percent > 100) continue;
    const reset = row.resets_at ? Date.parse(row.resets_at) : undefined;
    if (reset !== undefined) {
      if (!Number.isFinite(reset) || reset <= now) continue;
      result.reset = Math.min(reset, result.reset ?? Infinity);
    }
    const label = row.kind === "session" ? "Session" : row.kind === "weekly_all" ? "Weekly · all models"
      : row.kind === "weekly_scoped" ? "Weekly" : row.kind.replaceAll("_", " ");
    const left = 100 - row.percent;
    if (row.is_active === true) result.remaining = left;
    else if (row.kind === "session" || row.kind === "weekly_all") shared = Math.min(left, shared ?? 100);
    const when = reset && new Date(reset).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    details.push([label, row.scope?.model?.display_name, row.scope?.surface?.display_name,
      percentLeft(left) + " remaining", when && "resets " + when].filter(Boolean).join(" · "));
  }
  result.remaining ??= shared;
  result.detail = details.join("\n") || "Claude Code did not report an active plan window.";
  return result;
}

export function summarizeLimits(limits: Limits, now = Date.now()): Quota {
  if (Array.isArray(limits.limits)) return claudeWindows(limits.limits, now);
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

type ClaudeWindow = { used_percentage: number; resets_at?: number };
type ClaudeEvent = {
  usage_report?: { rate_limits?: { limits?: ClaudeRow[] } };
  rate_limits?: { five_hour?: ClaudeWindow; seven_day?: ClaudeWindow };
  rate_limit_info?: { status: string; resetsAt?: number };
};

/** Consume plan data only when supplied by Claude itself during a normal turn.
 * A warning alone has no documented percentage, so show its status directly. */
export function recordClaudeLimits(path: string, event: ClaudeEvent) {
  const previous = entries.get("claude");
  const entry = previous?.path === path ? previous : { path };
  const rows = event.usage_report?.rate_limits?.limits;
  const hourly = event.rate_limits?.five_hour, weekly = event.rate_limits?.seven_day;
  const info = event.rate_limit_info;
  let quota: Quota;
  if (Array.isArray(rows)) quota = claudeWindows(rows, Date.now());
  else if (hourly || weekly) {
    const window = (w: ClaudeWindow | undefined, mins: number) => w && ({
      usedPercent: w.used_percentage, windowDurationMins: mins, resetsAt: w.resets_at
    });
    quota = summarizeLimits({ primary: window(hourly, 300), secondary: window(weekly, 10080) });
  } else if (info?.status === "allowed_warning" || info?.status === "rejected") {
    const reset = info.resetsAt ? info.resetsAt * 1000 : undefined;
    const warning = info.status === "rejected" ? "Limited" : "Near limit";
    const when = reset ? " Resets " + new Date(reset).toLocaleString() + "." : "";
    quota = { warning, reset, detail: "Claude Code reported a usage limit." + when + " Refresh for plan details." };
  } else {
    if (info?.status !== "allowed" || !entry.quota?.warning) return;
    quota = { detail: "Refresh to check your Claude plan limits." };
  }
  entry.quota = { ...quota, checked: Date.now() };
  entries.set("claude", entry);
  bus.emit("provider-quota", "claude");
}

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
  if (provider === "claude" && !force) return Promise.resolve(q ?? { detail: "Refresh to check your Claude plan limits." });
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
