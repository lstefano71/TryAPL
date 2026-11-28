# TryAPL in the browser: private demonstration plan

## Goal and scope

Build a private, local demonstration for Dyalog: the familiar TryAPL interface,
backed by a persistent Dyalog interpreter running inside the visitor's browser
through Unkernel. Preserve the left-pane lessons and APL input methods, add a
floating keyboard, and support shareable expressions and replayable sessions.

No pushes, pull requests, public deployment, hosted execution, analytics, or
hosted link-storage service. Licensing is not an implementation blocker for this
private experiment; obtain Dyalog's agreement before distributing an interpreter
image outside the agreed demonstration.

"Unrestricted" means removing TryAPL's Safe Execute whitelist and execution
quotas from this execution path. It does not mean unlimited browser resources,
native performance, desktop GUI support, or permission to access host files.

## Baseline and findings

- TryAPL is cloned directly into `D:\devel\tryapl-vnext`.
- Upstream: <https://github.com/Dyalog/TryAPL>.
- Starting commit: `fad93f8fee676eef4223a676a1fec2d123714a18`.
- Unkernel source inspected at `fd78ca9ad0b47f2273a2f451ed734e8794553d28`;
  its package manifest reports version `0.2.0` and requires Node 24 or newer.
  Verify that the chosen published package includes the features inspected in
  source; otherwise use a pinned source build.
- Node 26.13.1, npm 12.2.0, and WSL with Ubuntu are available locally.
  Docker is not installed and is not required for the proposed browser path.
  WSL build prerequisites have not yet been checked.
- No application-level package manifest, formatter, or browser-test suite exists.
  Existing `CI\test-*.sh` scripts smoke-test the legacy Jarvis deployment.
- `index.html` and `style.css` provide the split panes and session textarea.
  `lib\tiolb.js` provides glyph insertion, prefix input, and Tab completion.
- `lib\tryapl.js`: `submitLine()` calls `jarvisProcess()`, which posts a
  four-element serialized-workspace request to `Exec` and rewrites session text
  from the response. Execution, rendering, and persistence are coupled here.
- The same file intercepts clear/save/load commands, handles expression links,
  and implements the legacy `.tryapl` workspace format.
- `lib\jupyter.js` executes tutorial cells through `submitLine()`. Its sequencing
  must await real execution completion, not just submission or an input prompt.
- `index.html` links to lessons in
  <https://github.com/Dyalog/dyalog-jupyter-notebooks>. Its `Tutorials` directory
  is not the complete lesson collection.
- `index.html` loads upstream Matomo analytics and external rendering assets.
  The private demonstration must not send its URLs or interactions to Matomo.
- The README's local-start instructions refer to `TAE.apln`, but the checked-out
  executable namespace is `TryAPL.apln`; do not rely on that README command.

## Proposed architecture

```text
TryAPL panes, session editor, lessons, floating keyboard
                         |
                Session runtime interface
                         |
           Browser adapter + Unkernel Web Worker
                         |
            Debian ARM64 guest + persistent Dyalog
                         |
           RIDE connection through guest loopback
```

The local development server serves static assets, WASM, and disk-image ranges.
It does not evaluate APL. Guest networking is off by default; host-to-guest
communication uses Unkernel's loopback connection facility over vsock.

Use the existing JavaScript UI, not a framework rewrite. Add the smallest tooling
needed for the SDK, worker bundling, local headers, and focused tests.

Place the runtime seam between submission and interpreter communication.
Two explicit adapters can occupy it: the existing Jarvis adapter and the browser
adapter. Retain the former for comparison without changing its intended behavior;
the private-demo configuration selects the latter and never silently falls back
to remote execution.

The runtime module owns startup, one active execution at a time, request
correlation, streaming output, prompt state, interrupts, termination, and cleanup.
Its small interface should cover start, submit, interrupt, restart, dispose, and
event subscription. Events distinguish readiness, output, input requests,
completion, language errors, transport failures, and process exit.

Interactive input is a state of the current execution, not a new independent
command. An input request must not release the next queued lesson or replay cell.
Restart invalidates pending work; late events from a previous interpreter must
not modify the new session.

RIDE is the preferred transport to prove, not a compatibility assumption. Its
documented Execute, AppendSessionOutput, SetPromptType, and HadError messages
provide a stronger basis than parsing terminal prompt text. Validate interrupts,
multiline definitions, errors, and unexpected editor/tracer requests in the spike.
The first demo need not implement a full RIDE editor or debugger, but unsupported
requests must produce an explicit message and leave a recoverable session.

