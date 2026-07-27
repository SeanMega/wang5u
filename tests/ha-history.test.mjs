import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import {
  createHomeAssistantHistoryWindow,
  DEFAULT_HOME_ASSISTANT_CONVERSATION_ENTITIES,
  parseHomeAssistantHistory,
  readHomeAssistantConversationEntities,
  scoreHomeAssistantConversation,
} from "../lib/ha-history.ts";
import {
  hashExternalMessage,
  sanitizeExternalIngestionError,
} from "../lib/external-ingestion.ts";

test("HA history defaults to the known Xiaomi entity allowlist and caps the range", () => {
  assert.deepEqual(
    readHomeAssistantConversationEntities(""),
    [...DEFAULT_HOME_ASSISTANT_CONVERSATION_ENTITIES],
  );
  assert.deepEqual(
    readHomeAssistantConversationEntities("sensor.test_one_conversation, sensor.test_one_conversation,sensor.test_two_conversation"),
    ["sensor.test_one_conversation", "sensor.test_two_conversation"],
  );
  assert.equal(createHomeAssistantHistoryWindow(7, new Date("2026-07-22T12:00:00Z")).start.toISOString(), "2026-07-15T12:00:00.000Z");
  assert.throws(() => createHomeAssistantHistoryWindow(31), /1-30/);
});

test("local suspicion scoring finds inventory facts and excludes media or device control", () => {
  const location = scoreHomeAssistantConversation("把备用电池放到客厅边柜，两盒");
  assert.equal(location.suspected, true);
  assert.ok(location.score >= 3);

  const expiry = scoreHomeAssistantConversation("酸奶保质期到周五");
  assert.equal(expiry.suspected, true);

  const media = scoreHomeAssistantConversation("播放一首轻音乐");
  assert.deepEqual({ suspected: media.suspected, reason: media.excludedReason }, {
    suspected: false,
    reason: "媒体播放指令",
  });

  const control = scoreHomeAssistantConversation("打开客厅的灯");
  assert.equal(control.suspected, false);
  assert.equal(control.excludedReason, "智能家居控制指令");
});

test("HA history parser only reads allowlisted user content and preserves observed time", () => {
  const window = createHomeAssistantHistoryWindow(7, new Date("2026-07-22T12:00:00Z"));
  const state = {
    entity_id: "sensor.test_one_conversation",
    state: "2026-07-21T10:00:00Z",
    attributes: {
      content: "备用滤芯在储物柜，两件",
      answers: [{ text: "不应作为输入" }],
      history: ["不应导入", "也不应导入"],
      timestamp: "2026-07-21T10:00:00Z",
      friendly_name: "测试音箱",
    },
    last_updated: "2026-07-21T10:00:01Z",
    last_changed: "2026-07-21T10:00:01Z",
  };
  const parsed = parseHomeAssistantHistory([
    [state, state],
    [{ ...state, entity_id: "sensor.not_allowed_conversation", attributes: { ...state.attributes, content: "不可见内容" } }],
  ], ["sensor.test_one_conversation"], window);

  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].text, "备用滤芯在储物柜，两件");
  assert.equal(parsed[0].observedAt, "2026-07-21T10:00:00.000Z");
  assert.equal(parsed[0].sourceLabel, "测试音箱");
  assert.equal(parsed[0].suspicion.suspected, true);
  assert.equal(parsed[0].id.length, 64);
  assert.ok(!JSON.stringify(parsed).includes("不应作为输入"));
});

test("external message hashes are SHA-256, deterministic and unambiguous", () => {
  const first = hashExternalMessage(["home_assistant", "entity", "a", "bc"]);
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(first, hashExternalMessage(["home_assistant", "entity", "a", "bc"]));
  assert.notEqual(first, hashExternalMessage(["home_assistant", "entity", "ab", "c"]));
});

test("external ingestion errors redact configured credentials", () => {
  const previous = process.env.HOME_ASSISTANT_TOKEN;
  process.env.HOME_ASSISTANT_TOKEN = "unit-test-secret-value";
  try {
    const message = sanitizeExternalIngestionError(new Error("Bearer unit-test-secret-value token=visible"));
    assert.ok(!message.includes("unit-test-secret-value"));
    assert.ok(!message.includes("token=visible"));
  } finally {
    if (previous === undefined) delete process.env.HOME_ASSISTANT_TOKEN;
    else process.env.HOME_ASSISTANT_TOKEN = previous;
  }
});

test("migration stores only hashed upstream IDs and backfills observation chronology", async () => {
  const [migration, aiJobs, applyObservation, historyRoute] = await Promise.all([
    readFile("migrations/0007_external_ingestions.sql", "utf8"),
    readFile("lib/ai-jobs.ts", "utf8"),
    readFile("lib/apply-observation.ts", "utf8"),
    readFile("app/api/integrations/home-assistant/conversations/route.ts", "utf8"),
  ]);
  assert.match(migration, /SET observed_at = created_at/);
  assert.match(migration, /external_id_hash text NOT NULL/);
  assert.match(migration, /external_id_hash ~ '\^\[0-9a-f\]\{64\}\$'/);
  assert.match(migration, /UNIQUE INDEX[\s\S]*household_id, provider, external_id_hash/);
  assert.doesNotMatch(migration, /external_id\s+text/);
  assert.match(aiJobs, /enqueueTextObservation\(text: string, source = "text", observedAt = new Date\(\)\)/);
  assert.match(applyObservation, /occurredAt: observation\.observedAt/);
  assert.match(historyRoute, /enqueueClaimedExternalTextObservation/);
  assert.doesNotMatch(historyRoute, /parsed\.data\.text/);
});
