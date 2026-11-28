import { Ride } from "./ride.mjs";

const port = 4502;
const mount = "/mnt";
const HANDSHAKE_MS = 180_000;
const LOG = "/tmp/dyalog.log";
// How long Dyalog waits, in guest time, for the page to reattach after a snapshot restore.
const DETACH_MS = 120_000;
export const guestOptions = { worker: true, cpus: 1, memoryMiB: 256 };

function withTimeout(promise, ms, description) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${description} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

export async function mountInterpreter(vm) {
  const result = await vm.exec("mount", ["-o", "ro", "/dev/wdb", mount], {
    user: "root", signal: AbortSignal.timeout(30_000),
  });
  if (result.exitCode !== 0) throw new Error(`Mounting the Dyalog disk failed: ${result.stderr}`);
}

async function startupLog(vm) {
  try {
    const result = await vm.exec("tail", ["-c", "2000", LOG], { signal: AbortSignal.timeout(10_000) });
    return result.stdout.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b[=>M]/g, "").trim();
  } catch {
    return "";
  }
}

export async function startInterpreter(vm, onEvent, { attach, detachable = false } = {}) {
  // Dyalog needs a tty on stdin, but drawing RIDE input on it is quadratic and hangs on lines over ~830
  // characters, so its tty output goes to a log file that is read only when startup fails.
  // `attach` resumes the session that a restored snapshot recorded instead of starting Dyalog.
  const child = attach ? await vm.attach(attach, { replay: false, timeout: 30_000 }) : await vm.spawn("/bin/sh", ["-c", `exec ${mount}/dyalog >${LOG} 2>&1`], {
    term: "xterm", signal: AbortSignal.timeout(30_000), detachable, detachTimeout: DETACH_MS,
    env: {
      DYALOG: mount, LD_LIBRARY_PATH: `${mount}/lib`, ENABLE_CEF: "0",
      RIDE_INIT: `serve:127.0.0.1:${port}`, RIDE_SPAWNED: "1",
    },
  });
  const outputDrain = child.output.pipeTo(new WritableStream());
  const exited = Promise.race([child.ended, outputDrain.then(() => child.ended)]);
  const failed = exited.then((exit) => {
    throw new Error(`Dyalog ended (${JSON.stringify(exit)})`);
  });
  let socket;
  let ride;
  try {
    const deadline = performance.now() + 30_000;
    for (;;) {
      try {
        socket = await Promise.race([failed, vm.connect(port, { signal: AbortSignal.timeout(1000) })]);
        break;
      } catch (error) {
        if (error.code !== "ECONNREFUSED" || performance.now() >= deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    ride = new Ride(socket, onEvent);
    // Dyalog answers RIDE only after StartupSession has loaded SALT and the user commands, which is slow under emulation.
    const version = await withTimeout(Promise.race([failed, ride.ready]), HANDSHAKE_MS, "RIDE handshake");
    return {
      ride, version, exited,
      async memory() {
        const result = await vm.exec("grep", ["-E", "^(VmRSS|VmHWM|MemTotal|MemAvailable):", `/proc/${child.pid}/status`, "/proc/meminfo"]);
        if (result.exitCode !== 0) throw new Error(`Reading guest memory failed: ${result.stderr}`);
        return result.stdout.trim();
      },
      async dispose() {
        try {
          await ride.close();
        } finally {
          await child.close();
        }
      },
    };
  } catch (error) {
    const log = await startupLog(vm);
    if (log) error.message += `\nDyalog's terminal output:\n${log}`;
    try {
      await (ride?.close() ?? socket?.close());
    } finally {
      await child.close();
    }
    throw error;
  }
}
