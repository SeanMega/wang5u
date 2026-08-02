import assert from "node:assert/strict";
import test from "node:test";

process.env.DATABASE_URL ||= "postgres://test:test@127.0.0.1:5432/wangwuyou_test";

const {
  batchInventorySnapshotSchema,
  batchSnapshotSetMatches,
  InventoryBatchError,
  inventoryDeltaPreview,
  planBatchConsumption,
  projectBatchInventory,
  snapshotBatchSet,
} = await import("../lib/resource-batches.ts");
const {
  resourceBatchCreateSchema,
  resourceBatchUpdateSchema,
} = await import("../lib/validation.ts");

function batch(id, quantity, overrides = {}) {
  return {
    id,
    quantity,
    expiresAt: null,
    openedAt: null,
    acquiredAt: null,
    createdAt: new Date("2026-07-01T00:00:00.000Z"),
    archivedAt: null,
    ...overrides,
  };
}

test("FEFO 优先最近到期批次，同到期日优先已开封批次", () => {
  const batches = [
    batch("no-expiry", 4),
    batch("later", 3, { expiresAt: new Date("2026-08-20T00:00:00.000Z") }),
    batch("same-unopened", 2, { expiresAt: new Date("2026-08-01T00:00:00.000Z") }),
    batch("same-opened", 1, {
      expiresAt: new Date("2026-08-01T00:00:00.000Z"),
      openedAt: new Date("2026-07-20T00:00:00.000Z"),
    }),
  ];

  assert.deepEqual(planBatchConsumption(batches, 4), [
    { batchId: "same-opened", beforeQuantity: 1, quantityConsumed: 1, afterQuantity: 0 },
    { batchId: "same-unopened", beforeQuantity: 2, quantityConsumed: 2, afterQuantity: 0 },
    { batchId: "later", beforeQuantity: 3, quantityConsumed: 1, afterQuantity: 2 },
  ]);
});

test("指定批次只从该批次扣减，并对不存在或不足给出明确错误", () => {
  const batches = [batch("first", 3), batch("archived", 9, { archivedAt: new Date() })];
  assert.deepEqual(planBatchConsumption(batches, 2, "first"), [
    { batchId: "first", beforeQuantity: 3, quantityConsumed: 2, afterQuantity: 1 },
  ]);

  assert.throws(
    () => planBatchConsumption(batches, 1, "archived"),
    (error) => error instanceof InventoryBatchError && error.status === 404 && /不存在|归档|用完/.test(error.message),
  );
  assert.throws(
    () => planBatchConsumption(batches, 4, "first"),
    (error) => error instanceof InventoryBatchError && error.status === 409 && /只有 3/.test(error.message),
  );
});

test("批次投影忽略归档和零库存，输出总量与最早有效到期日", () => {
  const projection = projectBatchInventory([
    batch("active-a", 2, { expiresAt: new Date("2026-09-01T00:00:00.000Z") }),
    batch("active-b", 3, { expiresAt: new Date("2026-08-01T00:00:00.000Z") }),
    batch("zero", 0, { expiresAt: new Date("2026-07-01T00:00:00.000Z") }),
    batch("archived", 10, {
      expiresAt: new Date("2026-06-01T00:00:00.000Z"),
      archivedAt: new Date("2026-07-01T00:00:00.000Z"),
    }),
  ]);

  assert.equal(projection.quantity, 5);
  assert.equal(projection.expiresAt?.toISOString(), "2026-08-01T00:00:00.000Z");
  assert.deepEqual(projectBatchInventory([batch("empty", 0)]), { quantity: 0, expiresAt: null });
});

test("相对库存变化预览保持加减方向并识别库存不足", () => {
  assert.deepEqual(inventoryDeltaPreview(5, 2, "add_quantity"), {
    currentQuantity: 5,
    delta: 2,
    nextQuantity: 7,
    sufficient: true,
  });
  assert.deepEqual(inventoryDeltaPreview(1, 2, "consume_quantity"), {
    currentQuantity: 1,
    delta: -2,
    nextQuantity: -1,
    sufficient: false,
  });
  assert.throws(() => inventoryDeltaPreview(1, 0, "consume_quantity"), /非法库存变化/);
});

