import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { serve } from "./server.mjs";

const transfers = [];
const { server, url } = await serve({ port: 0, onTransfer: (transfer) => transfers.push(transfer) });
let browser;
try {
  const executablePath = process.env.BROWSER_EXECUTABLE;
  browser = await chromium.launch(executablePath ? { executablePath } : { channel: "msedge" });
  const context = await browser.newContext();
  const unexpectedRequests = [];
  const errors = [];
  const trace = Boolean(process.env.SPIKE_TRACE);
  context.on("request", (request) => {
    const target = new URL(request.url());
    if (target.origin !== new URL(url).origin || request.method() !== "GET" || target.pathname === "/Exec") {
      unexpectedRequests.push(`${request.method()} ${target}`);
    }
  });
  context.on("page", (page) => {
    page.on("pageerror", (error) => errors.push(error.message));
    if (trace) page.on("console", (message) => console.error(message.text()));
  });

  async function boot(label) {
    const offset = transfers.length;
    const page = await context.newPage();
    page.setDefaultTimeout(95_000);
    await page.goto(trace ? `${url}?trace=1` : url);
    await waitState(page, "ready");
    const status = page.locator("#status");
    assert.match(await status.textContent(), /Dyalog 21\.0\.55109/);
    assert.equal(await page.evaluate(() => crossOriginIsolated), true);
    assert.ok(page.workers().length, "Unkernel must boot in a dedicated Web Worker");
    const received = transfers.slice(offset);
    const metrics = {
      label, browser: browser.version(), readyMs: Number(await status.getAttribute("data-startup-ms")),
      payloadBytes: received.reduce((n, item) => n + item.bytes, 0),
      wasmBytes: received.filter((item) => item.path.endsWith(".wasm")).reduce((n, item) => n + item.bytes, 0),
      wasmServeMs: Number((received.find((item) => item.path.endsWith(".wasm"))?.ms ?? 0).toFixed(1)),
      diskBytes: received.filter((item) => item.path.startsWith("/disk/")).reduce((n, item) => n + item.bytes, 0),
      diskRanges: received.filter((item) => item.path.startsWith("/disk/") && item.partial).length,
    };
    console.log(JSON.stringify(metrics));
    return { page, metrics };
  }

  const { page, metrics: cold } = await boot("cold browser");
  assert.ok(cold.wasmBytes > 0 && cold.diskRanges > 0);
  const transcript = page.locator("#transcript");
  const contents = () => transcript.textContent();
  const send = async (text) => {
    await page.locator("#source").fill(text);
    await page.locator("#submit").click();
  };
  const run = async (text) => {
    const before = (await contents()).length;
    await send(text);
    await waitState(page, "ready");
    return (await contents()).slice(before);
  };

  await run("value←6×7");
  assert.match(await run("value"), /^42$/m);
  assert.match(await run("1÷0"), /^DOMAIN ERROR(?::.*)?$/m);
  assert.match(await run("value+1"), /^43$/m);
  assert.match(await run("⎕SH 'uname -m'"), /^aarch64$/m);
  await run("Twice←{\n    2×⍵\n}");
  assert.match(await run("Twice value"), /^84$/m);
  assert.match(await run(")ED Twice"), /RIDE editor is not available/);
  assert.match(await run("value"), /^42$/m);

  await send("⎕←'before input' ⋄ response←⍞ ⋄ ⎕←'reply: ',response");
  await waitState(page, "input");
  assert.match(await contents(), /^before input$/m);
  assert.doesNotMatch(await contents(), /^reply: /m);
  await send("browser glyph ⍳");
  await waitState(page, "ready");
  assert.match(await contents(), /^reply: browser glyph ⍳$/m);

  await send("⎕←'long-start' ⋄ ({1+⍵}⍣1000000000)0");
  await page.waitForFunction(() => /^long-start$/m.test(document.getElementById("transcript").textContent));
  await waitState(page, "running");
  const interruptStart = performance.now();
  await page.locator("#interrupt").click();
  await waitState(page, "ready");
  console.log(`Interrupt to ready (Playwright wall time): ${(performance.now() - interruptStart).toFixed(1)} ms`);
  assert.match(await contents(), /INTERRUPT/m);
  assert.match(await run("value"), /^42$/m);

  const before = (await contents()).length;
  await page.locator("#measure").click();
  await waitState(page, "ready");
  const result = (await contents()).slice(before);
  assert.match(result, /Integer array work .* ms/);
  assert.match(result, /Floating-point array work .* ms/);
  assert.match(result, /VmRSS:\s+\d+ kB/);
  console.log(result.trim());

  await send("⎕OFF 0");
  await waitState(page, "exited");
  await page.locator("#restart").click();
  await waitState(page, "ready");
  assert.match(await run("⎕NC 'value'"), /^0$/m);
  assert.match(await run("6×7"), /^42$/m);
  await page.close();

  const cached = await boot("cached browser");
  assert.ok(cached.metrics.payloadBytes < cold.payloadBytes, "Browser cache should avoid transferring at least one asset");
  await cached.page.close();

  const unsupported = await context.newPage();
  const offset = transfers.length;
  await unsupported.addInitScript(() => { delete WebAssembly.Suspending; });
  await unsupported.goto(url);
  await waitState(unsupported, "unsupported");
  assert.match(await unsupported.locator("#status").textContent(), /JSPI/i);
  assert.ok(!transfers.slice(offset).some((item) => item.path.startsWith("/disk/") || item.path.endsWith(".wasm")));
  assert.equal(unsupported.workers().length, 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpectedRequests, []);
  console.log("Browser RIDE checks passed (local-only requests).");
} finally {
  try {
    await browser?.close();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function waitState(page, expected) {
  try {
    await page.waitForFunction((name) => {
      const state = document.getElementById("status").dataset.state;
      return state === name || ["failed", "unsupported", "exited"].includes(state);
    }, expected);
    assert.equal(await page.locator("#status").getAttribute("data-state"), expected);
  } catch (error) {
    throw new Error(`Waiting for ${expected}: ${await page.locator("#status").textContent()}\n${await page.locator("#transcript").textContent()}`, { cause: error });
  }
}
