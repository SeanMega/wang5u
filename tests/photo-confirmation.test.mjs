import assert from "node:assert/strict";
import test from "node:test";

process.env.DATABASE_URL ||= "postgres://test:test@127.0.0.1:5432/wangwuyou_test";

const {
  hasFoodBatchMetadata,
  observationEvidenceAssetIds,
} = await import("../lib/apply-observation.ts");
const { taskObservationEditsSchema } = await import("../app/api/tasks/[id]/route.ts");

test("照片确认编辑接口接受完整食品字段并拒绝非法枚举与长度", () => {
  const parsed = taskObservationEditsSchema.safeParse({
    action: "create",
    brand: "示例牧场",
    sizeLabel: "250 mL",
    producedAt: "2026-08-01T00:00:00.000Z",
    shelfLifeValue: 8,
    shelfLifeUnit: "day",
    storageCondition: "2–6℃冷藏",
    openedShelfLifeDays: 2,
    rawDateText: "生产日期 2026/08/01 保质期8天",
    dateSource: "produced_plus_shelf_life",
    batchLabel: "A-0801",
  });
  assert.equal(parsed.success, true);

  assert.equal(taskObservationEditsSchema.safeParse({ shelfLifeUnit: "week" }).success, false);
  assert.equal(taskObservationEditsSchema.safeParse({ openedShelfLifeDays: 0 }).success, false);
  assert.equal(taskObservationEditsSchema.safeParse({ dateSource: "model_guess" }).success, false);
  assert.equal(taskObservationEditsSchema.safeParse({ rawDateText: "x".repeat(2_001) }).success, false);
});

test("只有实际食品批次事实才触发新物品首批次", () => {
  assert.equal(hasFoodBatchMetadata({}), false);
  assert.equal(hasFoodBatchMetadata({ dateSource: null }), false);
  assert.equal(hasFoodBatchMetadata({ dateSource: "none" }), false);
  assert.equal(hasFoodBatchMetadata({ producedAt: new Date("2026-08-01T00:00:00.000Z") }), true);
  assert.equal(hasFoodBatchMetadata({ expiresAt: new Date("2026-08-09T00:00:00.000Z") }), true);
  assert.equal(hasFoodBatchMetadata({ dateSource: "explicit_expiry" }), true);
  assert.equal(hasFoodBatchMetadata({ rawDateText: "EXP 2026-08-09" }), true);
});

test("图片证据兼容旧单图并对双图去重保序", () => {
  const first = "10000000-0000-4000-8000-000000000001";
  const second = "10000000-0000-4000-8000-000000000002";
  assert.deepEqual(observationEvidenceAssetIds({ mediaAssetId: first }), [first]);
  assert.deepEqual(observationEvidenceAssetIds({
    mediaAssetId: first,
    mediaAssetIds: [first, second],
  }), [first, second]);
  assert.deepEqual(observationEvidenceAssetIds({ mediaAssetIds: [first, first] }), [first]);
});
