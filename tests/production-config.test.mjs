import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("Docker startup rebuilds and waits for a healthy application", async () => {
  const [compose, dockerfile, packageJson, upScript] = await Promise.all([
    readFile("compose.yaml", "utf8"),
    readFile("Dockerfile", "utf8"),
    readFile("package.json", "utf8").then(JSON.parse),
    readFile("scripts/docker-up.sh", "utf8"),
  ]);

  assert.match(compose, /app:[\s\S]*?target: runner/);
  assert.match(compose, /app:[\s\S]*?healthcheck:[\s\S]*?\/api\/health/);
  assert.match(compose, /ai-worker:[\s\S]*?npm["', ]+run["', ]+ai:worker/);
  assert.match(compose, /ai-worker:[\s\S]*?ai-worker-status\.json/);
  assert.match(compose, /feishu-bot:[\s\S]*?npm["', ]+run["', ]+feishu:bot/);
  assert.match(compose, /feishu-bot:[\s\S]*?feishu-bot-status\.json/);
  assert.match(compose, /reminder-worker:[\s\S]*?npm["', ]+run["', ]+reminder:worker/);
  assert.match(compose, /reminder-worker:[\s\S]*?ha-reminder-worker-status\.json/);
  assert.match(compose, /reminder-worker:[\s\S]*?ha-reminder-ledger\.json/);
  assert.match(compose, /reminder-worker:[\s\S]*?HOME_ASSISTANT_REMINDER_ENABLED:\s*["']false["']/);
  assert.match(dockerfile, /RUN npm run check/);
  assert.match(packageJson.scripts["docker:up"], /docker-up\.sh/);
  assert.match(packageJson.scripts["ai:worker"], /scripts\/ai-worker\.ts/);
  assert.match(packageJson.scripts["feishu:bot"], /scripts\/feishu-bot\.ts/);
  assert.match(packageJson.scripts["reminder:worker"], /scripts\/reminder-worker\.ts/);
  assert.match(packageJson.scripts["reminder:once"], /scripts\/reminder-worker\.ts --once/);
  assert.match(upScript, /docker-build\.sh/);
  assert.match(upScript, /--wait/);
});

test("production check covers lint, unit tests and Next build", async () => {
  const packageJson = JSON.parse(await readFile("package.json", "utf8"));
  assert.match(packageJson.scripts.check, /npm run lint/);
  assert.match(packageJson.scripts.check, /npm test/);
  assert.match(packageJson.scripts.check, /npm run build/);
});
