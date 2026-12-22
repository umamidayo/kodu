import { test } from "node:test";
import assert from "node:assert/strict";
import { readFilePage, TOOL_RESULT_LIMIT } from "../src/fileRead.ts";

const path = "C:\\demo\\src\\capture.rs";
const lines = Array.from({ length: 1800 }, (_, i) => "fn test_" + String(i + 1).padStart(4, "0") + "() { /* file search benchmark */ }");
const footer = /\n\n\[More from line (\d+)(?:, column (\d+))?\. Call read_file with the same path and continuation="([^"]+)"\.\]$/;

async function pages(text, options = {}) {
  const result = [];
  do {
    const page = await readFilePage(path, text, options);
    assert.ok(page.length < TOOL_RESULT_LIMIT);
    assert.ok(!page.startsWith("Error:"), page.slice(0, 100));
    const more = page.match(footer);
    if (options.continuation) assert.match(page, new RegExp("^" + options.continuation.split(":")[0] + "[:\\t]"));
    result.push(page.replace(footer, ""));
    if (!more) break;
    assert.ok(result.length < 25, "pagination must make progress");
    options = { continuation: more[3] };
  } while (true);
  return result;
}

test("the full 1,800-line report fixture survives the tool limit, including the middle", async () => {
  const expected = lines.map((line, i) => (i + 1) + "\t" + line);
  const result = await pages(lines.join("\r\n"));
  assert.equal(result.length, 3);
  assert.deepEqual(result.join("\n").split("\n"), expected);
  assert.equal(expected.join("\n").length, 92492);
  const range = await pages(lines.join("\n"), { start_line: 43, end_line: 1410 });
  assert.deepEqual(range.join("\n").split("\n"), expected.slice(42, 1410));
});

test("line-count cap preserves blank lines and inclusive ranges", async () => {
  const text = "x\n\n".repeat(1100);
  const result = await pages(text);
  assert.equal(result.length, 2);
  assert.equal(result[1].split("\n")[0], "2001\tx");
  assert.deepEqual(await pages(text, { start_line: 2, end_line: 3 }), ["2\t\n3\tx"]);
  assert.deepEqual(await pages(""), ["(empty file)"]);
});

test("one oversized line resumes without lost characters or broken surrogate pairs", async () => {
  const original = "a" + "🦊".repeat(46000);
  const result = await pages("before\r\n" + original + "\r\nafter");
  assert.equal(result.shift(), "1\tbefore");
  let reconstructed = "";
  for (const row of result.join("\n").split("\n")) {
    if (row === "3\tafter") continue;
    const [, offset, value] = row.match(/^2(?::(\d+))?\t(.*)$/);
    assert.equal(Number(offset ?? 1), reconstructed.length + 1);
    assert.ok(value.isWellFormed());
    reconstructed += value;
  }
  assert.equal(reconstructed, original);
  assert.ok(result.at(-1).endsWith("3\tafter"));
});

test("rejects changed content, wrong files, tampered or mixed cursors, and invalid ranges", async () => {
  const text = lines.join("\n");
  const continuation = (await readFilePage(path, text, {})).match(footer)[3];
  for (const [file, content, opts] of [
    [path, text.replace("0002", "5678"), { continuation }],
    [path + "x", text, { continuation }],
    [path, text, { continuation: "2" + continuation }],
    [path, text, { continuation, start_line: 12 }],
    [path, text, { continuation: "bogus" }],
    [path, text, { start_line: 0 }],
    [path, text, { start_line: 2001 }],
    [path, text, { start_line: 4, end_line: 3 }],
  ]) assert.match(await readFilePage(file, content, opts), /^Error:/);
});
