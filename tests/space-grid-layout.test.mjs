import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  cycleGridCellSpan,
  moveGridCell,
  normalizeGridCells,
  normalizeGridColumns,
} from "../lib/space-grid-layout.ts";
import { spaceLayoutUpdateSchema } from "../lib/validation.ts";

const cells = [
  { id: "b", name: "第二格", createdAt: "2026-01-02", layoutOrder: 1, layoutSpan: 8 },
  { id: "a", name: "第一格", createdAt: "2026-01-01", layoutOrder: 0, layoutSpan: 1 },
  { id: "c", name: "新增格", createdAt: "2026-01-03", layoutOrder: null, layoutSpan: null },
];

test("家具网格使用安全列数并按持久顺序稳定排列", () => {
  assert.equal(normalizeGridColumns(null), 2);
  assert.equal(normalizeGridColumns(4), 4);
  assert.equal(normalizeGridColumns(8), 2);
  assert.deepEqual(
    normalizeGridCells(cells, 2).map((cell) => ({ id: cell.id, order: cell.order, span: cell.span })),
    [
      { id: "a", order: 0, span: 1 },
      { id: "b", order: 1, span: 2 },
      { id: "c", order: 2, span: 1 },
    ],
  );
});

test("格子可以调整顺序并循环切换占用宽度", () => {
  const normalized = normalizeGridCells(cells, 3);
  const moved = moveGridCell(normalized, "c", -1);
  assert.deepEqual(moved.map((cell) => [cell.id, cell.order]), [["a", 0], ["c", 1], ["b", 2]]);
  const widened = cycleGridCellSpan(moved, "a", 3);
  assert.equal(widened[0].span, 2);
});

test("布局接口只接受完整连续且不越列的格子快照", () => {
  const valid = {
    columns: 2,
    cells: [
      { id: "10000000-0000-4000-8000-000000000001", order: 0, span: 1 },
      { id: "10000000-0000-4000-8000-000000000002", order: 1, span: 2 },
    ],
  };
  assert.equal(spaceLayoutUpdateSchema.safeParse(valid).success, true);
  assert.equal(spaceLayoutUpdateSchema.safeParse({ ...valid, cells: [valid.cells[0], valid.cells[0]] }).success, false);
  assert.equal(spaceLayoutUpdateSchema.safeParse({ ...valid, cells: [{ ...valid.cells[0], order: 1 }] }).success, false);
  assert.equal(spaceLayoutUpdateSchema.safeParse({ ...valid, columns: 1 }).success, false);
});

test("布局迁移和保存接口保留三级空间并原子覆盖全部直属格子", async () => {
  const [migration, route] = await Promise.all([
    readFile("migrations/0014_space_grid_layout.sql", "utf8"),
    readFile("app/api/spaces/[id]/layout/route.ts", "utf8"),
  ]);
  assert.match(migration, /ADD COLUMN layout_columns integer/);
  assert.match(migration, /ADD COLUMN layout_order integer/);
  assert.match(migration, /ADD COLUMN layout_span integer/);
  assert.match(migration, /PARTITION BY cell\.parent_id/);
  assert.match(route, /householdStructureLockQuery/);
  assert.match(route, /completeSnapshot/);
  assert.match(route, /space_layout_updated/);
});
