// Vendors the Learn-tab notebooks from Dyalog/dyalog-jupyter-notebooks at a pinned commit.
// Usage: node fetch-notebooks.mjs   (writes notebooks/*.ipynb, LICENSE, manifest.json)
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const REPO = "Dyalog/dyalog-jupyter-notebooks";
const COMMIT = "40437e209e405030d6d2d889322f3a8f389e238f";
const here = fileURLToPath(new URL(".", import.meta.url));
const out = `${here}notebooks/`;

const html = await readFile(`${here}../index.html`, "utf8");
const prefix = `https://github.com/${REPO}/blob/master/`;
const names = [...html.matchAll(/data-url="([^"]+\.ipynb)"/g)]
  .map(m => m[1])
  .filter(u => u.startsWith(prefix))
  .map(u => u.slice(prefix.length));
if (names.length === 0) throw new Error("no notebooks found in index.html");

async function fetchRaw(path) {
  const url = `https://raw.githubusercontent.com/${REPO}/${COMMIT}/${encodeURIComponent(path)}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

await mkdir(out, { recursive: true });
const files = {};
for (const name of [...names, "LICENSE"]) {
  const bytes = await fetchRaw(name);
  if (name.endsWith(".ipynb")) JSON.parse(bytes.toString("utf8"));
  await writeFile(out + name, bytes);
  files[name] = createHash("sha256").update(bytes).digest("hex");
  console.log(`${files[name].slice(0, 12)}  ${name}`);
}
await writeFile(`${out}manifest.json`, JSON.stringify({ repository: REPO, commit: COMMIT, license: "MIT", files }, null, 2) + "\n");
