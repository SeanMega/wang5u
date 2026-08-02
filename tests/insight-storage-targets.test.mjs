import assert from "node:assert/strict";
import test from "node:test";
import {
  insightStorageCellById,
  isStoredInRefrigerator,
  mostCommonStorageCell,
  preferredGeneralStorageCell,
  preferredRefrigeratorCell,
  refrigeratorStorageCells,
} from "../lib/insight-storage-targets.ts";

const spaces = [
  { id: "living", parentId: null, name: "客厅", kind: "room", pathLabel: "家 / 客厅" },
  { id: "kitchen", parentId: null, name: "厨房", kind: "room", pathLabel: "家 / 厨房" },
  { id: "fridge", parentId: "kitchen", name: "冰箱", kind: "refrigerator", pathLabel: "家 / 厨房 / 冰箱" },
  { id: "cabinet-b", parentId: "living", name: "立柜", kind: "cabinet", pathLabel: "家 / 客厅 / B立柜" },
  { id: "cabinet-a", parentId: "living", name: "边柜", kind: "cabinet", pathLabel: "家 / 客厅 / A边柜" },
  { id: "frozen-1", parentId: "fridge", name: "冷冻 1 层", kind: "freezer", pathLabel: "家 / 厨房 / 冰箱 / 冷冻 1 层" },
  { id: "chilled-3", parentId: "fridge", name: "冷藏 3 层", kind: "shelf", pathLabel: "家 / 厨房 / 冰箱 / 冷藏 3 层" },
  { id: "chilled-1", parentId: "fridge", name: "冷藏 1 层", kind: "shelf", pathLabel: "家 / 厨房 / 冰箱 / 冷藏 1 层" },
  { id: "chilled-2", parentId: "fridge", name: "冷藏 2 层", kind: "shelf", pathLabel: "家 / 厨房 / 冰箱 / 冷藏 2 层" },
  { id: "cabinet-b-cell", parentId: "cabinet-b", name: "常用格", kind: "shelf", pathLabel: "家 / 客厅 / B立柜 / 常用格" },
  { id: "cabinet-a-cell", parentId: "cabinet-a", name: "待整理格", kind: "shelf", pathLabel: "家 / 客厅 / A边柜 / 待整理格" },
];

test("食品目标固定选择冰箱的第三级冷藏 1 层", () => {
  assert.equal(preferredRefrigeratorCell(spaces)?.id, "chilled-1");
  assert.deepEqual(
    refrigeratorStorageCells(spaces).map((space) => space.id).sort(),
    ["chilled-1", "chilled-2", "chilled-3", "frozen-1"],
  );
});

test("没有标准第一层时按冷藏层级稳定选择且不选择冷冻格", () => {
  const withoutFirst = [...spaces].reverse().filter((space) => space.id !== "chilled-1");
  assert.equal(preferredRefrigeratorCell(withoutFirst)?.id, "chilled-2");

  const onlyFreezer = spaces.filter((space) => !space.id.startsWith("chilled-"));
  assert.equal(preferredRefrigeratorCell(onlyFreezer), null);
});

test("任一冰箱子格都视为已在冰箱，冰箱家具本身不是合法存放目标", () => {
  assert.equal(isStoredInRefrigerator("chilled-3", spaces), true);
  assert.equal(isStoredInRefrigerator("frozen-1", spaces), true);
  assert.equal(isStoredInRefrigerator("fridge", spaces), false);
  assert.equal(isStoredInRefrigerator("cabinet-a-cell", spaces), false);
  assert.equal(insightStorageCellById("fridge", spaces), null);
  assert.equal(insightStorageCellById("kitchen", spaces), null);
});

test("通用收纳目标是柜体下稳定排序的具体格子", () => {
  const target = preferredGeneralStorageCell([...spaces].reverse());
  assert.equal(target?.id, "cabinet-a-cell");
  assert.notEqual(target?.id, "cabinet-a");
});

test("分类集中目标忽略房间和家具，只在具体格子里按数量选择", () => {
  const target = mostCommonStorageCell(new Map([
    ["fridge", 10],
    ["living", 8],
    ["cabinet-b-cell", 3],
    ["cabinet-a-cell", 3],
  ]), spaces);
  assert.equal(target?.id, "cabinet-a-cell");

  const invalidOnly = mostCommonStorageCell(new Map([
    ["fridge", 10],
    ["living", 8],
  ]), spaces);
  assert.equal(invalidOnly, null);
});
