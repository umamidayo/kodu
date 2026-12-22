// Run with node --test scripts/test-agent-search.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function load(name, deps) {
  const source = readFileSync(new URL("../src/" + name + ".ts", import.meta.url), "utf8");
  const code = ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 });
  const exports = {};
  new Function("exports", "require", code)(exports, id => deps[id]);
  return exports;
}

function fixture(index, matches = []) {
  const calls = [];
  const deps = { "@tauri-apps/api/core": { invoke: async (cmd, args) => {
    calls.push({ cmd, ...args });
    if (cmd === "search") return matches;
    assert.equal(cmd, "index_search");
    if (typeof index === "string") throw index;
    return index;
  } } };
  deps["./api"] = load("api", deps);
  return { ...load("agentSearch", deps), calls };
}

const path = "src/capture.rs";
const query = "capture_frame";
const match = { path, line: 8, text: "fn capture_frame() {}" };

test("text and semantic scopes reach the native search before the limit", async () => {
  const { searchText, searchCodebase, calls } = fixture([{ path, start: 8, end: 9, score: 1, text: match.text }], [match, match]);
  assert.match(await searchText("root", { query, path, regex: true }, 1), /Showing the first 1 match/);
  assert.match(await searchCodebase("root", { query, path, k: 1 }), /<hit path="src\/capture.rs" lines="8-9"/);
  assert.deepEqual(calls, [
    { cmd: "search", root: "root", query, regex: true, caseSensitive: false, path, maxResults: 2 },
    { cmd: "index_search", root: "root", query, k: 1, path }
  ]);
});

test("unavailable index uses labeled local literal fallback within the same file", async () => {
  for (const question of [query, "Where is capture_frame implemented?", "Find `capture_frame`", "capture_frame()"]) {
    const { searchCodebase, calls } = fixture("Index not built.", [match]);
    const result = await searchCodebase("root", { query: question, path });
    assert.match(result, /^Index not built\. Local text fallback for "capture_frame"\nsrc\/capture.rs:8/);
    assert.equal(calls[1].path, path);
    assert.equal(calls[1].query, query);
    assert.equal(calls[1].regex, false);
  }
});

test("empty scope, unavailable index, invalid path and zero text matches have distinct outcomes", async () => {
  const empty = fixture([]);
  assert.match(await empty.searchCodebase("root", { query, path }), /^No indexed chunks.*\nNo matches\.$/);
  const unavailable = fixture("Embedding service offline");
  assert.match(await unavailable.searchCodebase("root", { query: "Where is timing handled?" }), /Semantic search unavailable.*Try search_files/);
  assert.equal(unavailable.calls.length, 1);
  const invalid = fixture("Invalid search scope: missing file");
  assert.match(await invalid.searchCodebase("root", { query, path }), /^Error: Invalid search scope/);
  assert.equal(invalid.calls.length, 1);
});
