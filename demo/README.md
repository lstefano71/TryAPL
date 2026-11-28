# TryAPL in the browser (private demo)

The familiar TryAPL page, with the Jarvis web service replaced by a real Dyalog
APL interpreter running **in the visitor's browser tab**. Unkernel (an ARM64
Linux kernel compiled to WebAssembly) boots a small Debian image, Dyalog runs in
it, and the page talks to Dyalog over RIDE through Unkernel's vsock. Nothing a
visitor types is sent to a server. The output is a folder of static files that
can be served by any static host, including GitHub Pages.

This is Milestones 2 to 5 of `../IMPLEMENTATION_PLAN.md`; Milestone 1 is
`../spike/`. **It is an unofficial demo. The built folder contains Dyalog; it is
published at <https://lstefano71.github.io/TryAPL/> with Dyalog's agreement.
Do not publish it elsewhere without that agreement.**

## Build and run locally

Use Node 24+ and a current Chromium-based browser with WebAssembly JSPI (tested
with Edge 158). On Windows, preparing the guest disk needs WSL (see
`../spike/README.md` for the tools). From the repository root in PowerShell:

```powershell
Set-Location .\demo
npm.cmd ci
wsl.exe --exec bash prepare-guest.sh   # local/debian.erofs and local/dyalog.ext4, digests checked
node fetch-notebooks.mjs               # pinned copies of the Learn tab's Jupyter notebooks
npm.cmd start                          # build dist/ and serve it on http://127.0.0.1:8080/
```

`npm.cmd run build` runs `build.mjs` (copies the TryAPL front end with the
browser adapter, the SDK, the disks and the notebooks into `dist/`) and then
`make-snapshot.mjs` (boots `dist/` in Node, waits for Dyalog to be ready, and
saves the machine to `dist/disk/dyalog.snapshot.gz`; about 30 s).
`npm.cmd run serve` serves an existing `dist/`. Both bind to `127.0.0.1` only;
set `PORT` to change the port.

`npm.cmd run serve:pages` simulates GitHub Pages: no isolation headers, and the
site lives under `http://127.0.0.1:8080/tryapl-vnext/`. The page then gets
cross-origin isolation from its service worker (`sw.js`) and reloads once.

## Tests

```powershell
npm.cmd test                                   # unit tests: runtime queue, snapshot rebasing, session documents, server
npm.cmd run test:browser                       # end-to-end in Edge against dist/, with isolation headers
node test\browser-check.mjs --pages            # the same, as on GitHub Pages (service worker)
node test\browser-check.mjs --url https://lstefano71.github.io/TryAPL/   # the deployed site
```

The browser check covers startup (warm and `?cold`), persistence of names,
errors, `⎕SH`, multi-line dfns, `⍞` and `⎕` input, the floating keyboard, a Learn
lesson, interrupt, restart and `⎕OFF`, share links and their replay, long lines,
oversized sessions, legacy `?q=…&run` links, opt-in saving, and an unsupported
browser. It fails on any
request that leaves the page's origin. Set `BROWSER_EXECUTABLE` to use another
Chromium, and `TRACE=1` to see the page's console. `test\smoke.mjs` takes a
screenshot; `explore.mjs` and `bench\snapshot.mjs` are Node probes.

## Hosting on GitHub Pages

Deployed, with Dyalog's agreement, at <https://lstefano71.github.io/TryAPL/>.

`.github/workflows/pages.yml` runs on every push to `feature/browser-runtime`
(or by hand from the Actions tab). On a GitHub-hosted Ubuntu runner it downloads
Debian and Dyalog, checks their SHA-256, runs `prepare-guest.sh`, the unit tests
and `npm run build` (including the snapshot), and publishes `demo/dist` as a
Pages artifact. No binary is ever committed: the fork shares git storage with
Dyalog/TryAPL, and deleted commits are not reliably purged.

Repository settings this relies on:

- Settings > Pages > Source: **GitHub Actions**.
- Settings > Environments > `github-pages`: `feature/browser-runtime` is an
  allowed deployment branch (by default only `master` is).

Things to know:

- **GitHub Pages sites are public**, unless the account has GitHub Enterprise
  Cloud with private Pages. Anyone with the URL can load the page, and with it
  the Dyalog disk image and snapshot.
- Pages cannot set COOP/COEP headers; `sw.js` adds them, so the first visit
  reloads once. Verified on github.io with `--url`, as are the Range requests
  on the disk images. github.io gzips responses when the client accepts it,
  even for Range requests; Edge's disk reads were unaffected.
