import assert from "node:assert/strict";
import test from "node:test";
import { retainedBundleNames } from "../scripts/scheduled-backup.mjs";

test("scheduled backup retention only selects exact bundle directories", () => {
  const names = [
    "wangwuyou-2026-07-22T03-15-00-000Z.wwbackup",
    "wangwuyou-2026-07-21T03-15-00-000Z.wwbackup",
    "wangwuyou-2026-07-20T03-15-00-000Z.wwbackup",
    "notes.txt",
    "wangwuyou-danger.wwbackup",
  ];
  assert.deepEqual(retainedBundleNames(names, 2), {
    retained: names.slice(0, 2),
    removable: [names[2]],
  });
});
