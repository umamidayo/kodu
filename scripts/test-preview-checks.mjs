import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function load(name) {
  const source = readFileSync(new URL("../src/" + name + ".ts", import.meta.url), "utf8");
  const code = ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 });
  const exports = {};
  new Function("exports", "require", code)(exports, () => ({}));
  return exports;
}
const { validateCheck } = load("previewChecks");

test("preview check arguments are bounded and only known fields reach the page", () => {
  assert.deepEqual(validateCheck({action:"snapshot", width:375, expression:"extra"}), { action:"snapshot", width:375, wait_ms:150 });
  assert.deepEqual(validateCheck({action:"scroll", dy:-100, width:1280, text:"extra"}), {action:"scroll", dy:-100, width:1280, wait_ms:150});
  for (const cmd of [{ action:"eval" }, { action:"snapshot", width:10000 }, { action:"scroll", dy:-2100 },
    { action:"fill", target:1, text:"x".repeat(501) }, { action:"click", target:0 }, { action:"screenshot", wait_ms:2001 }])
    assert.throws(() => validateCheck(cmd));
});

function menu(width) {
  const source = readFileSync(new URL("../src-tauri/src/preview-check.js", import.meta.url), "utf8");
  let handler, hits = 0;
  const button = {
    localName:"button", isConnected:true, innerText:"Menu", getAttribute:()=>null,
    getBoundingClientRect:()=>({ x:10, y:10, left:10, top:10, width:40, height:30 }),
    checkVisibility:()=>true, matches:()=>false, closest:()=>null, contains:node=>node===button,
    click:()=>{ hits++; button.innerText = "Close"; },
  };
  const document = {
    querySelectorAll:()=>[button], createTreeWalker:()=>({nextNode:()=>null}),
    title:"Fixture", documentElement:{scrollWidth:width}, elementFromPoint:()=>button,
  };
  const parent = {};
  new Function("addEventListener","document","NodeFilter","window","parent","innerWidth","innerHeight","scrollY",source)(
    (_,fn)=>{handler=fn},document,{SHOW_TEXT:4},{},parent,width,700,0);
  return {
    count:()=>hits,
    send:async (cmd, origin="http://tauri.localhost")=>{
      let result;
      await handler({ origin, data:{__koduCheck:cmd}, source:parent, ports:[{postMessage:value=>{result=value},close(){}}] });
      return result;
    },
  };
}

for (const width of [375,1280]) test("preview menu at " + width + " px rejects foreign and stale clicks", async () => {
  const page = menu(width);
  const snapshot = await page.send({ action:"snapshot" });
  assert.equal(snapshot.width,width);
  assert.equal(snapshot.elements[0].name,"Menu");
  const cmd = { action:"click", target:snapshot.elements[0].id, targetWidth:width, revision:snapshot.revision };
  assert.equal(await page.send(cmd,"https://example.org"),undefined);
  assert.match((await page.send({...cmd,targetWidth:700})).error,/Target changed/);
  assert.equal(page.count(),0);
  assert.equal((await page.send(cmd)).elements[0].name,"Close");
  assert.match((await page.send(cmd)).error,/Target changed/);
  assert.equal(page.count(),1);
});

test("recording report excludes sampler gaps and distinguishes playback drops", () => {
  const { timingReport } = load("videoReview");
  const frames = [0, .02, .04, .15, .18].map((mediaTime,i) => ({mediaTime, presentedFrames:[1,2,3,6,7][i]}));
  const report = timingReport(frames, 1);
  assert.match(report,/3 consecutive intervals.*median 20.00 ms.*p95 30.00 ms/);
  assert.match(report,/sampler 2.*playback drops 1/);
  assert.match(report,/game performance remains unverified/);
  assert.match(timingReport([],0),/Too few/);
});