## Implementation milestones

### 1. Prove Dyalog runs in Unkernel before changing the main UI

1. Select and pin the Unkernel package/build and a compatible Debian ARM64 image.
   Record image checksums, Dyalog version, dependencies, and reproduction commands.
2. Obtain the official Dyalog ARM64 Debian package. Prepare the guest filesystem
   reproducibly under WSL if image-building tools require Linux. Keep packages,
   generated images, caches, and snapshots out of Git.
3. Use a disposable Node harness first to isolate guest/binary failures. Start
   Dyalog once, confirm its version, evaluate expressions, and retain assignments
   across submissions without Safe Execute.
4. Prove RIDE communication using Unkernel's guest-loopback connection. Do not
   assume a browser can open raw TCP sockets or needs a Wisp network proxy.
5. Repeat in an actual browser worker with local assets. Check Unkernel support
   before allocating the VM; show unsupported-browser failures clearly. Serve
   cross-origin isolation headers where required by the chosen worker/CPU mode
   and confirm that all retained assets remain loadable under those headers.
6. Measure cold download/startup, cached startup, memory use, integer array work,
   and floating-point array work. Include an interruptible long computation.

**Exit gate:** a browser page runs the real interpreter, preserves a value,
shows streaming output and errors, accepts interactive input, interrupts work,
and restarts after process exit. Record actual measurements, not Unkernel's
generic shell benchmarks. Stop and diagnose compatibility failures here rather
than hiding them behind UI work or substituting a server interpreter.

### 2. Integrate the persistent runtime with the TryAPL session

1. Introduce the runtime interface and separate session rendering from
   `jarvisProcess()`. Keep the legacy request format inside its adapter only.
2. Start the browser interpreter while the UI initializes. Show download,
   booting, starting Dyalog, ready, running, awaiting input, and failed states.
   Disable submission until ready; handle imported links only after startup.
3. Render output incrementally without duplicating echoed input. Preserve
   history recall, cursor behavior, Unicode, selection execution, and multiline
   entry. Buffer screen updates so large output does not freeze the page.
4. Add interrupt and explicit restart controls. Keep the UI responsive during
   guest computation; report lost connections and interpreter exit visibly.
5. Replace the browser adapter's frontend-only clear behavior with a real
   interpreter workspace reset. Separate native guest save/load commands from
   browser session export/import rather than hijacking all three commands.
6. Namespace new storage. Never load a legacy serialized workspace as if it were
   browser runtime state, and never clear unrelated storage.
7. Disable Matomo in the private-demo path before loading shared URLs. Update
   help text to accurately describe local execution and the new limitations.

**Exit gate:** normal TryAPL interactions use one persistent local interpreter;
the private-demo path makes no `Exec` requests and no analytics requests.
Language errors do not masquerade as transport errors or erase earlier state.

### 3. Preserve tutorials and add the floating keyboard

1. Keep the left-pane layout, lesson navigation, and current input shortcuts.
2. Pin and bundle a small representative set of notebooks for a reliable local
   presentation. Retain their attribution and check their individual licences.
   Preserve external notebook loading as an explicit option, not a startup
   requirement.
3. Run lesson cells through the same runtime queue as manual submissions.
   Await completion, stop queued work on errors, and pause for interactive input.
   Preserve blocks instead of blindly splitting multiline definitions.
4. Add docked/floating keyboard modes using the existing glyph mappings and
   insertion logic. Support pointer dragging, touch, viewport clamping, keyboard
   access, selection replacement, and retention of editor focus.
5. Adjust `lib\tiolb.js` height calculations so floating mode does not reserve
   docked space or cover essential controls. Persist layout preferences only.

**Exit gate:** a bundled lesson executes in the same workspace as manual input;
the floating keyboard works with both session and one-line input, including a
narrow viewport, without losing the insertion position.

### 4. Add expression links and replayable session documents

1. Define a versioned session document: ordered submitted source blocks, input
   replies, optional captured outputs, interpreter version, initial relevant
   settings/random state, and a manifest of required guest files.
2. Distinguish transcript viewing from execution. Opening a link displays its
   contents; an explicit Run or Replay action starts execution in a clean,
   isolated workspace. Warn before replacing unsaved work.
3. Implement UTF-8 serialization, compression, and URL-safe encoding in a
   fragment such as `#session=...`. Include a version/codec identifier and reject
   malformed, oversized, or unsupported payloads with visible errors. Bound
   decompression before a malicious payload can exhaust memory.
4. Preserve import of old `a`, `q`, and `clear` expression links, including
   literal percent signs and Unicode. Recognize `run` but require confirmation
   rather than silently auto-executing unrestricted code.
