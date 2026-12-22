import type { ChatMessage, ToolCall } from "./ai";
import type { LogRef } from "./chatLogs";

export interface EvidenceFields {
  logRef?: LogRef;
  logStats?: LogStats | null;
  manualCheck?: "confirmed" | "issue";
}
export type EvidenceMessage = ChatMessage & EvidenceFields & { subs?: Record<string, EvidenceMessage[]> };
type LogStats = { counts?: Counts; diagnostics?: string };
type Counts = { passed: number; failed: number; skipped: number };
export const shellTool = /^(run_command|shell_exec|Bash|PowerShell)$/i;
const tests = /(?:^|[\s;&|])(?:pytest|jest|vitest|mocha|playwright\s+test|(?:npm|pnpm|yarn|bun|cargo|go|dotnet|deno)\s+(?:run\s+)?test|node(?:\s+--[\w-]+)*\s+--test|python\s+-m\s+(?:pytest|unittest))\b/i;
const build = /\b(?:(?:cargo|dotnet|go|vite|next|npm|pnpm|yarn|bun)\s+(?:run\s+)?build|msbuild|cmake\s+--build)\b/i;
const check = /\b(?:tsc|eslint|clippy|cargo\s+check|typecheck|lint)\b/i;
const edits = /^(edit_file|write_file|delete_file)$/;

function args(t: ToolCall) {
  try { return JSON.parse(t.function.arguments) ?? {}; } catch { return {}; }
}

