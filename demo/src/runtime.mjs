// Browser runtime adapter: one persistent Dyalog interpreter in an Unkernel worker, one execution at a time.
// States: unsupported, downloading, booting, starting, ready, running, input, exited, failed.
import { isEcho } from "./ride.mjs";

export const INPUT_PROMPTS = { 2: "evaluated", 3: "line", 4: "character" };
const LINE_PROMPT_DEBOUNCE_MS = 120;
const EXIT_GRACE_MS = 500;
// Dyalog reads RIDE input through its tty line buffer, which silently truncates lines beyond about 4090 characters.
export const MAX_LINE_CHARS = 4080;
const LINE_LIMIT_MESSAGE = `Not run: lines are limited to ${MAX_LINE_CHARS} characters in the in-browser interpreter`;
const tooLong = (text) => text.split(/\r\n?|\n/).some((line) => [...line].length > MAX_LINE_CHARS);

export class CancelledError extends Error {
  constructor(message = "Cancelled") {
    super(message);
    this.name = "CancelledError";
  }
}

export class BrowserRuntime {
  #sdk;
  #guest;
  #assets;
  #loadSnapshot;
  #listeners = new Set();
  #generation = 0;
  #vm;
  #interpreter;
  #queue = [];
  #active;
  #lineTimer;
  #stopping;

  state = "idle";
  detail = "";
  version = "";
  startupMs = 0;
  inputKind = "";
  warm = false;       // the running interpreter was restored from the warm-start snapshot
  warmError = "";     // why the last warm start was not possible

  constructor({ sdk, guest, assets, loadSnapshot }) {
    this.#sdk = sdk;
    this.#guest = guest;
    this.#assets = assets;
    this.#loadSnapshot = loadSnapshot;
  }

  on(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(event) {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch (error) {
        console.error(error);
      }
    }
  }

