// Run with node --test scripts/test-chat-evidence.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = name => readFileSync(new URL("../src/" + name + ".ts", import.meta.url), "utf8");
const compile = text => ts.transpile(text, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 });
function load(name, deps = {}) {
  const exports = {};
  new Function("exports", "require", compile(source(name)))(exports, id => deps[id]);
  return exports;
}
const evidence = load("chatEvidence");
const logs = load("chatLogs");
const call = (name, args = {}, id = "one") => ({ id, function: { name, arguments: JSON.stringify(args) } });
const assistant = (...calls) => ({ role: "assistant", tool_calls: calls, content: "" });
const output = (content, id = "one") => ({ role: "tool", tool_call_id: id, content });

test("runner totals cover Node, Cargo, Jest, Vitest and pytest without counting suites or files twice", () => {
  assert.deepEqual(evidence.testCounts("ℹ pass 32\nℹ fail 2\nℹ skipped 1"), { passed: 32, failed: 2, skipped: 1 });
  assert.deepEqual(evidence.testCounts(
    "test result: ok. 44 passed; 0 failed; 30 ignored; 0 measured; 4 filtered out\n" +
    "test result: FAILED. 2 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out"
  ), { passed: 46, failed: 1, skipped: 30 });
  assert.deepEqual(evidence.testCounts("Test Suites: 1 passed\nTests: 1 skipped, 2 passed"), { passed: 2, failed: 0, skipped: 1 });
  assert.deepEqual(evidence.testCounts("Test Files 1 passed\n  Tests \x1b[32m3 passed\x1b[0m | 1 skipped (4)"), { passed: 3, failed: 0, skipped: 1 });
  assert.deepEqual(evidence.testCounts("=== 1 failed, 5 passed, 3 skipped in 0.2s ==="), { passed: 5, failed: 1, skipped: 3 });
  assert.equal(evidence.testCounts("The assistant reported 45 passed."), undefined);
});

test("a skipped, interrupted, failed or unreported command cannot turn into a pass", () => {
  const t = call("shell_exec", { command: "node --experimental-strip-types --test scripts/test-*.mjs" });
  for (const [text, status] of [
    ["The user declined to run this command.", "Skipped"],
    ["Interrupted (the window was reloaded).", "Skipped"],
    ["The command hit the 120s timeout and is still running", "Timed out"],
    ["Exit code: 7\nfailed to execute", "Failed"],
    ["Exit code: 0\n# pass 1\n# fail 1", "Failed"],
    ["Exit code: ?\n# pass 3", "Unknown"],
    ["Exit code: 0\n# pass 3", "Passed"]
  ]) {
    assert.equal(evidence.testStatus([assistant(t), output(text)], false).label, status);
  }
  const reused = [assistant(t), output("Exit code: 0"), { role: "user" }, assistant(t)];
  assert.equal(evidence.testStatus(reused, true).label, "Pending");
  assert.equal(evidence.evidenceFor(call("Bash", { command: "cargo test" }), output("all tests passed")).status, "Unknown");
  const job = evidence.evidenceFor(call("job_read", { id: 9 }), output("Job 9 (exited with code 3): npm run build\nfailure"));
  assert.deepEqual([job.kind, job.label, job.exit, job.status], ["Build", "npm run build", 3, "Failed"]);
});

test("synthetic, browser, native and diagnostic records stay separate from user confirmation", () => {
  const calls = [
    call("run_command", { command: "ffmpeg -f lavfi -i testsrc=duration=1 synthetic.png" }),
    call("preview_check", { action: "screenshot" }, "two"),
    call("app_check", { action: "snapshot" }, "three"),
    call("preview_console", {}, "four"),
    call("get_problems", { path: "src/test.ts" }, "five"),
    call("edit_file", { path: "app.ts" }, "six")
  ];
  const results = ["Exit code: 0", "Preview screenshot at 375 × 700", "Window active", "Preview URL: local\n2 error(s) in the console.",
    "src/test.ts:3:1 error: missing\nsrc/test.ts:5:1 warning: any\n… and 3 more", "Edited app.ts."];
  const m = { ...assistant(...calls), content: "The user confirmed everything." };
  const { rows, edited } = evidence.turnEvidence([m], new Map(calls.map((c, i) => [c.id, output(results[i], c.id)])));
  assert.equal(edited, true);
  assert.equal(m.manualCheck, undefined);
  assert.deepEqual(rows.map(r => [r.kind, r.status]), [
    ["Synthetic", "Passed"], ["Browser", "Observed"], ["Desktop", "Observed"], ["Browser", "Failed"], ["Diagnostics", "Failed"]
  ]);
  assert.equal(rows[1].info, "375 × 700");
  assert.equal(rows[4].info, "1 error · 1 warning · 3 more");
  assert.equal(evidence.evidenceFor(calls[2], output("Error: Window action declined.")).status, "Skipped");
  const sub = [assistant(call("get_problems")), output("No problems found in open files.")];
  const nested = evidence.turnEvidence([{ ...assistant(call("spawn_agent")), subs: { one: sub } }], new Map());
  assert.equal(nested.rows[0].info, "None reported");
});