test("完整批次快照按 ID 稳定排序并能识别后续批次变化", () => {
  const resourceId = "10000000-0000-4000-8000-000000000001";
  const batchRow = (id, quantity, overrides = {}) => ({
    id,
    householdId: "00000000-0000-4000-8000-000000000001",
    resourceId,
    label: null,
    quantity,
    unit: "盒",
    expiresAt: null,
    acquiredAt: null,
    openedAt: null,
    source: "manual",
    archivedAt: null,
    createdAt: new Date("2026-07-01T00:00:00.000Z"),
    updatedAt: new Date("2026-07-01T00:00:00.000Z"),
    ...overrides,
  });
  const firstId = "20000000-0000-4000-8000-000000000001";
  const secondId = "20000000-0000-4000-8000-000000000002";
  const rows = [
    batchRow(secondId, 3, {
      producedAt: new Date("2026-07-20T00:00:00.000Z"),
      shelfLifeValue: 12,
      shelfLifeUnit: "day",
      openedShelfLifeDays: 2,
      storageCondition: "2–6℃冷藏",
      rawDateText: "生产日期 2026/07/20 保质期12天",
      dateSource: "produced_plus_shelf_life",
    }),
    batchRow(firstId, 2, { expiresAt: new Date("2026-08-01T00:00:00.000Z") }),
  ];
  const snapshots = snapshotBatchSet(rows);

  assert.deepEqual(snapshots.map((snapshot) => snapshot.id), [firstId, secondId]);
  assert.deepEqual(snapshots[1], {
    id: secondId,
    resourceId,
    label: null,
    quantity: 3,
    unit: "盒",
    producedAt: "2026-07-20T00:00:00.000Z",
    shelfLifeValue: 12,
    shelfLifeUnit: "day",
    openedShelfLifeDays: 2,
    expiresAt: null,
    acquiredAt: null,
    openedAt: null,
    storageCondition: "2–6℃冷藏",
    rawDateText: "生产日期 2026/07/20 保质期12天",
    dateSource: "produced_plus_shelf_life",
    source: "manual",
    archivedAt: null,
  });
  assert.equal(batchInventorySnapshotSchema.safeParse({ before: snapshots, after: snapshots }).success, true);
  assert.equal(batchSnapshotSetMatches([...snapshots].reverse(), rows), true);
  assert.equal(batchSnapshotSetMatches(snapshots, [rows[0], { ...rows[1], quantity: 1 }]), false);
  assert.equal(batchSnapshotSetMatches(snapshots, [rows[0], { ...rows[1], archivedAt: new Date() }]), false);
  assert.equal(batchSnapshotSetMatches(snapshots, [rows[0], {
    ...rows[1],
    rawDateText: "生产日期已被后续操作修改",
  }]), false);
});

test("批次事件快照拒绝重复 ID 与跨资源的非法字段", () => {
  const snapshot = {
    id: "20000000-0000-4000-8000-000000000001",
    resourceId: "10000000-0000-4000-8000-000000000001",
    label: "首批",
    quantity: 2,
    unit: "盒",
    expiresAt: "2026-08-01T00:00:00.000Z",
    acquiredAt: null,
    openedAt: null,
    source: "manual",
    archivedAt: null,
  };

  assert.equal(batchInventorySnapshotSchema.safeParse({ before: [snapshot], after: [snapshot] }).success, true);
  const legacyParsed = batchInventorySnapshotSchema.parse({ before: [snapshot], after: [snapshot] });
  assert.deepEqual({
    producedAt: legacyParsed.before[0].producedAt,
    shelfLifeValue: legacyParsed.before[0].shelfLifeValue,
    shelfLifeUnit: legacyParsed.before[0].shelfLifeUnit,
    openedShelfLifeDays: legacyParsed.before[0].openedShelfLifeDays,
    storageCondition: legacyParsed.before[0].storageCondition,
    rawDateText: legacyParsed.before[0].rawDateText,
    dateSource: legacyParsed.before[0].dateSource,
  }, {
    producedAt: null,
    shelfLifeValue: null,
    shelfLifeUnit: null,
    openedShelfLifeDays: null,
    storageCondition: null,
    rawDateText: null,
    dateSource: null,
  });
  assert.equal(batchInventorySnapshotSchema.safeParse({ before: [snapshot, snapshot], after: [] }).success, false);
  assert.equal(batchInventorySnapshotSchema.safeParse({
    before: [snapshot],
    after: [{ ...snapshot, resourceId: "10000000-0000-4000-8000-000000000002" }],
  }).success, false);
  assert.equal(batchInventorySnapshotSchema.safeParse({
    before: [{ ...snapshot, quantity: -1 }],
    after: [],
  }).success, false);
});

test("手工批次 API 严格校验食品日期元数据与保质期字段组合", () => {
  const valid = resourceBatchCreateSchema.safeParse({
    quantity: 1,
    producedAt: "2026-08-01T00:00:00.000Z",
    shelfLifeValue: 8,
    shelfLifeUnit: "day",
    openedShelfLifeDays: 2,
    storageCondition: "2–6℃冷藏",
    rawDateText: "生产日期 2026/08/01 保质期8天",
    dateSource: "produced_plus_shelf_life",
  });
  assert.equal(valid.success, true);
  assert.ok(valid.success && valid.data.producedAt instanceof Date);

  for (const input of [
    { quantity: 1, shelfLifeValue: 8 },
    { quantity: 1, shelfLifeUnit: "day" },
    { quantity: 1, shelfLifeValue: null, shelfLifeUnit: "day" },
    { quantity: 1, shelfLifeValue: 8, shelfLifeUnit: null },
  ]) {
    const parsed = resourceBatchCreateSchema.safeParse(input);
    assert.equal(parsed.success, false);
    assert.ok(!parsed.success && parsed.error.issues.some((issue) => /必须同时/.test(issue.message)));
  }

  assert.equal(resourceBatchCreateSchema.safeParse({
    quantity: 1,
    shelfLifeValue: 8,
    shelfLifeUnit: "week",
  }).success, false);
  assert.equal(resourceBatchCreateSchema.safeParse({
    quantity: 1,
    openedShelfLifeDays: 0,
  }).success, false);
  assert.equal(resourceBatchCreateSchema.safeParse({
    quantity: 1,
    dateSource: "model_guess",
  }).success, false);

  assert.equal(resourceBatchUpdateSchema.safeParse({
    shelfLifeValue: null,
    shelfLifeUnit: null,
  }).success, true);
  assert.equal(resourceBatchUpdateSchema.safeParse({ shelfLifeValue: 30 }).success, false);
});
