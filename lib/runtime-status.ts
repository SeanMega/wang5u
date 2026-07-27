import { readFile } from "node:fs/promises";
import path from "node:path";

type ServiceFile = {
  state?: string;
  updatedAt?: string;
  startedAt?: string;
  lastJobFinishedAt?: string;
  lastMessageAt?: string;
  lastAttemptAt?: string;
  lastSentAt?: string;
  lastCompletedLocalDate?: string;
  lastResult?: string;
  schedule?: string;
  timeZone?: string;
};

export type RuntimeServiceStatus = {
  state: string;
  healthy: boolean;
  stale: boolean;
  updatedAt: string | null;
  startedAt: string | null;
  lastActivityAt: string | null;
  lastResult: string | null;
  lastCompletedLocalDate: string | null;
  schedule: string | null;
  timeZone: string | null;
};

async function readServiceStatus(relativeOrAbsolutePath: string, healthyStates: string[]) {
  const filePath = path.resolve(/* turbopackIgnore: true */ process.cwd(), relativeOrAbsolutePath);
  try {
    const parsed = JSON.parse(await readFile(filePath, "utf8")) as ServiceFile;
    const updatedMs = parsed.updatedAt ? Date.parse(parsed.updatedAt) : Number.NaN;
    const stale = Number.isNaN(updatedMs) || Date.now() - updatedMs > 2 * 60_000;
    return {
      state: typeof parsed.state === "string" ? parsed.state : "unknown",
      healthy: !stale && typeof parsed.state === "string" && healthyStates.includes(parsed.state),
      stale,
      updatedAt: Number.isNaN(updatedMs) ? null : new Date(updatedMs).toISOString(),
      startedAt: parsed.startedAt && !Number.isNaN(Date.parse(parsed.startedAt)) ? parsed.startedAt : null,
      lastActivityAt: parsed.lastSentAt ?? parsed.lastAttemptAt ?? parsed.lastJobFinishedAt ?? parsed.lastMessageAt ?? null,
      lastResult: parsed.lastResult ?? null,
      lastCompletedLocalDate: parsed.lastCompletedLocalDate ?? null,
      schedule: parsed.schedule ?? null,
      timeZone: parsed.timeZone ?? null,
    } satisfies RuntimeServiceStatus;
  } catch {
    return {
      state: "not_started",
      healthy: false,
      stale: true,
      updatedAt: null,
      startedAt: null,
      lastActivityAt: null,
      lastResult: null,
      lastCompletedLocalDate: null,
      schedule: null,
      timeZone: null,
    } satisfies RuntimeServiceStatus;
  }
}

export function readAiWorkerStatus() {
  return readServiceStatus(
    process.env.AI_WORKER_STATUS_PATH?.trim() || "data/ai-worker-status.json",
    ["running", "degraded"],
  );
}

export function readFeishuBotStatus() {
  return readServiceStatus(
    process.env.FEISHU_BOT_STATUS_PATH?.trim() || "data/feishu-bot-status.json",
    ["connected", "not_configured"],
  );
}

export function readHomeAssistantReminderWorkerStatus() {
  return readServiceStatus(
    process.env.HOME_ASSISTANT_REMINDER_STATUS_PATH?.trim() || "data/ha-reminder-worker-status.json",
    ["running", "disabled", "not_configured", "degraded"],
  );
}
