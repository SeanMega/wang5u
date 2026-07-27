import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import {
  formatHomeAssistantReminder,
  hasReminderBeenDelivered,
  isReminderScheduleDue,
  normalizeNotifyService,
  parseReminderSchedule,
  parseReminderTimeZone,
  reminderHasItems,
  reminderSummaryHash,
  sanitizeReminderError,
  sendHomeAssistantReminder,
} from "../lib/ha-reminders.ts";
import {
  parseReminderHeartbeatInterval,
  parseReminderRetryInterval,
  writeReminderWorkerStatus,
} from "../scripts/reminder-worker.ts";

const originalEnvironment = {
  HOME_ASSISTANT_TOKEN: process.env.HOME_ASSISTANT_TOKEN,
  HOME_ASSISTANT_WEBHOOK_SECRET: process.env.HOME_ASSISTANT_WEBHOOK_SECRET,
  DATABASE_URL: process.env.DATABASE_URL,
};

after(() => {
  for (const [name, value] of Object.entries(originalEnvironment)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function summary(overrides = {}) {
  return {
    kind: "summary",
    generatedAt: "2026-07-23T01:00:00.000Z",
    warningDays: 7,
    counts: { expired: 1, expiringSoon: 1, lowStock: 1, pendingConfirmations: 2 },
    expired: [{ id: "2", name: "酸奶", quantity: 1, unit: "盒", minStock: 0, expiresAt: "2026-07-22T04:00:00.000Z", location: "冰箱" }],
    expiringSoon: [{ id: "1", name: "牛奶", quantity: 2, unit: "盒", minStock: 2, expiresAt: "2026-07-25T04:00:00.000Z", location: "冰箱" }],
    lowStock: [{ id: "3", name: "电池", quantity: 2, unit: "节", minStock: 2, expiresAt: null, location: "客厅立柜" }],
    ...overrides,
  };
}

test("reminder schedule and notify service configuration are strict", () => {
  assert.deepEqual(parseReminderSchedule(undefined), { hour: 9, minute: 0, label: "09:00" });
  assert.deepEqual(parseReminderSchedule("23:59"), { hour: 23, minute: 59, label: "23:59" });
  assert.throws(() => parseReminderSchedule("9:00"), /HH:MM/);
  assert.throws(() => parseReminderSchedule("24:00"), /HH:MM/);
  assert.equal(parseReminderTimeZone(undefined), "Asia/Shanghai");
  assert.throws(() => parseReminderTimeZone("Mars/Olympus"), /IANA/);
  assert.equal(normalizeNotifyService("mobile_app_beee"), "mobile_app_beee");
  assert.equal(normalizeNotifyService("notify.mobile_app_beee"), "mobile_app_beee");
  assert.equal(normalizeNotifyService(undefined), null);
  assert.throws(() => normalizeNotifyService("light.turn_on"), /notify 服务名/);
  assert.throws(() => normalizeNotifyService("mobile-app"), /notify 服务名/);
});

test("daily due calculation uses local calendar dates and survives DST boundaries", () => {
  const shanghaiSchedule = parseReminderSchedule("09:00");
  assert.equal(isReminderScheduleDue(new Date("2026-07-23T00:59:00Z"), shanghaiSchedule, "Asia/Shanghai", []).due, false);
  assert.deepEqual(
    isReminderScheduleDue(new Date("2026-07-23T01:00:00Z"), shanghaiSchedule, "Asia/Shanghai", []),
    { localDate: "2026-07-23", due: true },
  );
  assert.equal(isReminderScheduleDue(new Date("2026-07-23T12:00:00Z"), shanghaiSchedule, "Asia/Shanghai", ["2026-07-23"]).due, false);
  assert.equal(isReminderScheduleDue(new Date("2026-07-24T01:00:00Z"), shanghaiSchedule, "Asia/Shanghai", ["2026-07-23"]).due, true);

  const skippedSpringTime = parseReminderSchedule("02:30");
  assert.equal(isReminderScheduleDue(new Date("2026-03-08T06:59:00Z"), skippedSpringTime, "America/New_York", []).due, false);
  assert.equal(isReminderScheduleDue(new Date("2026-03-08T07:30:00Z"), skippedSpringTime, "America/New_York", []).due, true);
  const repeatedFallTime = parseReminderSchedule("01:30");
  assert.equal(isReminderScheduleDue(new Date("2026-11-01T05:30:00Z"), repeatedFallTime, "America/New_York", []).due, true);
  assert.equal(isReminderScheduleDue(new Date("2026-11-01T06:30:00Z"), repeatedFallTime, "America/New_York", ["2026-11-01"]).due, false);
});

test("summary hashes ignore generation time and item order but include household state", () => {
  const first = summary();
  const reordered = summary({
    generatedAt: "2026-07-23T02:00:00.000Z",
    expired: [...first.expired].reverse(),
    expiringSoon: [...first.expiringSoon].reverse(),
  });
  assert.equal(reminderSummaryHash(first), reminderSummaryHash(reordered));
  assert.notEqual(
    reminderSummaryHash(first),
    reminderSummaryHash(summary({ counts: { ...first.counts, pendingConfirmations: 3 } })),
  );
  assert.equal(reminderHasItems(first), true);
  assert.equal(reminderHasItems(summary({
    counts: { expired: 0, expiringSoon: 0, lowStock: 0, pendingConfirmations: 0 },
    expired: [], expiringSoon: [], lowStock: [],
  })), false);
  const hash = reminderSummaryHash(first);
  const deliveries = [{ localDate: "2026-07-23", summaryHash: hash }];
  assert.equal(hasReminderBeenDelivered(deliveries, "2026-07-23", hash), true);
  assert.equal(hasReminderBeenDelivered(deliveries, "2026-07-24", hash), false);
  assert.equal(hasReminderBeenDelivered(deliveries, "2026-07-23", "different"), false);
});

test("notification formatting is concise and the HA request targets only notify services", async () => {
  const formatted = formatHomeAssistantReminder(summary());
  assert.equal(formatted.title, "忘无忧 · 家庭提醒");
  assert.match(formatted.message, /已过期 1/);
  assert.match(formatted.message, /酸奶/);
  assert.match(formatted.message, /2 条输入等待确认/);

  let captured;
  const fakeFetch = async (url, init) => {
    captured = { url: String(url), init };
    return new Response("[]", { status: 200 });
  };
  await sendHomeAssistantReminder(summary(), "2026-07-23", {
    configured: true,
    baseUrl: "http://homeassistant.test:8123",
    token: "test-ha-token",
    notifyService: "mobile_app_beee",
    schedule: parseReminderSchedule(),
    timeZone: "Asia/Shanghai",
    timeoutMs: 1_000,
  }, fakeFetch);
  assert.equal(captured.url, "http://homeassistant.test:8123/api/services/notify/mobile_app_beee");
  assert.equal(captured.init.headers.Authorization, "Bearer test-ha-token");
  const body = JSON.parse(captured.init.body);
  assert.equal(body.data.tag, "wangwuyou-reminder-2026-07-23");
  assert.equal(body.data.group, "wangwuyou-reminders");
  assert.doesNotMatch(JSON.stringify(body), /test-ha-token/);
});

test("reminder errors redact credentials and interval configuration is bounded", () => {
  process.env.HOME_ASSISTANT_TOKEN = "ha-test-secret-123456";
  process.env.HOME_ASSISTANT_WEBHOOK_SECRET = "webhook-test-secret-123456";
  process.env.DATABASE_URL = "postgres://user:database-password@example.test/db";
  const safe = sanitizeReminderError(new Error(
    `Bearer bearer-secret token=${process.env.HOME_ASSISTANT_TOKEN} ${process.env.HOME_ASSISTANT_WEBHOOK_SECRET} ${process.env.DATABASE_URL}`,
  ));
  assert.doesNotMatch(safe, /bearer-secret|ha-test-secret|webhook-test-secret|database-password/);
  assert.match(safe, /\[REDACTED\]/);
  assert.ok(safe.length <= 500);
  assert.equal(parseReminderHeartbeatInterval(undefined), 30_000);
  assert.equal(parseReminderHeartbeatInterval("5000"), 5_000);
  assert.equal(parseReminderHeartbeatInterval("4999"), 30_000);
  assert.equal(parseReminderRetryInterval(undefined), 300_000);
  assert.equal(parseReminderRetryInterval("30000"), 30_000);
  assert.equal(parseReminderRetryInterval("1000"), 300_000);
});

test("reminder worker status is atomically replaced with private permissions", async () => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "wangwuyou-ha-reminder-"));
  const statusPath = path.join(temporaryDirectory, "nested", "status.json");
  const base = {
    version: 1,
    state: "starting",
    activity: "starting",
    pid: process.pid,
    startedAt: "2026-07-23T00:00:00.000Z",
    schedule: "09:00",
    timeZone: "Asia/Shanghai",
  };
  try {
    await writeReminderWorkerStatus(base, statusPath);
    await writeReminderWorkerStatus({
      ...base,
      state: "running",
      activity: "waiting",
      lastResult: "sent",
      lastSentAt: "2026-07-23T01:00:00.000Z",
      lastCompletedLocalDate: "2026-07-23",
    }, statusPath);
    const parsed = JSON.parse(await readFile(statusPath, "utf8"));
    assert.equal(parsed.state, "running");
    assert.equal(parsed.lastResult, "sent");
    assert.ok(!Number.isNaN(Date.parse(parsed.updatedAt)));
    assert.equal((await stat(statusPath)).mode & 0o777, 0o600);
    assert.deepEqual(await readdir(path.dirname(statusPath)), ["status.json"]);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});
