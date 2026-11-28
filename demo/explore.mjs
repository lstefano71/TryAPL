// Exploration probe for the demo guest: user commands, startup cost, files. Not a test.
import { createKernel } from "unkernel/node";
import { fileURLToPath } from "node:url";
import { guestOptions, mountInterpreter, startInterpreter } from "./src/guest.mjs";

const local = (name) => fileURLToPath(new URL(`local/${name}`, import.meta.url));
const start = performance.now();
const vm = await createKernel({
  ...guestOptions, worker: false,
  distro: local("debian.erofs"),
  disks: [{ kind: "file", path: local("dyalog.ext4"), readOnly: true }],
});
setTimeout(() => { console.error("timeout"); process.exit(1); }, 240_000).unref();
await mountInterpreter(vm);
const interp = await startInterpreter(vm, (e) => {
  if (e.type === "notice") console.log(`[notice] ${e.text}`);
});
console.log(`ready ${interp.version} after ${Math.round(performance.now() - start)} ms`);
for (const text of process.argv.slice(2)) {
  const t = performance.now();
  const r = await interp.ride.submit(text);
  console.log(`>> ${text}  (${Math.round(performance.now() - t)} ms)\n${r.output}${r.error ? "[error]\n" : ""}`);
}
await interp.dispose();
await vm.stop();
