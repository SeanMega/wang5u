import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { calculateExpiryDate, FOOD_DATE_TIME_ZONE } from "../lib/food-date.ts";

test("按上海日历计算天数并返回目标日期当地零点", () => {
  assert.equal(FOOD_DATE_TIME_ZONE, "Asia/Shanghai");
  assert.equal(
    calculateExpiryDate("2026-07-31", 1, "day")?.toISOString(),
    "2026-07-31T16:00:00.000Z",
  );
});

test("日历加月在月末截断到目标月最后一天", () => {
  assert.equal(
    calculateExpiryDate("2026-01-31", 1, "month")?.toISOString(),
    "2026-02-27T16:00:00.000Z",
  );
  assert.equal(
    calculateExpiryDate("2024-01-31", 1, "month")?.toISOString(),
    "2024-02-28T16:00:00.000Z",
  );
});

test("日历加年将闰日截断到非闰年二月末", () => {
  assert.equal(
    calculateExpiryDate("2024-02-29", 1, "year")?.toISOString(),
    "2025-02-27T16:00:00.000Z",
  );
});

test("Date 输入先按上海时区解释日历日期", () => {
  const instantThatIsAlreadyNextDayInShanghai = new Date("2026-01-31T18:00:00.000Z");
  assert.equal(
    calculateExpiryDate(instantThatIsAlreadyNextDayInShanghai, 1, "month")?.toISOString(),
    "2026-02-28T16:00:00.000Z",
  );
});

test("信息不完整时不推断有效日期", () => {
  assert.equal(calculateExpiryDate(null, 30, "day"), null);
  assert.equal(calculateExpiryDate("", 30, "day"), null);
  assert.equal(calculateExpiryDate("2026-07-31", null, "day"), null);
  assert.equal(calculateExpiryDate("2026-07-31", 30, null), null);
});

test("拒绝非法、歧义日期和不受支持的保质期", () => {
  assert.throws(() => calculateExpiryDate("01/02/2026", 1, "month"), /YYYY-MM-DD/);
  assert.throws(() => calculateExpiryDate("2026-02-29", 1, "year"), /有效的日历日期/);
  assert.throws(() => calculateExpiryDate("2026-01-01", 0, "day"), /正整数/);
  assert.throws(() => calculateExpiryDate("2026-01-01", 1.5, "day"), /正整数/);
  assert.throws(() => calculateExpiryDate("2026-01-01", 1, "days"), /day、month 或 year/);
});

test("迁移以幂等方式增加食品拍照批次字段及数据约束", async () => {
  const migration = await readFile("migrations/0013_food_photo_batch_fields.sql", "utf8");
  assert.match(migration, /ALTER TABLE resources[\s\S]*ADD COLUMN IF NOT EXISTS brand text/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS produced_at timestamptz/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS shelf_life_value integer/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS shelf_life_unit text/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS opened_shelf_life_days integer/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS storage_condition text/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS raw_date_text text/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS date_source text/);
  assert.match(migration, /CHECK \(shelf_life_value IS NULL OR shelf_life_value > 0\)/);
  assert.match(migration, /CHECK \(opened_shelf_life_days IS NULL OR opened_shelf_life_days > 0\)/);
  assert.match(migration, /WHEN duplicate_object THEN NULL/);
});
