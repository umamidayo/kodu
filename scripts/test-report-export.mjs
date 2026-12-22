// node --experimental-strip-types --test scripts/test-report-export.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { exportReport } from "../src/reportExport.ts";
import { revision, fileName } from "../src/chatDesign.ts";
import { staticSvg } from "../src/vectorAsset.ts";

const report = "# Kodu report\n\nReviewed **42 tests**.\n\n- One\n- Two\n\n| Case | Result |\n| --- | --- |\n| Preview | Pass |\n\n![Sample](https://example.invalid/pixel)";

test("Markdown exports as a complete PDF with an embedded font", async () => {
  const data = Buffer.from(await exportReport("pdf", report, true), "base64").toString("latin1");
  assert.match(data, /^%PDF-/);
  assert.match(data, /\/FontFile2 /);
  assert.match(data.trimEnd(), /%%EOF$/);
});

test("DOCX contains heading, styled text and table with no external image link", async () => {
  const zip = Buffer.from(await exportReport("docx", report, true), "base64");
  const parts = {};
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
    const nameLength = zip.readUInt16LE(at + 26);
    const name = zip.toString("utf8", at + 30, at + 30 + nameLength);
    const offset = at + 30 + nameLength + zip.readUInt16LE(at + 28);
    const end = offset + zip.readUInt32LE(at + 18);
    const data = zip.subarray(offset, end);
    parts[name] = (zip.readUInt16LE(at + 8) === 8 ? inflateRawSync(data) : data).toString("utf8");
    at = end;
  }
  const xml = parts["word/document.xml"];
  assert.match(xml, /Heading1/);
  assert.match(xml, /<w:b\/>.*42 tests/);
  assert.match(xml, /<w:tbl>.*Preview.*Pass/);
  assert.doesNotMatch(parts["word/_rels/document.xml.rels"], /example\.invalid/);
});

test("unbounded documents and unsafe filename hints are rejected", async () => {
  await assert.rejects(exportReport("docx", "x".repeat(200001), false), /larger reports/);
  assert.equal(fileName("kodu-file ../private.txt"), undefined);
  assert.equal(fileName("kodu-file status.md"), "status.md");
});

test("static artwork participates in revision history and rejects XML directives before parsing", () => {
  const versions = new Map();
  const v1 = revision(versions, "kodu-svg badge Badge", "<svg/>");
  const v2 = revision(versions, "kodu-svg badge New badge", "<svg>updated</svg>");
  assert.equal(v1.type, "svg");
  assert.equal(v2.revision, 2);
  assert.equal(versions.get("badge")[0].code, "<svg/>");
  assert.throws(() => staticSvg("<!DOCTYPE svg><svg/>"), /static SVG/);
  assert.throws(() => staticSvg("<?xml-stylesheet href='file.css'?><svg/>"), /static SVG/);
});