test("model compaction and history reload retain a bounded log link and counts without sending local metadata", async () => {
  const agent = source("agent");
  const section = (start, end) => agent.slice(agent.indexOf(start), agent.indexOf(end, agent.indexOf(start)));
  const deps = {
    state: { root: "project", settings: {} }, summarizedView: view => ({ view, covers: 0 }),
    chat: { id: "test" }, chats: [], emptyTabs: new Set(), store: { set: (key, value) => saved.set(key, JSON.stringify(value)) },
    chatsKey: () => "chats", lastChatKey: () => "last", historyWorkspace: "chats",
    historyFiles: { save: (key, value) => saved.set(key, JSON.stringify(value)) }
  };
  const saved = new Map();
  const fn = new Function(...Object.keys(deps), compile(
    section("function cap(", "function inRoot(") +
    section("function apiMessages(", "/** Token estimate of a request") +
    section("function saveChats(", "export function newChat(")
  ) + "\nreturn { compactMessages, apiMessages, saveChats };")(...Object.values(deps));
  const full = "Exit code: 0\n" + "x".repeat(10_000) + "\n# pass 14\n" + "y".repeat(10_000);
  const result = { ...output(full), logRef: [123, "uuid"], logStats: evidence.logStats("shell_exec", full) };
  const t = call("shell_exec", { command: "node --test" });
  const msgs = [assistant(t), result, assistant(), assistant(), { ...assistant(), manualCheck: "confirmed" }];
  const view = await fn.compactMessages(msgs, "", "", {});
  assert.doesNotMatch(JSON.stringify(fn.apiMessages(view, "", false)), /logRef|logStats|manualCheck|uuid|# pass 14/);
  deps.chat.messages = msgs;
  deps.chats.push(deps.chat);
  fn.saveChats(deps.chat);
  const chat = JSON.parse(saved.get("chats"));
  assert.deepEqual(chat.messages[1].logRef, [123, "uuid"]);
  assert.equal(evidence.evidenceFor(t, chat.messages[1]).counts.passed, 14);
  assert.equal(chat.messages.at(-1).manualCheck, "confirmed");
  assert.equal(logs.retainLog("project", "short"), undefined);
  const bounded = logs.boundedLog("start" + "s".repeat(200_000) + "end");
  assert.ok(bounded.length <= 96_000 && bounded.startsWith("start") && bounded.endsWith("end"));
  assert.equal(logs.boundedLog(bounded), bounded);
  assert.match(bounded, /characters omitted/);
});

test("diagnostics compare Monaco markers with workspace-relative paths and propagate read failures", async () => {
  const path = "G:\\project\\src\\test.ts";
  const monaco = {
    MarkerSeverity: { Error: 8, Warning: 4 }, Uri: { file: p => p },
    editor: { getModel: () => ({}), getModelMarkers: () => [
      { resource: { fsPath: path }, message: "missing", startLineNumber: 3, startColumn: 1, severity: 8 }
    ] }
  };
  const editor = { monaco, getFileContent: async () => "" };
  const probs = load("problems", { "./editor": editor, "./api": load("api"), "./state": { state: { root: "G:\\project" } } });
  assert.match(await probs.getProblems({ path }), /src\/test.ts:3:1 error: missing/);
  assert.match(await probs.getProblems({ path: "file.rs" }), /unavailable/);
  editor.getFileContent = async () => { throw new Error("unreadable"); };
  await assert.rejects(probs.getProblems({ path }), /unreadable/);
});

test("manual outcome is explicit and reversible, logs load lazily as text with a labeled fallback", async () => {
  const elements = [];
  function h(tag, props, ...children) {
    const el = { tag, ...props, dataset: {}, children, get childElementCount() { return children.length; },
      append(child) { children.push(child); } };
    elements.push(el);
    return el;
  }
  let saved = 0, reads = 0;
  const view = load("chatEvidenceView", { "./ui": { h, icon: name => name }, "./chatEvidence": evidence,
    "./chatLogs": { readLog: async (workspace, ref) => {
      assert.equal(workspace, "root");
      assert.deepEqual(ref, [1, "ref"]);
      return ++reads === 1 ? "<script>not executable</script>" : undefined;
    } } });
  const m = assistant(call("shell_exec", { command: "npm test" }));
  const result = { ...output("Exit code: 0\nexcerpt"), logRef: [1, "ref"] };
  const card = view.verificationCard("root", [m], new Map([["one", result]]), assert.fail, () => saved++);
  assert.equal(card.childElementCount, 1);
  card.open = true;
  card.ontoggle();
  const select = elements.find(el => el.tag === "select");
  assert.equal(select.value, "");
  for (const choice of ["confirmed", "issue", ""]) {
    select.value = choice;
    select.onchange();
    assert.equal(m.manualCheck, choice || undefined);
  }
  assert.equal(saved, 3);
  assert.equal(reads, 0);
  const link = elements.find(el => el.class === "tool-log");
  link.open = true;
  await link.ontoggle();
  assert.equal(link.children[1].textContent, "<script>not executable</script>");
  const fallback = view.logPanel("root", result);
  fallback.open = true;
  await fallback.ontoggle();
  assert.match(fallback.children[1].textContent, /unavailable.*\n\nExit code: 0\nexcerpt/);
});
