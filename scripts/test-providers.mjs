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
function load(name, deps) {
  const source = readFileSync(new URL("../src/" + name + ".ts", import.meta.url), "utf8");
  const code = ts.transpile(source.replaceAll("import.meta.env.DEV", "false"), {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  });
  const exports = {};
  new Function("exports", "require", "window", code)(exports, id => {
    assert.ok(id in deps, id);
    return deps[id];
  }, globalThis);
  return exports;
}

function fixture(responses, settings = {}) {
  const events = new Map();
  const calls = [];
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
      if (!responses) return;
      const emit = line => events.get("claude-line")({ payload: { id: opts.id, line } });
      for (const line of responses[opts.provider]) emit(line);
      events.get("claude-exit")({ payload: { id: opts.id, code: 0, stderr: "" } });
    } },
  };
  deps["./providerRequests"] = load("providerRequests", deps);
  return { ...load("ai", deps), events, calls };
}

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
