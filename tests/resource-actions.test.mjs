import assert from "node:assert/strict";
import test from "node:test";
import {
  effectiveExpirySnoozes,
  expiryActionRequestSchema,
  foundRequestSchema,
  isUndoableEventType,
  locationIssueRequestSchema,
  requiresBatchInventorySnapshot,
  resourceSnapshotSchema,
  snapshotMatchesResource,
  snapshotResource,
  uniqueResourceMatch,
  valuesFromSnapshot,
} from "../lib/resource-actions.ts";

function resource(overrides = {}) {
  return {
    id: "10000000-0000-4000-8000-000000000001",
    householdId: "00000000-0000-4000-8000-000000000001",
    currentSpaceId: "20000000-0000-4000-8000-000000000001",
    name: "测试牛奶",
    category: "食品",
    quantity: 2,
    unit: "盒",
    state: "normal",
    confidence: 80,
    lastConfirmedAt: new Date("2026-07-20T00:00:00.000Z"),
    expiresAt: new Date("2026-07-25T00:00:00.000Z"),
    purchasePriceCents: 1200,
    estimatedValueCents: 800,
    currency: "CNY",
    acquiredAt: new Date("2026-07-01T00:00:00.000Z"),
    lastUsedAt: null,
    useCount: 0,
    sizeLabel: null,
    notes: null,
    tags: ["冷藏"],
    minStock: 1,
    batchTracked: false,
    archivedAt: null,
    createdAt: new Date("2026-07-01T00:00:00.000Z"),
    updatedAt: new Date("2026-07-20T00:00:00.000Z"),
    ...overrides,
  };
}

test("日常动作请求严格校验并应用安全默认值", () => {
  assert.deepEqual(foundRequestSchema.parse({}), { confidence: 100 });
  assert.deepEqual(locationIssueRequestSchema.parse({ note: "  不在这里  " }), { note: "不在这里" });
  assert.deepEqual(expiryActionRequestSchema.parse({ action: "used" }), { action: "used", quantityUsed: 1 });
  assert.deepEqual(expiryActionRequestSchema.parse({ action: "snooze" }), { action: "snooze", snoozeDays: 7 });
  assert.equal(expiryActionRequestSchema.safeParse({ action: "discarded", physicalDelete: true }).success, false);
  assert.equal(expiryActionRequestSchema.safeParse({ action: "wrong_date", expiresAt: "not-a-date" }).success, false);
});

test("资源快照可校验当前状态并恢复日期字段", () => {
  const current = resource();
  const snapshot = snapshotResource(current);
  assert.deepEqual(resourceSnapshotSchema.parse(snapshot), snapshot);
  assert.equal(snapshotMatchesResource(snapshot, current), true);
  assert.equal(snapshotMatchesResource(snapshot, resource({ quantity: 1 })), false);

  const values = valuesFromSnapshot(snapshot);
  assert.equal(values.expiresAt?.toISOString(), "2026-07-25T00:00:00.000Z");
  assert.equal(values.lastConfirmedAt?.toISOString(), "2026-07-20T00:00:00.000Z");
  assert.deepEqual(values.tags, ["冷藏"]);
});

test("仅显式支持带安全快照的资源与批次补偿事件", () => {
  for (const type of [
    "created",
    "moved",
    "updated",
    "quantity",
    "expiry",
    "batch_received",
    "batch_consumed",
    "batch_updated",
    "batch_archived",
  ]) {
    assert.equal(isUndoableEventType(type), true);
  }
  for (const type of ["found", "used", "archived", "undo", "location_issue_reported"]) {
    assert.equal(isUndoableEventType(type), false);
  }
});

test("批次变更与旧版批次数量事件必须提供完整批次快照", () => {
  for (const type of ["batch_received", "batch_consumed", "batch_updated", "batch_archived"]) {
    assert.equal(requiresBatchInventorySnapshot(type, false, false), true);
  }
  assert.equal(requiresBatchInventorySnapshot("quantity", true, true), true);
  assert.equal(requiresBatchInventorySnapshot("expiry", true, true, "used"), true);
  assert.equal(requiresBatchInventorySnapshot("expiry", true, true, "discarded"), true);
  assert.equal(requiresBatchInventorySnapshot("expiry", true, true, "snooze"), false);
  assert.equal(requiresBatchInventorySnapshot("moved", true, true), false);
  assert.equal(requiresBatchInventorySnapshot("quantity", false, false), false);
});

test("临期稍后提醒只由未撤销的最新 expiry 事件决定", () => {
  const resourceId = "10000000-0000-4000-8000-000000000001";
  const at = (day) => new Date(`2026-07-${String(day).padStart(2, "0")}T00:00:00.000Z`);
  const snooze = {
    id: "snooze-1",
    resourceId,
    eventType: "expiry",
    payload: { action: "snooze", snoozedUntil: "2026-07-30T00:00:00.000Z" },
    occurredAt: at(20),
    createdAt: at(20),
  };
  const wrongDate = {
    id: "wrong-date-1",
    resourceId,
    eventType: "expiry",
    payload: { action: "wrong_date" },
    occurredAt: at(21),
    createdAt: at(21),
  };

  assert.equal(effectiveExpirySnoozes([snooze], at(22)).has(resourceId), true);
  assert.equal(effectiveExpirySnoozes([snooze, wrongDate], at(22)).has(resourceId), false);

  const undoWrongDate = {
    id: "undo-1",
    resourceId,
    eventType: "undo",
    payload: { undoneEventId: wrongDate.id, undoneEventType: "expiry" },
    occurredAt: at(22),
    createdAt: at(22),
  };
  assert.equal(effectiveExpirySnoozes([snooze, wrongDate, undoWrongDate], at(23)).has(resourceId), true);

  const used = {
    id: "used-1",
    resourceId,
    eventType: "expiry",
    payload: { action: "used" },
    occurredAt: at(24),
    createdAt: at(24),
  };
  assert.equal(effectiveExpirySnoozes([snooze, wrongDate, undoWrongDate, used], at(25)).has(resourceId), false);
  assert.equal(effectiveExpirySnoozes([snooze], at(31)).has(resourceId), false);
});

test("同名资源匹配绝不静默选择第一条", () => {
  assert.deepEqual(uniqueResourceMatch([]), { resource: null, ambiguous: false });
  assert.deepEqual(uniqueResourceMatch([{ id: "one" }]), { resource: { id: "one" }, ambiguous: false });
  assert.deepEqual(uniqueResourceMatch([{ id: "one" }, { id: "two" }]), { resource: null, ambiguous: true });
});