/** Only parse runner summary lines, never individual test names or chat text. */
export function testCounts(output: string): Counts | undefined {
  let found = false;
  const counts = { passed: 0, failed: 0, skipped: 0 };
  for (const line of output.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/)) {
    const node = line.match(/^\s*[#ℹ]\s+(pass|fail|skipped)\s+(\d+)\s*$/);
    if (node) {
      counts[node[1] === "pass" ? "passed" : node[1] === "fail" ? "failed" : "skipped"] += Number(node[2]);
      found = true;
      continue;
    }
    // Cargo emits one line per suite. Jest and Vitest also print similar
    // summaries for files and suites, so only accept their Tests line.
    if (!/^\s*(?:test result: (?:ok|FAILED)\.|Tests:?\s+|=+\s*\d+ |\d+ (?:passed|failed|skipped)\b)/i.test(line)) continue;
    for (const m of line.matchAll(/(\d+) (passed|failed|ignored|skipped|errors?)\b/g)) {
      counts[m[2] === "passed" ? "passed" : /failed|error/.test(m[2]) ? "failed" : "skipped"] += Number(m[1]);
      found = true;
    }
  }
  return found ? counts : undefined;
}

/** Capture counts before storage and model-context truncation can hide them. */
export function logStats(name: string, output: string): LogStats | null | undefined {
  if (shellTool.test(name) || name === "job_read") {
    const counts = testCounts(output.split("\n\n[PostToolUse hook]", 1)[0]);
    return counts ? { counts } : null; // avoid re-scanning long logs on every activity update
  }
  if (name === "get_problems" || (edits.test(name) && output.includes("\n\nNew problems in this file"))) {
    const issues = [...output.matchAll(/^.+:\d+:\d+ (error|warning|info): /gm)];
    if (issues.length) {
      const list = ["error", "warning", "info"].flatMap(type => {
        const n = issues.filter(m => m[1] === type).length;
        return n ? [n + " " + type + (n === 1 || type === "info" ? "" : "s")] : [];
      });
      const more = output.match(/… and (\d+) more/);
      if (more) list.push(more[1] + " more");
      return { diagnostics: list.join(" · ") };
    }
  }
}

type Status = "Passed" | "Failed" | "Skipped" | "Pending" | "Unknown" | "Observed" | "Timed out";
export type Evidence = {
  kind: string; label: string; status: Status; result?: EvidenceMessage;
  exit?: number; counts?: Counts; info?: string; path?: string;
};

export function evidenceFor(call: ToolCall, result?: EvidenceMessage, live = false): Evidence | undefined {
  const name = call.function.name;
  if (!shellTool.test(name) && !edits.test(name) && !["job_read", "job_start", "get_problems", "open_preview", "app_check"].includes(name) && !name.startsWith("preview_")) return;
  const a = args(call);
  const output = result?.content ?? "";
  const stats = result?.logStats === undefined ? logStats(name, output) : result.logStats;
  const status: Status = !result ? (live ? "Pending" : "Unknown")
    : /^(?:Error:\s*)?(?:(?:The )?user declined|Window action declined|Blocked by|Cancelled|Interrupted|Skipped because)/i.test(output) ? "Skipped"
    : /^Error[: ]/i.test(output) ? "Failed"
    : /^The command hit the .*? timeout/i.test(output) ? "Timed out"
    : "Observed";
  if (shellTool.test(name) || name.startsWith("job_")) {
    const job = name === "job_read" && output.match(/^Job \d+ \((running|exited with code (-?\d+|\?))\): ([^\n]*)/);
    const label = String((job && job[3]) || a.command || ("Job " + a.id));
    const code = job ? job[2] : output.match(/^Exit code:\s*(-?\d+)/i)?.[1];
    const exit = code && code !== "?" ? Number(code) : undefined;
    const kind = /(?:^|[^a-z])synthetic(?:[^a-z]|$)|testsrc\d?=|(?:^|\s)-f\s+lavfi\b/i.test(label) ? "Synthetic"
      : /\bplaywright\s+test\b/i.test(label) ? "Browser tests"
      : tests.test(label) || stats?.counts ? "Tests" : build.test(label) ? "Build" : check.test(label) ? "Checks" : "Command";
    return { kind, label, result, exit, counts: stats?.counts,
      status: status !== "Observed" ? status
        : stats?.counts?.failed || (exit !== undefined && exit !== 0) ? "Failed"
        : exit === 0 ? "Passed"
        : (job && job[1] === "running") || name === "job_start" ? "Pending" : "Unknown" };
  }
  if (name === "get_problems" || edits.test(name)) {
    if (edits.test(name) && !stats?.diagnostics) return;
    const unavailable = output.startsWith("Diagnostics unavailable");
    const info = stats?.diagnostics || (unavailable ? "Unavailable" : /^No problems found/.test(output) ? "None reported" : "");
    return { kind: "Diagnostics", label: String(a.path || "Open files") + (a.severity && a.severity !== "all" ? " · " + a.severity : ""),
      info, path: typeof a.path === "string" ? a.path : undefined, result,
      status: unavailable ? "Unknown" : /\berrors?\b/.test(info) ? "Failed" : status };
  }
  const errors = output.match(/\n(\d+) error\(s\) in the console\./)?.[1];
  const dimensions = output.match(/^Preview \w+ at (\d+ × \d+)/)?.[1];
  return { kind: name === "app_check" ? "Desktop" : "Browser",
    label: String(a.action || a.target || name.replaceAll("_", " ")) + (a.action && typeof a.target === "number" ? " #" + a.target : ""), result,
    info: errors ? errors + " console error" + (errors === "1" ? "" : "s") : dimensions,
    status: Number(errors) > 0 ? "Failed" : /^(?:No preview|Preview shows .+Console output isn't available)/.test(output) ? "Unknown" : status };
}

export function turnEvidence(messages: EvidenceMessage[], results: Map<string, EvidenceMessage>): { rows: Evidence[]; edited: boolean } {
  const rows: Evidence[] = [];
  let edited = false;
  for (const m of messages) {
    for (const call of m.tool_calls ?? []) {
      const result = results.get(call.id);
      if (edits.test(call.function.name) && result && !/^(Error|Cancelled|Blocked|Interrupted)/.test(result.content ?? "")) edited = true;
      const row = evidenceFor(call, result);
      if (row) rows.push(row);
      const sub = m.subs?.[call.id];
      if (sub) {
        const nested = turnEvidence(sub, new Map(sub.filter(s => s.role === "tool").map(s => [s.tool_call_id!, s])));
        rows.push(...nested.rows);
        edited ||= nested.edited;
      }
    }
  }
  return { rows, edited };
}

export function testStatus(messages: EvidenceMessage[], running: boolean) {
  const results = new Map<string, EvidenceMessage>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") results.clear();
    if (m.role === "tool" && m.tool_call_id) results.set(m.tool_call_id, m);
    for (const call of [...messages[i].tool_calls ?? []].reverse()) {
      if (!call?.function || (!shellTool.test(call.function.name) && call.function.name !== "job_read")) continue;
      const command = String(args(call).command ?? "");
      if (call.function.name !== "job_read" && !tests.test(command)) continue;
      const row = evidenceFor(call, results.get(call.id), running);
      if (row && tests.test(row.label)) return { label: row.status, command: row.label };
    }
  }
  return { label: "—", command: "No recognized test command in this session" };
}
