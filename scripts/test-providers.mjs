// Run with node --experimental-strip-types --test scripts/test-providers.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as providers from "../src/providers.ts";
import * as protocol from "../src/providerProtocol.ts";

const { backend, choices, defaultModel, preset, cliIds } = providers;
const tools = [{ function: { name: "read_file", parameters: {
  required: ["path"], properties: { path: { type: "string" } },
} } }];
const call = { name: "read_file", arguments: { path: "test.ts" } };

test("provider IDs distinguish CLI logins from Gateway models", () => {
  for (const provider of cliIds) {
    assert.equal(backend(defaultModel(provider)), provider);
    assert.equal(preset(provider)["ai.commitModel"], defaultModel(provider));
    assert.equal(preset(provider)["ai.titleModel"], "local/title");
    assert.ok(!("ai.indexModel" in preset(provider)));
    assert.ok(choices("ai.editModel", false).includes(provider));
  }
  assert.equal(backend("openai/gpt-5.3-codex"), "gateway");
  assert.equal(backend("anthropic/claude-sonnet"), "gateway");
  assert.deepEqual(choices("ai.indexModel", true), ["ollama", "gateway"]);
  assert.deepEqual(choices("ai.indexModel", false), ["ollama"]);
  assert.ok(!choices("ai.commitModel", false).includes("gateway"));
});

test("only explicit, valid requests for tools offered to this mode become calls", () => {
  const parse = c => protocol.parseReply(JSON.stringify({ calls: [c] }), tools);
  assert.throws(() => parse({ ...call, name: "run_command" }), /unavailable/);
  for (const args of [null, [], {}, { path: 4 }]) {
    assert.throws(() => parse({ ...call, arguments: args }), /Invalid arguments/);
  }
  assert.equal(protocol.parseReply('{"answer":"hi","calls":[{}]}', tools).content, "hi");
  const raw = JSON.stringify({ calls: [call] });
  assert.deepEqual(protocol.parseReply(raw, []), { content: raw });
  assert.deepEqual(protocol.parseReply("Example: " + raw, tools), { content: "Example: " + raw });
  assert.equal(parse(call).tool_calls[0].function.arguments, JSON.stringify(call.arguments));
});

// Exercise the actual dispatch code with a fake Tauri bridge. No installed CLI, network or key needed.
function load(name, deps, testWindow = globalThis) {
  const source = readFileSync(new URL("../src/" + name + ".ts", import.meta.url), "utf8");
  const code = ts.transpile(source.replaceAll("import.meta.env.DEV", "false"), {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  });
  const exports = {};
  new Function("exports", "require", "window", code)(exports, id => {
    assert.ok(id in deps, id);
    return deps[id];
  }, testWindow);
  return exports;
}

test("project image previews reject remote, external and traversal references before reading", async () => {
  const reads = [];
  const api = load("api", { "@tauri-apps/api/core": { invoke: async (cmd, args) => { reads.push([cmd, args]); return "abc"; } } });
  const { projectImage } = load("chatImages", { "./api": api, "./ui": {}, "./chatInput": { normalizeImage: s => s } });
  const root = "C:\\project";
  for (const path of ["https://remote/image.png", "//host/a.png", "C:/other/a.png", "x.svg",
    "../a.jpg", "C:/project/../a.jpg", "%2e%2e%2Fa.gif", "x.png:private.png", "bad%zz.png"]) {
    await assert.rejects(projectImage(root, path));
  }
  assert.deepEqual(reads, []);
  const local = await projectImage(root, "assets/some%20image.png");
  assert.equal(local.dataUrl, "data:image/png;base64,abc");
  assert.deepEqual(reads, [["read_file_base64", { root, path: "C:\\project\\assets\\some image.png" }]]);
});

function fixture(responses, settings = {}, testWindow = globalThis) {
  const events = new Map();
  const calls = [];
  const requests = [];
  const deps = {
    "./providers": providers, "./providerProtocol": protocol, "./state": { state: { settings } },
    "@tauri-apps/api/event": { listen: async (event, cb) => {
      events.set(event, cb);
      return () => events.delete(event);
    } },
    "@tauri-apps/api/core": { invoke: async (cmd, opts) => {
      calls.push(cmd);
      if (cmd === "ollama_chat") return { message: { content: "local response" } };
      if (cmd === "provider_login") throw Error("Login unavailable");
      if (cmd === "claude_cancel") return;
      assert.equal(cmd, "provider_run");
      requests.push(opts);
      if (!responses) return;
      const emit = line => events.get("claude-line")({ payload: { id: opts.id, line } });
      for (const line of responses[opts.provider]) emit(line);
      events.get("claude-exit")({ payload: { id: opts.id, code: 0, stderr: "" } });
    } },
  };
  deps["./providerRequests"] = load("providerRequests", deps, testWindow);
  return { ...load("ai", deps), events, calls, requests };
}

