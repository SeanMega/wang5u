import assert from "node:assert/strict";
import test from "node:test";
import { resolveSpaceRevealState } from "../lib/space-reveal.ts";

const spaces = [
  { id: "room", parentId: null },
  { id: "furniture", parentId: "room" },
  { id: "cell", parentId: "furniture" },
];

test("房间入口只展开房间", () => {
  assert.deepEqual(resolveSpaceRevealState("room", spaces), {
    roomId: "room",
    furnitureId: null,
    cellId: null,
  });
});

test("家具入口展开所属房间和家具", () => {
  assert.deepEqual(resolveSpaceRevealState("furniture", spaces), {
    roomId: "room",
    furnitureId: "furniture",
    cellId: null,
  });
});

test("格子入口展开完整三级路径", () => {
  assert.deepEqual(resolveSpaceRevealState("cell", spaces), {
    roomId: "room",
    furnitureId: "furniture",
    cellId: "cell",
  });
});

test("无效空间 ID 返回空展开状态", () => {
  assert.deepEqual(resolveSpaceRevealState("missing", spaces), {
    roomId: null,
    furnitureId: null,
    cellId: null,
  });
});

test("循环层级返回空展开状态", () => {
  const cyclicSpaces = [
    { id: "a", parentId: "b" },
    { id: "b", parentId: "a" },
  ];

  assert.deepEqual(resolveSpaceRevealState("a", cyclicSpaces), {
    roomId: null,
    furnitureId: null,
    cellId: null,
  });
});

test("第四级空间不会被错误映射为格子", () => {
  const fourLevels = [
    ...spaces,
    { id: "nested", parentId: "cell" },
  ];

  assert.deepEqual(resolveSpaceRevealState("nested", fourLevels), {
    roomId: null,
    furnitureId: null,
    cellId: null,
  });
});
