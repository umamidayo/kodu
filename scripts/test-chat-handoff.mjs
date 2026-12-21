// Run with node --experimental-strip-types --test scripts/test-chat-handoff.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { cleanPrompt, handoffText } from "../src/chatHandoff.ts";

test("transfers visible conversation and plan text without hidden context", () => {
  const draft = handoffText([
    { role: "system", content: "private system" },
    { role: "user", display: "Review this", content: "private attachment", references: ["src/main.ts:4-7"] },
    { role: "assistant", content: "Found it", plans: ["Change the default"], reasoning: "private reasoning" },
    { role: "tool", content: "private logs" },
    { role: "user", nudge: true, content: "private reminder" },
    { role: "user", content: "Look here\n\n<attached_file path='a'>private attachment</attached_file>" },
  ], "plan");
  assert.match(draft, /Review this[\s\S]+src\/main.ts:4-7[\s\S]+Found it[\s\S]+Change the default[\s\S]+Look here/);
  assert.match(draft, /planning only/);
  assert.doesNotMatch(draft, /private/);
  assert.equal(handoffText([{ role: "tool", content: "ignored" }], "agent"), "");
});

test("keeps the goal, latest request and recent work when shortening a long chat", () => {
  const draft = handoffText([
    { role: "user", content: "original goal" },
    { role: "assistant", content: "a".repeat(20_000) },
    { role: "user", content: "latest request" },
    { role: "assistant", content: "b".repeat(30_000) + "recent work" },
  ], "ask");
  assert.match(draft, /read-only/);
  assert.match(draft, /original goal[\s\S]+omitted[\s\S]+latest request[\s\S]+recent work/);
  assert.ok(draft.length < 34_000);
});

test("removes terminal controls and normalizes line endings", () => {
  assert.equal(cleanPrompt("hello\r\n\x1b[201~\x03world\r"), "hello\n[201~world");
});