test("milestones accompany validated calls only and have bounded size", () => {
  const parse = update => protocol.parseReply(JSON.stringify({ update, calls: [call] }), tools);
  assert.equal(parse(" Check tests ").content, "Check tests");
  assert.equal(parse("x".repeat(600)).content.length, 400);
  assert.equal(parse({}).content, "");
  assert.throws(() => protocol.parseReply(JSON.stringify({ update: "ok", calls: [{ name:"bogus" }] }), tools));
  assert.equal(protocol.cliIdleMs(undefined), 480_000);
  assert.equal(protocol.cliIdleMs(61), 1_800_000);
});

test("only nonempty output from the current CLI resets the chat idle timeout", async () => {
  const timers = new Map();
  let index = 0;
  const clock = {
    setTimeout(fn, ms) { assert.equal(ms, 120_000); timers.set(++index, fn); return index; },
    clearTimeout(id) { timers.delete(id); },
  };
  const { streamChat, events, requests, calls } = fixture(null, { "ai.cliIdleMinutes": 2 }, clock);
  const stages = [];
  const promise = streamChat({ model: defaultModel("codex"), messages: [], tools }, () => {}, undefined, s => stages.push(s));
  await new Promise(setImmediate);
  const emit = (id, line) => events.get("claude-line")({ payload: { id, line } });
  const id = requests[0].id;
  emit("other", "unrelated");
  emit(id, "  ");
  assert.equal(index, 1);
  emit(id, '{"type":"turn.started","secret":"private"}');
  assert.equal(index, 2);
  assert.equal(timers.size, 1);
  assert.equal(stages.at(-1), "Preparing a response");
  timers.get(2)();
  await assert.rejects(promise, /2 min without CLI output/);
  assert.equal(calls.at(-1), "claude_cancel");
  assert.equal(timers.size + events.size, 0);
});

test("Codex uploads only this turn's images outside the prompt, including after tools", async () => {
  const { streamChat, requests } = fixture({ codex: [
    '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}'
  ] });
  const image = url => ({ type: "image_url", image_url: { url } });
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const jpg = "data:image/jpeg;base64,/9j/";
  const messages = [
    { role: "user", content: [image("data:image/png;base64,EARLIER")] },
    { role: "assistant", content: "ok" },
    { role: "user", content: [{ type: "text", text: "inspect" }, image(png), image(jpg)] },
    { role: "tool", content: "step" }
  ];
  const body = { model: defaultModel("codex"), messages };
  await streamChat(body, () => {});
  assert.deepEqual(requests[0].images, [png, jpg]);
  assert.doesNotMatch(requests[0].prompt, /base64|EARLIER/);
  assert.match(requests[0].prompt, /inspect.*Attached image 2/);
  assert.equal(messages[2].content[1].image_url.url, png);
  messages.push({ role: "user", content: "next" });
  await streamChat(body, () => {});
  assert.deepEqual(requests[1].images, []);
  messages.push({ role: "user", content: [image("file:///private.png")] });
  await assert.rejects(streamChat(body, () => {}), /Attach PNG/);
  assert.equal(requests.length, 2);
});

test("chat receives Codex tool calls and usage, one-off requests use their own provider", async () => {
  const { streamChat, complete, calls, events } = fixture({
    codex: [
      '{"type":"item.completed","item":{"type":"command_execution","text":"ignore me"}}',
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify({ calls: [call] }) } }),
      '{"type":"turn.completed","usage":{"input_tokens":8,"output_tokens":5}}',
    ],
    claude: ['{"type":"result","result":"commit"}'],
    gemini: ['{', '"response":"summary"', '}'],
  });
  const chunks = [];
  await streamChat({ model: defaultModel("codex"), tools }, chunk => chunks.push(chunk));
  assert.equal(chunks[0].choices[0].delta.tool_calls[0].function.name, "read_file");
  assert.equal(chunks[0].usage.prompt_tokens, 8);
  for (const [p, expected] of [["claude", "commit"], ["gemini", "summary"], ["ollama", "local response"]]) {
    assert.equal(await complete({ model: defaultModel(p) }), expected);
  }
  assert.deepEqual(calls, ["provider_run", "provider_run", "provider_run", "ollama_chat"]);
  assert.equal(events.size, 0);
});

