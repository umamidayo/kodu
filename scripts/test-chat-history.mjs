import assert from "node:assert/strict";
import { test } from "node:test";
import { chatHistory } from "../src/chatHistory.ts";
import { nextSuggestion, suggestionSuffix, suggestionText } from "../src/chatSuggestion.ts";
import { parseReply, promptFor } from "../src/providerProtocol.ts";

function fixture() {
  const legacy = new Map();
  const disk = new Map();
  const warnings = [];
  const storage = {
    get length() { return legacy.size; },
    key: i => [...legacy.keys()][i],
    getItem: k => legacy.get(k) ?? null,
    removeItem: k => legacy.delete(k),
  };
  let failure;
  const invoke = async (command, { record, workspace, expected, importing }) => {
    if (command === "history_load") return {
      records: [...disk.values()].filter(r => r.workspace === workspace).map(r => structuredClone(r)), unreadable: 0,
    };
    assert.equal(command, "history_save");
    const k = record.workspace + record.chat.id;
    const previous = disk.get(k);
    if (previous && importing) return;
    if (failure === record.chat.id) throw Error("disk full");
    assert.equal(expected, previous?.revision ?? null);
    await new Promise(setImmediate);
    if (record.chat.messages.length) disk.set(k, structuredClone(record));
    else disk.delete(k);
  };
  return { history: () => chatHistory(invoke, storage, msg => warnings.push(msg)), legacy, disk, warnings,
    fail: id => { failure = id; } };
}
const chat = (id, text) => ({ id, title: id, messages: [{ role:"assistant", content:text }] });

test("all legacy workspaces migrate independently, including more than 40 chats", async () => {
  const f = fixture();
  const older = Array.from({ length: 42 }, (_, i) => chat(String(i), "history"));
  f.legacy.set("kodu:chats:a",JSON.stringify(older));
  f.legacy.set("kodu:chats:b",JSON.stringify([chat("0", "different project")]));
  f.legacy.set("kodu:chat:last:a", "0");
  await f.history().migrateOthers();
  assert.equal(f.legacy.size, 1);
  const reload = f.history();
  assert.deepEqual((await reload.load("chats:a")).map(c => c.id), older.map(c => c.id));
  assert.equal((await reload.load("chats:b"))[0].messages[0].content, "different project");
});

test("a failed migration leaves its source intact and resumes without reverting a newer file", async () => {
  const f = fixture();
  const source = JSON.stringify([chat("x","first"),chat("y","second")]);
  f.legacy.set("kodu:chats:a",source);
  f.fail("y");
  const h = f.history();
  assert.equal((await h.load("chats:a")).length, 2);
  assert.equal(f.legacy.get("kodu:chats:a"),source);
  assert.match(f.warnings[0],/original was kept/);
  h.save("chats:a",chat("x","updated"));
  await h.flush();
  f.fail(null);
  const result = await f.history().load("chats:a");
  assert.equal(result.find(c => c.id === "x").messages[0].content, "updated");
  assert.equal(result.length,2);
  assert.equal(f.legacy.size,0);
});

test("pending saves coalesce, update flush refuses failed saves, then retries", async () => {
  const f = fixture();
  const h = f.history();
  h.save("chats:a",chat("x","a"));
  await Promise.resolve();
  h.save("chats:a",chat("x","b"));
  h.save("chats:a",chat("x","c"));
  await h.flush();
  assert.equal(f.disk.get("chats:ax").chat.messages[0].content, "c");
  f.fail("x");
  h.save("chats:a",chat("x","d"));
  await assert.rejects(h.flush(),/disk full/);
  assert.equal(f.disk.get("chats:ax").chat.messages[0].content,"c");
  f.fail(null);
  await h.flush();
  assert.equal(f.disk.get("chats:ax").chat.messages[0].content,"d");
  h.save("chats:a",{ id:"x", messages:[] });
  await h.flush();
  assert.equal(f.disk.size,0);
});

test("suggestions stay separate from replies, ignore interactive choices and respect draft selection", () => {
  const tools = [{function:{name:"switch_mode"}}];
  const suggestion = "Can we test the fallback?";
  const reply = parseReply(JSON.stringify({answer:"The fix is ready.",suggestion}),tools);
  assert.equal(reply.content, "The fix is ready.");
  assert.match(promptFor([],tools,undefined,true), /"suggestion"/);
  assert.doesNotMatch(promptFor([],tools,undefined,false), /"suggestion"/);
  const messages = [{role:"assistant",...reply}];
  assert.equal(nextSuggestion(messages,"agent"),suggestion);
  assert.equal(suggestionSuffix(suggestion, {value:"can",selectionStart:3,selectionEnd:3})," we test the fallback?");
  assert.equal(suggestionSuffix(suggestion, {value:"can",selectionStart:0,selectionEnd:3}),"");
  assert.equal(suggestionSuffix(suggestion, {value:"no",selectionStart:2,selectionEnd:2}),"");
  for (const input of ["/action", "Hi\nother", "@file","abc\u202eabc","a".repeat(100)]) assert.equal(suggestionText(input),"");
  assert.equal(nextSuggestion([{role:"assistant",content:"~~~kodu-options\nYes\nNo\n~~~"}],"agent"),"");
  assert.match(nextSuggestion([{role:"assistant",content:"Updated the component."}],"agent"),/regressions/);
});
