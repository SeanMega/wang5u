import assert from "node:assert/strict";
import test from "node:test";
import { resolveFurnitureHighlightId } from "../lib/home-search-highlight.ts";

const spaces = [
  { id: "room", parentId: null },
  { id: "furniture", parentId: "room" },
  { id: "cell", parentId: "furniture" },
];

test("房间没有可高亮的家具标记", () => {
  assert.equal(resolveFurnitureHighlightId("room", spaces), null);
});

test("家具空间高亮自身", () => {
  assert.equal(resolveFurnitureHighlightId("furniture", spaces), "furniture");
});

test("格子空间高亮所属家具", () => {
  assert.equal(resolveFurnitureHighlightId("cell", spaces), "furniture");
});

test("空值或不存在的空间不产生高亮", () => {
  assert.equal(resolveFurnitureHighlightId(null, spaces), null);
  assert.equal(resolveFurnitureHighlightId(undefined, spaces), null);
  assert.equal(resolveFurnitureHighlightId("missing", spaces), null);
});

test("父空间缺失时不产生错误高亮", () => {
  assert.equal(resolveFurnitureHighlightId("orphan", [
    { id: "orphan", parentId: "missing-parent" },
  ]), null);
});

test("循环层级不产生高亮", () => {
  const cyclicSpaces = [
    { id: "a", parentId: "b" },
    { id: "b", parentId: "a" },
  ];

  assert.equal(resolveFurnitureHighlightId("a", cyclicSpaces), null);
});

test("第四级空间不会错误高亮第三级", () => {
  const fourLevels = [
    ...spaces,
    { id: "nested", parentId: "cell" },
  ];

  assert.equal(resolveFurnitureHighlightId("nested", fourLevels), null);
});
