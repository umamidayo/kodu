import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { startProgress, advance, describeProgress, actionLabel, commandTimeout, shellSeconds } from "../src/turnProgress.ts";
import { SubagentRuns } from "../src/subagentRuns.ts";

test("progress distinguishes silent providers, commands and decisions", () => {
  const p = startProgress(0);
  advance(p, "request", "Waiting for Codex", 480000, 1000);
  assert.equal(describeProgress(p, 0, 20000).detail, "");
  assert.match(describeProgress(p, 0, 22000).detail, /0:21 .*8:00/);
  advance(p, "approval", "Waiting for input", undefined, 30000);
  assert.equal(describeProgress(p, 0, 600000).detail, "");
  advance(p, "tool", "Testing", 120000, 600000);
  assert.deepEqual(describeProgress(p, 0, 608000), {
    label: "Testing", detail: "0:08 / 2:00 command limit", elapsed: "10:08",
  });
  const command = command => ({ function: { name: "run_command", arguments: JSON.stringify({ command }) } });
  assert.equal(actionLabel(command("npm test --secret=foo")), "Running npm");
  assert.doesNotMatch(actionLabel(command("$ErrorActionPreference='stop'; more")), /ErrorAction/);
  assert.equal(shellSeconds(undefined), 120);
  assert.equal(shellSeconds(2000), 900);
  assert.match(commandTimeout("shell_exec", 45, ""), /45s timeout.*fresh session/);
  assert.match(commandTimeout("run_command", 15, "partial"), /may still be running.*\npartial/);
});

test("subagent Stop is scoped, Continue gets a fresh signal, parent cancellation still wins", async () => {
  const jobs = new SubagentRuns();
  const parent = new AbortController();
  const a = [], b = [];
  const work = signal => new Promise(resolve => signal.addEventListener("abort", () => resolve("late")));
  const run = key => jobs.run(key, parent.signal, work, () => {});
  const first = run(a), second = run(b);
  jobs.stop(a);
  assert.equal(await first, undefined);
  assert.equal(jobs.state(b), "Running");
  const resumed = await jobs.run(a, parent.signal, async signal => !signal.aborted && "continued", () => {});
  assert.equal(resumed, "continued");
  let started = false;
  const waiting = jobs.run(a, parent.signal, async () => { started = true; }, () => {}, second);
  assert.equal(jobs.state(a), "Waiting");
  jobs.stop(a);
  parent.abort();
  await Promise.all([waiting, second]);
  assert.equal(started, false);
  assert.equal(jobs.state(a), undefined);
  assert.equal(jobs.state(b), undefined);
});

function noticeFixture() {
  const settings = Object.fromEntries(["windowsNotifications", "taskbarBadge", "notifyOnDecision", "notifyOnFinish"].map(k => ["ai." + k, true]));
  const view = { id: "one", focus: true, collapsed: false, hidden: false };
  const document = { hasFocus: () => view.focus, get hidden() { return view.hidden; }, addEventListener() {} };
  const calls = [], opened = [];
  const events = {};
  const deps = {
    "./state": { state: { settings }, bus: { on: (name, cb) => events[name] = cb } },
    "./ui": { toast: () => assert.fail("unexpected fallback") },
    "@tauri-apps/api/core": { invoke: async (cmd, opts) => calls.push([cmd, opts]) },
    "@tauri-apps/api/event": { listen: async (name, cb) => events[name] = cb },
  };
  const code = ts.transpile(readFileSync(new URL("../src/chatNotices.ts", import.meta.url), "utf8"), {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  });
  const api = {};
  new Function("exports", "require", "document", "window", "MutationObserver", code)(
    api, name => deps[name], document, { addEventListener: (name, cb) => events[name] = cb }, class { observe() {} });
  const notices = api.chatNotices({ matches: () => view.collapsed }, () => view.id, id => opened.push(id), () => {});
  return { settings, calls, events, opened, view, notices };
}
const flush = () => new Promise(setImmediate);

test("alerts only for unseen chats, route privately and clear on focus without clearing other tabs", async () => {
  const { calls, events, opened, view, notices } = noticeFixture();
  notices.report("one", "finished");
  assert.equal(calls.length, 0);
  view.focus = false;
  notices.report("one", "finished");
  notices.report("one", "finished");
  await flush();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.at(-1), ["chat_badge", { count: 1, decision: false }]);
  const [cmd, payload] = calls[0];
  assert.equal(cmd, "chat_notify");
  assert.deepEqual(Object.keys(payload).sort(), ["kind", "token"]);
  events["chat-notice-open"]({ payload: payload.token });
  assert.deepEqual(opened, ["one"]);
  notices.report("two", "decision");
  await flush();
  assert.deepEqual(calls.at(-1)[1], { count: 2, decision: true });
  view.focus = true;
  events.focus();
  await flush();
  assert.deepEqual(calls.at(-1)[1], { count: 1, decision: true });
  notices.reset();
  await flush();
  assert.deepEqual(calls.at(-1)[1], { count: 0, decision: false });
  events["chat-notice-open"]({ payload: payload.token });
  assert.equal(opened.length, 1);
});

test("chat notification channels and events switch independently", async () => {
  const { calls, view, settings, notices, events } = noticeFixture();
  view.collapsed = true;
  settings["ai.windowsNotifications"] = false;
  settings["ai.notifyOnFinish"] = false;
  notices.report("one", "error");
  notices.report("one", "decision");
  await flush();
  assert.deepEqual(calls, [["chat_badge", { count: 1, decision: true }]]);
  settings["ai.notifyOnDecision"] = false;
  events.settings();
  await flush();
  assert.equal(calls.at(-1)[1].count, 0);
  settings["ai.windowsNotifications"] = true;
  settings["ai.taskbarBadge"] = false;
  settings["ai.notifyOnFinish"] = true;
  notices.report("one", "finished");
  await flush();
  assert.equal(calls.at(-1)[0], "chat_notify");
});
