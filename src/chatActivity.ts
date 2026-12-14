import type { ChatMessage, ToolCall } from "./ai";
import { formatCost } from "./ai";
import { h, icon } from "./ui";

export type Tokens = { input: number; output: number; cached?: number };
type Message = ChatMessage & { inherited?: boolean; tokens?: Tokens; subs?: Record<string, Message[]> };
type Session = { id: string; messages: Message[]; cost: number; elapsed?: number };
const starts = new Map<string, number>();
export function beginTiming(id: string) { starts.set(id, performance.now()); }
export function endTiming(c: Session) {
  const start = starts.get(c.id);
  if (start !== undefined) c.elapsed = (c.elapsed ?? 0) + performance.now() - start;
  starts.delete(c.id);
}

function args(t: ToolCall) {
  try { return JSON.parse(t.function.arguments) ?? {}; } catch { return {}; }
}
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const tests = /(?:^|[\s;&|])(?:pytest|jest|vitest|mocha|playwright\s+test|(?:npm|pnpm|yarn|bun|cargo|go|dotnet|deno)\s+(?:run\s+)?test|node\s+--test|python\s+-m\s+(?:pytest|unittest))\b/i;
export function testStatus(messages: Message[], running: boolean) {
  const results = new Map(messages.filter(m => m.role === "tool").map(m => [m.tool_call_id, m.content ?? ""]));
  for (let i = messages.length - 1; i >= 0; i--) {
    for (const call of [...messages[i].tool_calls ?? []].reverse()) {
      if (!call?.function || !/^(run_command|shell_exec|Bash)$/i.test(call.function.name)) continue;
      const command = String(args(call).command ?? "");
      if (!tests.test(command)) continue;
      const result = results.get(call.id);
      const exit = result?.match(/^Exit code:\s*(-?\d+)/i);
      const label = result === undefined ? (running ? "Pending" : "Unknown")
        : /^The user declined|^Cancelled/.test(result) ? "Skipped"
        : /^Error[: ]/.test(result) ? "Failed"
        : exit ? (Number(exit[1]) === 0 ? "Passed" : "Failed") : "Unknown";
      return { label, command };
    }
  }
  return { label: "—", command: "No recognized test command in this session" };
}

export function activityUI(meter: HTMLElement, cost: HTMLElement, session: () => Session, busy: () => boolean) {
  const stat = (name: string) => h("span", { class: "usage-stat" }, icon(name), h("span"));
  const tokens = stat("symbol-numeric"), time = stat("watch"), reuse = stat("history"), test = stat("beaker");
  const stats = h("div", { class: "usage-strip" }, meter, cost, tokens, time, reuse, test);
  const preview = h("div", { class: "agent-preview hidden" });
  const open = new Set<string>();
  const toggle = h("button", { class: "preview-toggle", onclick: () => {
    const id = session().id;
    if (open.has(id)) open.delete(id); else open.add(id);
    update();
  } }, icon("eye"), "Live Preview");
  function tick() {
    const c = session();
    const start = starts.get(c.id);
    const ms = (c.elapsed ?? 0) + (start === undefined ? 0 : performance.now() - start);
    const s = Math.floor(ms / 1000);
    time.lastElementChild!.textContent = ms || start !== undefined ? Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0") : "—";
    time.title = "Agent time in this session, including tool and approval waits";
  }
  window.setInterval(() => { if (starts.has(session().id)) tick(); }, 1000);

  function update() {
    const c = session();
    tick();
    let input = 0, output = 0, cached = 0, reported = 0, known = false;
    function sum(msgs: Message[]) {
      for (const m of msgs) {
        if (m.tokens) {
          known = true;
          input += m.tokens.input;
          output += m.tokens.output;
          if (m.tokens.cached !== undefined) { cached += m.tokens.cached; reported += m.tokens.input; }
        }
        if (m.subs) Object.values(m.subs).forEach(sum);
      }
    }
    const local = c.messages.filter(m => !m.inherited);
    sum(local);
    cost.textContent = c.cost ? formatCost(c.cost) : local.length ? "—" : "$0.00";
    cost.title = "Session cost from reported usage or model pricing";
    tokens.lastElementChild!.textContent = (known ? compact.format(input + output) : "—") + " tok";
    tokens.title = known ? input.toLocaleString() + " input · " + output.toLocaleString() + " output (reported session tokens)" : "No token usage reported yet";
    reuse.lastElementChild!.textContent = (reported ? Math.round(cached / reported * 100) + "%" : "—") + " reused";
    reuse.title = reported ? cached.toLocaleString() + " cached input tokens of " + reported.toLocaleString() + " with cache data" : "No cache usage reported";
    const status = testStatus(local, busy());
    test.lastElementChild!.textContent = "Tests " + status.label;
    test.title = "Latest test command · " + status.command;
    test.dataset.status = status.label;
    const visible = open.has(c.id);
    toggle.setAttribute("aria-pressed", String(visible));
    preview.classList.toggle("hidden", !visible);
    if (!visible) return;
    const calls: ToolCall[] = [];
    const result = new Map<string, string>();
    for (let i = local.length - 1; i >= 0; i--) {
      const m = local[i];
      if (m.role === "user") break;
      if (m.role === "tool" && m.tool_call_id) result.set(m.tool_call_id, m.content ?? "");
      if (m.tool_calls) calls.unshift(...m.tool_calls.filter(Boolean));
    }
    const latest = calls.at(-1);
    const out = latest && result.get(latest.id);
    const a = latest && args(latest);
    const detail = String(a?.path ?? a?.file_path ?? a?.command ?? a?.query ?? "");
    const label = latest ? latest.function.name.replaceAll("_", " ") + "  " + detail : busy() ? "Working…" : "Activity will appear here when the agent uses a tool.";
    const snippet = String(a?.new_string ?? a?.content ?? out ?? "").slice(0, 2400);
    const sig = JSON.stringify([c.id, label, snippet, out !== undefined, busy()]);
    if (preview.dataset.sig === sig) return;
    preview.dataset.sig = sig;
    preview.replaceChildren(h("div", { class: "preview-activity" },
      icon(busy() && out === undefined ? "loading" : "terminal", busy() && out === undefined ? "codicon-modifier-spin" : ""),
      h("span", { title: label }, label)));
    if (snippet) preview.append(h("pre", null, snippet));
  }
  return { stats, preview, toggle, update };
}
