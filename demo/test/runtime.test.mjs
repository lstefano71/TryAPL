import { test } from "node:test";
import assert from "node:assert/strict";
import { BrowserRuntime, CancelledError, MAX_LINE_CHARS } from "../src/runtime.mjs";

globalThis.crossOriginIsolated = true;
globalThis.Worker ??= class {};

// A fake guest whose RIDE submissions resolve only when the test says so.
function fakeRuntime({ support = { ok: true }, loadSnapshot, failAttach = false } = {}) {
  const submissions = [];
  const interpreters = [];
  const kernels = [];
  const guest = {
    guestOptions: {},
    mountInterpreter: async () => {},
    startInterpreter: async (vm, onEvent, { attach } = {}) => {
      if (attach && failAttach) throw new Error("attach failed");
      const exit = Promise.withResolvers();
      const ended = Promise.withResolvers();
      const interpreter = {
        version: "21.0",
        attach,
        onEvent,
        exited: exit.promise,
        exit: exit.resolve,
        ride: {
          ended: ended.promise,
          submit: (text) => {
            const job = { text, ...Promise.withResolvers() };
            submissions.push(job);
            return job.promise;
          },
          reply: async () => {},
          interrupt: async () => {},
        },
        dispose: async () => {},
      };
      interpreters.push(interpreter);
      return interpreter;
    },
  };
  const sdk = {
    checkSupport: async () => support,
    createKernel: async (options) => {
      const vm = { options, stopped: false, exited: new Promise(() => {}), stop: async () => { vm.stopped = true; } };
      kernels.push(vm);
      return vm;
    },
  };
  const assets = { distro: "d", disk: "x", snapshot: loadSnapshot && "s" };
  const runtime = new BrowserRuntime({ sdk, guest, assets, loadSnapshot });
  return { runtime, submissions, interpreters, kernels };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("runs queued submissions one at a time, in order", async () => {
  const { runtime, submissions } = fakeRuntime();
  await runtime.start();
  assert.equal(runtime.state, "ready");
  const first = runtime.submit("1");
  const second = runtime.submit("2");
  await tick();
  assert.deepEqual(submissions.map((s) => s.text), ["1"]);
  submissions[0].resolve("a");
  assert.equal(await first, "a");
  await tick();
  assert.deepEqual(submissions.map((s) => s.text), ["1", "2"]);
  submissions[1].resolve("b");
  assert.equal(await second, "b");
  assert.ok(runtime.ready);
});

test("an input prompt does not release the queue", async () => {
  const { runtime, submissions, interpreters } = fakeRuntime();
  await runtime.start();
  const first = runtime.submit("r←⍞");
  runtime.submit("2");
  interpreters[0].onEvent({ type: "prompt", prompt: 4 });
  assert.equal(runtime.state, "input");
  assert.equal(runtime.inputKind, "character");
  await runtime.reply("x");
  await tick();
  assert.equal(submissions.length, 1);
  submissions[0].resolve("done");
  await first;
  await tick();
  assert.equal(submissions.length, 2);
});

test("restart cancels active and queued work and ignores late events", async () => {
  const { runtime, submissions, interpreters } = fakeRuntime();
  await runtime.start();
  const active = runtime.submit("⎕DL 9");
  const queued = runtime.submit("2");
  const events = [];
  runtime.on((event) => events.push(event.type));
  await runtime.restart();
  await assert.rejects(active, CancelledError);
  await assert.rejects(queued, CancelledError);
  assert.equal(runtime.state, "ready");
  events.length = 0;
  submissions[0].resolve("late");
  interpreters[0].onEvent({ type: "output", text: "late", kind: 1 });
  await tick();
  assert.deepEqual(events, []);
  assert.ok(runtime.ready);
});

test("process exit cancels work and refuses new submissions", async () => {
  const { runtime, interpreters } = fakeRuntime();
  await runtime.start();
  const active = runtime.submit("⎕OFF");
  interpreters[0].exit({ type: "exit", code: 0 });
  await assert.rejects(active, CancelledError);
  assert.equal(runtime.state, "exited");
  await assert.rejects(runtime.submit("1"), CancelledError);
});

test("refuses lines Dyalog would truncate, without sending them", async () => {
  const { runtime, submissions } = fakeRuntime();
  await runtime.start();
  await assert.rejects(runtime.submit("⍝".repeat(MAX_LINE_CHARS + 1)), /limited to/);
  runtime.submit(`x←'${"⍺".repeat(MAX_LINE_CHARS - 4)}'\n1`);
  await tick();
  assert.equal(submissions.length, 1);
});

test("reports unsupported browsers without creating a VM", async () => {
  const { runtime } = fakeRuntime({ support: { ok: false, problems: ["No JSPI."] } });
  await runtime.start();
  assert.equal(runtime.state, "unsupported");
  assert.match(runtime.detail, /No JSPI/);
});

test("resumes the warm-start snapshot when there is one", async () => {
  const snapshot = { ttys: [{ id: "tty" }] };
  const { runtime, interpreters, kernels } = fakeRuntime({ loadSnapshot: async () => snapshot });
  await runtime.start();
  assert.equal(runtime.state, "ready");
  assert.ok(runtime.warm);
  assert.equal(kernels.length, 1);
  assert.equal(kernels[0].options.restore, snapshot);
  assert.equal(interpreters[0].attach, snapshot.ttys[0]);
});

test("boots instead when the snapshot cannot be used", async () => {
  for (const options of [
    { loadSnapshot: async () => undefined },
    { loadSnapshot: async () => { throw new Error("disk changed"); } },
    { loadSnapshot: async () => ({ ttys: [{ id: "tty" }] }), failAttach: true },
  ]) {
    const { runtime, kernels } = fakeRuntime(options);
    await runtime.start();
    assert.equal(runtime.state, "ready");
    assert.equal(runtime.warm, false);
    assert.equal(kernels.at(-1).options.restore, undefined, "the last VM was booted");
    assert.ok(kernels.slice(0, -1).every((vm) => vm.stopped), "a failed restore's VM is stopped");
  }
});