test("Antigravity result and failed turns are handled explicitly", () => {
  assert.equal(protocol.cliResult("gemini", '{"event":"result","result":{"response":"ok"}}').text, "ok");
  assert.throws(() => protocol.cliResult("codex", '{"type":"turn.failed"}'), /failed/);
  assert.throws(() => protocol.cliResult("claude", '{"type":"result","is_error":true}'), /failed/);
});

test("blocked or failed requests never fall back to another provider", async () => {
  const { complete, calls } = fixture({}, { "ai.planOnly": true });
  await assert.rejects(complete({ model: "google/gemini" }), /Gateway is off/);
  await assert.rejects(complete({ model: defaultModel("gemini") }), /cannot confirm/);
  await assert.rejects(complete({ model: defaultModel("codex") }), /Login unavailable/);
  assert.deepEqual(calls, ["provider_login"]);
  const enabled = fixture({ codex: [] }, { "ai.gatewayEnabled": true });
  await assert.rejects(enabled.complete({ model: defaultModel("codex") }), /No answer/);
  assert.deepEqual(enabled.calls, ["provider_run"]);
});

test("cancelling the CLI stops its process and releases listeners", async () => {
  const { complete, calls, events } = fixture();
  const abort = new AbortController();
  const request = complete({ model: defaultModel("codex") }, abort.signal);
  await new Promise(resolve => setImmediate(resolve));
  abort.abort();
  await assert.rejects(request, /Cancelled/);
  assert.deepEqual(calls, ["provider_run", "claude_cancel"]);
  assert.equal(events.size, 0);
});

function quotaFixture(invoke = async () => ({})) {
  const changes = [];
  const quota = load("providerQuota", {
    "./state": { bus: { emit: (_, id) => changes.push(id) } },
    "@tauri-apps/api/core": { invoke }
  });
  return { ...quota, changes };
}

test("quota shows the tightest valid allowance and expires at the earliest reset", () => {
  const { summarizeLimits } = quotaFixture();
  const limits = {
    primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 12 },
    secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: 24 }
  };
  const summary = summarizeLimits(limits, 1000);
  assert.equal(summary.remaining, 0);
  assert.equal(summary.reset, 12000);
  assert.match(summary.detail, /5h · 88% remaining.*resets/);
  assert.match(summary.detail, /7d · 0% remaining/);
  assert.equal(summarizeLimits(limits, 24000).remaining, undefined);
  assert.equal(summarizeLimits({ primary: { usedPercent: null } }).remaining, undefined);
  assert.equal(summarizeLimits({ text: "Plan 95% used" }).remaining, 5);
  assert.equal(summarizeLimits({ text: "Pro 98% left, Flash 64% left" }).remaining, undefined);
});

test("quota checks share work, support refresh and ignore late results from previous paths", async () => {
  const pending = [];
  const { readQuota, cachedQuota, changes, checkingQuota } = quotaFixture((cmd, args) => {
    assert.equal(cmd, "provider_limits");
    assert.deepEqual(Object.keys(args), ["provider", "custom"]);
    return new Promise(resolve => pending.push(resolve));
  });
  const first = readQuota("codex", "old");
  assert.equal(first, readQuota("codex", "old", true));
  const next = readQuota("codex", "new");
  assert.equal(checkingQuota("codex"), true);
  pending[1]({ primary: { usedPercent: 42 } });
  await next;
  pending[0]({ primary: { usedPercent: 77 } });
  await first;
  assert.equal(checkingQuota("codex"), false);
  assert.deepEqual(changes, ["codex"]);
  assert.equal(cachedQuota("codex", "old"), undefined);
  assert.equal((await readQuota("codex", "new")).remaining, 58);
  const refresh = readQuota("codex", "new", true);
  assert.equal(pending.length, 3);
  pending[2]({});
  assert.equal((await refresh).remaining, undefined);
});

