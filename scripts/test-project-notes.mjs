// Project memory runs entirely against an in-memory workspace and dialog.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const root = "G:\\demo", path = root + "\\src\\index.ts";
function fixture() {
  let dialog;
  const document = { body: { append: el => { dialog = el; } } };
  function h(tag, props, ...children) {
    return { tag, ...props, children, value: props?.value ?? "", style: { cssText: props?.style },
      showModal() {}, focus() {}, replaceChildren(...next) { this.children = next; } };
  }
  function find(predicate, node = dialog) {
    if (!node?.children) return;
    if (predicate(node)) return node;
    for (const child of node.children) {
      const match = find(predicate, child);
      if (match) return match;
    }
  }
  const click = label => find(el => el.tag === "button" && el.children[0] === label).onclick();
  const saved = new Map(), disk = new Map(), buffers = new Map(), reads = [];
  const store = {
    get: (key, fallback) => structuredClone(saved.get(key) ?? fallback),
    set: (key, value) => saved.set(key, structuredClone(value))
  };
  const deps = {
    "./state": { store }, "./ui": { h },
    "./editor": {
      activeFile: () => ({ path }), isDirty: p => buffers.has(p),
      getEntry: p => ({ model: {
        getValueLength: () => buffers.get(p).length,
        getPositionAt: index => ({ lineNumber: 1, column: index + 1 }),
        getValueInRange: range => buffers.get(p).slice(0, range.endColumn - 1)
      } })
    },
    "./checkpoints": { readCheckpointFile: async (absolute, workspace) => {
      reads.push({ absolute, workspace });
      const content = disk.get(absolute);
      if (content instanceof Error) throw content;
      return content ?? null;
    } }
  };
  function load(name) {
    const source = readFileSync(new URL("../src/" + name + ".ts", import.meta.url), "utf8");
    const code = ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 });
    const exports = {};
    new Function("exports", "require", "document", code)(exports, id => deps[id], document);
    return exports;
  }
  deps["./api"] = load("api");
  deps["./api"].fs.stat = async p => ({ size: disk.get(p)?.length ?? 0, isDir: false });
  const { projectContext, editNotes } = load("projectNotes");
  const open = () => editNotes(root, "Fixture");
  const pin = value => { find(e => e.tag === "input").value = value; click("Pin file"); };
  return { saved, store, reads, buffers, disk, projectContext, open, pin, click, find };
}

test("project notes can be created, updated and forgotten without affecting other workspaces", async () => {
  const f = fixture();
  f.open();
  const input = f.find(e => e.tag === "textarea");
  input.value = "Check the hotkey";
  f.find(e => e.tag === "select").value = "Open check";
  f.click("Add note");
  assert.match(await f.projectContext(root), /Open check .*Check the hotkey/);
  assert.equal(await f.projectContext("G:\\other"), "");
  f.open();
  const saved = f.find(e => e["aria-label"] === "Open check");
  saved.value = "Check the capture hotkey";
  saved.onchange();
  assert.match(await f.projectContext(root), /Check the capture hotkey/);
  f.open();
  f.click("Forget");
  assert.equal(await f.projectContext(root), "");
  assert.deepEqual(f.reads, []);
});

test("only explicit pins include text, reflect unsaved and saved changes and forget immediately", async () => {
  const f = fixture();
  f.disk.set(path, "original");
  f.open();
  f.click("Current file");
  assert.equal(await f.projectContext(root), "");
  assert.deepEqual(f.reads, []);
  f.click("Pin file");
  assert.match(await f.projectContext(root), /src\/index.ts.*original/);
  f.buffers.set(path, "changed locally");
  const changed = await f.projectContext(root);
  assert.match(changed, /Unsaved editor text.*changed locally/);
  assert.doesNotMatch(changed, /original/);
  f.buffers.clear();
  f.disk.set(path, "fresh on disk");
  f.open();
  assert.match(await f.projectContext(root), /fresh on disk/);
  assert.deepEqual([...f.saved.values()], [["src/index.ts"]]);
  assert.equal(await f.projectContext("G:\\other"), "");
  f.click("Unpin");
  assert.equal(await f.projectContext(root), "");
  assert.ok(f.reads.every(r => r.workspace === root && r.absolute === path));
});

test("pins reject absolute, reserved, traversal and duplicate paths and bound count and text", async () => {
  const f = fixture();
  f.open();
  for (const p of ["..\\other", "src/../other", "/abs", "C:\\abs", "\\\\network\\f", "src/a:stream", "NUL.txt", "."]) f.pin(p);
  assert.equal(await f.projectContext(root), "");
  f.disk.set(path, "x".repeat(3_000) + "omitted tail");
  f.pin(".\\src\\index.ts");
  f.pin("SRC/INDEX.TS");
  for (const p of ["b", "c", "d", "e"]) f.pin(p);
  assert.deepEqual([...f.saved.values()], [["src/index.ts", "b", "c", "d"]]);
  const text = await f.projectContext(root);
  assert.match(text, /first 3,000 characters only/);
  assert.doesNotMatch(text, /omitted tail/);
  f.buffers.set(path, "x".repeat(3_000) + "omitted buffer");
  assert.doesNotMatch(await f.projectContext(root), /omitted buffer/);
});

test("unreadable or oversized files show status without stale content, even with a buffer", async () => {
  const f = fixture();
  f.open();
  f.disk.set(path, "original");
  f.pin("src/index.ts");
  f.buffers.set(path, "dirty");
  f.disk.set(path, new Error("outside workspace"));
  f.pin("deleted");
  f.disk.set(root + "\\large", "x".repeat(512 * 1024 + 1));
  f.pin("large");
  const text = await f.projectContext(root);
  assert.match(text, /src\/index.ts.*Unavailable/);
  assert.match(text, /deleted.*Unavailable/);
  assert.match(text, /large.*Omitted/);
  assert.doesNotMatch(text, /original|outside workspace|dirty/);
  assert.ok(f.reads.every(r => !r.absolute.endsWith("large")));
});

test("failed storage changes remain visible and never pretend to have forgotten pins", async () => {
  const f = fixture();
  f.open();
  f.pin("src/index.ts");
  f.store.set = () => {};
  f.click("Unpin");
  assert.match(f.find(e => e.role === "status").textContent, /Could not update/);
  assert.match(await f.projectContext(root), /src\/index.ts/);
  assert.ok(f.find(e => e.tag === "button" && e.children[0] === "Unpin"));
});
