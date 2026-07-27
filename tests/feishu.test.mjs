import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  classifyFeishuIntent,
  hashFeishuMessageId,
  normalizeFeishuMessage,
  parseFeishuTextContent,
} from "../lib/feishu.ts";
import { writeFeishuBotStatus } from "../scripts/feishu-bot.ts";

test("Feishu text payloads are parsed without accepting malformed content", () => {
  assert.equal(parseFeishuTextContent(JSON.stringify({ text: "  备用电池在哪里  " })), "备用电池在哪里");
  assert.equal(parseFeishuTextContent(JSON.stringify({ text: 123 })), null);
  assert.equal(parseFeishuTextContent("not-json"), null);
});

test("group messages require an explicit mention or prefix", () => {
  const base = {
    senderType: "user",
    messageId: "om_1",
    chatId: "oc_1",
    chatType: "group",
    messageType: "text",
    createTime: "1784685600000",
    mentionKeys: ["@_user_1"],
  };
  assert.equal(normalizeFeishuMessage({
    ...base,
    content: JSON.stringify({ text: "普通家庭聊天" }),
  }), null);
  assert.equal(normalizeFeishuMessage({
    ...base,
    content: JSON.stringify({ text: "@_user_1 备用电池在哪里" }),
  })?.text, "备用电池在哪里");
  assert.equal(normalizeFeishuMessage({
    ...base,
    content: JSON.stringify({ text: "忘无忧：牛奶放进冰箱" }),
  })?.text, "牛奶放进冰箱");
});

test("private text accepts records but ignores bot and non-text messages", () => {
  const base = {
    messageId: "om_1",
    chatId: "oc_1",
    chatType: "p2p",
    content: JSON.stringify({ text: "牛奶放进冰箱" }),
    createTime: "1784685600000",
  };
  assert.equal(normalizeFeishuMessage({ ...base, senderType: "user", messageType: "text" })?.text, "牛奶放进冰箱");
  assert.equal(normalizeFeishuMessage({ ...base, senderType: "app", messageType: "text" }), null);
  assert.equal(normalizeFeishuMessage({ ...base, senderType: "user", messageType: "image" }), null);
});

test("Feishu intents distinguish queries, summaries, help and records", () => {
  assert.deepEqual(classifyFeishuIntent("备用电池在哪里？"), { kind: "resource_query", query: "备用电池" });
  assert.deepEqual(classifyFeishuIntent("查找 开瓶器"), { kind: "resource_query", query: "开瓶器" });
  assert.deepEqual(classifyFeishuIntent("冰箱里有什么"), { kind: "space_contents", query: "冰箱" });
  assert.deepEqual(classifyFeishuIntent("客厅边柜里面都有哪些物品？"), { kind: "space_contents", query: "客厅边柜" });
  assert.deepEqual(classifyFeishuIntent("冰箱还有多少牛奶？"), { kind: "conversation", text: "冰箱还有多少牛奶？" });
  assert.deepEqual(classifyFeishuIntent("你好"), { kind: "conversation", text: "你好" });
  assert.deepEqual(classifyFeishuIntent("家庭提醒"), { kind: "summary" });
  assert.deepEqual(classifyFeishuIntent("帮助"), { kind: "help" });
  assert.deepEqual(classifyFeishuIntent("牛奶放进冰箱"), { kind: "record", text: "牛奶放进冰箱" });
  assert.deepEqual(classifyFeishuIntent("记录：耳机放在楼下卧室"), { kind: "record", text: "记录：耳机放在楼下卧室" });
});

test("Feishu idempotency keys never store the original message id", () => {
  const digest = hashFeishuMessageId("om_sensitive_external_id");
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(digest.includes("om_sensitive_external_id"), false);
});

test("Feishu bot status is atomically written with private permissions", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "wangwuyou-feishu-"));
  const statusPath = path.join(directory, "nested", "feishu-bot-status.json");
  try {
    await writeFeishuBotStatus({
      version: 1,
      state: "not_configured",
      startedAt: new Date().toISOString(),
      processedMessages: 0,
      ignoredMessages: 0,
      failedMessages: 0,
    }, statusPath);
    const parsed = JSON.parse(await readFile(statusPath, "utf8"));
    assert.equal(parsed.state, "not_configured");
    assert.ok(!Number.isNaN(Date.parse(parsed.updatedAt)));
    assert.equal((await stat(statusPath)).mode & 0o777, 0o600);
    assert.deepEqual(await readdir(path.dirname(statusPath)), ["feishu-bot-status.json"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