- To take the site down: Settings > Pages > Unpublish (or delete the
  `github-pages` deployment).
- Limits: 100 MB per file (the largest is `disk/debian.erofs`, 74 MiB), about
  1 GB per site, and a soft 100 GB per month of bandwidth (about 3,000 visits).

Any other static host works too: rebuild with `npm.cmd run build` so the
snapshot matches the disks, and upload the contents of `dist/`, including the
empty `.nojekyll` file (without it Jekyll drops the SDK's `_chunks/` folder).

## How it works

| Part | Files |
| --- | --- |
| TryAPL front end, unchanged apart from a runtime hook | `../index.html`, `../lib/*.js`, `../style.css` (transformed by `build.mjs`: no Jarvis, Matomo or CDN, a CSP, new About, Limitations and File text) |
| Browser adapter: session UI, lessons, sharing, saving | `src/app.mjs`, `src/session-doc.mjs`, `src/persist.mjs` |
| Runtime state machine: one execution at a time, input, interrupt, restart | `src/runtime.mjs` |
| Guest: mount the Dyalog disk, start or reattach Dyalog, RIDE client | `src/guest.mjs`, `src/ride.mjs` |
| Warm start | `make-snapshot.mjs`, `src/snapshot.mjs` |
| Static hosting | `build.mjs`, `serve.mjs`, `sw.js`, `sw-register.js` |

The VM has one vCPU, 256 MiB, no network and no host mounts. Dyalog starts with
`RIDE_INIT=serve:127.0.0.1:4502` and stdin on a pty. Its tty **output** goes to
`/tmp/dyalog.log`: Dyalog draws RIDE input on its terminal, which is quadratic
in line length and hung on lines of about 850 characters; the log is shown only
if startup fails.

**Warm start (Milestone 5).** The page first fetches
`disk/dyalog.snapshot.gz`, a machine saved with Dyalog waiting for input, and
restores it instead of booting. A snapshot records its disks by URL, size and
ETag; `src/snapshot.mjs` points those records at the files the page is served
from and refuses the snapshot if a disk's size differs. After the restore the
page reattaches Dyalog's detached terminal session and opens a new RIDE
connection. If there is no snapshot or anything fails, the page boots normally
and says so; `?cold` in the address forces a normal boot. The snapshot is built
from the same files and contains no user data; the page reseeds `⎕RL` before
every session, so visitors do not share random state.

**Sessions** are transcripts (source lines, input replies, outputs and the
random seed), not workspaces. Share links carry a compressed transcript after
`#`; larger sessions are downloaded as files. Opening either shows a preview and
replays it in a fresh interpreter only when asked. Opt-in saving (File tab)
keeps the transcript in IndexedDB and offers to replay it on the next visit.

## Measurements

Edge 158 on Windows, served from `127.0.0.1`, cold browser cache, Dyalog
21.0.55109, Debian 13 erofs, Unkernel 0.2.0-261127-3b71fa5.

| | With headers | Pages simulation |
| --- | --- | --- |
| Navigation to Dyalog ready, warm start | 2.1 s | 2.2 s |
| Navigation to Dyalog ready, `?cold` | 25.6 s | 26.7 s |
| Downloaded before ready (warm) | 31 MiB | 31 MiB |
| Interrupt of a running loop to ready | 125 ms | 124 ms |

On the deployed site (github.io, first visit, including the service worker's
reload): warm start 6.0 s, `?cold` 26.7 s, interrupt 126 ms.

Snapshot benchmark in Node (`node bench\snapshot.mjs`): cold boot to RIDE ready
23.6 s. Guest memory is 256 MiB, of which 200 MiB is free and omitted; the
encoded snapshot is 58 MiB, or 13.2 MiB gzipped. Restoring took 0.12 s and RIDE
was ready 0.2 s later, with a variable assigned before the snapshot still
present. That justified shipping it.

## Limitations

- Lines are limited to 4080 characters: Dyalog's terminal line buffer
  truncates longer RIDE input, so the page refuses such lines instead.
- No editor or tracer (`)ED`, `⎕ED`); `]help` does not work; no graphics, HTML
  rendering or network access from APL.
- `)SAVE` writes to the guest's in-memory disk and is lost on reload. Old
  `.tryapl` workspace files and `ws=` links are not supported.
- Dyalog sometimes reports a strong interrupt as blank lines; the RIDE client
  then shows `INTERRUPT` itself.
- Requires WebAssembly JSPI and cross-origin isolation: current desktop Chrome,
  Edge or Firefox. Other browsers get an explanation and download nothing.
