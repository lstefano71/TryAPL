import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createDocument, decodeFragment, encodeFragment, expressionQuery, inflateBounded, LIMITS,
  parseJson, parseLegacyQuery, SessionDocumentError, toJson,
} from "../src/session-doc.mjs";

const sample = () => {
  const doc = createDocument({ interpreter: "21.0.55109", seed: 42, created: "2026-01-01T00:00:00Z" });
  doc.steps.push(
    { source: "s←'it''s 50% ⍺' ⋄ s", inputs: [], output: "it's 50% ⍺\n", error: false },
    { source: "r←⍞", inputs: ["x%"], error: false },
    { source: ")clear", inputs: [], error: false, reseed: 7 },
  );
  return doc;
};

test("fragment and JSON round trips preserve the document", async () => {
  const doc = sample();
  const fragment = await encodeFragment(doc);
  assert.match(fragment, /^session=v1\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(await decodeFragment(`#${fragment}`), parseJson(toJson(doc)));
  assert.equal((await decodeFragment(`#${fragment}`)).steps[0].source, doc.steps[0].source);
});

test("non-session fragments are ignored", async () => {
  assert.equal(await decodeFragment("#intro"), null);
});

test("malformed documents and links are rejected", async () => {
  await assert.rejects(decodeFragment("#session=v9.AAAA"), /codec/);
  await assert.rejects(decodeFragment("#session=v1.***"), /base64url/);
  await assert.rejects(decodeFragment("#session=v1.AAAA"), SessionDocumentError);
  assert.throws(() => parseJson("{"), /not valid JSON/);
  assert.throws(() => parseJson(JSON.stringify({ format: "x" })), /Not a TryAPL/);
  const doc = sample();
  doc.steps[0].source = " ";
  assert.throws(() => toJson(doc), /no source/);
  doc.steps[0].source = "1";
  doc.guestFiles = ["a.dws"];
  assert.throws(() => toJson(doc), /guest files/);
  doc.guestFiles = [];
  doc.steps = Array.from({ length: LIMITS.steps + 1 }, () => ({ source: "1" }));
  assert.throws(() => toJson(doc), /more than/);
});

test("decompression is bounded", async () => {
  const zeros = new Blob([new Uint8Array(100_000)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const bytes = new Uint8Array(await new Response(zeros).arrayBuffer());
  assert.equal((await inflateBounded(bytes, 100_000)).length, 100_000);
  await assert.rejects(inflateBounded(bytes, 1000), /expands beyond/);
});

test("legacy tryapl.org queries", () => {
  const expression = "'50% ⍺'∊⍨'%'";
  const query = expressionQuery(expression);
  assert.deepEqual(parseLegacyQuery(query), { expression, clear: true, run: false, workspace: null });
  assert.equal(parseLegacyQuery("?q=100%25&run").expression, "100%");
  assert.equal(parseLegacyQuery("?q=1+%25+2").expression, "1 % 2");
  assert.equal(parseLegacyQuery("?a=" + escape(escape("⍳5"))).expression, "⍳5");
  assert.equal(parseLegacyQuery("?q=1%20").run, false);
  assert.equal(parseLegacyQuery("?foo=1"), null);
  assert.equal(parseLegacyQuery(""), null);
});
