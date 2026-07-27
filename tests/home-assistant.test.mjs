import assert from "node:assert/strict";
import test from "node:test";
import {
  buildReminderSummary,
  hashWebhookRequest,
  homeAssistantWebhookRequestSchema,
  idempotencyKeySchema,
  secretsMatch,
} from "../lib/ha.ts";

test("HA webhook accepts text, resource query and summary query contracts", () => {
  const text = homeAssistantWebhookRequestSchema.parse({ type: "text", text: "  遥控器在边柜  " });
  assert.equal(text.text, "遥控器在边柜");
  const query = homeAssistantWebhookRequestSchema.parse({ type: "query", query: " 电池 " });
  assert.equal(query.mode, "resource");
  assert.equal(query.query, "电池");
  const summary = homeAssistantWebhookRequestSchema.parse({ type: "query", mode: "summary" });
  assert.equal(summary.mode, "summary");
  assert.equal(homeAssistantWebhookRequestSchema.safeParse({ type: "query" }).success, false);
});

test("HA idempotency keys and request hashes are deterministic", () => {
  assert.equal(idempotencyKeySchema.safeParse("ha:query:0001").success, true);
  assert.equal(idempotencyKeySchema.safeParse("short").success, false);
  const request = homeAssistantWebhookRequestSchema.parse({ type: "query", query: "牛奶" });
  assert.equal(hashWebhookRequest(request), hashWebhookRequest(request));
  const other = homeAssistantWebhookRequestSchema.parse({ type: "query", query: "电池" });
  assert.notEqual(hashWebhookRequest(request), hashWebhookRequest(other));
});

test("webhook secret comparison rejects empty and different values", () => {
  assert.equal(secretsMatch("same-secret", "same-secret"), true);
  assert.equal(secretsMatch("wrong", "same-secret"), false);
  assert.equal(secretsMatch("", "same-secret"), false);
  assert.equal(secretsMatch("same-secret", ""), false);
});

test("reminder summary classifies expiry, low stock and pending confirmations", () => {
  const now = new Date("2026-07-21T00:00:00.000Z");
  const summary = buildReminderSummary([
    { id: "1", name: "酸奶", quantity: 1, unit: "盒", minStock: 0, expiresAt: new Date("2026-07-20T00:00:00.000Z"), pathLabel: "冰箱" },
    { id: "2", name: "牛奶", quantity: 2, unit: "盒", minStock: 2, expiresAt: new Date("2026-07-25T00:00:00.000Z"), pathLabel: "冰箱" },
    { id: "3", name: "电池", quantity: 10, unit: "节", minStock: 2, expiresAt: null, pathLabel: "客厅立柜" },
  ], 3, 7, now);

  assert.deepEqual(summary.counts, { expired: 1, expiringSoon: 1, lowStock: 1, pendingConfirmations: 3 });
  assert.equal(summary.expired[0].name, "酸奶");
  assert.equal(summary.expiringSoon[0].name, "牛奶");
  assert.equal(summary.lowStock[0].location, "冰箱");
  const disabled = buildReminderSummary([
    { id: "2", name: "牛奶", quantity: 2, unit: "盒", minStock: 2, expiresAt: null, pathLabel: "冰箱" },
  ], 0, 7, now, false);
  assert.equal(disabled.counts.lowStock, 0);
});

test("expiry reminders use the household calendar day, not the time of day", () => {
  const expiresToday = new Date("2026-07-23T04:00:00.000Z");
  const resource = { id: "today", name: "面包", quantity: 1, unit: "袋", minStock: 0, expiresAt: expiresToday, pathLabel: "冰箱" };
  const early = buildReminderSummary([resource], 0, 7, new Date("2026-07-22T16:01:00.000Z"), true, "Asia/Shanghai");
  const late = buildReminderSummary([resource], 0, 7, new Date("2026-07-23T15:59:00.000Z"), true, "Asia/Shanghai");
  assert.equal(early.counts.expired, 0);
  assert.equal(early.counts.expiringSoon, 1);
  assert.equal(late.counts.expired, 0);
  assert.equal(late.counts.expiringSoon, 1);
  const nextDay = buildReminderSummary([resource], 0, 7, new Date("2026-07-23T16:00:00.000Z"), true, "Asia/Shanghai");
  assert.equal(nextDay.counts.expired, 1);
  assert.equal(nextDay.counts.expiringSoon, 0);
});
