// TryAPL browser adapter: connects the existing TryAPL session UI (lib/tryapl.js globals) to BrowserRuntime.
import * as sdk from "./sdk/web.mjs";
import * as guest from "./guest.mjs";
import { BrowserRuntime, CancelledError } from "./runtime.mjs";
import * as docs from "./session-doc.mjs";
import * as persist from "./persist.mjs";
import { SNAPSHOT_FILE, loadSnapshot } from "./snapshot.mjs";

const PROMPT = "      ";
const AUTOSAVE_PREF = "autosave";
const TOAST_MS = 7000;
const asset = (path) => new URL(path, document.baseURI).href;
const byId = (id) => document.getElementById(id);

// ?cold boots Debian and starts Dyalog instead of restoring the warm-start snapshot.
const cold = new URLSearchParams(location.search).has("cold");
const runtime = new BrowserRuntime({
  sdk, guest, loadSnapshot,
  assets: {
    distro: asset("disk/debian.erofs"), disk: asset("disk/dyalog.ext4"),
    snapshot: cold ? undefined : asset(`disk/${SNAPSHOT_FILE}`),
  },
});
globalThis.tryaplRuntime = runtime;

let doc = docs.createDocument();
let exec;            // the visible execution in progress: { step, inputBase, pending, whitespace, frame, replies }
let system = false;  // a hidden setup command is running; its output is not shown
let replay;          // { doc, index, stopped }
let booted = false;
const linkActions = Promise.withResolvers();  // settled on window load, after loadTryAPL

// ---------- status bar, toasts and dialogs ----------

const bar = document.createElement("div");
bar.id = "runtimeBar";
bar.innerHTML = `<span id="runtimeState" role="status" aria-live="polite"></span>
<span class="runtimeActions">
<button type="button" data-action="interrupt" title="Stop the running expression (StrongInterrupt)">Interrupt</button>
<button type="button" data-action="restart" title="Start a fresh interpreter with a clear workspace">Restart</button>
<button type="button" data-action="share-expression" title="Copy a link to the expression at the cursor">Share expression</button>
<button type="button" data-action="share-session" title="Copy a link that replays this session">Share session</button>
</span>`;
const toast = document.createElement("div");
toast.id = "runtimeToast";
toast.setAttribute("role", "alert");
toast.hidden = true;

const dialog = document.createElement("dialog");
dialog.id = "sessionDialog";
dialog.innerHTML = `<form method="dialog">
<h2 id="sessionDialogTitle"></h2>
<p id="sessionDialogText"></p>
<pre id="sessionDialogBody"></pre>
<p class="sessionDialogButtons"></p>
</form>`;

function mountChrome() {
  const pane = byId("rightPane");
  pane.insertBefore(bar, pane.firstChild);
  pane.insertBefore(toast, byId("session"));
  document.body.append(dialog);
}

function showToast(text, actions = []) {
  toast.replaceChildren(document.createTextNode(text));
  for (const [label, run] of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", () => {
      toast.hidden = true;
      run();
    });
    toast.append(" ", button);
  }
  const close = document.createElement("button");
  close.type = "button";
  close.className = "toastClose";
  close.setAttribute("aria-label", "Dismiss");
  close.textContent = "×";
  close.addEventListener("click", () => { toast.hidden = true; });
  toast.append(close);
  toast.hidden = false;
  clearTimeout(showToast.timer);
  if (!actions.length) showToast.timer = setTimeout(() => { toast.hidden = true; }, TOAST_MS);
}

// Resolves with the value of the chosen button ("" when dismissed).
function ask({ title, text = "", body = "", buttons }) {
  byId("sessionDialogTitle").textContent = title;
  byId("sessionDialogText").textContent = text;
  const pre = byId("sessionDialogBody");
  pre.textContent = body;
  pre.hidden = !body;
  const row = dialog.querySelector(".sessionDialogButtons");
  row.replaceChildren(...buttons.map(([label, value, primary]) => {
    const button = document.createElement("button");
    button.value = value;
    button.textContent = label;
    if (primary) button.className = "primary";
    return button;
  }));
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue), { once: true });
    dialog.returnValue = "";
    dialog.showModal();
  });
}