test("Claude limits require explicit refresh, respect active rows and never parse prose", async () => {
  const calls = [];
  const limits = [
    { kind: "session", percent: 20, is_active: true },
    { kind: "weekly_all", percent: 40 },
    { kind: "weekly_scoped", percent: 99, scope: { model: { display_name: "Opus" } } },
    { kind: "session", percent: 90, resets_at: "2001-01-01T00:00:00Z" },
  ];
  const q = quotaFixture(async (cmd, opts) => { calls.push([cmd, opts]); return { limits }; });
  assert.equal((await q.readQuota("claude", "")).remaining, undefined);
  assert.equal(calls.length, 0);
  const report = await q.readQuota("claude", "", true);
  assert.equal(report.remaining, 80);
  assert.match(report.detail, /Opus · 1% remaining/);
  assert.doesNotMatch(report.detail, /10% remaining/);
  assert.equal((await q.readQuota("claude", "")).remaining, 80);
  assert.deepEqual(calls, [["provider_limits", { provider: "claude", custom: "" }]]);
  q.recordClaudeLimits("", { message: { content: "44% used" } });
  assert.equal(q.cachedQuota("claude", "").remaining, 80);
  q.recordClaudeLimits("", { rate_limits: { five_hour: { used_percentage: 45 }, seven_day: { used_percentage: 61 } } });
  assert.equal(q.cachedQuota("claude", "").remaining, 39);
  q.recordClaudeLimits("", { rate_limit_info: { status: "allowed_warning" } });
  assert.equal(q.cachedQuota("claude", "").warning, "Near limit");
  q.recordClaudeLimits("", { rate_limit_info: { status: "allowed" } });
  assert.equal(q.cachedQuota("claude", "").warning, undefined);
  assert.equal(q.cachedQuota("claude", "other"), undefined);
  assert.equal(calls.length, 1);
});

test("CLI responses preserve explicit model IDs without guessing from aliases", async () => {
  const { streamChat } = fixture({ codex: [
    '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}',
    '{"type":"turn.completed","model":"example-2"}'
  ] });
  let chunk;
  await streamChat({ model: defaultModel("codex") }, value => { chunk = value; });
  assert.equal(chunk.model, "example-2");
  const gemini = models => protocol.cliResult("gemini", JSON.stringify({ response: "ok", stats: { models } }));
  assert.equal(gemini({ example: {} }).model, "example");
  assert.equal(gemini({ example: {}, other: {} }).model, undefined);
});

test("plan login still checks Claude while bypassing saved Headroom routing", async () => {
  const settings = { "ai.planOnly": true, "claudeCode.headroom": true };
  const { complete, calls } = fixture({}, settings);
  await assert.rejects(complete({ model: "claude-code/opus" }), /Login unavailable/);
  assert.deepEqual(calls, ["provider_login"]);
  const proxyCalls = [];
  const claude = load("claudeCode", {
    "./providerQuota": {},
    "./indexer": {},
    "./state": { state: { settings } }, "./api": {}, "./ui": {}, "./providerRequests": {},
    "@tauri-apps/api/event": {}, "@tauri-apps/api/core": { invoke: async cmd => proxyCalls.push(cmd) }
  });
  assert.deepEqual(await claude.claudeEnv(), {});
  assert.deepEqual(proxyCalls, []);
  settings["ai.planOnly"] = false;
  assert.equal((await claude.claudeEnv()).ANTHROPIC_BASE_URL, "http://127.0.0.1:8787");
  assert.deepEqual(proxyCalls, ["headroom_ensure"]);
});

test("pinning a version keeps provider and mode, including when using an inherited route", async () => {
  const settings = { "ai.chatModel": "claude-code/opus", "ai.planModel": "", "ai.askModel": "codex-cli/default", "ai.models": [] };
  const data = new Map();
  let query = "claude-opus-exact";
  const picker = load("modelPicker", {
    "./state": { state: { settings }, store: { get: (k, v) => data.get(k) ?? v, set: (k, v) => data.set(k, v) },
      updateSetting: async (key, value) => { settings[key] = value; } },
    "./providers": providers, "./claudeCode": {
      CLAUDE_MODELS: [{ id: "claude-code/opus" }], claudeModelName: () => "Claude Code · Opus"
    }, "./ui": {}, "./ai": {},
    "./palette": { pick: async search => search(query)[0] },
    "@tauri-apps/api/core": { invoke: async cmd => { assert.equal(cmd, "codex_models"); return ["example-1"]; } }
  });
  await picker.chooseVersion("plan");
  assert.equal(settings["ai.planModel"], "claude-code/claude-opus-exact");
  assert.equal(settings["ai.chatModel"], "claude-code/opus");
  assert.equal(picker.shortName("claude-code/opus"), "Claude Code · Opus (auto)");
  assert.equal(picker.shortName("claude-code/claude-opus-exact"), "claude-opus-exact");
  assert.equal(picker.lastClaudeVersion("claude-code/opus"), undefined);
  picker.rememberVersion("claude-code/opus", "opus");
  assert.equal(picker.lastClaudeVersion("claude-code/opus"), undefined);
  picker.rememberVersion("claude-code/opus", "claude-opus-reported");
  assert.equal(picker.lastClaudeVersion("claude-code/opus"), "claude-opus-reported");
  assert.equal(picker.lastClaudeVersion("claude-code/sonnet"), undefined);
  settings["claudeCode.path"] = "other";
  assert.equal(picker.lastClaudeVersion("claude-code/opus"), undefined);
  query = "codex-cli/example-1";
  await picker.chooseVersion("ask");
  assert.equal(settings["ai.askModel"], "codex-cli/example-1");
  query = "--invalid";
  await picker.chooseVersion("ask");
  assert.equal(settings["ai.askModel"], "codex-cli/example-1");
  assert.equal(picker.chatModels().includes("claude-code/claude-opus-exact"), true);
});

