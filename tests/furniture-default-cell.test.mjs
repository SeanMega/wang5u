import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("creating second-level furniture also creates one default storage cell", async () => {
  const route = await readFile("app/api/spaces/route.ts", "utf8");

  assert.match(route, /parent\?\.parentId === null[\s\S]*parent\.kind === "room"/);
  assert.match(route, /space\.kind !== "room"/);
  assert.match(route, /parentId: space\.id,[\s\S]*name: "待整理格",[\s\S]*kind: "shelf"/);
  assert.match(route, /defaultCell:[\s\S]*resourceCount: 0, childCount: 0/);
});

test("default-cell migration targets only childless second-level furniture and is idempotent", async () => {
  const migration = await readFile("migrations/0012_furniture_default_cells.sql", "utf8");

  assert.match(migration, /JOIN spaces AS room[\s\S]*room\.parent_id IS NULL/);
  assert.match(migration, /room\.kind = 'room'/);
  assert.match(migration, /furniture\.kind <> 'room'/);
  assert.match(migration, /NOT EXISTS \([\s\S]*child\.parent_id = furniture\.id[\s\S]*child\.archived_at IS NULL/);
  assert.match(migration, /'待整理格',[\s\S]*'shelf'/);
});
