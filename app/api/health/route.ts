import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { access, mkdir, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { isHomeAssistantWebhookConfigured, isHomeAssistantOutboundConfigured } from "@/lib/ha";
import { resolveMediaRoot } from "@/lib/media";
import { isMiniMaxConfigured } from "@/lib/minimax";
import { publicHomeAssistantReminderConfig } from "@/lib/ha-reminders";
import {
  readAiWorkerStatus,
  readFeishuBotStatus,
  readHomeAssistantReminderWorkerStatus,
} from "@/lib/runtime-status";

type BackupStatus = {
  status?: "ok" | "failed";
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  bundleName?: string;
};

async function mediaStatus() {
  try {
    const root = resolveMediaRoot();
    await mkdir(root, { recursive: true, mode: 0o700 });
    await access(root, constants.R_OK | constants.W_OK);
    return "writable" as const;
  } catch {
    return "unavailable" as const;
  }
}

async function backupStatus() {
  const statusPath = path.resolve(/* turbopackIgnore: true */ process.cwd(), process.env.BACKUP_STATUS_PATH?.trim() || "data/backup-status.json");
  try {
    const parsed = JSON.parse(await readFile(statusPath, "utf8")) as BackupStatus;
    return {
      status: parsed.status ?? "unknown",
      lastAttemptAt: parsed.lastAttemptAt ?? null,
      lastSuccessAt: parsed.lastSuccessAt ?? null,
      bundleName: parsed.bundleName ?? null,
    };
  } catch {
    return { status: "not_run", lastAttemptAt: null, lastSuccessAt: null, bundleName: null };
  }
}

export async function GET() {
  try {
    const [databaseResult, media, backup, aiWorker, feishuBot, reminderWorker] = await Promise.all([
      db.execute(sql`select 1`).then(() => "connected" as const).catch(() => "unavailable" as const),
      mediaStatus(),
      backupStatus(),
      readAiWorkerStatus(),
      readFeishuBotStatus(),
      readHomeAssistantReminderWorkerStatus(),
    ]);
    const operational = databaseResult === "connected" && media === "writable";
    return NextResponse.json({
      status: operational ? "ok" : "degraded",
      database: databaseResult,
      media,
      ai: { minimaxConfigured: isMiniMaxConfigured(), worker: aiWorker },
      homeAssistant: {
        webhookConfigured: isHomeAssistantWebhookConfigured(),
        outboundConfigured: isHomeAssistantOutboundConfigured(),
        reminder: {
          ...publicHomeAssistantReminderConfig(),
          worker: reminderWorker,
        },
      },
      feishu: { bot: feishuBot },
      backup,
      checkedAt: new Date().toISOString(),
    }, { status: operational ? 200 : 503 });
  } catch {
    return NextResponse.json(
      { status: "degraded", database: "unavailable", media: "unknown" },
      { status: 503 },
    );
  }
}
