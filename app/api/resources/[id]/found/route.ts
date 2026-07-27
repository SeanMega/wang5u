import { NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { resourceEvents, resources } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { foundRequestSchema, snapshotResource } from "@/lib/resource-actions";
import { apiError, idSchema, parseJson, validationError } from "@/lib/validation";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  const id = idSchema.safeParse((await context.params).id);
  if (!id.success) return validationError(id.error);
  const parsed = await parseJson(request, foundRequestSchema);
  if (!parsed.success) return validationError(parsed.error);

  try {
    const result = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(resources).where(and(
        eq(resources.id, id.data),
        eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        isNull(resources.archivedAt),
      )).for("update").limit(1);
      if (!current) return { error: "物品不存在或已归档", status: 404 as const };

      const before = snapshotResource(current);
      const now = new Date();
      const [resource] = await tx.update(resources).set({
        confidence: parsed.data.confidence,
        lastConfirmedAt: now,
        updatedAt: now,
      }).where(and(
        eq(resources.id, current.id),
        eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      )).returning();
      const after = snapshotResource(resource);
      const [event] = await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId: resource.id,
        eventType: "found",
        summary: `已确认找到“${resource.name}”`,
        payload: { before, after, note: parsed.data.note ?? null },
        source: "manual",
        occurredAt: now,
      }).returning();

      return { resource, event, message: "已更新找到时间和位置可信度" };
    });
    if ("error" in result && typeof result.error === "string") return apiError(result.error, result.status ?? 409);
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "确认找到失败", 500);
  }
}
