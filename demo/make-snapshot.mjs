// Takes the warm-start snapshot: boots the built dist/ over HTTP exactly as the page does, waits until
// Dyalog is ready for input, and saves the machine to dist/disk/dyalog.snapshot.gz. Run after build.mjs.
// The page restores it instead of booting (about 0.2 s instead of 20-40 s) and falls back to booting.
import { createKernel, encodeSnapshot } from "unkernel/node";
import { writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";
import { guestOptions, mountInterpreter, startInterpreter } from "./src/guest.mjs";
import { SNAPSHOT_FILE, SNAPSHOT_VERSION } from "./src/snapshot.mjs";

const dist = fileURLToPath(new URL("dist/", import.meta.url));
const { server, url } = await serve({ port: 0 });
const started = performance.now();
let vm;
try {
  vm = await createKernel({
    ...guestOptions, worker: false,
    distro: `${url}disk/debian.erofs`,
    disks: [{ kind: "http", url: `${url}disk/dyalog.ext4`, readOnly: true, prefetch: false }],
  });
  await mountInterpreter(vm);
  const interpreter = await startInterpreter(vm, () => {}, { detachable: true });
  const ready = performance.now() - started;
  // Live connections do not survive a restore; the page reconnects RIDE to the same Dyalog.
  await interpreter.ride.close();
  await new Promise((resolve) => setTimeout(resolve, 500));
  const snapshot = await vm.snapshot({ stop: true });
  vm = undefined;
  if (snapshot.ttys?.length !== 1) throw new Error(`Expected one detached Dyalog session, found ${snapshot.ttys?.length ?? 0}`);
  const bytes = gzipSync(encodeSnapshot(snapshot), { level: 9 });
  await writeFile(`${dist}disk/${SNAPSHOT_FILE}`, bytes);
  await writeFile(`${dist}disk/snapshot.json`, `${JSON.stringify({
    version: SNAPSHOT_VERSION, interpreter: interpreter.version, origin: url, disks: snapshot.disks,
  }, null, 1)}\n`);
  console.log(`Snapshot of Dyalog ${interpreter.version} after ${(ready / 1000).toFixed(1)} s: ` +
    `dist/disk/${SNAPSHOT_FILE} (${(bytes.length / 2 ** 20).toFixed(1)} MiB)`);
} finally {
  await vm?.stop().catch(() => {});
  server.close();
}
