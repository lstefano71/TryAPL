import assert from "node:assert/strict";
import { test } from "node:test";
import { serve } from "./server.mjs";

test("spike only serves local allowlisted assets and supports byte ranges", async (t) => {
  const { server, url } = await serve({ port: 0 });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  assert.equal(server.address().address, "127.0.0.1");
  const page = await fetch(url);
  assert.equal(page.headers.get("cross-origin-opener-policy"), "same-origin");
  assert.equal(page.headers.get("cross-origin-embedder-policy"), "require-corp");
  assert.match(page.headers.get("content-security-policy"), /connect-src 'self'/);
  await page.text();

  const wasm = `${url}sdk/unkernel.wasm`;
  const range = await fetch(wasm, { headers: { Range: "bytes=0-3" } });
  assert.equal(range.status, 206);
  assert.match(range.headers.get("content-range"), /^bytes 0-3\/\d+$/);
  assert.equal(range.headers.get("content-type"), "application/wasm");
  assert.deepEqual(new Uint8Array(await range.arrayBuffer()), Uint8Array.of(0, 97, 115, 109));
  const head = await fetch(wasm, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("etag"), range.headers.get("etag"));
  const invalid = await fetch(wasm, { headers: { Range: "bytes=999999999-" } });
  assert.equal(invalid.status, 416);
  await invalid.text();

  for (const [path, status, method] of [["local/dyalog.deb", 404], ["sdk/node.mjs", 404], ["Exec", 405, "POST"]]) {
    const response = await fetch(`${url}${path}`, { method });
    assert.equal(response.status, status);
    await response.text();
  }
});