test("a Claude reply retains the selected alias and the model returned by the assistant", async () => {
  const events = new Map();
  const limits = [];
  let reported = "claude-opus-exact";
  const extraEvents = [];
  const modelUsage = { "claude-opus-other": {} };
  const claude = load("claudeCode", {
    "./providerQuota": { recordClaudeLimits: (_, e) => limits.push(e.rate_limit_info.status) },
    "./indexer": {},
    "./state": { state: { settings: {} } }, "./ui": {}, "./providerRequests": { checkLogin: async () => {} },
    "./api": { fs: { configDir: async () => "mock", createDir: async () => {}, writeFile: async () => {} },
      join: (...parts) => parts.join("/"), relative: (_, path) => path },
    "@tauri-apps/api/event": { listen: async (key, fn) => { events.set(key, fn); return () => events.delete(key); } },
    "@tauri-apps/api/core": { invoke: async (cmd, opts) => {
      if (cmd === "claude_exe") return "mock";
      if (cmd === "claude_bridge") return [1, "mock"];
      assert.equal(cmd, "claude_run");
      assert.equal(opts.args[opts.args.indexOf("--model") + 1], "opus");
      const id = opts.id;
      for (const e of [
        { type: "system", subtype: "init", session_id: "s", model: "opus" },
        { type: "rate_limit_event", rate_limit_info: { status: "allowed" } },
        { type: "rate_limit_event", parent_tool_use_id: "nested", rate_limit_info: { status: "rejected" } },
        ...extraEvents,
        { type: "assistant", message: { id: "msg", model: reported, content: [{ type: "text", text: "ok" }] } },
        { type: "result", subtype: "success", modelUsage }
      ]) events.get("claude-line")({ payload: { id, line: JSON.stringify(e) } });
      events.get("claude-exit")({ payload: { id, code: 0, stderr: "" } });
    } }
  });
  const msgs = [];
  const request = { root: "mock", mode: "agent", model: "claude-code/opus", text: "hello", msgs,
    signal: new AbortController().signal, render() {}, onSession() {} };
  await claude.runClaudeTurn(request);
  assert.equal(msgs[0].replyModel, "claude-code/opus");
  assert.equal(msgs[0].reportedModel, "claude-opus-exact");
  assert.deepEqual(limits, ["allowed"]);
  reported = "opus";
  await claude.runClaudeTurn(request);
  assert.equal(msgs[1].reportedModel, "claude-opus-other");
  modelUsage["claude-haiku-helper"] = {};
  await claude.runClaudeTurn(request);
  assert.equal(msgs[2].reportedModel, undefined);

  // Image tool results stay visible without embedding the binary in the transcript.
  extraEvents.push(
    { type: "assistant", message: { id: "read", content: [
      { type: "tool_use", name: "Read", id: "img", input: { file_path: "sample.png" } }] } },
    { type: "user", message: { content: [
      { type: "tool_result", tool_use_id: "img", content: [
        { type: "image", source: { type: "base64", media_type: "image/png", data: "sampleBytes" } }] }] } },
  );
  const previews = [];
  await claude.runClaudeTurn({ ...request, onImages: (_, images) => previews.push(...images) });
  assert.deepEqual(previews, [{ path: "sample.png", dataUrl: "data:image/png;base64,sampleBytes" }]);
  assert.deepEqual(msgs.find(m => m.tool_call_id === "img").imageReads, ["sample.png"]);
  assert.equal(JSON.stringify(msgs).includes("sampleBytes"), false);
});