const STATE_TEXT = {
  idle: "Not started",
  downloading: "Downloading",
  booting: "Booting",
  starting: "Starting Dyalog",
  ready: "Ready",
  running: "Running",
  input: "Awaiting input",
  exited: "Exited",
  failed: "Failed",
  unsupported: "Unsupported browser",
};

function renderState() {
  const { state, detail } = runtime;
  const label = byId("runtimeState");
  label.dataset.state = state;
  let text = STATE_TEXT[state] ?? state;
  if (state === "ready") text = `Ready · Dyalog ${runtime.version} in this tab`;
  else if (state === "input") text = `Awaiting ${runtime.inputKind} input: type a reply and press Enter`;
  else if (replay && state === "running") text = `Replaying step ${replay.index + 1} of ${replay.doc.steps.length}…`;
  else if (detail && state !== "running") text += `: ${detail}`;
  if (system && state === "running") text = "Preparing a clean workspace…";
  label.textContent = text;
  document.documentElement.dataset.runtimeState = state;
  bar.querySelector('[data-action="interrupt"]').disabled = !["running", "input"].includes(state);
  bar.querySelector('[data-action="restart"]').disabled = ["idle", "unsupported"].includes(state);
}

// ---------- session rendering ----------

const session = () => globalThis.session;

function scrollToEnd() {
  const s = session();
  s.scrollTop = s.scrollHeight;
  s.scrollLeft = 0;
}

function flush() {
  if (!exec) return;
  cancelAnimationFrame(exec.frame);
  exec.frame = 0;
  if (!exec.pending) return;
  session().value += exec.pending;
  exec.pending = "";
  scrollToEnd();
}

// Dyalog emits whitespace-only output while it reads multiline definitions; hold it until real output follows.
function appendOutput(text) {
  if (!exec) return;
  if (!/\S/.test(text)) {
    exec.whitespace += text;
    return;
  }
  exec.pending += exec.whitespace + text;
  exec.step.output += exec.whitespace + text;
  exec.whitespace = "";
  exec.frame ||= requestAnimationFrame(flush);
}

function finishSession(note = "") {
  flush();
  const s = session();
  let text = s.value;
  if (note) text += `${text.endsWith("\n") ? "" : "\n"}${note}\n`;
  if (!text.endsWith("\n")) text += "\n";
  s.value = text + PROMPT;
  globalThis.lastText = globalThis.oldText = s.value;
  s.disabled = false;
  putCursor(s.value.length);
  scrollToEnd();
  if (globalThis.OLI) globalThis.oneLineInput.focus();
  else s.focus();
  globalThis.OLI = false;
}

// Mirrors jarvisProcess's placement: a line entered at the end continues the session; an older line is re-entered at the end.
function beginSession(currentLine) {
  const s = session();
  const line = currentLine.replace(/\s+$/, "");
  const tail = s.value.replace(/\s+$/, "");
  const fresh = tail.endsWith(line) && s.selectionEnd >= tail.length - line.length;
  s.value = fresh ? `${s.value.replace(/\n*$/, "")}\n` : `${globalThis.lastText.replace(/ {6}$/, "")}${line}\n`;
  s.disabled = true;
  scrollToEnd();
}

function storeHistory() {
  if (!autosaveEnabled()) return;
  try {
    store.set("history", JSON.stringify(globalThis.submittedLines.slice(-500)));
  } catch {
    // History is a convenience; IndexedDB autosave below reports storage failures.
  }
}

async function execute(currentLine, { source = "user", replies = [] } = {}) {
  beginSession(currentLine);
  const step = { source: currentLine.replace(/^ {6}/, ""), inputs: [], output: "", error: false };
  exec = { step, pending: "", whitespace: "", frame: 0, inputBase: "", replies: [...replies] };
  let result;
  try {
    // System commands must start in column 1; other input is sent as typed.
    result = await runtime.submit(currentLine.replace(/^ +(?=[)\]])/, ""), { source });
    step.error = result.error;
    if (docs.needsReseed(step.source) && !result.error) step.reseed = await reseed();
    finishSession();
  } catch (error) {
    if (!(error instanceof CancelledError)) throw error;
    finishSession(`[${error.message}]`);
    result = { output: step.output, error: true, cancelled: true };
  } finally {
    exec = undefined;
  }
  if (!result.cancelled && source !== "system") {
    doc.steps.push(step);
    storeHistory();
    void autosave();
  }
  return result;
}

