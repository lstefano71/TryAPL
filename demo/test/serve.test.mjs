import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { serve } from "../serve.mjs";

async function withServer(pages, run) {
  const root = await mkdtemp(join(tmpdir(), "tryapl-serve-")) + sep;
  await writeFile(join(root, "index.html"), "<p>hi</p>");
  await writeFile(join(root, "disk.bin"), "0123456789");
  await writeFile(join(root, ".secret"), "no");
  await mkdir(join(root, "sub"));
  const { server, url } = await serve({ port: 0, pages, root });
  try {
    await run(url);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
}

test("serves byte ranges with isolation headers", () => withServer(false, async (url) => {
  const full = await fetch(url);
  assert.equal(await full.text(), "<p>hi</p>");
  assert.equal(full.headers.get("cross-origin-embedder-policy"), "require-corp");
  assert.equal(full.headers.get("cross-origin-opener-policy"), "same-origin");
  const part = await fetch(url + "disk.bin", { headers: { Range: "bytes=2-4" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), "bytes 2-4/10");
  assert.equal(await part.text(), "234");
  const suffix = await fetch(url + "disk.bin", { headers: { Range: "bytes=-3" } });
  assert.equal(await suffix.text(), "789");
  const bad = await fetch(url + "disk.bin", { headers: { Range: "bytes=20-30" } });
  assert.equal(bad.status, 416);
  await bad.arrayBuffer();
}));

test("pages mode sends no isolation headers and lives under the project path", () => withServer(true, async (url) => {
  assert.match(url, /\/tryapl-vnext\/$/);
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cross-origin-embedder-policy"), null);
  await page.arrayBuffer();
  const root = await fetch(new URL("/", url), { redirect: "manual" });
  assert.equal(root.status, 302);
  assert.equal(root.headers.get("location"), "/tryapl-vnext/");
}));

test("refuses traversal, dotfiles, other methods and other hosts", () => withServer(false, async (url) => {
  for (const path of ["..%2fx", "%2e%2e/x", ".secret", "sub/..%2f..%2fx"]) {
    const response = await fetch(url + path);
    assert.equal(response.status, 404, path);
    await response.arrayBuffer();
  }
  const post = await fetch(url, { method: "POST" });
  assert.equal(post.status, 405);
  await post.arrayBuffer();
  const { request } = await import("node:http");
  const status = await new Promise((resolve, reject) => {
    request(url, { headers: { Host: "evil.example" } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on("error", reject).end();
  });
  assert.equal(status, 403);
}));