  #setState(state, detail = "") {
    this.state = state;
    this.detail = detail;
    if (state !== "input") this.inputKind = "";
    this.#emit({ type: "state", state, detail });
  }

  #terminal(id, state, detail) {
    if (id !== this.#generation || ["exited", "failed", "unsupported"].includes(this.state)) return;
    clearTimeout(this.#lineTimer);
    this.#active?.reject(new CancelledError(detail));
    this.#active = undefined;
    this.#cancelQueue(detail);
    this.#setState(state, detail);
  }

  #cancelQueue(reason) {
    for (const job of this.#queue.splice(0)) job.reject(new CancelledError(reason));
  }

  get busy() {
    return Boolean(this.#active) || this.#queue.length > 0;
  }

  get ready() {
    return this.state === "ready" && !this.busy;
  }

  async start() {
    const id = ++this.#generation;
    this.version = "";
    this.warm = false;
    this.warmError = "";
    this.#setState("downloading", "Checking browser support…");
    try {
      await this.#stop();
      const support = await this.#sdk.checkSupport();
      const problems = [...(support.problems ?? [])];
      if (!globalThis.crossOriginIsolated) problems.push("This page is not cross-origin isolated.");
      if (typeof globalThis.Worker !== "function") problems.push("Web Workers are unavailable.");
      if (!support.ok || problems.length) {
        this.#terminal(id, "unsupported", problems.join(" ") || "Unsupported browser.");
        return;
      }
      const started = performance.now();
      let interpreter = this.#assets.snapshot && this.#loadSnapshot ? await this.#resume(id) : undefined;
      if (id !== this.#generation) {
        await interpreter?.dispose().catch(() => {});
        return;
      }
      this.warm = Boolean(interpreter);
      if (!interpreter) {
        this.#setState("downloading", "Downloading the interpreter and Debian disk…");
        const vm = await this.#createVm(id, {
          onProgress: ({ stage }) => {
            if (id === this.#generation && stage === "start") this.#setState("booting", "Booting Debian ARM64…");
          },
        });
        if (!vm) return;
        if (this.state !== "booting") this.#setState("booting", "Booting Debian ARM64…");
        await this.#guest.mountInterpreter(vm);
        if (id !== this.#generation) return;
        this.#setState("starting", "Starting Dyalog…");
        interpreter = await this.#guest.startInterpreter(vm, (event) => this.#onGuestEvent(id, event));
      }
      if (id !== this.#generation) {
        await interpreter.dispose();
        return;
      }
      this.#interpreter = interpreter;
      this.version = interpreter.version;
      this.startupMs = performance.now() - started;
      interpreter.exited.then((exit) => {
        const how = exit.type === "exit" ? `exited with code ${exit.code}` : `stopped (${exit.type})`;
        this.#terminal(id, "exited", `Dyalog ${how}. Restart to continue.`);
      }, (error) => this.#terminal(id, "failed", `Lost the Dyalog process: ${error.message}`));
      interpreter.ride.ended.then(async (error) => {
        // The RIDE socket can close just before the process exit is reported on its own channel.
        if (!(await this.#exitsSoon(interpreter))) this.#terminal(id, "failed", `Lost the RIDE connection: ${error.message}`);
      });
      this.#setState("ready", `Dyalog ${this.version}`);
      this.#pump();
    } catch (error) {
      this.#terminal(id, "failed", error.message);
      if (id === this.#generation) await this.#stop().catch(() => {});
    }
  }

  // The VM becomes this.#vm at once, so a restart during startup stops it.
  async #createVm(id, options) {
    const vm = await this.#sdk.createKernel({
      ...this.#guest.guestOptions,
      distro: this.#assets.distro,
      disks: [{ kind: "http", url: this.#assets.disk, readOnly: true, prefetch: false }],
      ...options,
    });
    if (id !== this.#generation) {
      await vm.stop();
      return undefined;
    }
    this.#vm = vm;
    vm.exited.then(({ kind, reason }) => {
      if (this.#vm === vm) this.#terminal(id, "failed", `The virtual machine stopped (${kind}: ${reason}).`);
    });
    return vm;
  }

  // Restores the published warm-start snapshot; undefined if there is none or it cannot be used, so the caller boots.
  async #resume(id) {
    let vm;
    try {
      this.#setState("downloading", "Downloading a ready interpreter…");
      const snapshot = await this.#loadSnapshot(this.#sdk.decodeSnapshot, this.#assets);
      if (!snapshot || id !== this.#generation) return undefined;
      this.#setState("starting", "Resuming Dyalog…");
      vm = await this.#createVm(id, { restore: snapshot, transferRestore: true });
      if (!vm) return undefined;
      return await this.#guest.startInterpreter(vm, (event) => this.#onGuestEvent(id, event), { attach: snapshot.ttys[0] });
    } catch (error) {
      this.warmError = error.message;
      console.warn(`Warm start failed, booting instead: ${error.message}`);
      if (vm && this.#vm === vm) {
        this.#vm = undefined;
        await vm.stop().catch(() => {});
      }
      return undefined;
    }
  }

  async #exitsSoon(interpreter) {
    return Promise.race([
      interpreter.exited.then(() => true, () => true),
      new Promise((resolve) => setTimeout(() => resolve(false), EXIT_GRACE_MS)),
    ]);
  }

  #onGuestEvent(id, event) {
    if (id !== this.#generation) return;
    switch (event.type) {
      case "output":
        if (!isEcho(event.kind, event.text)) this.#emit({ type: "output", text: event.text });
        break;
      case "notice":
        this.#emit({ type: "notice", text: event.text });
        break;
      case "language-error":
        this.#emit({ type: "language-error" });
        break;
      case "prompt":
        this.#onPrompt(event.prompt);
        break;
    }
  }

  #onPrompt(prompt) {
    clearTimeout(this.#lineTimer);
    if (!this.#active) return;
    if (prompt === 2 || prompt === 4) {
      this.#awaitInput(prompt);
    } else if (prompt === 3) {
      // Multiline definitions pass through the line-editor prompt on their way to completion.
      this.#lineTimer = setTimeout(() => this.#awaitInput(3), LINE_PROMPT_DEBOUNCE_MS);
    } else if (prompt === 0 && this.state === "input") {
      this.#setState("running", "Running…");
    }
  }

  #awaitInput(prompt) {
    if (!this.#active) return;
    this.inputKind = INPUT_PROMPTS[prompt];
    this.#setState("input", `Waiting for ${this.inputKind} input`);
    this.#emit({ type: "input", kind: this.inputKind });
  }

  submit(text, { source = "user" } = {}) {
    if (["exited", "failed", "unsupported"].includes(this.state)) {
      return Promise.reject(new CancelledError(this.detail || "Dyalog is not running"));
    }
    if (tooLong(text)) return Promise.reject(new CancelledError(LINE_LIMIT_MESSAGE));
    const job = { text, source, ...Promise.withResolvers() };
    this.#queue.push(job);
    this.#pump();
    return job.promise;
  }

  #pump() {
    if (this.#active || this.state !== "ready" || !this.#queue.length) return;
    const id = this.#generation;
    const job = this.#queue.shift();
    const interpreter = this.#interpreter;
    this.#active = job;
    this.#setState("running", "Running…");
    this.#emit({ type: "execute", text: job.text, source: job.source });
    interpreter.ride.submit(job.text).then((result) => {
      if (id !== this.#generation || this.#active !== job) return;
      clearTimeout(this.#lineTimer);
      this.#active = undefined;
      this.#setState("ready", `Dyalog ${this.version}`);
      this.#emit({ type: "complete", text: job.text, result });
      job.resolve(result);
      this.#pump();
    }, async (error) => {
      if (id !== this.#generation || this.#active !== job) return;
      const exited = await this.#exitsSoon(interpreter);
      if (!exited) this.#terminal(id, "failed", `Lost the RIDE connection: ${error.message}`);
    });
  }

  async reply(text) {
    if (this.state !== "input" || !this.#active) throw new Error("Dyalog is not waiting for input");
    if (tooLong(text)) throw new Error(LINE_LIMIT_MESSAGE);
    this.#setState("running", "Running…");
    this.#emit({ type: "reply", text, kind: this.inputKind });
    await this.#interpreter.ride.reply(text);
  }

  async interrupt() {
    this.#cancelQueue("Interrupted");
    if (this.#active) await this.#interpreter.ride.interrupt();
  }

  cancelQueued(reason = "Cancelled") {
    this.#cancelQueue(reason);
  }

  async restart() {
    this.#active?.reject(new CancelledError("Restarted"));
    this.#active = undefined;
    this.#cancelQueue("Restarted");
    await this.start();
  }

  async #stop() {
    clearTimeout(this.#lineTimer);
    const interpreter = this.#interpreter;
    const vm = this.#vm;
    this.#interpreter = this.#vm = undefined;
    try {
      await interpreter?.dispose();
    } catch {
      // The interpreter may already be gone; stopping the VM below is what matters.
    } finally {
      await vm?.stop();
    }
  }

  async dispose() {
    this.#generation++;
    this.#active?.reject(new CancelledError("Disposed"));
    this.#active = undefined;
    this.#cancelQueue("Disposed");
    await this.#stop();
    this.#setState("idle");
  }
}
