# Milestone 1: local Dyalog in Unkernel

This is a standalone spike. It does not load or modify the TryAPL UI, Jarvis, or
Matomo. The HTTP server only serves allowlisted static assets on `127.0.0.1`.
Dyalog runs in a dedicated browser worker, not on the server. The VM has one
vCPU, no guest network backend or host mounts, and no persistent writable disk.
RIDE listens on guest `127.0.0.1:4502`; Unkernel `vm.connect()` reaches it over
vsock without a host TCP listener or Wisp proxy.

## Reproduce

Use Node 24+ and a recent Chromium with WebAssembly JSPI (tested with Edge).
On Windows, guest preparation needs WSL with Bash, `curl`, `dpkg-deb`, GNU `tar`
and coreutils, and e2fsprogs (`mke2fs` and `debugfs`). No Docker, QEMU, root, or
Linux loop mount is needed. From the repository root in PowerShell:

```powershell
Set-Location .\spike
npm.cmd ci
wsl.exe --exec bash prepare-guest.sh
npm.cmd run probe
npm.cmd test
npm.cmd run test:browser
npm.cmd start
```

In Linux, use `cd spike`, `npm` instead of `npm.cmd`, and
`bash prepare-guest.sh` directly. The browser test defaults to installed Edge;
set `BROWSER_EXECUTABLE` to use another locally installed Chromium. `npm start`
prints `http://127.0.0.1:8080/` (override the port with `PORT`). For diagnostics,
add `?trace=1` to the page URL or set `SPIKE_TRACE=1` for the browser test.

The prep script downloads only missing inputs and checks both digests before
extracting anything. Packages, images, npm dependencies, and scratch data are
not tracked. Do not copy the Dyalog package or disk outside this private demo
without Dyalog's agreement.

## Pinned inputs

| Asset | Version and SHA-256 |
|---|---|
| [Unkernel npm release](https://github.com/pithings/unkernel/releases/tag/v0.2.0-261127-3b71fa5) | `0.2.0-261127-3b71fa5`, locked by npm integrity in `package-lock.json`; bundled `unkernel.wasm`: `a392c07118118e1ba608197a76be87281f9e8ca3e4d5c9a691c787787b02147d` |
| `debian.erofs` from that release | Debian 13.7 (trixie), ARM64; `18e863fd85a63b26f1b017ad76f560f169e8dde74619f0378f72bfaae22db30d` |
| [Official Dyalog ARM64 DEB](https://www.dyalog.com/download-zone.htm?p=download) | `dyalog-unicode-210` 21.0.55109; `7ac252a4e7e72d48bfc286d585393429a3110f4dd4896a4654cccbe55a8a7513` |
| Generated `dyalog.ext4` | 24 MiB; `fd63c1bdf6effb02b9488a563a8a48adda5f4c439789f699dd98f70430282b4b` (two identical builds under Ubuntu 20.04 / e2fsprogs 1.45.5; other e2fsprogs configurations may differ) |

The VM mounts the small ext4 disk read-only and launches the original ARM64
interpreter with the vendor's terminal resources, default session definition,
and Conga 3.7 libraries for RIDE. In the exact Debian guest `ldd` resolved the
ARM64 loader, glibc (`libc` and `libm`), `libgcc_s`, and `libstdc++` from the
base image; no extra Debian packages are installed. The full desktop package
and add-ons are not installed.

## Verify the spike

`npm run probe` runs the real guest under Node with the same RIDE client and
checks the version, separate persistent submissions, a guest shell command,
and tracer recovery. `npm run test:browser` uses an actual Chromium worker and
checks Unicode, assignments, multiline definitions, a language error without
lost state, an unsupported editor request, streaming output before an input
reply, a real interrupt, and a fresh workspace after `⎕OFF 0` and Restart. It
also checks that missing JSPI is shown before any VM starts and that the page
makes no requests for remote execution, third-party assets, or analytics.

The page accepts one top-level APL expression or a multiline definition at a
time. It is not a full editor/debugger or a script runner. Editor/tracer requests
are reported and closed without trying to save anything; `→0` clears a
suspended call when needed. For a manual check:

1. Run `value←6×7`, then run `value` and see `42`.
2. Run `⎕←'waiting' ⋄ response←⍞ ⋄ ⎕←response`; `waiting` appears before you reply.
3. Run `⎕←'long-start' ⋄ ({1+⍵}⍣1000000000)0`, then click **Interrupt**.
4. Run `⎕OFF 0` and click **Restart**. `⎕NC 'value'` now returns `0`.

## Measured locally

Windows 10 Pro 22H2, Core i7-6700, Node 26.13.1, headless Edge
158.0.4370.33, one vCPU with 256 MiB allocated to the guest. The browser test
measured a fresh browser context, then a fresh page in the same context.
Neither run restores an interpreter snapshot.

| Metric | Observed |
|---|---:|
| Cold startup to first RIDE prompt | 3.46 s |
| Cold HTTP payload to readiness | 44,892,025 bytes, including 32,243,712 disk bytes and 57 disk range responses |
| Cold WASM response (server-side loopback transfer) | 11,328,192 bytes in 165.6 ms |
| Cached startup to first RIDE prompt | 2.39 s |
| Cached HTTP payload to readiness | 12,648,313 bytes; disk data served from browser cache, WASM transferred again |
| Integer: `+/97\|⍳1000000` | 83.6 ms; result `47999082` |
| Floating point: `+/((⍳1000000)÷3.5)*0.5` | 229.8 ms; result `356348589.7` |
| Interrupt click to usable prompt | 117.7 ms |
| Dyalog guest RSS / peak after benchmarks | 29,124 KiB / 29,124 KiB |

Startup time runs from the browser's VM request to RIDE readiness. HTTP payload
counts exclude headers; array timings are browser submit-to-prompt wall time,
not interpreter-only CPU time. The memory sample is Linux process RSS, not
total Edge or WASM host memory.