// ---------- interactive input ----------

function onInputRequested() {
  if (!exec) return;
  flush();
  exec.pending = exec.whitespace = "";
  const s = session();
  exec.inputBase = s.value;
  if (exec.replies.length) {
    const reply = exec.replies.shift();
    void sendReply(reply);
    return;
  }
  if (replay) showToast("The replayed session needs input that was not recorded. Type a reply and press Enter.");
  s.disabled = false;
  putCursor(s.value.length);
  if (globalThis.OLI) globalThis.oneLineInput.focus();
  else s.focus();
}

async function sendReply(reply) {
  const s = session();
  s.value = `${exec.inputBase}${reply}\n`;
  s.disabled = true;
  exec.step.inputs.push(reply);
  scrollToEnd();
  try {
    await runtime.reply(reply);
  } catch (error) {
    showToast(error.message);
  }
}

function replyFromEditor(active) {
  if (!exec || runtime.state !== "input") return;
  let reply;
  if (active?.id === "oneLineInput") {
    reply = active.value;
    active.value = "";
  } else {
    const s = session();
    reply = s.value.startsWith(exec.inputBase)
      ? s.value.slice(exec.inputBase.length)
      : s.value.slice(s.value.lastIndexOf("\n") + 1);
    reply = reply.split("\n")[0];
  }
  void sendReply(reply);
}

// ---------- startup, restart and the clean baseline ----------

async function reseed() {
  const seed = docs.newSeed();
  system = true;
  try {
    const result = await runtime.submit(`⎕RL←${seed} 1`, { source: "system" });
    if (result.error) throw new Error(`Setting ⎕RL failed: ${result.output}`);
  } finally {
    system = false;
    renderState();
  }
  return seed;
}

async function onReady() {
  const seed = await reseed();
  doc = docs.createDocument({ interpreter: runtime.version, seed });
  if (!booted) {
    booted = true;
    await runLinkActions();
  }
}

async function restart({ confirmFirst = true } = {}) {
  if (confirmFirst && doc.steps.length && !["exited", "failed"].includes(runtime.state)) {
    const choice = await ask({
      title: "Restart Dyalog?",
      text: "This discards the current workspace. Share or download the session first if you want to keep it.",
      buttons: [["Restart", "yes", true], ["Cancel", ""]],
    });
    if (choice !== "yes") return false;
  }
  replay = undefined;
  const s = session();
  s.value = `${s.value.replace(/ {6}$/, "")}[Restarting Dyalog with a clear workspace…]\n`;
  s.disabled = true;
  const ready = whenReady();
  void runtime.restart();
  return ready;
}

function whenReady() {
  return new Promise((resolve) => {
    const off = runtime.on((event) => {
      if (event.type !== "state") return;
      if (["exited", "failed", "unsupported"].includes(event.state)) {
        off();
        resolve(false);
      }
    });
    readyWaiters.push((ok) => {
      off();
      resolve(ok);
    });
  });
}
const readyWaiters = [];

