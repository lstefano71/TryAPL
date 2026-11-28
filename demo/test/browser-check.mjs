// End-to-end check of the built demo in Edge, against the real guest. Run after `npm run build`.
//   node test/browser-check.mjs           server sends COOP/COEP
//   node test/browser-check.mjs --pages   no isolation headers (GitHub Pages); sw.js must provide them
//   node test/browser-check.mjs --url https://user.github.io/TryAPL/   an already deployed site
// Set BROWSER_EXECUTABLE to use a Chromium other than installed Edge.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { serve } from "../serve.mjs";

const pages = process.argv.includes("--pages");
const urlFlag = process.argv.indexOf("--url");
const remote = urlFlag > 0 ? new URL(process.argv[urlFlag + 1]).href : undefined;
const transfers = [];
const { server, url } = remote ? { url: remote } : await serve({ port: 0, pages, onTransfer: (t) => transfers.push(t) });
const origin = new URL(url).origin;
const executablePath = process.env.BROWSER_EXECUTABLE;
const browser = await chromium.launch(executablePath ? { executablePath } : { channel: "msedge" });
const unexpected = [];
const errors = [];
const TERMINAL = ["failed", "unsupported", "exited"];

async function newContext(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true, ...options });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  context.on("request", (request) => {
    const target = new URL(request.url());
    if (!["http:", "https:", "ws:", "wss:"].includes(target.protocol)) return;
    if (target.origin !== origin || request.method() !== "GET" || /\/Exec$/i.test(target.pathname)) {
      unexpected.push(`${request.method()} ${target}`);
    }
  });
  // A deployed site has no local server to count transfers, so count responses instead (bytes as sent, maybe compressed).
  if (remote) context.on("response", (response) => {
    const target = new URL(response.url());
    if (target.origin !== origin) return;
    transfers.push({ path: target.pathname, partial: response.status() === 206, bytes: Number(response.headers()["content-length"] ?? 0) });
  });
  context.on("page", (page) => {
    page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(`console: ${message.text()}`);
      if (process.env.TRACE) console.error(`[${message.type()}] ${message.text()}`);
    });
  });
  return context;
}

const state = (page) => page.evaluate(() => document.documentElement.dataset.runtimeState);

async function idle(page) {
  try {
    await page.waitForFunction((terminal) => globalThis.tryaplBrowser?.canSubmit()
      || terminal.includes(document.documentElement.dataset.runtimeState), TERMINAL);
  } catch (error) {
    throw new Error(`Not idle: ${await page.locator("#runtimeState").textContent()}`, { cause: error });
  }
  const now = await state(page);
  if (now !== "ready") throw new Error(`Expected ready, got ${now}: ${await page.locator("#runtimeState").textContent()}`);
}

async function open(context, address = url) {
  const page = await context.newPage();
  page.setDefaultTimeout(180_000);
  const started = Date.now();
  await page.goto(address);
  await idle(page);
  assert.equal(await page.evaluate(() => crossOriginIsolated), true);
  return { page, ms: Date.now() - started };
}

const transcript = (page) => page.locator("#session").inputValue();

// Types at the end of the session and presses Enter, like a user.
async function type(page, text, { wait = true } = {}) {
  await page.evaluate(() => {
    session.focus();
    session.selectionStart = session.selectionEnd = session.value.length;
  });
  const lines = text.split("\n");
  for (const [i, line] of lines.entries()) {
    // TryAPL inserts the continuation tab itself for unbalanced braces.
    await page.keyboard.insertText(i ? line.replace(/^\t/, "") : line);
    await page.keyboard.press("Enter");
  }
  if (wait) await idle(page);
}

async function run(page, text) {
  const before = (await transcript(page)).length;
  await type(page, text);
  return (await transcript(page)).slice(before);
}

async function waitInput(page) {
  await page.waitForFunction(() => globalThis.tryaplBrowser.awaitingInput());
}

async function dialogChoose(page, value) {
  const button = page.locator(`#sessionDialog button[value="${value}"]`);
  await button.waitFor();
  await button.click();
}

