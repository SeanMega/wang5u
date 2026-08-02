import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("户型家具在首页原位展开且不触发独立空间路由", async () => {
  const [dashboard, homeSpaces, floorplan] = await Promise.all([
    readFile("components/home-dashboard.tsx", "utf8"),
    readFile("components/home-spaces-section.tsx", "utf8"),
    readFile("components/home-floorplan.tsx", "utf8"),
  ]);

  assert.match(dashboard, /if \(value === "spaces"\) return "home"/);
  assert.doesNotMatch(homeSpaces, /onModeChange/);
  assert.match(homeSpaces, /onSpace=\{toggleInlineFurniture\}/);
  assert.match(homeSpaces, /<HomeFloorplan[\s\S]*className="home-inline-furniture"/);
  assert.match(floorplan, /aria-expanded=\{arranging \? undefined : inlineOpen\}/);
  assert.match(floorplan, /activeSpaceId === space\.id/);
});

test("家具的所有格子物品无需二次展开即可看到", async () => {
  const furniture = await readFile("components/furniture-storage-view.tsx", "utf8");

  assert.doesNotMatch(furniture, /expandedCellId/);
  assert.doesNotMatch(furniture, /slice\(0,\s*3\)/);
  assert.match(furniture, /\{cellResources\.map\(\(resource\) => \(/);
  assert.match(furniture, /<span>收起<\/span>/);
});
