import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const vendor = "node_modules/unkernel/dist/";
const files = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/style.css", ["style.css", "text/css; charset=utf-8"]],
  ...["browser.mjs", "guest.mjs", "ride.mjs"].map((name) => [`/${name}`, [name, "text/javascript"]]),
  ...["web.mjs", "_chunks/core.mjs", "_chunks/vk-host.mjs", "_chunks/vk-shader.mjs"]
    .map((name) => [`/sdk/${name}`, [vendor + name, "text/javascript", true]]),
  ["/sdk/unkernel.wasm", [vendor + "unkernel.wasm", "application/wasm", true]],
  ...["debian.erofs", "dyalog.ext4"].map((name) => [`/disk/${name}`, [`local/${name}`, "application/octet-stream", true]]),
]);

const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self'; style-src 'self'; frame-ancestors 'none'; form-action 'none'",
  "X-Content-Type-Options": "nosniff",
};

function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start <= end) return { start, end };
}

export async function serve({ port = 8080, onTransfer = () => {} } = {}) {
  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      if (error.code === "ERR_STREAM_PREMATURE_CLOSE" && response.destroyed) return;
      console.error(error);
      if (response.headersSent) response.destroy(error);
      else response.writeHead(500).end("Local asset read failed");
    });
  });

  async function handle(request, response) {
    const started = performance.now();
    for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
    if (request.headers.host !== `127.0.0.1:${server.address().port}`) {
      response.writeHead(403).end("Use the printed loopback address");
      return;
    }
    if (!["GET", "HEAD"].includes(request.method)) {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    const path = request.url.split("?")[0];
    const entry = files.get(path);
    if (!entry) {
      response.writeHead(404).end("Not found");
      return;
    }
    const [file, type, cache] = entry;
    const source = fileURLToPath(new URL(file, import.meta.url));
    let info;
    try {
      info = await stat(source);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
        .end(`Missing ${file}. Run npm ci and prepare-guest.sh as documented.`);
      return;
    }
    const { size, mtimeMs } = info;
    const etag = `"${size.toString(16)}-${mtimeMs.toString(16)}"`;
    response.setHeader("Accept-Ranges", "bytes");
    response.setHeader("Content-Type", type);
    response.setHeader("ETag", etag);
    response.setHeader("Cache-Control", cache ? "private, max-age=3600" : "no-cache");
    if (request.headers["if-none-match"] === etag) {
      response.writeHead(304).end();
      return;
    }
    const range = request.headers.range;
    const ifRange = request.headers["if-range"];
    const partial = range && (!ifRange || ifRange === etag);
    const bounds = partial ? byteRange(range, size) : { start: 0, end: size - 1 };
    if (!bounds) {
      response.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
      return;
    }
    const length = bounds.end - bounds.start + 1;
    response.setHeader("Content-Length", length);
    if (partial) response.setHeader("Content-Range", `bytes ${bounds.start}-${bounds.end}/${size}`);
    response.writeHead(partial ? 206 : 200);
    if (request.method === "HEAD") {
      response.end();
    } else {
      await pipeline(createReadStream(source, bounds), response);
      onTransfer({ path, bytes: length, partial: Boolean(partial), ms: performance.now() - started });
    }
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url } = await serve({ port: Number(process.env.PORT ?? 8080) });
  console.log(`Private TryAPL spike: ${url}`);
}
