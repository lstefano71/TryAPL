import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeRide, readRide, Ride } from "./ride.mjs";

async function* chunks(...parts) {
  yield* parts;
}

test("RIDE reads fragmented headers and UTF-8 and coalesced frames", async () => {
  const first = encodeRide(["Execute", { text: "⎕←'⍳🐝'" }]);
  const second = encodeRide("UsingProtocol=2");
  const split = first.indexOf(0xf0) + 2;
  assert.deepEqual(await Array.fromAsync(readRide(chunks(
    first.subarray(0, 3), first.subarray(3, split),
    new Uint8Array([...first.subarray(split), ...second]),
  ))), ['["Execute",{"text":"⎕←\'⍳🐝\'"}]', "UsingProtocol=2"]);
});

test("RIDE rejects a truncated frame and invalid length or magic", async () => {
  const frame = encodeRide("UsingProtocol=2");
  await assert.rejects(Array.fromAsync(readRide(chunks(frame.subarray(0, -1)))), /Truncated/);
  const badLength = frame.slice();
  badLength[0] = 0xff;
  await assert.rejects(Array.fromAsync(readRide(chunks(badLength))), /Invalid/);
  frame[4] = 0;
  await assert.rejects(Array.fromAsync(readRide(chunks(frame))), /Invalid/);
});

test("only the top-level prompt completes execution; disconnect rejects pending work", async () => {
  let input;
  const readable = new ReadableStream({ start(controller) { input = controller; } });
  const sent = [];
  const writable = new WritableStream({
    async write(frame) { sent.push(...await Array.fromAsync(readRide(chunks(frame)))); },
  });
  const inputPrompt = Promise.withResolvers();
  const ride = new Ride({ readable, writable }, (event) => {
    if (event.type === "prompt" && event.prompt === 4) inputPrompt.resolve();
  });
  const send = (...frames) => frames.forEach((frame) => input.enqueue(encodeRide(frame)));
  send("UsingProtocol=2", ["ReplyIdentify", { Vendor: "Dyalog Limited", Language: "APL", version: "21.0" }],
    ["SetPromptType", { type: 1 }]);
  assert.equal(await ride.ready, "21.0");
  const running = ride.submit("⍞");
  send(["SetPromptType", { type: 1 }], ["SetPromptType", { type: 4 }]);
  await inputPrompt.promise;
  await assert.rejects(ride.submit("1+1"), /not ready/);
  await ride.reply("answer");
  assert.equal(sent.at(-1), '["Execute",{"text":"answer\\n","trace":0}]');
  send(["AppendSessionOutput", { result: "answer\n", type: 7 }], ["HadError", {}], ["SetPromptType", { type: 1 }]);
  assert.deepEqual(await running, { output: "answer\n", error: true, unsupported: false });
  const next = ride.submit("⎕OFF");
  input.close();
  await assert.rejects(next, /connection closed/);
});
