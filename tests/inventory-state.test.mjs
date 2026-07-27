import assert from "node:assert/strict";
import test from "node:test";
import { deriveInventoryState } from "../lib/inventory-state.ts";

test("zero inventory is always depleted", () => {
  assert.equal(deriveInventoryState(0, "normal"), "depleted");
  assert.equal(deriveInventoryState(0, "damaged"), "depleted");
});

test("restocked inventory leaves depleted while preserving other explicit states", () => {
  assert.equal(deriveInventoryState(2, undefined, "depleted"), "normal");
  assert.equal(deriveInventoryState(2, undefined, "damaged"), "damaged");
  assert.equal(deriveInventoryState(2, "depleted", "normal"), "normal");
});
