import { test } from "node:test";
import assert from "node:assert/strict";
import { rebase } from "../src/snapshot.mjs";

const current = new Map([
  ["dyalog.ext4", { url: "https://me.github.io/tryapl/disk/dyalog.ext4", size: "42991616", validator: "W/\"abc\"" }],
]);

test("points a snapshot's HTTP disks at the files served now", () => {
  assert.equal(rebase("base http://127.0.0.1:1/disk/dyalog.ext4 42991616 \"29-1a\"", current),
    "base https://me.github.io/tryapl/disk/dyalog.ext4 42991616 W/\"abc\"");
  assert.equal(rebase("distro erofs size=1 uuid=u label=kwroot head=h", current), "distro erofs size=1 uuid=u label=kwroot head=h");
});

test("refuses a snapshot whose disks were rebuilt or are unknown", () => {
  assert.throws(() => rebase("base http://h/disk/dyalog.ext4 4096 \"x\"", current), /changed/);
  assert.throws(() => rebase("base http://h/disk/other.img 4096 \"x\"", current), /unknown disk/);
});
