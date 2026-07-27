import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  imageInventoryResultSchema,
  isMiniMaxConfigured,
  normalizeParsedObservation,
  parsedObservationSchema,
} from "../lib/minimax.ts";

test("Phase 0 model configuration is server-side", async () => {
  const source = await readFile(".env.example", "utf8");
  assert.match(source, /MINIMAX_API_KEY=/);
  assert.match(source, /MINIMAX_BASE_URL=https:\/\/api\.minimaxi\.com\/v1/);
  assert.match(source, /MINIMAX_MODEL=MiniMax-M3/);
  assert.doesNotMatch(source, /NEXT_PUBLIC_MINIMAX/);
});

test("observation schema normalizes a valid low-risk move", () => {
  const result = parsedObservationSchema.parse({
    action: "move",
    resourceId: "10000000-0000-4000-8000-000000000001",
    resourceName: "  备用电池  ",
    quantity: 4,
    unit: "节",
    targetSpaceName: "客厅立柜",
    expiresAt: "2030-01-02",
    confidence: 0.93,
    riskLevel: "low",
    needsConfirmation: true,
    explanation: "位置描述明确",
  });

  assert.equal(result.resourceName, "备用电池");
  assert.equal(result.resourceId, "10000000-0000-4000-8000-000000000001");
  assert.equal(result.expiresAt, "2030-01-02T00:00:00.000Z");
});

test("observation schema tolerates model nulls for optional UUIDs", () => {
  const result = parsedObservationSchema.parse({
    action: "create",
    resourceId: null,
    targetSpaceId: null,
    mediaAssetId: null,
    resourceName: "充电头",
    quantity: 1,
    unit: "个",
    targetSpaceName: "楼下卧室",
    expiresAt: null,
    acquiredAt: null,
    openedAt: null,
    batchLabel: null,
    confidence: 0.88,
    riskLevel: "low",
    needsConfirmation: true,
    explanation: "名称、数量和位置明确",
  });

  assert.equal(result.resourceId, undefined);
  assert.equal(result.targetSpaceId, undefined);
  assert.equal(result.mediaAssetId, undefined);
});

test("newly placed unmatched items become create candidates", () => {
  const normalized = normalizeParsedObservation(parsedObservationSchema.parse({
    action: "unknown",
    resourceId: null,
    resourceName: "验收充电头",
    quantity: null,
    quantityDelta: null,
    unit: "个",
    targetSpaceName: "卧室抽屉",
    expiresAt: null,
    confidence: 0.35,
    riskLevel: "medium",
    needsConfirmation: true,
    explanation: "未匹配到现有物品",
  }), "我把验收充电头放在卧室抽屉，数量 1 个", []);

  assert.equal(normalized.action, "create");
  assert.equal(normalized.quantity, 1);
  assert.match(normalized.explanation, /新增物品/);
});

test("existing or ambiguous messages never auto-convert to create", () => {
  const candidate = parsedObservationSchema.parse({
    action: "add_quantity",
    resourceId: null,
    resourceName: "牛奶",
    quantity: null,
    quantityDelta: 2,
    unit: "盒",
    targetSpaceName: "冰箱",
    expiresAt: null,
    confidence: 0.8,
    riskLevel: "low",
    needsConfirmation: true,
    explanation: "补货",
  });
  const context = [{
    id: "10000000-0000-4000-8000-000000000001",
    name: "牛奶",
    quantity: 1,
    unit: "盒",
    spaceName: "冰箱",
    batchTracked: false,
    expiresAt: null,
  }];

  assert.equal(normalizeParsedObservation(candidate, "买了两盒牛奶放进冰箱", context).action, "add_quantity");
  assert.equal(normalizeParsedObservation(candidate, "牛奶可能不够了", []).action, "add_quantity");
});

test("observation schema rejects unsafe or impossible values", () => {
  const base = {
    action: "adjust_quantity",
    resourceName: "牛奶",
    quantity: -1,
    unit: "盒",
    targetSpaceName: "冰箱",
    expiresAt: null,
    confidence: 1.2,
    riskLevel: "urgent",
    needsConfirmation: true,
    explanation: "测试",
  };

  const result = parsedObservationSchema.safeParse(base);
  assert.equal(result.success, false);
  assert.ok(result.error.issues.some((issue) => issue.path[0] === "quantity"));
  assert.ok(result.error.issues.some((issue) => issue.path[0] === "confidence"));
  assert.ok(result.error.issues.some((issue) => issue.path[0] === "riskLevel"));

  const invalidResourceId = parsedObservationSchema.safeParse({
    ...base,
    quantity: 1,
    confidence: 0.5,
    riskLevel: "low",
    resourceId: "not-a-uuid",
  });
  assert.equal(invalidResourceId.success, false);
  assert.ok(invalidResourceId.error.issues.some((issue) => issue.path[0] === "resourceId"));
});

test("MiniMax configured state only depends on the server environment", () => {
  const previous = process.env.MINIMAX_API_KEY;
  try {
    delete process.env.MINIMAX_API_KEY;
    assert.equal(isMiniMaxConfigured(), false);
    process.env.MINIMAX_API_KEY = "test-only-placeholder";
    assert.equal(isMiniMaxConfigured(), true);
  } finally {
    if (previous === undefined) delete process.env.MINIMAX_API_KEY;
    else process.env.MINIMAX_API_KEY = previous;
  }
});

test("image inventory candidates are always confirmation-only create observations", () => {
  const result = imageInventoryResultSchema.parse({
    summary: "边柜中有两类清晰物品",
    candidates: [{
      resourceName: "备用电池",
      quantity: 4,
      unit: "节",
      targetSpaceName: "客厅边柜",
      expiresAt: null,
      confidence: 0.91,
      riskLevel: "low",
      explanation: "可见四节同类电池",
    }],
  });
  assert.equal(result.candidates[0].action, "create");
  assert.equal(result.candidates[0].needsConfirmation, true);
  assert.equal(imageInventoryResultSchema.safeParse({ summary: "", candidates: [{
    resourceName: "电池",
    quantity: 0,
    unit: "节",
    targetSpaceName: null,
    expiresAt: null,
    confidence: 0.8,
    riskLevel: "low",
    explanation: "测试",
  }] }).success, false);
});
