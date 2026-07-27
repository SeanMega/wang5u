import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { householdSettings } from "@/db/schema";
import { db } from "@/lib/db";
import {
  checkHomeAssistantConnection,
  isHomeAssistantWebhookConfigured,
} from "@/lib/ha";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { isMiniMaxConfigured } from "@/lib/minimax";
import { isFeishuConfigured } from "@/lib/feishu";
import { publicHomeAssistantReminderConfig } from "@/lib/ha-reminders";
import {
  readAiWorkerStatus,
  readFeishuBotStatus,
  readHomeAssistantReminderWorkerStatus,
} from "@/lib/runtime-status";

export const runtime = "nodejs";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const SUPPORTED_IMAGE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

const settingsUpdateSchema = z.object({
  expiryWarningDays: z.number().int().min(1).max(365).optional(),
  lowStockEnabled: z.boolean().optional(),
  homeAssistantEnabled: z.boolean().optional(),
  nasBackupEnabled: z.boolean().optional(),
  confirmationMode: z.enum(["always", "risk_based"]).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "至少提供一个设置");

function publicPreferences(settings: typeof householdSettings.$inferSelect | undefined) {
  return {
    expiryWarningDays: settings?.expiryWarningDays ?? 7,
    lowStockEnabled: settings?.lowStockEnabled ?? true,
    confirmationMode: settings?.confirmationMode ?? "risk_based",
  };
}

export async function GET(request: Request) {
  const performConnectionCheck = new URL(request.url).searchParams.get("check") === "true";
  try {
    const [settings, homeAssistant, aiWorker, feishuBot, reminderWorker] = await Promise.all([
      db.select().from(householdSettings).where(
        eq(householdSettings.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      ).limit(1).then((rows) => rows[0]),
      checkHomeAssistantConnection(performConnectionCheck),
      readAiWorkerStatus(),
      readFeishuBotStatus(),
      readHomeAssistantReminderWorkerStatus(),
    ]);

    return NextResponse.json({
      ai: {
        provider: settings?.aiProvider ?? "minimax",
        model: settings?.aiModel ?? process.env.MINIMAX_MODEL ?? "MiniMax-M3",
        configured: isMiniMaxConfigured(),
        worker: aiWorker,
      },
      media: {
        configured: Boolean(process.env.MEDIA_ROOT?.trim()),
        storage: "local",
        maxUploadBytes: MAX_IMAGE_BYTES,
        acceptedMimeTypes: SUPPORTED_IMAGE_MIME_TYPES,
      },
      homeAssistant: {
        enabled: settings?.homeAssistantEnabled ?? false,
        webhookConfigured: isHomeAssistantWebhookConfigured(),
        outboundConfigured: homeAssistant.configured,
        connectionStatus: homeAssistant.status,
        reminder: {
          ...publicHomeAssistantReminderConfig(),
          worker: reminderWorker,
        },
      },
      feishu: {
        configured: isFeishuConfigured(),
        connectionStatus: feishuBot.state,
        healthy: feishuBot.healthy,
        updatedAt: feishuBot.updatedAt,
      },
      backup: {
        enabled: settings?.nasBackupEnabled ?? false,
        configured: Boolean(process.env.BACKUP_ROOT?.trim()),
      },
      preferences: publicPreferences(settings),
    }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json({ error: "配置状态暂不可用" }, { status: 503 });
  }
}

export async function PATCH(request: Request) {
  const parsed = settingsUpdateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "设置内容无效", issues: parsed.error.issues }, { status: 400 });
  }
  if (parsed.data.homeAssistantEnabled && !isHomeAssistantWebhookConfigured()) {
    return NextResponse.json({ error: "请先配置 HOME_ASSISTANT_WEBHOOK_SECRET" }, { status: 409 });
  }
  if (parsed.data.nasBackupEnabled && !process.env.BACKUP_ROOT?.trim()) {
    return NextResponse.json({ error: "请先配置 BACKUP_ROOT" }, { status: 409 });
  }

  try {
    const now = new Date();
    const [settings] = await db.insert(householdSettings).values({
      householdId: PHASE_ZERO_HOUSEHOLD_ID,
      ...parsed.data,
      updatedAt: now,
    }).onConflictDoUpdate({
      target: householdSettings.householdId,
      set: { ...parsed.data, updatedAt: now },
    }).returning();
    return NextResponse.json({
      message: "设置已保存",
      preferences: publicPreferences(settings),
      homeAssistantEnabled: settings.homeAssistantEnabled,
      nasBackupEnabled: settings.nasBackupEnabled,
    });
  } catch {
    return NextResponse.json({ error: "设置保存失败" }, { status: 500 });
  }
}
