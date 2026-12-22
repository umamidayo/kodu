import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { Marked } from "marked";
import { designHeader, fileName, previewSource, revision } from "../src/chatDesign.ts";

test("three prototypes in a Markdown response retain their IDs across revisions", () => {
  const fence = String.fromCharCode(96).repeat(3);
  const md = new Marked();
  const variants = new Map();
  const mock = (lang, text) => fence + lang + "\n" + text + "\n" + fence + "\n";
  for (const t of md.lexer([mock("kodu-html a Integrated", "<h1>One</h1>"),
    mock("kodu-jsx b Gallery", "function App(){return <p>Gallery</p>}"),
    mock("kodu-html c Floating", "<button>Float</button>"),
    mock("kodu-html a Integrated", "<h1>Two</h1>")].join("\n"))) {
    if (t.type === "code") revision(variants, t.lang, t.text);
  }
  assert.deepEqual([...variants.keys()], ["a", "b", "c"]);
  assert.equal(variants.get("b")[0].type, "jsx");
  assert.deepEqual(variants.get("a").map(d => [d.code, d.revision]), [["<h1>One</h1>", 1], ["<h1>Two</h1>", 2]]);
  assert.equal(designHeader("html"), undefined);
  assert.equal(designHeader("kodu-html ../../outside"), undefined);
  assert.equal(fileName("kodu-file results.csv"), "results.csv");
  for (const bad of ["kodu-file ../report.md", "kodu-file readme.cmd", "kodu-file a.html"]) assert.equal(fileName(bad), undefined);
});

test("sandbox policy precedes generated code, disallows external resources and form submissions", () => {
  const frame = previewSource("<button>Example</button>");
  assert.ok(frame.indexOf("Content-Security-Policy") < frame.indexOf("<button>"));
  for (const directive of ["default-src 'none'", "frame-src 'none'", "form-action 'none'", "worker-src 'none'", "base-uri 'none'"]) assert.ok(frame.includes(directive));
});

function mockWindow() {
  const actions = [], nodes = [];
  const h = (type, props, ...children) => {
    const node = { type, props, children, append: (...more) => children.push(...more), remove() {}, close() {}, showModal() {} };
    nodes.push(node);
    return node;
  };
  const state = { root: "project" };
  let approved = false;
  const deps = {
    "./state": { state },
    "./ui": { h, confirmBox: async () => approved, toast: message => assert.fail(message) },
    "@tauri-apps/plugin-dialog": { open: async () => "project/build.exe" },
    "@tauri-apps/api/core": { invoke: async (_, { request }) => {
      actions.push(request);
      if (request.action === "list") return JSON.stringify([{ title:"Demo", pid:5, started:"100", handle:"123", exe:"project/build.exe" }]);
      if (request.action === "inspect") return JSON.stringify([{ name:"Demo button", role:"Button", canInvoke:true, id:"5.123.7" }]);
      return "done";
    } },
  };
  const code = ts.transpile(readFileSync(new URL("../src/development.ts", import.meta.url), "utf8"),
    { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 });
  const api = {};
  new Function("exports", "require", "document", code)(api, id => deps[id], { body: h("body") });
  return { api, state, actions, approve: () => { approved = true; }, select: () => nodes.find(n => n.children.includes("Demo · PID 5")).props.onclick() };
}

test("switching providers excludes prior screenshot bytes from new requests", () => {
  const agent = readFileSync(new URL("../src/agent.ts", import.meta.url), "utf8");
  const start = agent.indexOf("function apiMessages(");
  const source = agent.slice(start, agent.indexOf("\n}", start) + 2);
  const code = ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 });
  const convert = new Function("canSeeImages", "backend", code + "\nreturn apiMessages;")(m => m !== "text", m => m);
  const msg = { role: "user", content: "Review", images: ["private-image"], imageProvider: "codex" };
  assert.match(JSON.stringify(convert([msg], "", "codex")), /private-image/);
  for (const model of ["gateway", "text", undefined])
    assert.doesNotMatch(JSON.stringify(convert([msg], "", model)), /private-image/);
});

test("desktop actions require a selection, explicit approval and a fresh, bound control", async () => {
  const { api, state, actions, approve, select } = mockWindow();
  const inspect = () => api.appCheck({ action: "inspect" });
  const invoke = () => api.appCheck({ action: "invoke", target: 1, name: "injected", pid: 44 });
  await assert.rejects(inspect, /select/);
  await api.chooseDevelopmentWindow();
  select();
  await assert.rejects(inspect, /declined/);
  await assert.rejects(invoke, /Inspect again/);
  assert.deepEqual(actions, [{ action:"list" }]);
  approve();
  assert.match(await inspect(), /Demo button/);
  await invoke();
  assert.deepEqual(actions.at(-1), { action:"invoke", pid:5, started:"100", handle:"123", target:"5.123.7", name:"Demo button", role:"Button" });
  await assert.rejects(invoke, /Inspect again/);
  state.root = "other";
  await assert.rejects(inspect, /select/);
  state.root = "project";
  api.disconnectWindow();
  await assert.rejects(inspect, /select/);
  assert.equal(actions.length, 3);
});
