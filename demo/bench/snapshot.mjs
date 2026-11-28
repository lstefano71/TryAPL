// Milestone 5 benchmark: cold start versus restoring a vm.snapshot() taken with Dyalog ready.
// Node only, local disks. Prints JSON measurements. Not part of the demo.
import { createKernel, encodeSnapshot } from "unkernel/node";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { Ride } from "../src/ride.mjs";

const local = (name) => fileURLToPath(new URL(`../local/${name}`, import.meta.url));
const options = {
  cpus: 1, memoryMiB: 256, worker: false,
  distro: local("debian.erofs"),
  disks: [{ kind: "file", path: local("dyalog.ext4"), readOnly: true }],
};
const port = 4502;
const ms = (t) => Math.round(performance.now() - t);
const results = {};
setTimeout(() => { console.error("benchmark timed out", results); process.exit(1); }, 600_000).unref();

async function connectRide(vm) {
  const deadline = performance.now() + 60_000;
  for (;;) {
    try {
      const socket = await vm.connect(port, { signal: AbortSignal.timeout(1000) });
      const ride = new Ride(socket, () => {});
      await ride.ready;
      return ride;
    } catch (error) {
      if (performance.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}

// Cold start: boot, mount, spawn, RIDE handshake.
let t = performance.now();
const vm = await createKernel(options);
await vm.exec("mount", ["-o", "ro", "/dev/wdb", "/mnt"], { user: "root" });
// Same as src/guest.mjs: Dyalog's tty output goes to a log file.
const child = await vm.spawn("/bin/sh", ["-c", "exec /mnt/dyalog >/tmp/dyalog.log 2>&1"], {
  term: "xterm", detachable: true, detachTimeout: 600_000,
  env: { DYALOG: "/mnt", LD_LIBRARY_PATH: "/mnt/lib", ENABLE_CEF: "0", RIDE_INIT: `serve:127.0.0.1:${port}`, RIDE_SPAWNED: "1" },
});
void child.output.pipeTo(new WritableStream()).catch(() => {});
let ride = await connectRide(vm);
results.coldReadyMs = ms(t);
await ride.submit("kept←42");
results.detachable = child.sessionId !== undefined;

// Snapshot with Dyalog ready (RIDE closed first, so no vsock I/O is in flight).
await ride.close();
await new Promise((resolve) => setTimeout(resolve, 500));
t = performance.now();
let snapshot;
try {
  snapshot = await vm.snapshot({ stop: true });
} catch (error) {
  results.snapshotError = error.message;
  console.log(JSON.stringify(results, null, 1));
  await vm.stop();
  process.exit(0);
}
results.snapshotMs = ms(t);
results.memoryBytes = snapshot.memory.length;
results.freeBytes = snapshot.freeBytes ?? 0;
results.ttys = snapshot.ttys?.length ?? 0;
t = performance.now();
results.gzipBytes = gzipSync(snapshot.memory, { level: 6 }).length;
results.gzipMs = ms(t);
const encoded = encodeSnapshot(snapshot);
results.encodedBytes = encoded.length;
results.encodedGzipBytes = gzipSync(encoded, { level: 6 }).length;
await vm.stop().catch(() => {});

// Restore and see whether the interpreter and its workspace come back.
t = performance.now();
const restored = await createKernel({ ...options, restore: snapshot });
results.restoreKernelMs = ms(t);
try {
  for (const tty of snapshot.ttys ?? []) {
    const pty = await restored.attach(tty, { replay: false });
    void pty.output.pipeTo(new WritableStream()).catch(() => {});
  }
  ride = await connectRide(restored);
  results.restoreReadyMs = ms(t);
  const result = await ride.submit("kept");
  results.workspaceSurvived = result.output.trim() === "42";
  await ride.close();
} catch (error) {
  results.restoreError = error.message;
}
await restored.stop();
console.log(JSON.stringify(results, null, 1));
