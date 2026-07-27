import { NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { confirmationTasks, observations, resourceEvents, resources } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { locationIssueRequestSchema } from "@/lib/resource-actions";
import { apiError, idSchema, parseJson, validationError } from "@/lib/validation";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  const id = idSchema.safeParse((await context.params).id);
  if (!id.success) return validationError(id.error);
  const parsed = await parseJson(request, locationIssueRequestSchema);
  if (!parsed.success) return validationError(parsed.error);

  try {
    const result = await db.transaction(async (tx) => {
      const [resource] = await tx.select().from(resources).where(and(
        eq(resources.id, id.data),
        eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        isNull(resources.archivedAt),
      )).for("update").limit(1);
      if (!resource) return { error: "物品不存在或已归档", status: 404 as const };

      const now = new Date();
      const explanation = parsed.data.note
        ? `用户报告当前位置不准确：${parsed.data.note}`
        : "用户报告当前位置不准确，需要选择正确的存放空间";
      const [observation] = await tx.insert(observations).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        source: "manual-location-issue",
        rawText: explanation,
        extractedData: {
          action: "move",
          resourceName: resource.name,
          quantity: null,
          unit: resource.unit,
          targetSpaceName: null,
          expiresAt: null,
          confidence: 1,
          riskLevel: "medium",
          needsConfirmation: true,
          explanation,
          resourceId: resource.id,
        },
        status: "awaiting_confirmation",
        processedAt: now,
      }).returning();
      const [task] = await tx.insert(confirmationTasks).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        observationId: observation.id,
        title: `纠正“${resource.name}”的位置`,
        summary: "当前位置被标记为不准确，请选择正确空间后确认。",
        riskLevel: "medium",
      }).returning();
      const [event] = await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId: resource.id,
        observationId: observation.id,
        eventType: "location_issue_reported",
        summary: `“${resource.name}”的位置需要确认`,
        payload: {
          resourceId: resource.id,
          currentSpaceId: resource.currentSpaceId,
          observationId: observation.id,
          taskId: task.id,
          note: parsed.data.note ?? null,
        },
        source: "manual",
        occurredAt: now,
      }).returning();

      return { observation, task, event, message: "已加入位置纠错任务，确认前不会修改位置" };
    });
    if ("error" in result && typeof result.error === "string") return apiError(result.error, result.status ?? 409);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "提交位置纠错失败", 500);
  }
}
