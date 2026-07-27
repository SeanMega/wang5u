import assert from "node:assert/strict";
import test from "node:test";
import { scopeObservationEdits } from "../lib/confirmation-edits.ts";

const allFields = {
  resourceId: "10000000-0000-4000-8000-000000000001",
  resourceName: "牛奶",
  quantity: 2,
  unit: "盒",
  targetSpaceId: null,
  expiresAt: null,
};

test("confirmation edits cannot clear unrelated facts", () => {
  assert.deepEqual(scopeObservationEdits("move", allFields), {
    resourceId: allFields.resourceId,
    targetSpaceId: null,
  });
  assert.deepEqual(scopeObservationEdits("adjust_quantity", allFields), {
    resourceId: allFields.resourceId,
    quantity: 2,
    unit: "盒",
  });
  assert.deepEqual(scopeObservationEdits("set_expiry", allFields), {
    resourceId: allFields.resourceId,
    expiresAt: null,
  });
});

test("create confirmations retain only create fields", () => {
  assert.deepEqual(scopeObservationEdits("create", allFields), allFields);
});
