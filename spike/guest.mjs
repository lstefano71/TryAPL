import { Ride } from "./ride.mjs";

const port = 4502;
const mount = "/mnt";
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

export async function startInterpreter(vm, onEvent) {
  const child = await vm.spawn(`${mount}/dyalog`, [], {
    term: "xterm", signal: AbortSignal.timeout(30_000),
    env: {
      DYALOG: mount, LD_LIBRARY_PATH: `${mount}/lib`, ENABLE_CEF: "0",
      RIDE_INIT: `serve:127.0.0.1:${port}`, RIDE_SPAWNED: "1",
    },
  });
  let startupOutput = "";
  const decoder = new TextDecoder();
  const outputDrain = child.output.pipeTo(new WritableStream({
    write(bytes) {
      const text = decoder.decode(bytes, { stream: true });
      startupOutput = (startupOutput + text).slice(-4096);
      onEvent({ type: "console", text });
    },
  }));
  const exited = Promise.race([child.ended, outputDrain.then(() => child.ended)]);
  const failed = exited.then((exit) => {
    throw new Error(`Dyalog ended (${JSON.stringify(exit)})${startupOutput ? `: ${startupOutput}` : ""}`);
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
    const version = await withTimeout(Promise.race([failed, ride.ready]), 30_000, "RIDE handshake");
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
    try {
      await (ride?.close() ?? socket?.close());
    } finally {
      await child.close();
    }
    throw error;
  }
}
