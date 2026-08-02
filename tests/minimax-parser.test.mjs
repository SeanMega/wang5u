import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  imageInventoryResultSchema,
  isMiniMaxConfigured,
  normalizeParsedObservation,
  normalizeParsedObservationLocation,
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

test("spoken locations resolve only to valid household storage cells", () => {
  const roomId = "10000000-0000-4000-8000-000000000010";
  const cabinetId = "10000000-0000-4000-8000-000000000011";
  const cellId = "10000000-0000-4000-8000-000000000012";
  const otherCabinetId = "10000000-0000-4000-8000-000000000013";
  const otherCellId = "10000000-0000-4000-8000-000000000014";
  const spaces = [
    { id: roomId, parentId: null, name: "客厅", kind: "room", pathLabel: "家 / 客厅" },
    { id: cabinetId, parentId: roomId, name: "客厅边柜", kind: "cabinet", pathLabel: "家 / 客厅 / 客厅边柜" },
    { id: cellId, parentId: cabinetId, name: "待整理格", kind: "shelf", pathLabel: "家 / 客厅 / 客厅边柜 / 待整理格" },
    { id: otherCabinetId, parentId: roomId, name: "客厅立柜", kind: "cabinet", pathLabel: "家 / 客厅 / 客厅立柜" },
    { id: otherCellId, parentId: otherCabinetId, name: "常用格", kind: "shelf", pathLabel: "家 / 客厅 / 客厅立柜 / 常用格" },
  ];
  const candidate = parsedObservationSchema.parse({
    action: "create",
    resourceName: "开瓶器",
    quantity: 1,
    unit: "个",
    targetSpaceId: cabinetId,
    targetSpaceName: "客厅边柜",
    expiresAt: null,
    confidence: 0.9,
    riskLevel: "low",
    needsConfirmation: true,
    explanation: "地点明确",
  });

  const corrected = normalizeParsedObservationLocation(
    candidate,
    "把开瓶器放在客厅边柜",
    spaces,
  );
  assert.equal(corrected.targetSpaceId, cellId);
  assert.equal(corrected.confidence, 0.49);

  const conflicting = normalizeParsedObservationLocation(
    { ...candidate, targetSpaceId: otherCellId },
    "把开瓶器放在客厅边柜",
    spaces,
  );
  assert.equal(conflicting.targetSpaceId, undefined);
  assert.match(conflicting.explanation, /不一致/);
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
  assert.equal(result.candidates[0].brand, null);
  assert.equal(result.candidates[0].producedAt, null);
  assert.equal(result.candidates[0].dateSource, null);
  assert.equal(result.candidates[0].ambiguities, null);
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

test("image inventory candidates preserve explicit package and expiry facts", () => {
  const result = imageInventoryResultSchema.parse({
    summary: "识别到一盒低温牛奶及明确到期日",
    candidates: [{
      resourceName: "鲜牛奶",
      quantity: 1,
      unit: "盒",
      targetSpaceName: "冰箱冷藏第二层",
      expiresAt: "2026-08-09",
      brand: "测试牧场",
      sizeLabel: "950 mL",
      producedAt: "2026-08-01",
      shelfLifeValue: 8,
      shelfLifeUnit: "day",
      storageCondition: "2–6℃冷藏",
      openedShelfLifeDays: 2,
      batchLabel: "A260801",
      rawDateText: "生产日期 2026/08/01 保质期8天 有效期至2026/08/09",
      dateSource: "explicit_expiry",
      ambiguities: null,
      confidence: 0.96,
      riskLevel: "low",
      explanation: "商品正面与日期特写均清晰",
    }],
  });

  const candidate = result.candidates[0];
  assert.equal(candidate.producedAt, "2026-08-01T00:00:00.000Z");
  assert.equal(candidate.expiresAt, "2026-08-09T00:00:00.000Z");
  assert.equal(candidate.shelfLifeUnit, "day");
  assert.equal(candidate.rawDateText, "生产日期 2026/08/01 保质期8天 有效期至2026/08/09");
  assert.equal(candidate.action, "create");
  assert.equal(candidate.needsConfirmation, true);
});

test("image inventory candidates preserve date ambiguity without invented dates", () => {
  const result = imageInventoryResultSchema.parse({
    summary: "日期文字可见但含义不明确",
    candidates: [{
      resourceName: "酸奶",
      quantity: 1,
      unit: "杯",
      targetSpaceName: null,
      expiresAt: null,
      brand: null,
      sizeLabel: "120g",
      producedAt: null,
      shelfLifeValue: null,
      shelfLifeUnit: null,
      storageCondition: null,
      openedShelfLifeDays: null,
      batchLabel: null,
      rawDateText: "08/09/26",
      dateSource: "ambiguous",
      ambiguities: ["无法确定日期是日/月/年还是月/日/年", "未标明日期含义"],
      confidence: 0.52,
      riskLevel: "low",
      explanation: "喷码清晰但格式与含义不明确",
    }],
  });

  assert.equal(result.candidates[0].expiresAt, null);
  assert.equal(result.candidates[0].producedAt, null);
  assert.equal(result.candidates[0].ambiguities.length, 2);
});

test("image inventory normalizes a model's single ambiguity string", () => {
  const result = imageInventoryResultSchema.parse({
    summary: "日期文字存在一个疑点",
    candidates: [{
      resourceName: "酸奶",
      quantity: 1,
      unit: "杯",
      targetSpaceName: null,
      expiresAt: null,
      brand: null,
      sizeLabel: null,
      producedAt: null,
      shelfLifeValue: null,
      shelfLifeUnit: null,
      storageCondition: null,
      openedShelfLifeDays: null,
      batchLabel: null,
      rawDateText: "08/09/26",
      dateSource: "ambiguous",
      ambiguities: "未标明日期含义",
      confidence: "90%",
      riskLevel: "low",
      explanation: "日期含义不明确",
    }],
  });

  assert.deepEqual(result.candidates[0].ambiguities, ["未标明日期含义"]);
  assert.equal(result.candidates[0].confidence, 0.9);
});

test("image inventory date fields reject invalid units, dates and durations", () => {
  const base = {
    resourceName: "牛奶",
    quantity: 1,
    unit: "盒",
    targetSpaceName: "冰箱",
    expiresAt: null,
    brand: null,
    sizeLabel: null,
    producedAt: null,
    shelfLifeValue: null,
    shelfLifeUnit: null,
    storageCondition: null,
    openedShelfLifeDays: null,
    batchLabel: null,
    rawDateText: null,
    dateSource: "none",
    ambiguities: null,
    confidence: 0.8,
    riskLevel: "low",
    explanation: "测试",
  };

  const invalidUnit = imageInventoryResultSchema.safeParse({
    summary: "",
    candidates: [{ ...base, shelfLifeValue: 7, shelfLifeUnit: "week" }],
  });
  assert.equal(invalidUnit.success, false);
  assert.ok(invalidUnit.error.issues.some((issue) => issue.path.includes("shelfLifeUnit")));

  const invalidDate = imageInventoryResultSchema.safeParse({
    summary: "",
    candidates: [{ ...base, producedAt: "not-a-date" }],
  });
  assert.equal(invalidDate.success, false);
  assert.ok(invalidDate.error.issues.some((issue) => issue.path.includes("producedAt")));

  const invalidDuration = imageInventoryResultSchema.safeParse({
    summary: "",
    candidates: [{ ...base, openedShelfLifeDays: 0 }],
  });
  assert.equal(invalidDuration.success, false);
  assert.ok(invalidDuration.error.issues.some((issue) => issue.path.includes("openedShelfLifeDays")));
});