const loadedAt = performance.now();
runtime.on((event) => {
  switch (event.type) {
    case "state":
      console.debug(`[tryapl] ${((performance.now() - loadedAt) / 1000).toFixed(1)}s ${event.state}: ${event.detail ?? ""}`);
      renderState();
      if (event.state === "ready" && !system && !exec && runtime.version && !doc.interpreter) {
        // A freshly started interpreter: establish the seeded baseline, then release anyone waiting.
        void onReady().then(() => {
          const s = session();
          const how = runtime.warm ? "resumed from a snapshot" : "started";
          if (runtime.warmError) showToast(`The saved interpreter could not be resumed, so a fresh one was started (${runtime.warmError}).`);
          if (s.disabled) finishSession(`[Dyalog ${runtime.version} ready: ${how} in ${(runtime.startupMs / 1000).toFixed(1)} s]`);
          for (const resolve of readyWaiters.splice(0)) resolve(true);
        }, (error) => {
          console.error(error.stack);
          showToast(error.message);
        });
      }
      if (["exited", "failed"].includes(event.state)) {
        replay = undefined;
        const s = session();
        if (!exec && s) {
          s.value = `${s.value.replace(/ {6}$/, "")}[${event.detail}]\n${PROMPT}`;
          globalThis.lastText = globalThis.oldText = s.value;
          s.disabled = false;
        }
        showToast(event.detail, [["Restart", () => void restart({ confirmFirst: false })]]);
      }
      if (event.state === "unsupported") {
        showToast(`This browser cannot run the in-browser interpreter: ${event.detail} Try a current Chrome, Edge or Firefox.`);
      }
      break;
    case "output":
      if (!system) appendOutput(event.text);
      break;
    case "notice":
      if (!system) appendOutput(`[${event.text}]\n`);
      break;
    case "input":
      if (!system) onInputRequested();
      break;
  }
});

// A restart resets doc.interpreter so the next ready state establishes a new baseline.
const restartRuntime = runtime.restart.bind(runtime);
runtime.restart = async () => {
  doc = docs.createDocument();
  return restartRuntime();
};

// ---------- sharing, replay, import/export ----------

const baseUrl = () => `${location.origin}${location.pathname}`;

async function copy(url, what) {
  try {
    await navigator.clipboard.writeText(url);
    showToast(`${what} link copied to the clipboard (${url.length} characters).`);
  } catch {
    await ask({ title: `${what} link`, text: "Copying failed; select and copy the link below.", body: url, buttons: [["Close", ""]] });
  }
}

async function shareExpression(expression) {
  if (!expression.trim()) {
    showToast("Put the cursor on a line with an expression first.");
    return;
  }
  const url = baseUrl() + docs.expressionQuery(expression);
  history.replaceState(null, document.title, url);
  await copy(url, "Expression");
}

