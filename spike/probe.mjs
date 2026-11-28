import assert from "node:assert/strict";
import { createKernel, checkSupport } from "unkernel/node";
import { fileURLToPath } from "node:url";
import { guestOptions, mountInterpreter, startInterpreter } from "./guest.mjs";

const local = (name) => fileURLToPath(new URL(`local/${name}`, import.meta.url));
const support = await checkSupport();
if (!support.ok) throw new Error(support.problems.join("; "));

const start = performance.now();
const vm = await createKernel({
  ...guestOptions,
  distro: local("debian.erofs"),
  disks: [{ kind: "file", path: local("dyalog.ext4"), readOnly: true }],
});
const timeout = setTimeout(() => {
  console.error("Node probe timed out");
  process.exitCode = 1;
  void vm.stop();
}, 60_000);
let interpreter;
try {
  await mountInterpreter(vm);
  interpreter = await startInterpreter(vm, (event) => {
    if (event.type === "output" && event.kind !== 11 && event.kind !== 14) {
      process.stdout.write(event.text);
    }
    if (event.type === "notice") console.log(event.text);
  });
  console.log(`\nRIDE identified Dyalog ${interpreter.version} after ${Math.round(performance.now() - start)} ms`);
  assert.equal(interpreter.version, "21.0.55109");
  const { ride } = interpreter;
  for (const [text, expected] of [
    ["value←6×7", ""], ["value", "42"], ["value+1", "43"], ["⎕SH 'uname -m'", "aarch64"],
  ]) {
    const result = await ride.submit(text);
    assert.equal(result.error, false);
    assert.equal(result.output.trim(), expected);
    console.log(JSON.stringify({ text, ...result }));
  }
  assert.equal((await ride.submit("⎕FX 'r←Double n' 'r←2×n'")).error, false);
  assert.equal((await ride.submit("Double 21", 1)).unsupported, true);
  assert.equal((await ride.submit("→0")).error, false);
  assert.equal((await ride.submit("Double 9")).output.trim(), "18");
  console.log(await interpreter.memory());
} finally {
  clearTimeout(timeout);
  try {
    await interpreter?.dispose();
  } finally {
    await vm.stop();
  }
}
