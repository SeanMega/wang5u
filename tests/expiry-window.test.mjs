import assert from "node:assert/strict";
import test from "node:test";
import { classifyExpiryWindow } from "../lib/expiry-window.ts";

test("an item that expired earlier today appears only as expired", () => {
  const now = new Date("2026-07-26T12:00:00.000Z");
  const earlierToday = new Date("2026-07-26T04:00:00.000Z");
  assert.equal(classifyExpiryWindow(earlierToday, now), "expired");
});

test("expiry windows are mutually exclusive at their boundaries", () => {
  const now = new Date("2026-07-26T00:00:00.000Z");
  assert.equal(classifyExpiryWindow(now, now), "within7");
  assert.equal(classifyExpiryWindow(new Date("2026-08-02T00:00:00.000Z"), now), "within7");
  assert.equal(classifyExpiryWindow(new Date("2026-08-03T00:00:00.000Z"), now), "within30");
  assert.equal(classifyExpiryWindow(new Date("2026-08-26T00:00:00.000Z"), now), null);
});
