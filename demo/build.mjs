// Builds the static in-browser TryAPL demo into dist/ (relative paths, so it also works under user.github.io/repo/).
// Prerequisites: npm ci; local/debian.erofs and local/dyalog.ext4 from prepare-guest.sh; notebooks/ from fetch-notebooks.mjs.
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = fileURLToPath(new URL("..", import.meta.url));
const dist = `${here}dist/`;
const sdk = `${here}node_modules/unkernel/dist/`;

async function need(path, hint) {
  try {
    await stat(path);
  } catch {
    throw new Error(`Missing ${path}. ${hint}`);
  }
}

// Replaces exactly one match, so an upstream index.html change fails the build instead of silently shipping Jarvis/Matomo.
function once(text, pattern, replacement, what) {
  const matches = typeof pattern === "string" ? text.split(pattern).length - 1 : [...text.matchAll(new RegExp(pattern, "g"))].length;
  if (matches !== 1) throw new Error(`index.html: expected one match for ${what}, found ${matches}`);
  return text.replace(pattern, () => replacement);
}

const ABOUT = `<p><b>This is a private, experimental preview of TryAPL</b>, not the service at tryapl.org. The familiar TryAPL front-end talks to a real <a target="_blank" href="https://dyalog.com">Dyalog APL</a> interpreter that runs <b>inside this browser tab</b>: an ARM64 Linux guest compiled to WebAssembly by <a target="_blank" href="https://github.com/pithings/unkernel">Unkernel</a> boots a small Debian image and starts Dyalog, and the page talks to it over the RIDE protocol. After the files have downloaded, nothing you type is sent to a server.</p>
			<p>Because the interpreter is yours, it is persistent and unrestricted: assignments survive between expressions, multi-line functions, <code>⍞</code>/<code>⎕</code> input, <code>⎕←</code> output and user commands such as <code class="apl">]display</code> work, and there is no whitelist.</p>
			<p class="ipynbinfo">The <a href="#" onclick="learnTab.click()">Learn</a> tab's lessons are pinned copies of Dyalog's <a target="_blank" href="https://github.com/Dyalog/dyalog-jupyter-notebooks">Jupyter notebooks</a> (MIT licence) and run in the same workspace as your own input.</p>`;

const LIMITATIONS = `<h2 id="limitations">Limitations of the preview</h2>
				<p>Before Dyalog is ready the first visit downloads about 30&nbsp;MB; more of its disk is fetched as it is needed. Dyalog normally resumes from a snapshot taken when it was ready for input, which takes a second or two; with <code>?cold</code> in the address, or if the snapshot cannot be used, the page boots Debian and starts Dyalog instead, which takes roughly 20&ndash;40 seconds. The status bar above the session shows progress. Use a current desktop Chrome, Edge or Firefox. The page needs cross-origin isolation; on hosts that cannot send the required headers a service worker provides them and the page reloads once.</p>
				<p>Multi-line input works as in TryAPL: lines that continue a block begin with a tab, inserted automatically for unbalanced braces; use <kbd>Alt</kbd>+<kbd>Enter</kbd> for tradfns and control structures, and <kbd>Esc</kbd> to leave multi-line mode.</p>
				<p>Long computations keep running in the guest; press <b>Interrupt</b> to stop them, or <b>Restart</b> for a fresh interpreter with a clear workspace. <code class="apl">⎕OFF</code> ends the interpreter; press Restart afterwards.</p>
				<p>Not available: the editor and tracer (<code>)ED</code>, <code>⎕ED</code>), <code>]help</code>, graphics and HTML rendering, and network access from APL. <code class="apl">)SAVE</code> writes to the guest's in-memory disk and is lost when the page reloads. Old <b>.tryapl</b> workspace files and <code>ws=</code> links cannot be loaded.</p>
				<p>Nothing is stored unless you opt in on the <a href="#" onclick="fileTab.click()">File</a> tab. Saved sessions are replayed from their source, not resumed from a memory snapshot.</p>`;

const FILE_TAB = `<div class="content" id="file">
				<h1>Sharing</h1>
				<p><b>Share expression</b> (or access-key <kbd class="l">l</kbd>) copies a link to the line at the cursor. <b>Share session</b> copies a link containing everything you have entered in this session; whoever opens it sees a preview and can replay it in a fresh interpreter. Nothing runs until they choose Replay.</p>
				<p>Links are long because the session is stored in the link itself (after <code>#</code>, so it is never sent to a server). Sessions too large for a link can be downloaded as a file instead.</p>
				<h1>Session files</h1>
				<p><button type="button" data-action="download-session" accesskey="d">Download session&hellip;</button> <button type="button" data-action="import-session">Open session file&hellip;</button></p>
				<input type="file" id="sessionImport" accept=".json,application/json" hidden>
				<p>A session file records the source you entered, replies to input requests, the outputs you saw and the random seed. Opening one shows a preview and offers to replay it.</p>
				<h1>Saving in this browser</h1>
				<p><label for="autosaveCheck"><input type="checkbox" id="autosaveCheck"> Save my session in this browser</label> <button type="button" data-action="clear-saved">Delete saved data</button></p>
				<p id="storageStatus" role="status"></p>
				<p>When ticked, your session and input history are saved in this browser's storage after every expression, and the next visit offers to replay them. Nothing is sent anywhere.</p>
				<ul>
				<li>Use <code class="apl">⎕NL-⍳9</code> to see which names are used in your workspace.
				<li>Use <code class="apl">)CLEAR</code> to remove all names from your workspace.
				<li>Use <code class="apl">)ERASE name</code> to remove <code class="apl">name</code> from your workspace.
				</ul>
				<br><br>
		</div>`;

