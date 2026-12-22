// Exercise Kodu's checkpoint planner and chat restore with a memory-only filesystem.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const read = file => readFileSync(new URL("../src/" + file + ".ts", import.meta.url), "utf8");
const transpile = source => ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 });
const agent = read("agent");
const section = (start, end) => {
  const i = agent.indexOf(start), j = agent.indexOf(end, i);
  assert.ok(i >= 0 && j > i);
  return agent.slice(i, j);
};

test("revising a prompt preserves attachments and keeps the original thread and checkpoints intact", () => {
  const source = section("function forkTranscript(", "function forkButton(") +
    section("function reviseMessage(", "function editUserMessage(");
  const { forkTranscript, reviseMessage } = new Function(transpile(source) +
    "\nreturn { forkTranscript, reviseMessage };")();
  const original = [
    { role: "user", id: "one", content: "First" },
    { role: "assistant", tool_calls: [{ id: "call" }] },
    { role: "tool", tool_call_id: "call", content: "Done" },
    { role: "user", id: "two", display: "Old", content: "Old\n\n<selection>Original</selection>",
      images: ["image"], imageProvider: "codex", imagesSent: true },
    { role: "assistant", content: "Old reply" },
  ];
  const before = structuredClone(original);
  const prefix = forkTranscript(original, original[2]);
  const revised = reviseMessage(original[3], "New");
  assert.equal(prefix.length, 3);
  assert.equal(prefix[2].tool_call_id, "call");
  assert.notEqual(prefix[0].id, "one");
  assert.notEqual(revised.id, "two");
  assert.equal(revised.display, "New");
  assert.equal(revised.content, "New\n\n<selection>Original</selection>");
  assert.deepEqual(revised.images, ["image"]);
  assert.equal(revised.imageProvider, "codex");
  assert.equal(revised.imagesSent, false);
  assert.deepEqual(original, before);
});

test("reviewing repeated edits uses each turn's own checkpoint", () => {
  const editTurns = new WeakMap();
  const cps = { first: [{ path: "demo", original: "a" }], second: [{ path: "demo", original: "b" }] };
  const target = new Function("editTurns", "cps", "toolArgs", "state", "resolveInRoot", "k",
    transpile(section("function editTarget(", "function toolCard(")) + "\nreturn editTarget;")(
    editTurns, cps, t => t, { root: "project" }, (_, p) => p, p => p);
  const tool = { path: "demo" };
  editTurns.set(tool, "second");
  assert.equal(target(tool).original, "b");
  editTurns.set(tool, "first");
  assert.equal(target(tool).original, "a");
  editTurns.set(tool, "restored");
  assert.equal(target(tool), null);
});

test("two chats keep independent approvals and a workspace switch cancels every run", async () => {
  const a = { c: { id: "a" }, root: "demo" };
  const b = { c: { id: "b" }, root: "demo" };
  const deps = {
    chat: a.c, contexts: new Map([[a.c, a], [b.c, b]]), notices: { reset() {} }, decision: (_, p) => p,
    runs: new Map([["a", new AbortController()], ["b", new AbortController()]]),
    state: { root: "demo", settings: {} }, render() {}, commandAllowed: () => false,
    sessionAllowAll: false, window: {}, suspendDesigns() {}, disconnectWindow() {},
  };
  const source = section("function pendingApproval(", "/** Per-run context") +
    section("function requestApproval(", "/** Adds a command") +
    section("export function cancelWorkspaceRuns(", "export async function onRootChanged").replace("export ", "");
  const { approveCommand, pendingApproval, select, cancelWorkspaceRuns } = new Function(...Object.keys(deps), transpile(source) +
    "\nreturn { approveCommand, pendingApproval, select: c => chat = c, cancelWorkspaceRuns };")(...Object.values(deps));
  const first = approveCommand(a, "first", "one");
  const second = approveCommand(b, "second", "two");
  assert.equal(pendingApproval().id, "first");
  select(b.c);
  assert.equal(pendingApproval().id, "second");
  pendingApproval().resolve(true);
  assert.equal(await second, true);
  assert.equal(pendingApproval(), null);
  select(a.c);
  assert.equal(pendingApproval().id, "first");
  cancelWorkspaceRuns();
  assert.equal(await first, false);
  assert.ok([...deps.runs.values()].every(run => run.signal.aborted));
  assert.equal(await approveCommand(a, "late", "three"), false);
});

function fixture() {
  const state = { root: "demo" };
  const disk = new Map();
  const fs = {
    configDir: async () => "config",
    exists: async path => disk.has(path),
    readFile: async path => disk.get(path),
    writeFile: async (path, text) => { disk.set(path, text); },
    remove: async path => { disk.delete(path); }
  };
  const cp = {};
  new Function("exports", "require", transpile(read("checkpoints")))(cp, id => {
    if (id === "./api") return { fs, join: (...parts) => parts.join("/") };
    if (id === "./state") return { state };
    if (id === "@tauri-apps/api/core") return { invoke: async (cmd, args) => {
      assert.equal(cmd, "read_checkpoint_file");
      return disk.has(args.path) ? fs.readFile(args.path) : null;
    } };
    throw new Error("Unexpected import " + id);
  });
  return { ...cp, fs, disk, state };
}

