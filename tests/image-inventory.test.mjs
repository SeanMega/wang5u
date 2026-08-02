import assert from "node:assert/strict";
import test from "node:test";
import { imageInventoryResultSchema } from "../lib/minimax.ts";
import {
  prepareImageInventoryCandidate,
  uniquelyMatchingImageResource,
} from "../lib/image-inventory.ts";

function candidate(overrides = {}) {
  return imageInventoryResultSchema.parse({
    summary: "食品包装",
    candidates: [{
      resourceName: "鲜牛奶",
      quantity: 1,
      unit: "盒",
      targetSpaceName: "冰箱冷藏 1 层",
      expiresAt: null,
      brand: "示例牧场",
      sizeLabel: "950 mL",
      producedAt: null,
      shelfLifeValue: null,
      shelfLifeUnit: null,
      storageCondition: "2-6℃冷藏",
      openedShelfLifeDays: null,
      batchLabel: null,
      rawDateText: null,
      dateSource: "none",
      ambiguities: null,
      confidence: 0.9,
      riskLevel: "low",
      explanation: "包装清晰",
      ...overrides,
    }],
  }).candidates[0];
}

const fridgeShelf = "10000000-0000-4000-8000-000000000001";
const otherShelf = "10000000-0000-4000-8000-000000000002";
const milk = {
  id: "20000000-0000-4000-8000-000000000001",
  name: "鲜牛奶",
  currentSpaceId: fridgeShelf,
  unit: "盒",
  brand: "示例牧场",
  sizeLabel: "950 mL",
};

test("同一格内唯一同款物品转换为新增批次", () => {
  const prepared = prepareImageInventoryCandidate(candidate(), [milk], fridgeShelf);
  assert.equal(prepared.action, "add_quantity");
  assert.equal(prepared.resourceId, milk.id);
  assert.equal(prepared.quantity, null);
  assert.equal(prepared.quantityDelta, 1);
});

test("不同格或品牌规格不一致时不会静默合并", () => {
  assert.equal(uniquelyMatchingImageResource(candidate(), [milk], otherShelf), null);
  assert.equal(uniquelyMatchingImageResource(candidate({ brand: "另一品牌" }), [milk], fridgeShelf), null);
  assert.equal(prepareImageInventoryCandidate(candidate(), [milk], otherShelf).action, "create");
});

test("生产日期与保质期由程序按日历确定性计算", () => {
  const prepared = prepareImageInventoryCandidate(candidate({
    producedAt: "2026-08-01",
    shelfLifeValue: 7,
    shelfLifeUnit: "day",
    dateSource: "produced_plus_shelf_life",
    rawDateText: "生产日期 20260801 保质期 7 天",
  }), [], fridgeShelf);
  assert.equal(prepared.expiresAt, "2026-08-07T16:00:00.000Z");
  assert.match(prepared.explanation, /程序/);
});

test("包装明确印刷的到期日保持原值", () => {
  const prepared = prepareImageInventoryCandidate(candidate({
    expiresAt: "2026-08-09",
    dateSource: "explicit_expiry",
  }), [], fridgeShelf);
  assert.equal(prepared.expiresAt, "2026-08-09T00:00:00.000Z");
  assert.equal(prepared.dateSource, "explicit_expiry");
});
