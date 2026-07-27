import { and, eq, lt } from "drizzle-orm";
import { NextResponse } from "next/server";
import {
  homeAssistantWebhookEvents,
} from "@/db/schema";
import { db } from "@/lib/db";
import {
  hashWebhookRequest,
  homeAssistantWebhookRequestSchema,
  idempotencyKeySchema,
  isHomeAssistantWebhookConfigured,
  readWebhookSecret,
  secretsMatch,
} from "@/lib/ha";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { findHouseholdResources, serializeHouseholdResourceMatches } from "@/lib/household-query";
import { createTextObservation, type ObservationServiceResult } from "@/lib/observation-service";
import { getHouseholdReminderSummary } from "@/lib/reminder-service";

export const runtime = "nodejs";

function json(body: Record<string, unknown>, status: number, replayed = false) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      ...(replayed ? { "X-Idempotent-Replay": "true" } : {}),
    },
  });
}

async function resourceQuery(query: string): Promise<ObservationServiceResult> {
  const rows = await findHouseholdResources(query, 10);

  return {
    status: 200,
    body: {
      kind: "resource_candidates",
      query,
      candidates: serializeHouseholdResourceMatches(rows),
    },
  };
}

async function summaryQuery(): Promise<ObservationServiceResult> {
  return {
    status: 200,
    body: await getHouseholdReminderSummary(),
  };
}

export async function POST(request: Request) {
  const expectedSecret = process.env.HOME_ASSISTANT_WEBHOOK_SECRET?.trim() ?? "";
  if (!isHomeAssistantWebhookConfigured()) {
    return json({ error: "Home Assistant webhook 尚未配置" }, 503);
  }
  if (!secretsMatch(readWebhookSecret(request.headers), expectedSecret)) {
    return json({ error: "未授权" }, 401);
  }

  const idempotencyKey = idempotencyKeySchema.safeParse(request.headers.get("x-idempotency-key"));
  if (!idempotencyKey.success) {
    return json({ error: "请提供 8-128 字符的 x-idempotency-key" }, 400);
  }
  const parsedRequest = homeAssistantWebhookRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsedRequest.success) return json({ error: "请求内容无效" }, 400);

  const requestHash = hashWebhookRequest(parsedRequest.data);
  let [claimed] = await db.insert(homeAssistantWebhookEvents).values({
    householdId: PHASE_ZERO_HOUSEHOLD_ID,
    idempotencyKey: idempotencyKey.data,
    requestKind: parsedRequest.data.type === "text" ? "text" : parsedRequest.data.mode,
    requestHash,
  }).onConflictDoNothing().returning();

  if (!claimed) {
    const [existing] = await db.select().from(homeAssistantWebhookEvents).where(and(
      eq(homeAssistantWebhookEvents.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      eq(homeAssistantWebhookEvents.idempotencyKey, idempotencyKey.data),
    )).limit(1);
    if (!existing) return json({ error: "幂等状态暂不可用，请稍后重试" }, 503);
    if (existing.requestHash !== requestHash) {
      return json({ error: "同一幂等键不能用于不同请求" }, 409);
    }
    if (existing.status === "processing") {
      const staleBefore = new Date(Date.now() - 5 * 60 * 1_000);
      [claimed] = await db.update(homeAssistantWebhookEvents).set({
        createdAt: new Date(),
      }).where(and(
        eq(homeAssistantWebhookEvents.id, existing.id),
        eq(homeAssistantWebhookEvents.status, "processing"),
        lt(homeAssistantWebhookEvents.createdAt, staleBefore),
      )).returning();
      if (!claimed) {
        return json({ status: "processing", message: "相同请求正在处理" }, 202, true);
      }
    } else {
      return json(existing.responseBody ?? { error: "历史响应不可用" }, existing.responseStatus ?? 500, true);
    }
  }

  let result: ObservationServiceResult;
  try {
    if (parsedRequest.data.type === "text") {
      result = await createTextObservation(parsedRequest.data.text, "home_assistant");
    } else if (parsedRequest.data.mode === "summary") {
      result = await summaryQuery();
    } else {
      result = await resourceQuery(parsedRequest.data.query as string);
    }
    await db.update(homeAssistantWebhookEvents).set({
      status: "completed",
      responseStatus: result.status,
      responseBody: result.body,
      completedAt: new Date(),
    }).where(eq(homeAssistantWebhookEvents.id, claimed.id));
  } catch {
    result = { status: 500, body: { error: "Home Assistant 请求处理失败" } };
    await db.update(homeAssistantWebhookEvents).set({
      status: "failed",
      responseStatus: result.status,
      responseBody: result.body,
      completedAt: new Date(),
    }).where(eq(homeAssistantWebhookEvents.id, claimed.id));
  }

  return json(result.body, result.status);
}
