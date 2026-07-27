import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { spaceCreateSchema, spaceUpdateSchema } from "../lib/validation.ts";

test("space floorplan placement accepts complete normalized coordinates", () => {
  const parsed = spaceCreateSchema.safeParse({
    name: "玄关柜",
    kind: "cabinet",
    parentId: null,
    floorKey: "1f",
    mapX: 0,
    mapY: 10_000,
  });
  assert.equal(parsed.success, true);
});

test("space floorplan placement rejects partial, unknown, and out-of-range values", () => {
  assert.equal(spaceUpdateSchema.safeParse({ floorKey: "1f", mapX: 1200 }).success, false);
  assert.equal(spaceUpdateSchema.safeParse({ floorKey: "3f", mapX: 1200, mapY: 3400 }).success, false);
  assert.equal(spaceUpdateSchema.safeParse({ floorKey: "2f", mapX: -1, mapY: 3400 }).success, false);
  assert.equal(spaceUpdateSchema.safeParse({ floorKey: "2f", mapX: 1200, mapY: 10_001 }).success, false);
});

test("space floorplan placement can be cleared atomically", () => {
  const parsed = spaceUpdateSchema.safeParse({ floorKey: null, mapX: null, mapY: null });
  assert.equal(parsed.success, true);
});

test("both protected all-lights HA floorplan assets are production-ready", async () => {
  for (const filename of ["downstairs-all-lights.webp", "upstairs-all-lights.webp"]) {
    const file = path.join(process.cwd(), "public", "floorplan", filename);
    const [fileStat, metadata] = await Promise.all([stat(file), sharp(file).metadata()]);
    assert.ok(fileStat.size > 10_000);
    assert.equal(metadata.format, "webp");
    assert.equal(metadata.width, 1920);
    assert.equal(metadata.height, 1080);
  }
});