function downloadDocument(value) {
  const blob = new Blob([docs.toJson(value)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `tryapl-session-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

async function shareSession() {
  if (!doc.steps.length) {
    showToast("Nothing to share yet: run some expressions first.");
    return;
  }
  let url = `${baseUrl()}#${await docs.encodeFragment(doc)}`;
  let note = "";
  if (url.length > docs.SHARE_URL_LIMIT) {
    url = `${baseUrl()}#${await docs.encodeFragment(docs.withoutOutputs(doc))}`;
    note = " Captured outputs were left out to keep it short.";
  }
  if (url.length > docs.SHARE_URL_LIMIT) {
    showToast(`This session is too large for a link (${url.length} characters; the limit is ${docs.SHARE_URL_LIMIT}).`, [
      ["Download session file", () => downloadDocument(doc)],
    ]);
    return;
  }
  await copy(url, "Session");
  if (note) showToast(`Session link copied (${url.length} characters).${note}`);
}

function describeSteps(value) {
  return value.steps.map((step, i) => {
    const source = step.source.split("\n").map((line, j) => (j ? "      " : `${String(i + 1).padStart(3)}  `) + line).join("\n");
    const inputs = step.inputs.length ? `\n     input: ${step.inputs.map((x) => JSON.stringify(x)).join(", ")}` : "";
    const output = step.output ? `\n${step.output.replace(/\n$/, "").split("\n").map((l) => `     │ ${l}`).join("\n")}` : "";
    return source + inputs + output;
  }).join("\n");
}

async function previewDocument(value, origin) {
  const version = value.interpreter && value.interpreter !== runtime.version
    ? ` It was recorded with Dyalog ${value.interpreter}; this page runs ${runtime.version || "a different version"}.` : "";
  const choice = await ask({
    title: `Shared session (${value.steps.length} step${value.steps.length === 1 ? "" : "s"})`,
    text: `From ${origin}. Nothing has run yet. Replay starts a fresh interpreter and runs these steps in order; recorded outputs are what the author saw, not a promise.${version}`,
    body: describeSteps(value),
    buttons: [["Replay", "replay", true], ["Download", "download"], ["Close", ""]],
  });
  if (choice === "download") downloadDocument(value);
  if (choice === "replay") await replayDocument(value);
}

async function replayDocument(value) {
  if (doc.steps.length) {
    const choice = await ask({
      title: "Replace your session?",
      text: "Replay restarts Dyalog with a clear workspace, which discards your current work.",
      buttons: [["Download mine, then replay", "save"], ["Replay", "replay", true], ["Cancel", ""]],
    });
    if (!choice) return;
    if (choice === "save") downloadDocument(doc);
  }
  if (!(await restart({ confirmFirst: false }))) return;
  replay = { doc: value, index: 0, stopped: false };
  try {
    if (value.settings.rl) await runSystem(`⎕RL←${value.settings.rl} 1`);
    doc.settings.rl = value.settings.rl ?? doc.settings.rl;
    for (; replay && replay.index < value.steps.length; replay.index++) {
      const step = value.steps[replay.index];
      renderState();
      globalThis.insertLine(step.source);
      const number = replay.index + 1;
      const result = await execute(PROMPT + step.source, { source: "replay", replies: step.inputs });
      if (!replay || result.cancelled) {
        showToast(`Replay stopped at step ${number} of ${value.steps.length}.`);
        return;
      }
      if (result.error && !step.error) {
        showToast(`Replay stopped: step ${number} failed, but it succeeded when it was recorded.`);
        return;
      }
      if (step.reseed) {
        await runSystem(`⎕RL←${step.reseed} 1`);
        doc.steps.at(-1).reseed = step.reseed;
      }
    }
    showToast(`Replayed ${value.steps.length} step${value.steps.length === 1 ? "" : "s"}.`);
  } finally {
    replay = undefined;
    renderState();
  }
}

async function runSystem(text) {
  system = true;
  try {
    const result = await runtime.submit(text, { source: "system" });
    if (result.error) throw new Error(`${text} failed: ${result.output}`);
  } finally {
    system = false;
  }
}

async function importFile(file) {
  try {
    const value = docs.parseJson(await file.text());
    await previewDocument(value, file.name);
  } catch (error) {
    showToast(`Cannot import ${file.name}: ${error.message}`);
  }
}

// ---------- links opened with the page ----------

async function readLinks() {
  const actions = [];
  try {
    const value = await docs.decodeFragment(location.hash);
    if (value) actions.push(() => previewDocument(value, "a link"));
  } catch (error) {
    actions.push(() => showToast(`The session link cannot be opened: ${error.message}`));
  }
  const legacy = docs.parseLegacyQuery(location.search);
  if (legacy?.workspace !== null && legacy?.workspace !== undefined) {
    actions.push(() => showToast("Links to .tryapl workspaces (ws=) are not supported by the browser preview."));
  }
  if (legacy?.expression) {
    // Show the expression straight away; running it waits for Dyalog and for confirmation.
    globalThis.insertLine(legacy.expression);
    if (legacy.run) {
      actions.push(async () => {
        const choice = await ask({
          title: "Run the shared expression?",
          text: "This link asks to run the following code in your browser:",
          body: legacy.expression,
          buttons: [["Run", "run", true], ["Don't run", ""]],
        });
        if (choice === "run") {
          // The dialog moves focus and the caret, so submit the known line rather than "the line at the caret".
          putCursor(session().value.length);
          await globalThis.submitLine(PROMPT + legacy.expression);
        }
      });
    }
  }
  if (!actions.length && !legacy?.clear) {
    actions.push(offerRestore);
  }
  return actions;
}

async function runLinkActions() {
  for (const action of await linkActions.promise) await action();
}

// ---------- opt-in local saving ----------

const autosaveEnabled = () => store.get(AUTOSAVE_PREF) === "1";

function setStorageStatus(text) {
  const status = byId("storageStatus");
  if (status) status.textContent = text;
}

async function autosave() {
  if (!autosaveEnabled()) return;
  try {
    await persist.saveAutosave({ doc, transcript: session().value, interpreter: runtime.version });
    setStorageStatus(`Saved ${doc.steps.length} step${doc.steps.length === 1 ? "" : "s"} at ${new Date().toLocaleTimeString()}.`);
  } catch (error) {
    setStorageStatus(error.message);
    showToast(`Autosave failed: ${error.message}`);
  }
}

async function offerRestore() {
  if (!autosaveEnabled()) return;
  try {
    const record = await persist.loadAutosave();
    if (!record?.doc?.steps?.length) return;
    const value = docs.validateDocument(record.doc);
    showToast(`A saved session from ${new Date(record.savedAt).toLocaleString()} has ${value.steps.length} steps.`, [
      ["Review and replay", () => void previewDocument(value, "this browser's saved session")],
    ]);
  } catch (error) {
    showToast(`The saved session cannot be restored: ${error.message}`);
  }
}

async function setAutosave(enabled) {
  if (enabled) {
    store.set(AUTOSAVE_PREF, "1");
    await autosave();
  } else {
    store.set(AUTOSAVE_PREF, "0");
    try {
      await persist.clearAutosave();
      localStorage.removeItem("tryapl-vnext:history");
      setStorageStatus("Saving is off; the saved session was deleted.");
    } catch (error) {
      setStorageStatus(error.message);
    }
  }
}

// ---------- the adapter used by lib/tryapl.js ----------

const notReadyText = () => {
  if (system || replay) return "Please wait: Dyalog is busy.";
  if (runtime.busy) return "Dyalog is still running the previous expression; wait, or press Interrupt.";
  if (["exited", "failed"].includes(runtime.state)) return "Dyalog is not running. Press Restart.";
  if (runtime.state === "unsupported") return "This browser cannot run the in-browser interpreter.";
  return "Dyalog is still starting; your input is kept. Press Enter again when the status says Ready.";
};

globalThis.tryaplBrowser = {
  canSubmit: () => runtime.state === "ready" && !runtime.busy && !system && Boolean(doc.interpreter),
  explainNotReady: () => showToast(notReadyText()),
  submit: (currentLine) => execute(currentLine, { source: "user" }),
  awaitingInput: () => runtime.state === "input" && Boolean(exec) && !system,
  replyFromEditor,
  shareExpression: (expression) => void shareExpression(expression),
};

// ---------- wiring ----------

document.addEventListener("click", (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  switch (target.dataset.action) {
    case "interrupt":
      if (replay) replay = undefined;
      runtime.interrupt().catch((error) => showToast(error.message));
      break;
    case "restart":
      void restart();
      break;
    case "share-expression":
      globalThis.permaLink();
      break;
    case "share-session":
      void shareSession().catch((error) => showToast(error.message));
      break;
    case "download-session":
      if (doc.steps.length) downloadDocument(doc);
      else showToast("Nothing to download yet.");
      break;
    case "import-session":
      byId("sessionImport")?.click();
      break;
    case "clear-saved":
      void setAutosave(false).then(() => {
        const box = byId("autosaveCheck");
        if (box) box.checked = false;
      });
      break;
  }
});

document.addEventListener("change", (event) => {
  if (event.target.id === "autosaveCheck") void setAutosave(event.target.checked);
  if (event.target.id === "sessionImport" && event.target.files[0]) {
    void importFile(event.target.files[0]);
    event.target.value = "";
  }
});

window.addEventListener("load", () => {
  // lib/jupyter.js's onload has run loadTryAPL, which rebuilt #leftPane; look elements up only now.
  const box = byId("autosaveCheck");
  if (box) box.checked = autosaveEnabled();
  linkActions.resolve(readLinks());
  if (autosaveEnabled()) {
    try {
      const saved = JSON.parse(store.get("history") ?? "[]");
      if (Array.isArray(saved)) {
        globalThis.submittedLines = saved.filter((x) => typeof x === "string");
        globalThis.prevCount = globalThis.submittedLines.length;
      }
    } catch {
      // Ignore a damaged history entry.
    }
  }
  void persist.estimate().then((estimate) => {
    if (estimate && autosaveEnabled()) setStorageStatus(`Browser storage in use: ${Math.round(estimate.usage / 1024)} KiB.`);
  });
});

mountChrome();
renderState();
// sw-register.js reloads the page once to enable cross-origin isolation; don't download anything before that.
if (globalThis.tryaplIsolationPending) byId("runtimeState").textContent = "Enabling cross-origin isolation…";
else void runtime.start();
