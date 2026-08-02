import assert from "node:assert/strict";
import test from "node:test";
import { scopeObservationEdits } from "../lib/confirmation-edits.ts";

const allFields = {
  action: "create",
  resourceId: "10000000-0000-4000-8000-000000000001",
  resourceName: "牛奶",
  brand: "示例牧场",
  sizeLabel: "250 mL",
  quantity: 2,
  unit: "盒",
  targetSpaceId: null,
  expiresAt: null,
  producedAt: "2026-08-01T00:00:00.000Z",
  shelfLifeValue: 8,
  shelfLifeUnit: "day",
  storageCondition: "2–6℃冷藏",
  openedShelfLifeDays: 2,
  rawDateText: "生产日期 2026/08/01 保质期8天",
  dateSource: "produced_plus_shelf_life",
  acquiredAt: null,
  openedAt: null,
  batchLabel: "A-0801",
};

test("confirmation edits cannot clear unrelated facts", () => {
  assert.deepEqual(scopeObservationEdits("move", allFields), {
    action: "create",
    resourceId: allFields.resourceId,
    targetSpaceId: null,
  });
  assert.deepEqual(scopeObservationEdits("adjust_quantity", allFields), {
    action: "create",
    resourceId: allFields.resourceId,
    quantity: 2,
    unit: "盒",
  });
  assert.deepEqual(scopeObservationEdits("set_expiry", allFields), {
    action: "create",
    resourceId: allFields.resourceId,
    expiresAt: null,
  });
});

test("create confirmations retain only create fields", () => {
  assert.deepEqual(scopeObservationEdits("create", allFields), allFields);
});

test("add-quantity confirmations retain complete batch metadata but not resource identity metadata", () => {
  assert.deepEqual(scopeObservationEdits("add_quantity", {
    ...allFields,
    quantityDelta: 2,
  }), {
    action: "create",
    resourceId: allFields.resourceId,
    quantityDelta: 2,
    unit: "盒",
    expiresAt: null,
    producedAt: "2026-08-01T00:00:00.000Z",
    shelfLifeValue: 8,
    shelfLifeUnit: "day",
    storageCondition: "2–6℃冷藏",
    openedShelfLifeDays: 2,
    rawDateText: "生产日期 2026/08/01 保质期8天",
    dateSource: "produced_plus_shelf_life",
    acquiredAt: null,
    openedAt: null,
    batchLabel: "A-0801",
  });
});
