import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSearchText, scoreSearchFields, searchTextScore } from "../lib/fuzzy-search.ts";

test("search normalization ignores case, full-width forms, spaces and punctuation", () => {
  assert.equal(normalizeSearchText(" ＵＳＢ－C 线 "), "usbc线");
  assert.equal(searchTextScore("USB C", "USB-C 充电线"), 10);
});

test("exact, prefix and substring matches outrank fuzzy matches", () => {
  assert.equal(searchTextScore("牛奶", "牛奶"), 0);
  assert.equal(searchTextScore("牛奶", "牛奶备用装"), 10);
  assert.equal(searchTextScore("牛奶", "低脂牛奶"), 22);
  assert.ok(searchTextScore("牛妁", "牛奶") >= 50);
});

test("fuzzy matching tolerates one replacement, extra, missing or swapped character", () => {
  assert.notEqual(searchTextScore("开平器", "开瓶器"), null);
  assert.notEqual(searchTextScore("开瓶瓶器", "开瓶器"), null);
  assert.notEqual(searchTextScore("开器", "开瓶器"), null);
  assert.notEqual(searchTextScore("瓶开器", "开瓶器"), null);
  assert.notEqual(searchTextScore("鲜牛乃", "测试牧场鲜牛奶950ml"), null);
});

test("fuzzy matching remains conservative", () => {
  assert.equal(searchTextScore("开平气", "开瓶器"), null);
  assert.equal(searchTextScore("奶", "牛奶"), 21);
  assert.equal(searchTextScore("电", "牛奶"), null);
});

test("weighted fields keep a typo in the item name ahead of metadata matches", () => {
  const nameTypo = scoreSearchFields("开平器", [{ value: "开瓶器", weight: 0 }]);
  const noteExact = scoreSearchFields("开平器", [{ value: "开平器", weight: 160 }]);
  assert.ok(nameTypo < noteExact);
  assert.equal(scoreSearchFields("放厨放", [{ value: "放厨房", fuzzy: false }]), null);
});