5. Offer Share expression and Share session, with clipboard success/failure
   feedback. Measure encoded URL size; when too large, offer downloadable
   session JSON and import instead of claiming arbitrary transcripts fit URLs.
   A short-link storage service is explicitly outside this private demo.
6. Replay source in order, await real completion, stop on errors, support
   interrupt, and request missing interactive input or files. Prefer recorded
   input replies where supplied. Never silently omit dependencies.
7. Treat captured outputs as historical observations, not promises of identical
   replay. Render source/output as text; keep notebook rendering separate.

**Exit gate:** copy a link into a fresh browser context, preview it, replay a
multi-step session with dependencies, and obtain the expected results. Include
multiline source, APL glyphs, quotes, percent signs, newlines, random state,
interactive input, a language error, and an oversized-session export.

### 5. Add persistence and investigate truly pre-started restoration

1. Keep three concepts distinct: session documents for sharing, guest files or
   workspace files for durable data, and VM snapshots for local resume.
2. Implement opt-in local saving and explicit export/import. Store large binary
   data in IndexedDB or the SDK's supported disk backend, not localStorage.
   Surface storage denial, quota exhaustion, and incompatible saved versions.
3. Make transcript export/import work first. Do not claim compatibility with old
   `.tryapl` files: those contain compressed, authenticated server workspace
   state. Native Dyalog workspace download/upload can be added through an
   explicit guest-file exchange.
4. After cold startup works, benchmark a clean snapshot taken with Dyalog waiting
   for input against normal cached startup. Ship/use it only if it improves the
   demonstration enough to justify its size and compatibility constraints.
5. Pin snapshot kernel fingerprint, CPU count, disk identities/generations, and
   Dyalog/image versions. Snapshots do not include disk contents; retain matching
   disks. Reconnect RIDE after restore because live connections do not survive.
   Validate SDK support for the selected worker configuration.
6. Sanitize clean snapshots: no personal workspaces, credentials, or host mounts.
   Reinitialize per-session random state before taking the replay baseline, so
   cloning a warm snapshot does not accidentally clone every user's randomness.
   Offer a visible clean-start choice for stale/incompatible snapshots.

**Exit gate:** demonstrate opt-in resume or clearly documented transcript-based
restore. Claim warm-snapshot startup only after measuring and verifying it.

## Validation and final demonstration

Add focused tests only as the relevant code is introduced:

- Runtime/protocol tests for fragmented/coalesced UTF-8 RIDE frames, prompt
  transitions, execution ordering, errors, interrupts, disconnect, and restart.
- Session-document tests for round trips, legacy link decoding, invalid input,
  bounded decompression, and deterministic replay metadata.
- Browser tests against the actual guest for persistent assignments, output and
  input, multiline definitions, lesson ordering, keyboard insertion, sharing,
  replay cancellation, and recovery after interpreter exit.
- Browser checks for unsupported capabilities, disk-image range delivery,
  required headers, denied storage, no accidental remote execution, and no
  analytics. Preserve the legacy smoke tests for the unchanged server adapter;
  they do not prove the browser runtime works.

The final demo should be launchable by one documented local command after guest
assets are prepared. Bundle essential rendering dependencies and lessons so
execution and the presentation do not depend on third-party availability.
Bind the development server to loopback by default. A link using localhost is
portable only to someone running the demo locally, not a globally hosted link;
demonstrate sharing between fresh local browser contexts.

Presentation sequence: open the page and let Dyalog start automatically; enter
an expression with the floating keyboard; execute a lesson; define and reuse a
multiline function; show a capability excluded by TryAPL's whitelist; interrupt
a long computation; share and replay the session in a fresh context. Report
measured startup/performance and any unsupported interpreter capabilities.

## Deferred work

Public deployment and licensing arrangements; hosted short links; accounts and
collaboration; full RIDE editor/debugger windows; .NET or desktop GUI parity;
unrestricted guest internet access; large binary attachments in links; a full
frontend rewrite; and legacy server-workspace conversion.

## References

- <https://github.com/Dyalog/TryAPL>
- <https://github.com/pithings/unkernel>
- <https://github.com/pithings/unkernel/blob/fd78ca9ad0b47f2273a2f451ed734e8794553d28/js/core/snapshot.ts>
- <https://github.com/Dyalog/ride/blob/master/docs/protocol.md>
- <https://github.com/Dyalog/dyalog-jupyter-notebooks>
- <https://www.dyalog.com/download-zone.htm?p=download>
