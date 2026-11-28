// Smoke: boot the built demo in Edge and print state, console errors and a screenshot.
import { chromium } from "playwright-core";
import { serve } from "../serve.mjs";

const pages = process.argv.includes("--pages");
const { server, url } = await serve({ port: 0, pages });
const browser = await chromium.launch({ channel: "msedge" });
try {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  page.on("console", (m) => console.log(`[console.${m.type()}] ${m.text()}`));
  page.on("pageerror", (e) => console.log(`[pageerror] ${e.stack}`));
  context.on("request", (r) => { if (!r.url().startsWith(url.replace(/\/[^/]*\/?$/, ""))) console.log(`[external] ${r.url()}`); });
  const t0 = Date.now();
  await page.goto(url);
  await page.waitForFunction(() => globalThis.tryaplBrowser?.canSubmit() || ["failed", "unsupported", "exited"].includes(document.documentElement.dataset.runtimeState));
  console.log(`state after ${Date.now() - t0} ms:`, await page.locator("#runtimeState").textContent());
  const run = async (text) => {
    await page.evaluate(() => { session.focus(); session.selectionStart = session.selectionEnd = session.value.length; });
    await page.keyboard.insertText(text);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(100);
    await page.waitForFunction(() => globalThis.tryaplBrowser.canSubmit() || document.documentElement.dataset.runtimeState === "input");
  };
  for (const line of process.argv.slice(2).filter((a) => !a.startsWith("--"))) await run(line);
  console.log(await page.locator("#session").inputValue());
  await page.screenshot({ path: "smoke.png" });
} finally {
  await browser.close();
  server.close();
}