const CREDITS = `<tr><td>In-browser Linux</td><td><a target="_blank" href="https://github.com/pithings/unkernel">Unkernel</a></td></tr>
				<tr><td>Lessons</td><td><a target="_blank" href="https://github.com/Dyalog/dyalog-jupyter-notebooks">dyalog-jupyter-notebooks</a></td></tr>`;

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",  // TryAPL uses inline handlers; the SDK compiles WebAssembly
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self' https://raw.githubusercontent.com",  // explicit external notebook URLs only
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

function transformIndex(html) {
  html = once(html, "<title>TryAPL</title>", `<title>TryAPL (in-browser preview)</title>
		<meta name="tryapl-runtime" content="browser">
		<meta http-equiv="Content-Security-Policy" content="${CSP}">
		<script src="sw-register.js"></script>`, "title");
  html = once(html, /<script>\s*var _paq[\s\S]*?<!-- End Matomo Code -->/, "", "Matomo block");
  html = once(html, '<script src="https://cdn.jsdelivr.net/npm/texme@1.0.0"></script>', '<script src="lib/texme.js"></script>', "texme CDN");
  html = once(html, "renderOnLoad: false,", "renderOnLoad: false, markdownURL: 'lib/marked/marked.min.js', MathJaxURL: 'lib/mathjax/es5/tex-mml-chtml.js',", "texme options");
  html = once(html, "</head>", `	<script type="module" src="src/app.mjs"></script>
	</head>`, "head end");
  for (const mode of ["w", "b"]) {
    html = once(html, `localStorage.setItem('darkMode','${mode}')`, `store.set('darkMode','${mode}')`, `dark mode ${mode}`);
  }
  html = once(html, /<p><b>TryAPL<\/b> free open[\s\S]*?<p class="ipynbinfo">[\s\S]*?<\/p>/, ABOUT, "about text");
  html = once(html, /<h2 id="limitations">[\s\S]*?(?=<h2 id="credits">)/, `${LIMITATIONS}\n\t\t\t`, "limitations");
  html = once(html, /<tr><td>APL web service<\/td>.*\r?\n\s*<tr><td>APL whitelist<\/td>.*(?=\r?\n)/, CREDITS, "credits");
  html = once(html, /<div class="content" id="file">[\s\S]*?<br><br>\s*<\/div>/, FILE_TAB, "File tab");
  html = once(html, ` Enter <code class="apl">]help </code> followed by a symbol for details; for example <code class="apl">]help +</code>.`, "", "]help hint");
  if (/matomo|_paq|cdn\.jsdelivr|localStorage/i.test(html)) throw new Error("index.html still references analytics, a CDN or raw localStorage");
  return html;
}

// Lessons render notebook HTML; replace remote images with links so opening a lesson makes no third-party request.
function localizeNotebook(text) {
  const notebook = JSON.parse(text);
  for (const cell of notebook.cells) {
    if (cell.cell_type !== "markdown") continue;
    cell.source = cell.source.map((line) => line.replace(/<img\s[^>]*src=\\?"(https?:[^"\\]+)\\?"[^>]*>/gi,
      (_, url) => `<a target="_blank" href="${url}">[image: ${decodeURIComponent(url.split("/").pop())}]</a>`));
  }
  return JSON.stringify(notebook, null, 1) + "\n";
}

await need(`${sdk}web.mjs`, "Run npm ci in demo/.");
await need(`${here}local/debian.erofs`, "Run prepare-guest.sh (see README.md).");
await need(`${here}local/dyalog.ext4`, "Run prepare-guest.sh (see README.md).");
await need(`${here}notebooks/manifest.json`, "Run node fetch-notebooks.mjs.");

await rm(dist, { recursive: true, force: true });
await mkdir(`${dist}src/sdk/_chunks`, { recursive: true });
await mkdir(`${dist}disk`, { recursive: true });
await mkdir(`${dist}notebooks`, { recursive: true });

for (const name of ["style.css", "favicon.ico", "LICENSE", "credits.md"]) await cp(root + name, dist + name);
for (const dir of ["lib", "assets", "fonts"]) await cp(root + dir, dist + dir, { recursive: true });
await cp(`${here}node_modules/texme/texme.js`, `${dist}lib/texme.js`);
await writeFile(`${dist}index.html`, transformIndex(await readFile(`${root}index.html`, "utf8")));

for (const name of ["sw.js", "sw-register.js"]) await cp(here + name, dist + name);
for (const name of await readdir(`${here}src`)) if (name.endsWith(".mjs")) await cp(`${here}src/${name}`, `${dist}src/${name}`);
for (const name of ["web.mjs", "unkernel.wasm", "_chunks/core.mjs", "_chunks/vk-host.mjs", "_chunks/vk-shader.mjs"]) {
  await cp(sdk + name, `${dist}src/sdk/${name}`);
}
for (const name of ["LICENSE", "LICENSE-MIT", "THIRD-PARTY.md"]) await cp(`${sdk}../${name}`, `${dist}src/sdk/${name}`);
for (const name of ["debian.erofs", "dyalog.ext4"]) await cp(`${here}local/${name}`, `${dist}disk/${name}`);

for (const name of await readdir(`${here}notebooks`)) {
  const source = `${here}notebooks/${name}`;
  if (name.endsWith(".ipynb")) await writeFile(`${dist}notebooks/${name}`, localizeNotebook(await readFile(source, "utf8")));
  else await cp(source, `${dist}notebooks/${name}`);
}

// GitHub Pages runs Jekyll by default, which drops paths starting with "_" (the SDK's _chunks/).
await writeFile(`${dist}.nojekyll`, "");

let total = 0;
async function size(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) await size(path);
    else total += (await stat(path)).size;
  }
}
await size(dist.slice(0, -1));
console.log(`Built ${dist} (${(total / 2 ** 20).toFixed(1)} MiB)`);
