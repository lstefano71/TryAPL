import { checkSupport, createKernel } from "./sdk/web.mjs";
import { guestOptions, mountInterpreter, startInterpreter } from "./guest.mjs";

const byId = (id) => document.getElementById(id);
const status = byId("status");
const transcript = byId("transcript");
const source = byId("source");
const label = byId("source-label");
const submit = byId("submit");
const interrupt = byId("interrupt");
const restart = byId("restart");
const measure = byId("measure");
const trace = new URLSearchParams(location.search).has("trace");

let vm;
let interpreter;
let generation = 0;
let benchmarking = false;

function print(text) {
  transcript.append(document.createTextNode(text));
  transcript.scrollTop = transcript.scrollHeight;
}

function state(name, text) {
  status.dataset.state = name;
  status.textContent = text;
  const canWrite = name === "ready" || name === "input";
  source.disabled = submit.disabled = !canWrite || benchmarking;
  interrupt.disabled = name !== "running" && name !== "input";
  restart.disabled = name === "starting" || name === "unsupported";
  measure.disabled = name !== "ready" || benchmarking;
  submit.textContent = name === "input" ? "Reply" : "Run";
  if (name !== "input") label.textContent = "APL expression";
}

function ready() {
  state("ready", `Ready: Dyalog ${interpreter.version} (${vm.transport} worker)`);
}

function terminal(name, text) {
  if (["exited", "failed", "unsupported"].includes(status.dataset.state)) return;
  print(`\n${text}\n`);
  state(name, text);
}

function eventFor(id, event) {
  if (id !== generation) return;
  if (event.type === "output") print(event.text);
  if (event.type === "notice") print(`\n${event.text}\n`);
  if (trace && event.type === "console") console.debug(event.text);
  if (event.type === "prompt" && [2, 3, 4].includes(event.prompt)) {
    label.textContent = ({ 2: "Evaluated input (⎕)", 3: "Line editor input", 4: "Character input (⍞)" })[event.prompt];
    state("input", "Waiting for input");
    source.focus();
  }
}

async function stop() {
  try {
    await interpreter?.dispose();
  } finally {
    interpreter = undefined;
    await vm?.stop();
    vm = undefined;
  }
}

async function boot() {
  const id = ++generation;
  benchmarking = false;
  state("starting", "Checking browser support…");
  try {
    await stop();
    const support = await checkSupport();
    const problems = [...support.problems];
    if (!crossOriginIsolated) problems.push("Cross-origin isolation is required; use the local spike server.");
    if (typeof Worker !== "function") problems.push("Web Workers are unavailable.");
    if (!support.ok || problems.length) {
      terminal("unsupported", `Unsupported browser: ${problems.join(" ")}`);
      return;
    }

    const start = performance.now();
    state("starting", "Loading local WASM and Debian disk…");
    vm = await createKernel({
      ...guestOptions,
      distro: "/disk/debian.erofs",
      disks: [{ kind: "http", url: "/disk/dyalog.ext4", readOnly: true, prefetch: false }],
      onProgress({ stage }) {
        if (trace) console.debug(`Unkernel: ${stage}`);
        if (id === generation && stage === "start") state("starting", "Booting Debian ARM64…");
      },
    });
    if (trace) vm.onOutput((bytes) => console.debug(new TextDecoder().decode(bytes)));
    vm.exited.then(({ kind, reason }) => {
      if (id === generation) terminal("failed", `Unkernel stopped: ${kind} (${reason})`);
    });
    await mountInterpreter(vm);
    state("starting", "Starting Dyalog and connecting over guest loopback…");
    interpreter = await startInterpreter(vm, (event) => eventFor(id, event));
    const { exited, ride, memory } = interpreter;
    status.dataset.startupMs = (performance.now() - start).toFixed(1);
    print(`\nStartup to RIDE ready: ${status.dataset.startupMs} ms\n`);
    ready();
    exited.then((exit) => {
      if (id === generation) terminal("exited", `Dyalog ${exit.type}${exit.type === "exit" ? ` (code ${exit.code})` : ""}; restart to continue.`);
    }, (error) => {
      if (id === generation) terminal("failed", `Dyalog process transport failed: ${error.message}`);
    });
    ride.ended.then(async (error) => {
      // The loopback socket can close just before the process exit arrives on the other channel.
      const processExited = await Promise.race([
        exited.then(() => true, () => true),
        new Promise((resolve) => setTimeout(() => resolve(false), 500)),
      ]);
      if (!processExited && id === generation) terminal("failed", `${error.message}; restart to continue.`);
    });
    void memory().then((result) => {
      if (id === generation) print(`${result}\n`);
    }, (error) => {
      if (id === generation) print(`Memory sample failed: ${error.message}\n`);
    });
  } catch (error) {
    terminal("failed", error.message);
    await stop();
  }
}

function actionError(id, active, error) {
  if (id !== generation) return;
  void Promise.race([
    active.exited.then(() => true, () => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 500)),
  ]).then((processExited) => {
    if (!processExited && id === generation) terminal("failed", `${error.message}; restart to continue.`);
  });
}

byId("command").addEventListener("submit", (event) => {
  event.preventDefault();
  const mode = status.dataset.state;
  if (!["ready", "input"].includes(mode) || benchmarking) return;
  const id = generation;
  const active = interpreter;
  const text = source.value;
  source.value = "";
  state("running", "Running…");
  if (mode === "input") {
    active.ride.reply(text).catch((error) => actionError(id, active, error));
  } else {
    active.ride.submit(text).then(() => {
      if (id === generation && !["failed", "exited"].includes(status.dataset.state)) ready();
    }, (error) => actionError(id, active, error));
  }
});

interrupt.addEventListener("click", () => {
  const id = generation;
  const active = interpreter;
  active.ride.interrupt().catch((error) => actionError(id, active, error));
});

measure.addEventListener("click", async () => {
  const id = generation;
  const active = interpreter;
  benchmarking = true;
  try {
    for (const [name, text] of [
      ["Integer", "+/97|⍳1000000"],
      ["Floating-point", "+/((⍳1000000)÷3.5)*0.5"],
    ]) {
      state("running", `Measuring ${name.toLowerCase()} array work…`);
      const start = performance.now();
      const result = await active.ride.submit(text);
      if (id !== generation) return;
      if (result.error) throw new Error(`${name} array workload failed: ${result.output}`);
      print(`${name} array work (1,000,000 items): ${(performance.now() - start).toFixed(1)} ms\n`);
    }
    const memory = await active.memory();
    if (id === generation) print(`${memory}\n`);
  } catch (error) {
    actionError(id, active, error);
  } finally {
    if (id === generation) {
      benchmarking = false;
      if (status.dataset.state === "running") ready();
    }
  }
});

restart.addEventListener("click", () => void boot());
void boot();
