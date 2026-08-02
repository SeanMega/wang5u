import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultStorageCellForFurniture,
  furnitureGroupsByRoom,
  parentSpaceCandidates,
  spaceAncestors,
  spaceTreeLevel,
  storageCellsForFurniture,
  subtreeResourceCounts,
} from "../lib/space-hierarchy.ts";

const spaces = [
  { id: "room", parentId: null },
  { id: "cabinet", parentId: "room" },
  { id: "cell-a", parentId: "cabinet" },
  { id: "cell-b", parentId: "cabinet" },
];

test("空间路径固定映射为房间、家具、格子三级", () => {
  assert.deepEqual(spaceAncestors("cell-a", spaces).map((space) => space.id), ["room", "cabinet", "cell-a"]);
  assert.equal(spaceTreeLevel(spaces[0], spaces), "room");
  assert.equal(spaceTreeLevel(spaces[1], spaces), "furniture");
  assert.equal(spaceTreeLevel(spaces[2], spaces), "cell");
});

test("房间和家具数量汇总包含全部下级格子物品", () => {
  const counts = subtreeResourceCounts(spaces, [
    { currentSpaceId: "cell-a" },
    { currentSpaceId: "cell-a" },
    { currentSpaceId: "cell-b" },
    { currentSpaceId: null },
  ]);
  assert.equal(counts.get("cell-a"), 2);
  assert.equal(counts.get("cell-b"), 1);
  assert.equal(counts.get("cabinet"), 3);
  assert.equal(counts.get("room"), 3);
});

test("从当前房间新增家具时仍可选择该房间作为上级", () => {
  assert.deepEqual(
    parentSpaceCandidates("furniture", spaces).map((space) => space.id),
    ["room"],
  );
  assert.deepEqual(
    parentSpaceCandidates("furniture", spaces, "room").map((space) => space.id),
    [],
  );
  assert.deepEqual(
    parentSpaceCandidates("cell", spaces).map((space) => space.id),
    ["cabinet"],
  );
});

test("户型图标注按房间只列家具，不包含房间或格子", () => {
  const groups = furnitureGroupsByRoom(spaces);
  assert.deepEqual(groups.map((group) => group.room.id), ["room"]);
  assert.deepEqual(groups[0].furniture.map((space) => space.id), ["cabinet"]);
});

test("从家具添加物品时只使用它的直属格子", () => {
  const anotherFurniture = { id: "cabinet-2", parentId: "room" };
  const anotherCell = { id: "cell-c", parentId: "cabinet-2" };
  const householdSpaces = [...spaces, anotherFurniture, anotherCell];

  assert.deepEqual(
    storageCellsForFurniture("cabinet", householdSpaces).map((space) => space.id),
    ["cell-a", "cell-b"],
  );
  assert.equal(defaultStorageCellForFurniture("cabinet", null, householdSpaces), null);
  assert.equal(defaultStorageCellForFurniture("cabinet", "cell-b", householdSpaces), "cell-b");
  assert.equal(defaultStorageCellForFurniture("cabinet", "cell-c", householdSpaces), null);
  assert.equal(defaultStorageCellForFurniture("cabinet-2", null, householdSpaces), "cell-c");
  assert.deepEqual(storageCellsForFurniture("room", householdSpaces), []);
});

test("异常循环不会让层级遍历或数量汇总无限递归", () => {
  const cyclic = [
    { id: "a", parentId: "b" },
    { id: "b", parentId: "a" },
  ];
  assert.equal(spaceAncestors("a", cyclic).length, 2);
  const counts = subtreeResourceCounts(cyclic, [{ currentSpaceId: "a" }]);
  assert.ok((counts.get("a") ?? 0) >= 1);
});
