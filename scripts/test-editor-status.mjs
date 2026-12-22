// Run the real status/event handlers with a simulated Monaco editor and bridge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function load(name, deps, requestFrame) {
  const code = ts.transpile(readFileSync(new URL("../src/" + name + ".ts", import.meta.url), "utf8"),
    { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 });
  const exports = {};
  new Function("require", "exports", "requestAnimationFrame", code)(id => {
    assert.ok(id in deps, id);
    return deps[id];
  }, exports, requestFrame);
  return exports;
}

function fixture(invoke) {
  const handlers = new Map();
  const bus = {
    on(key, fn) { if (!handlers.has(key)) handlers.set(key, []); handlers.get(key).push(fn); },
    emit(key, arg) { for (const fn of handlers.get(key) ?? []) fn(arg); }
  };
  const state = { root: "one", settings: { "ai.indexModel": "local", "ai.indexEnabled": true } };
  const frames = [], delayed = [], notifications = [];
  const counts = { scans: 0, positions: 0 };
  const deps = {
    "./state": { state, bus },
    "./providers": { backend: model => model === "remote" ? "gateway" : "ollama" },
    "./palette": {},
    "./ui": { toast: msg => notifications.push(msg), icon: () => "",
      debounce: fn => (...args) => delayed.push(() => fn(...args)) },
    "@tauri-apps/api/core": { invoke },
    "@tauri-apps/api/event": { listen: async (event, fn) => bus.on("native:" + event, fn) },
    "./editor": {
      activeFile: () => ({ selection: { isEmpty: () => false }, model: { getValueLengthInRange: () => 7 } }),
      editor: { getPosition() { counts.positions++; return { lineNumber: 30, column: 15 }; } }
    },
    "monaco-editor": { MarkerSeverity: { Error: 8, Warning: 4 }, editor: {
      getModelMarkers() { counts.scans++; return [{ severity: 8 }, { severity: 4 }]; },
      onDidChangeMarkers(fn) { bus.on("markers", fn); }
    } }
  };
  const index = deps["./indexer"] = load("indexer", deps);
  const { initEditorStatus } = load("editorStatus", deps, fn => frames.push(fn));
  const item = () => ({ classList: { toggle() {} }, replaceChildren(...parts) { this.textContent = parts.join(""); } });
  const pos = item(), problems = item(), badge = item();
  index.initIndexer();
  initEditorStatus(pos, problems, badge);
  const flush = () => frames.splice(0).forEach(fn => fn());
  flush();
  return { bus, index, state, pos, problems, badge, counts, frames, flush, delayed, notifications };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test("opening a project only schedules opt-in local indexing, even if providers change during the delay", async () => {
  const calls = [];
  const ui = fixture(async cmd => { calls.push(cmd); });
  ui.bus.emit("workspace-ready");
  ui.state.settings["ai.indexModel"] = "remote";
  ui.state.settings["ai.gatewayEnabled"] = true;
  ui.delayed.shift()();
  ui.bus.emit("workspace-ready");
  assert.equal(ui.delayed.length, 0);
  ui.state.settings["ai.indexModel"] = "local";
  ui.state.settings["ai.indexEnabled"] = false;
  ui.bus.emit("workspace-ready");
  assert.equal(ui.delayed.length, 0);
  await settle();
  assert.deepEqual(calls, ["index_status"]);
  ui.state.settings["ai.indexEnabled"] = true;
  ui.bus.emit("workspace-ready");
  ui.delayed.shift()();
  await settle();
  assert.deepEqual(calls, ["index_status", "index_start", "index_status"]);
});

test("cursor and selection bursts share a frame and do no index or diagnostics work", async () => {
  const calls = [];
  const ui = fixture(async cmd => { calls.push(cmd); return { chunks: 12, model: "local" }; });
  await settle();
  for (let i = 0; i < 100; i++) {
    ui.bus.emit("cursor");
    ui.bus.emit("selection");
  }
  assert.equal(ui.frames.length, 1);
  ui.flush();
  assert.equal(ui.pos.textContent, "Ln 30, Col 15 (7 selected)");
  assert.deepEqual(ui.counts, { scans: 1, positions: 2 }); // includes startup
  assert.deepEqual(calls, ["index_status"]);
  ui.bus.emit("markers");
  assert.equal(ui.counts.scans, 2);
  assert.equal(ui.problems.textContent, " 1  1");
  assert.equal(calls.length, 1);
});

test("workspace and model changes invalidate the badge and reject stale replies", async () => {
  const pending = [];
  const ui = fixture((cmd, args) => new Promise(resolve => pending.push({ cmd, args, resolve })));
  ui.index.indexStatus();
  assert.equal(pending.length, 1);
  ui.bus.emit("fs-changed", { paths: ["a"] });
  ui.state.root = "two";
  ui.index.invalidateIndexStatus();
  ui.delayed[0]();
  pending[1].resolve({ chunks: 42, files: 11, model: "local" });
  await settle();
  pending[0].resolve({ chunks: 23, files: 2, model: "local" });
  await settle();
  assert.equal(ui.badge.textContent, " 42");
  ui.bus.emit("settings");
  assert.equal(pending.length, 2);
  ui.state.settings["ai.indexModel"] = "new";
  ui.bus.emit("settings");
  pending[2].resolve({ chunks: 42, model: "local" });
  await settle();
  assert.equal(ui.badge.textContent, " Rebuild index");
  assert.deepEqual(pending.map(p => [p.cmd, p.args.root]), [["index_status", "one"], ["index_status", "two"], ["index_status", "two"]]);
});

test("building and clearing refresh cached counts, including a missing index", async () => {
  let status, reads = 0, finish;
  const ui = fixture(async cmd => {
    if (cmd === "index_status") {
      reads++;
      if (!status) throw Error("Index not built.");
      return status;
    }
    if (cmd === "index_start") return new Promise(resolve => { finish = resolve; });
    if (cmd === "index_clear") status = undefined;
  });
  await settle();
  assert.equal(await ui.index.indexStatus(), null);
  assert.equal(reads, 1);
  const building = ui.index.buildIndex();
  await settle();
  ui.bus.emit("native:index-progress", { payload: { root: "one", done: 2, total: 4, finished: false } });
  assert.match(ui.badge.textContent, /2\/4/);
  assert.equal(reads, 1);
  status = { chunks: 17, model: "local" };
  finish();
  await building;
  await settle();
  assert.equal(ui.badge.textContent, " 17");
  assert.equal(ui.notifications.length, 1);
  await ui.index.clearIndex();
  await settle();
  assert.equal(ui.badge.textContent, " Index off");
  assert.equal(reads, 3);
});