const results = {};
try {
  // ---- startup, persistence, errors, glyphs ----
  const main = await newContext();
  const offset = transfers.length;
  const { page, ms } = await open(main);
  results.readyMs = ms;
  assert.equal(await page.evaluate(() => tryaplRuntime.warm), true, "resumed from the warm-start snapshot");
  const received = transfers.slice(offset);
  results.downloadedMiB = +(received.reduce((n, t) => n + t.bytes, 0) / 2 ** 20).toFixed(1);
  results.diskRangeRequests = received.filter((t) => t.path.includes("/disk/") && t.partial).length;
  assert.ok(results.diskRangeRequests > 0, "the Dyalog disk is read with Range requests");
  assert.match(await page.locator("#runtimeState").textContent(), /Dyalog 21\.0\.\d+ in this tab/);

  await run(page, "value←6×7");
  assert.match(await run(page, "value"), /^42$/m);
  assert.match(await run(page, "1÷0"), /^DOMAIN ERROR/m);
  assert.match(await run(page, "value+1"), /^43$/m, "an error does not lose earlier state");
  assert.match(await run(page, "⎕SH 'uname -m'"), /^aarch64$/m, "no whitelist: ⎕SH works");
  assert.match(await run(page, "⎕←'out' ⋄ 1"), /^out\n1$/m, "⎕← output inside an expression");

  // ---- multiline definition ----
  await run(page, "Twice←{\n\t⍺←1\n\t⍺×2×⍵\n}");
  assert.match(await run(page, "Twice value"), /^84$/m);
  assert.match(await run(page, "3 Twice 1"), /^6$/m);

  // ---- interactive input ----
  await type(page, "r←⍞ ⋄ 'got ',r", { wait: false });
  await waitInput(page);
  assert.match(await page.locator("#runtimeState").textContent(), /Awaiting/);
  await page.keyboard.insertText("a%b ⍵");
  await page.keyboard.press("Enter");
  await idle(page);
  assert.match(await transcript(page), /^got a%b ⍵$/m);
  await type(page, "v←⎕ ⋄ v×2", { wait: false });
  await waitInput(page);
  await page.keyboard.insertText("21");
  await page.keyboard.press("Enter");
  await idle(page);
  assert.match(await transcript(page), /^42$/m);

  // ---- floating keyboard on a narrow viewport ----
  await page.setViewportSize({ width: 480, height: 800 });
  await page.locator(".ngn_mode").click();
  assert.ok(await page.locator(".ngn_lb.ngn_float").count(), "keyboard floats");
  const box = await page.locator(".ngn_lb").boundingBox();
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 481, "floating keyboard is within the viewport");
  await page.evaluate(() => {
    session.focus();
    session.selectionStart = session.selectionEnd = session.value.length;
  });
  await page.keyboard.insertText("+/");
  await page.locator(".ngn_lb b", { hasText: /^⍳$/ }).first().dispatchEvent("pointerdown");
  await page.keyboard.insertText("4");
  assert.equal(await page.evaluate(() => document.activeElement.id), "session", "editor keeps focus");
  assert.match((await transcript(page)).split("\n").at(-1), /^ {6}\+\/⍳4$/);
  await page.keyboard.press("Enter");
  await idle(page);
  assert.match(await transcript(page), /^10$/m);
  await page.locator("#oneLineInput").focus();
  await page.keyboard.insertText("2");
  await page.locator(".ngn_lb b", { hasText: /^×$/ }).first().dispatchEvent("pointerdown");
  await page.keyboard.insertText("3");
  assert.equal(await page.locator("#oneLineInput").inputValue(), "2×3");
  await page.keyboard.press("Enter");
  await idle(page);
  assert.match(await transcript(page), /^6$/m);
  await page.locator(".ngn_mode").click();
  await page.setViewportSize({ width: 1400, height: 900 });

  // ---- a lesson runs in the same workspace ----
  await page.locator("#learnTab").click();
  await page.locator('#lessonList a[data-url*="Game of Life"]').click();
  for (let cell = 1; cell < 8; cell++) {
    await page.waitForFunction(() => !document.getElementById("n").disabled);
    await idle(page);
    await page.locator("#n").click();
  }
  await page.waitForFunction(() => !document.getElementById("n").disabled);
  await idle(page);
  assert.match(await transcript(page), /r ← \(3 3 ⍴ ⍳ 9\) ∊ 2 3 4 5 8/);
  assert.match(await run(page, "+/,r"), /^5$/m, "the lesson's r is in the user's workspace");

  // ---- interrupt ----
  await type(page, "⎕←'long-start' ⋄ ({1+⍵}⍣1000000000)0", { wait: false });
  await page.waitForFunction(() => /^long-start$/m.test(session.value));
  const interruptStart = Date.now();
  await page.locator('#runtimeBar [data-action="interrupt"]').click();
  await idle(page);
  results.interruptMs = Date.now() - interruptStart;
  assert.match(await transcript(page), /INTERRUPT/);
  assert.match(await run(page, "value"), /^42$/m);

  // ---- a session to share: glyphs, quotes, percent, newline, random state, input, error ----
  await page.locator('#runtimeBar [data-action="restart"]').click();
  await dialogChoose(page, "yes");
  await page.waitForFunction(() => !globalThis.tryaplBrowser.canSubmit());
  await idle(page);
  assert.match(await run(page, "⎕NC'value'"), /^0$/m, "restart gives a clear workspace");
  const recorded = {};
  await run(page, "Half←{\n\t⍵÷2\n}");
  recorded.quote = await run(page, "s←'it''s 50% ⍺ \"q\"' ⋄ s");
  recorded.dfn = await run(page, "Half ≢s");
  recorded.random = await run(page, "?1000 1000 1000");
  await type(page, "r←⍞ ⋄ 'got ',r", { wait: false });
  await waitInput(page);
  await page.keyboard.insertText("50% ⍵");
  await page.keyboard.press("Enter");
  await idle(page);
  recorded.error = await run(page, "Half 'x'");
  recorded.after = await run(page, "s,r");
  assert.match(recorded.quote, /^it's 50% ⍺ "q"$/m);
  assert.match(recorded.error, /DOMAIN ERROR/);
  await page.locator('#runtimeBar [data-action="share-session"]').click();
  await page.locator("#runtimeToast", { hasText: "copied" }).waitFor();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(link, /#session=v1\./);
  results.shareLinkChars = link.length;

  // ---- open the link in a fresh context, preview, replay ----
  const fresh = await newContext();
  const other = (await open(fresh, link)).page;
  await other.locator("#sessionDialog[open]").waitFor();
  const preview = await other.locator("#sessionDialogBody").textContent();
  assert.match(preview, /it''s 50% ⍺/);
  assert.equal((await transcript(other)).includes("Half"), false, "nothing runs before Replay");
  await dialogChoose(other, "replay");
  await other.locator("#runtimeToast", { hasText: /Replayed 8 steps/ }).waitFor({ timeout: 300_000 });
  const replayed = await transcript(other);
  for (const [what, text] of Object.entries(recorded)) {
    assert.ok(replayed.includes(text.trim()), `replay reproduces the ${what} step: ${JSON.stringify(text)}`);
  }
  assert.ok(replayed.includes("50% ⍵"), "replay used the recorded input reply");
  await fresh.close();

  // ---- long lines: up to the limit they run; beyond it they are refused, not truncated ----
  const noise = (n, seed) => {
    let x = (seed + 1) * 2654435761 >>> 0;
    return Array.from({ length: n }, () => {
      x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
      return "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"[x % 62];
    }).join("");
  };
  for (let k = 1; k <= 4; k++) assert.match(await run(page, `≢big${k}←'${noise(3500, k)}'`), /^3500$/m);
  assert.match(await run(page, `≢'${noise(4100, 0)}'`), /lines are limited to 4080 characters/);

  // ---- an oversized session falls back to a file download ----
  await page.locator('#runtimeBar [data-action="share-session"]').click();
  const tooLarge = page.locator("#runtimeToast", { hasText: "too large" });
  await tooLarge.waitFor();
  const [download] = await Promise.all([page.waitForEvent("download"), tooLarge.locator("button", { hasText: "Download" }).click()]);
  assert.match(download.suggestedFilename(), /^tryapl-session-\d+\.json$/);

  // ---- exit and restart ----
  await type(page, "⎕OFF 0", { wait: false });
  await page.waitForFunction(() => document.documentElement.dataset.runtimeState === "exited");
  await page.locator('#runtimeBar [data-action="restart"]').click();
  await page.waitForFunction(() => document.documentElement.dataset.runtimeState !== "exited");
  await idle(page);
  assert.match(await run(page, "⎕NC'Half'"), /^0$/m);
  await main.close();

  // ---- legacy expression link with run: confirmation first ----
  const legacy = await newContext();
  const expression = "⍳3 ⍝ 100% ⍺";
  const legacyPage = (await open(legacy, `${url}?q=${encodeURIComponent(expression)}&run`)).page;
  await legacyPage.locator("#sessionDialog[open]").waitFor();
  assert.equal(await legacyPage.locator("#sessionDialogBody").textContent(), expression);
  await dialogChoose(legacyPage, "run");
  await legacyPage.waitForFunction(() => /^1 2 3$/m.test(document.getElementById("session").value));
  await idle(legacyPage);

  // ---- opt-in saving and restore offer ----
  await legacyPage.locator("#fileTab").click();
  await legacyPage.locator("#autosaveCheck").check();
  await run(legacyPage, "kept←'yes'");
  await legacyPage.locator("#storageStatus", { hasText: /Saved \d+ step/ }).waitFor();
  await legacyPage.goto(url);
  await idle(legacyPage);
  await legacyPage.locator("#runtimeToast", { hasText: "saved session" }).waitFor();
  await legacy.close();

  // ---- cold start: boot Debian and start Dyalog instead of resuming ----
  const coldContext = await newContext();
  const coldStart = await open(coldContext, `${url}?cold`);
  results.coldReadyMs = coldStart.ms;
  assert.equal(await coldStart.page.evaluate(() => tryaplRuntime.warm), false);
  assert.match(await run(coldStart.page, "2+2"), /^4$/m);
  await coldContext.close();

  // ---- unsupported browser: no interpreter download ----
  const bare = await newContext();
  const unsupported = await bare.newPage();
  await unsupported.addInitScript(() => { delete WebAssembly.Suspending; });
  const before = transfers.length;
  await unsupported.goto(url);
  await unsupported.waitForFunction(() => document.documentElement.dataset.runtimeState === "unsupported");
  assert.ok(!transfers.slice(before).some((t) => t.path.includes("/disk/") || t.path.endsWith(".wasm")));
  await bare.close();

  assert.deepEqual(unexpected, [], "only local GET requests, no /Exec");
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ mode: remote ?? (pages ? "pages (service worker)" : "headers"), browser: browser.version(), ...results }));
  console.log("Browser checks passed.");
} catch (error) {
  for (const context of browser.contexts()) {
    for (const page of context.pages()) {
      const info = await page.evaluate(() => ({
        state: document.getElementById("runtimeState")?.textContent,
        toast: document.getElementById("runtimeToast")?.hidden ? "" : document.getElementById("runtimeToast")?.textContent,
        dialog: document.getElementById("sessionDialog")?.open ? document.getElementById("sessionDialogTitle").textContent : "",
        tail: document.getElementById("session")?.value.slice(-1500),
      })).catch((e) => ({ error: e.message }));
      const { tail, ...rest } = info;
      console.error(`--- ${page.url().slice(0, 100)}\n${JSON.stringify(rest)}\n${tail ?? ""}`);
    }
  }
  throw error;
} finally {
  await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
}
