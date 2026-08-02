import assert from "node:assert/strict";
import test from "node:test";
import {
  FRIDGE_STANDARD_SHELVES,
  fridgeShelfOrder,
  isFridgeShelfName,
  parseFridgeShelfName,
  sortFridgeShelves,
} from "../lib/fridge-layout.ts";

test("标准冰箱固定为冷藏五层、冷冻两层", () => {
  assert.equal(FRIDGE_STANDARD_SHELVES.length, 7);
  assert.deepEqual(
    FRIDGE_STANDARD_SHELVES.filter((shelf) => shelf.zone === "chilled").map((shelf) => shelf.name),
    ["冷藏 1 层", "冷藏 2 层", "冷藏 3 层", "冷藏 4 层", "冷藏 5 层"],
  );
  assert.deepEqual(
    FRIDGE_STANDARD_SHELVES.filter((shelf) => shelf.zone === "frozen").map((shelf) => shelf.name),
    ["冷冻 1 层", "冷冻 2 层"],
  );
});

test("层位名称识别兼容常见空格、区域和中文数字写法", () => {
  assert.deepEqual(parseFridgeShelfName("冷藏1层"), {
    zone: "chilled",
    level: 1,
    canonicalName: "冷藏 1 层",
    order: 1,
    isStandard: true,
  });
  assert.deepEqual(parseFridgeShelfName("冰箱 冷冻室 第 二 层"), {
    zone: "frozen",
    level: 2,
    canonicalName: "冷冻 2 层",
    order: 102,
    isStandard: true,
  });
  assert.equal(parseFridgeShelfName("冷藏 6 层")?.isStandard, false);
  assert.equal(isFridgeShelfName("冷藏温度 4 度"), false);
  assert.equal(isFridgeShelfName("待整理格"), false);
});

test("层位排序固定为冷藏在前、冷冻在后，未知名称保持原顺序", () => {
  const shelves = [
    { id: "legacy-a", name: "待整理格" },
    { id: "frozen-2", name: "冷冻2层" },
    { id: "chilled-3", name: "冷藏 3 层" },
    { id: "legacy-b", name: "果蔬抽屉" },
    { id: "chilled-1", name: "冷藏室第1格" },
    { id: "frozen-1", name: "冷冻 一 层" },
  ];

  assert.deepEqual(
    sortFridgeShelves(shelves).map((shelf) => shelf.id),
    ["chilled-1", "chilled-3", "frozen-1", "frozen-2", "legacy-a", "legacy-b"],
  );
  assert.deepEqual(shelves.map((shelf) => shelf.id), [
    "legacy-a",
    "frozen-2",
    "chilled-3",
    "legacy-b",
    "chilled-1",
    "frozen-1",
  ]);
  assert.equal(fridgeShelfOrder("未命名"), Number.POSITIVE_INFINITY);
});