test("restore keeps the oldest original, latest edit and the source checkpoint records", async () => {
  const { recordTouch, planRestore, disk, contentHash } = fixture();
  const data = {};
  recordTouch(data, "first", "capture.rs", "A", "B");
  recordTouch(data, "second", "CAPTURE.rs", "B", "C");
  recordTouch(data, "second", "capture.rs", "C", "D");
  disk.set("capture.rs", "D");
  disk.set("CAPTURE.rs", "D");
  const plan = await planRestore(data, "first");
  assert.equal(plan.files.length, 1);
  assert.equal(plan.files[0].original, "A");
  assert.equal(plan.files[0].writtenHash, contentHash("D"));
  assert.deepEqual(plan.userEdited, []);
  assert.equal(data.first[0].writtenHash, contentHash("B"));
  assert.equal((await planRestore(data, "second")).files[0].original, "B");
  disk.set("capture.rs", "manual edit");
  assert.deepEqual((await planRestore(data, "first")).userEdited, ["capture.rs"]);
});

test("delete, create, missing and intervening manual edits are distinct", async () => {
  const { recordTouch, planRestore, disk } = fixture();
  const data = {};
  recordTouch(data, "one", "missing", "A", "B");
  recordTouch(data, "one", "created", null, "");
  recordTouch(data, "one", "deleted", "A", null);
  recordTouch(data, "one", "intervening", "A", "B");
  recordTouch(data, "two", "intervening", "manual", "D");
  disk.set("created", "");
  disk.set("intervening", "D");
  const plan = await planRestore(data, "one");
  assert.deepEqual(plan.userEdited.sort(), ["intervening", "missing"]);
  disk.set("deleted", "new");
  assert.ok((await planRestore(data, "one")).userEdited.includes("deleted"));
});

test("stale, dirty and unreadable files block restore", async () => {
  const { recordTouch, planRestore, applyRestore, fs, disk } = fixture();
  const data = {};
  recordTouch(data, "first", "a", "A", "B");
  disk.set("a", "B");
  const plan = await planRestore(data, "first");
  disk.set("a", "newer");
  await assert.rejects(applyRestore(plan, () => {}, assert.fail), /changed during review/);
  await assert.rejects(applyRestore(plan, () => { throw Error("dirty"); }, assert.fail), /dirty/);
  fs.readFile = async () => { throw Error("locked"); };
  await assert.rejects(planRestore(data, "first"), /locked/);
});

test("checkpoint saves stay ordered and scoped to their original workspace", async () => {
  const { fs, state, loadCheckpoints, saveCheckpoints, recordTouch } = fixture();
  const data = {};
  const write = fs.writeFile;
  let active = 0;
  fs.writeFile = async (...args) => {
    assert.equal(++active, 1);
    await new Promise(r => setImmediate(r));
    await write(...args);
    active--;
  };
  recordTouch(data, "one", "a", "A", "B");
  const first = saveCheckpoints("chat", data);
  recordTouch(data, "two", "a", "B", "C");
  const second = saveCheckpoints("chat", data);
  state.root = "elsewhere";
  await Promise.all([first, second]);
  assert.deepEqual(await loadCheckpoints("chat"), {});
  assert.deepEqual(await loadCheckpoints("chat", "demo"), data);
});

test("finalizing external edits only captures unknown hashes for the originating chat", async () => {
  const cp = fixture();
  const data = {};
  cp.recordTouch(data, "first", "known", "A", "B");
  cp.recordTouch(data, "first", "deleted", "A", null);
  cp.recordTouch(data, "first", "unknown", "A");
  for (const path of ["known", "deleted", "unknown"]) cp.disk.set(path, "C");
  cp.state.root = "new workspace";
  const finalize = new Function(...Object.keys(cp), transpile(section("async function hashTouchedFiles(", "/** Tool definition")) +
    "\nreturn hashTouchedFiles;")(...Object.values(cp));
  await finalize({ c: { id: "chat", messages: [{ id: "first", role: "user" }] }, cps: data, root: "demo" });
  const saved = await cp.loadCheckpoints("chat", "demo");
  assert.deepEqual(saved.first.map(f => f.writtenHash), [cp.contentHash("B"), null, cp.contentHash("C")]);
  assert.deepEqual(await cp.loadCheckpoints("chat"), {});
});

test("partial failure preserves transcript and snapshots, retry skips completed files", async () => {
  const cp = fixture();
  const data = {};
  const chat = { id: "test", messages: [{ id: "one" }, { id: "two" }], claudeSession: "outdated" };
  const first = chat.messages[0];
  cp.recordTouch(data, "one", "a", "A", "B");
  cp.recordTouch(data, "two", "b", "P", "Q");
  cp.disk.set("a", "B");
  cp.disk.set("b", "Q");
  const notices = [], writes = [];
  let locked = true;
  const deps = { ...cp, chat, runs: new Map(), restoring: false, cpsGen: 0,
    k: path => path, closeDiff() {}, isDirty: () => false,
    render() {}, saveChats() {}, toast: (msg, kind) => notices.push({ msg, kind }),
    ensureCheckpoints: async () => data, reviewRestore: async () => true,
    setFileContent: async (path, text) => {
      writes.push(path);
      if (path === "b" && locked) throw new Error("locked");
      cp.disk.set(path, text);
    }
  };
  const restore = new Function(...Object.keys(deps), transpile(section("async function restoreCheckpoint(", "// Read-only \"exploration\"")) +
    "\nreturn restoreCheckpoint;")(...Object.values(deps));
  await restore(first);
  assert.deepEqual(notices.map(n => n.kind), ["error"]);
  assert.match(notices[0].msg, /locked/);
  assert.equal(chat.messages.length, 2);
  assert.deepEqual(Object.keys(data), ["one", "two"]);
  locked = false;
  await restore(first);
  assert.deepEqual(writes, ["a", "b", "b"]);
  assert.deepEqual(notices.map(n => n.kind), ["error", "success"]);
  assert.equal(chat.messages.length, 0);
  assert.equal(chat.claudeSession, undefined);
  assert.deepEqual(data, {});
});
