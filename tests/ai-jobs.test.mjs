import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import {
  parseAiWorkerHeartbeatInterval,
  parseAiWorkerPollInterval,
  writeAiWorkerStatus,
} from "../scripts/ai-worker.ts";

const previousDatabaseUrl = process.env.DATABASE_URL;
const previousMiniMaxKey = process.env.MINIMAX_API_KEY;
process.env.DATABASE_URL = "postgres://test-user:test-password@127.0.0.1:1/test-db";

const aiJobsModule = await import("../lib/ai-jobs.ts");

after(async () => {
  const { sqlClient } = await import("../lib/db.ts");
  await sqlClient.end().catch(() => undefined);
  if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousDatabaseUrl;
  if (previousMiniMaxKey === undefined) delete process.env.MINIMAX_API_KEY;
  else process.env.MINIMAX_API_KEY = previousMiniMaxKey;
});

test("AI job retry delay is bounded and deterministic", () => {
  assert.equal(aiJobsModule.retryDelayMs(0), 30_000);
  assert.equal(aiJobsModule.retryDelayMs(1), 30_000);
  assert.equal(aiJobsModule.retryDelayMs(2), 120_000);
  assert.equal(aiJobsModule.retryDelayMs(3), 300_000);
  assert.equal(aiJobsModule.retryDelayMs(4), 900_000);
  assert.equal(aiJobsModule.retryDelayMs(100), 900_000);
});

test("AI errors redact authorization, configured secrets and connection credentials", () => {
  const miniMaxKey = "minimax-test-secret-123456789";
  process.env.MINIMAX_API_KEY = miniMaxKey;
  const message = [
    "Bearer bearer-secret-123456789",
    `api_key=${miniMaxKey}`,
    `database=${process.env.DATABASE_URL}`,
    "https://user:password@example.test/path?access_token=url-secret-123456",
  ].join("; ");

  const sanitized = aiJobsModule.sanitizeAiError(new Error(message));
  assert.doesNotMatch(sanitized, /bearer-secret/);
  assert.doesNotMatch(sanitized, /minimax-test-secret/);
  assert.doesNotMatch(sanitized, /test-password/);
  assert.doesNotMatch(sanitized, /url-secret/);
  assert.match(sanitized, /\[REDACTED\]/);
  assert.ok(sanitized.length <= 1_000);
});

test("AI worker interval configuration rejects unsafe values", () => {
  assert.equal(parseAiWorkerPollInterval(undefined), 2_000);
  assert.equal(parseAiWorkerPollInterval("250"), 250);
  assert.equal(parseAiWorkerPollInterval("30000"), 30_000);
  assert.equal(parseAiWorkerPollInterval("249"), 2_000);
  assert.equal(parseAiWorkerPollInterval("12ms"), 2_000);
  assert.equal(parseAiWorkerHeartbeatInterval("5000"), 5_000);
  assert.equal(parseAiWorkerHeartbeatInterval("300001"), 30_000);
});

test("AI worker status is atomically replaced with private file permissions", async () => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "wangwuyou-ai-worker-"));
  const statusPath = path.join(temporaryDirectory, "nested", "ai-worker-status.json");
  const baseStatus = {
    version: 1,
    state: "starting",
    activity: "starting",
    workerId: "test-worker",
    pid: process.pid,
    startedAt: new Date().toISOString(),
    consecutiveErrors: 0,
  };

  try {
    await writeAiWorkerStatus(baseStatus, statusPath);
    await writeAiWorkerStatus({
      ...baseStatus,
      state: "running",
      activity: "waiting",
      lastJobId: "10000000-0000-4000-8000-000000000001",
      lastJobStatus: "succeeded",
      lastJobFinishedAt: new Date().toISOString(),
    }, statusPath);

    const parsed = JSON.parse(await readFile(statusPath, "utf8"));
    assert.equal(parsed.state, "running");
    assert.equal(parsed.lastJobStatus, "succeeded");
    assert.ok(!Number.isNaN(Date.parse(parsed.updatedAt)));
    assert.equal((await stat(statusPath)).mode & 0o777, 0o600);
    assert.deepEqual(await readdir(path.dirname(statusPath)), ["ai-worker-status.json"]);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test("AI job APIs reject invalid query and path input before database access", async () => {
  const [{ GET }, { POST }] = await Promise.all([
    import("../app/api/ai-jobs/route.ts"),
    import("../app/api/ai-jobs/[id]/retry/route.ts"),
  ]);

  const invalidListResponse = await GET(new Request("http://localhost/api/ai-jobs?status=unknown&limit=500"));
  assert.equal(invalidListResponse.status, 400);
  assert.equal(invalidListResponse.headers.get("cache-control"), "no-store");

  const invalidRetryResponse = await POST(
    new Request("http://localhost/api/ai-jobs/not-a-uuid/retry", { method: "POST" }),
    { params: Promise.resolve({ id: "not-a-uuid" }) },
  );
  assert.equal(invalidRetryResponse.status, 400);
  assert.equal(invalidRetryResponse.headers.get("cache-control"), "no-store");
});
