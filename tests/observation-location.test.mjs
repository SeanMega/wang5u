import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveObservationStorageLocation,
  storageCellSpaces,
} from "../lib/observation-location.ts";

const spaces = [
  { id: "downstairs", parentId: null, name: "楼下卧室", kind: "room", pathLabel: "家 / 楼下卧室" },
  { id: "living", parentId: null, name: "客厅", kind: "room", pathLabel: "家 / 客厅" },
  { id: "kitchen", parentId: null, name: "厨房", kind: "room", pathLabel: "家 / 厨房" },
  { id: "second-floor", parentId: null, name: "二楼卧室", kind: "room", pathLabel: "家 / 二楼卧室" },

  { id: "wardrobe", parentId: "downstairs", name: "衣柜", kind: "wardrobe", pathLabel: "家 / 楼下卧室 / 衣柜" },
  { id: "sideboard", parentId: "living", name: "客厅边柜", kind: "cabinet", pathLabel: "家 / 客厅 / 客厅边柜" },
  { id: "tall-cabinet", parentId: "living", name: "客厅立柜", kind: "cabinet", pathLabel: "家 / 客厅 / 客厅立柜" },
  { id: "fridge", parentId: "kitchen", name: "冰箱", kind: "refrigerator", pathLabel: "家 / 厨房 / 冰箱" },
  { id: "dresser", parentId: "second-floor", name: "二楼斗柜", kind: "cabinet", pathLabel: "家 / 二楼卧室 / 二楼斗柜" },

  { id: "wardrobe-cell", parentId: "wardrobe", name: "常用格", kind: "shelf", pathLabel: "家 / 楼下卧室 / 衣柜 / 常用格" },
  { id: "sideboard-cell", parentId: "sideboard", name: "待整理格", kind: "shelf", pathLabel: "家 / 客厅 / 客厅边柜 / 待整理格" },
  { id: "tall-cell", parentId: "tall-cabinet", name: "待整理格", kind: "shelf", pathLabel: "家 / 客厅 / 客厅立柜 / 待整理格" },
  { id: "dresser-cell", parentId: "dresser", name: "待整理格", kind: "shelf", pathLabel: "家 / 二楼卧室 / 二楼斗柜 / 待整理格" },
  ...Array.from({ length: 5 }, (_, index) => ({
    id: `chilled-${index + 1}`,
    parentId: "fridge",
    name: `冷藏 ${index + 1} 层`,
    kind: "shelf",
    pathLabel: `家 / 厨房 / 冰箱 / 冷藏 ${index + 1} 层`,
  })),
  ...Array.from({ length: 2 }, (_, index) => ({
    id: `frozen-${index + 1}`,
    parentId: "fridge",
    name: `冷冻 ${index + 1} 层`,
    kind: "freezer",
    pathLabel: `家 / 厨房 / 冰箱 / 冷冻 ${index + 1} 层`,
  })),
];

test("只向调用方提供第三级存放格", () => {
  const cells = storageCellSpaces(spaces);
  assert.ok(cells.length > 0);
  assert.ok(cells.every((space) => !["room", "cabinet", "refrigerator", "wardrobe"].includes(space.kind)));
  assert.ok(!cells.some((space) => space.id === "living" || space.id === "fridge"));
});

test("完整路径和唯一格名都能映射到实际存放格", () => {
  const path = resolveObservationStorageLocation(
    "把遥控器收进客厅边柜的待整理格",
    "家 / 客厅 / 客厅边柜 / 待整理格",
    spaces,
  );
  assert.equal(path.spaceId, "sideboard-cell");
  assert.equal(path.matchedBy, "path");

  const uniqueName = resolveObservationStorageLocation(
    "围巾放在常用格",
    "常用格",
    spaces,
  );
  assert.equal(uniqueName.spaceId, "wardrobe-cell");
  assert.equal(uniqueName.matchedBy, "cell_name");
});

test("只有一个格子的家具可以从家具名称直接映射", () => {
  const result = resolveObservationStorageLocation(
    "把开瓶器放到客厅边柜",
    "客厅边柜",
    spaces,
  );
  assert.equal(result.spaceId, "sideboard-cell");
  assert.equal(result.matchedBy, "furniture_single_cell");
});

test("多格家具必须结合对话里的具体格名", () => {
  const result = resolveObservationStorageLocation(
    "牛奶放到冰箱冷藏第二层",
    "冰箱",
    spaces,
  );
  assert.equal(result.spaceId, "chilled-2");
  assert.ok(["path", "cell_name", "furniture_and_cell"].includes(result.matchedBy));
});

test("只说冰箱时保留全部层为歧义候选而不猜测", () => {
  const result = resolveObservationStorageLocation(
    "牛奶放进冰箱",
    "冰箱",
    spaces,
  );
  assert.equal(result.spaceId, null);
  assert.equal(result.matchedBy, "ambiguous");
  assert.equal(result.ambiguousSpaceIds.length, 7);
  assert.ok(result.ambiguousSpaceIds.includes("chilled-1"));
  assert.ok(result.ambiguousSpaceIds.includes("frozen-2"));
});

test("重复格名需要用家具或房间上下文消歧", () => {
  const byFurniture = resolveObservationStorageLocation(
    "备用电池放在客厅立柜的待整理格",
    "待整理格",
    spaces,
  );
  assert.equal(byFurniture.spaceId, "tall-cell");
  assert.equal(byFurniture.matchedBy, "furniture_and_cell");

  const byRoomAndFurniture = resolveObservationStorageLocation(
    "药箱放二楼卧室的斗柜待整理格",
    "待整理格",
    spaces,
  );
  assert.equal(byRoomAndFurniture.spaceId, "dresser-cell");

  const unresolved = resolveObservationStorageLocation(
    "收进待整理格",
    "待整理格",
    spaces,
  );
  assert.equal(unresolved.spaceId, null);
  assert.deepEqual(
    new Set(unresolved.ambiguousSpaceIds),
    new Set(["sideboard-cell", "tall-cell", "dresser-cell"]),
  );
});

test("一楼可作为楼下的口语别名，泛称柜里仍要求房间下唯一", () => {
  const unique = resolveObservationStorageLocation(
    "围巾放到一楼卧室柜里",
    null,
    spaces,
  );
  assert.equal(unique.spaceId, "wardrobe-cell");
  assert.equal(unique.matchedBy, "room_generic_single_cell");

  const ambiguous = resolveObservationStorageLocation(
    "遥控器放在客厅柜子里",
    null,
    spaces,
  );
  assert.equal(ambiguous.spaceId, null);
  assert.equal(ambiguous.matchedBy, "ambiguous");
  assert.deepEqual(
    new Set(ambiguous.ambiguousSpaceIds),
    new Set(["sideboard-cell", "tall-cell"]),
  );

  const asrNearHomophone = resolveObservationStorageLocation(
    "HDMI现在二楼卧室灯柜最下面",
    "二楼卧室灯柜最下面",
    spaces,
  );
  assert.equal(asrNearHomophone.spaceId, "dresser-cell");
  assert.equal(asrNearHomophone.matchedBy, "room_generic_single_cell");
});

test("没有可靠地点线索时不返回房间或家具", () => {
  const roomOnly = resolveObservationStorageLocation(
    "耳机放在客厅",
    "客厅",
    spaces,
  );
  assert.equal(roomOnly.spaceId, null);
  assert.equal(roomOnly.matchedBy, "none");

  const unrelated = resolveObservationStorageLocation(
    "我买了两盒牛奶",
    null,
    spaces,
  );
  assert.equal(unrelated.spaceId, null);
  assert.equal(unrelated.matchedBy, "none");
});
