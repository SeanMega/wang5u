import { NextResponse } from "next/server";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import { resourceEvents, resources, spaces } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { householdStructureLockQuery } from "@/lib/household-lock";
import { deriveInventoryState } from "@/lib/inventory-state";
import { snapshotResource } from "@/lib/resource-actions";
import { apiError, idSchema, parseJson, validationError } from "@/lib/validation";

const requestSchema = z.object({
  spaceId: idSchema.nullable().optional(),
  reason: z.string().trim().max(500).optional(),
}).strict();

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  const id = idSchema.safeParse((await context.params).id);
  if (!id.success) return validationError(id.error);
  const parsed = await parseJson(request, requestSchema);
  if (!parsed.success) return validationError(parsed.error);

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(householdStructureLockQuery());
      const [current] = await tx.select().from(resources).where(and(
        eq(resources.id, id.data),
        eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        isNotNull(resources.archivedAt),
      )).for("update").limit(1);
      if (!current) return { error: "归档物品不存在或已经恢复", status: 404 as const };

      const requestedSpaceId = parsed.data.spaceId === undefined
        ? current.currentSpaceId
        : parsed.data.spaceId;
      const space = requestedSpaceId ? (await tx.select().from(spaces).where(and(
        eq(spaces.id, requestedSpaceId),
        eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        isNull(spaces.archivedAt),
      )).limit(1))[0] : null;
      if (parsed.data.spaceId !== undefined && requestedSpaceId && !space) {
        return { error: "恢复目标空间不存在或已归档", status: 404 as const };
      }

      const now = new Date();
      const before = snapshotResource(current);
      const [resource] = await tx.update(resources).set({
        archivedAt: null,
        currentSpaceId: space?.id ?? null,
        state: deriveInventoryState(current.quantity, undefined, current.state),
        updatedAt: now,
      }).where(and(
        eq(resources.id, current.id),
        eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      )).returning();
      const after = snapshotResource(resource);
      const [event] = await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId: resource.id,
        eventType: "restored",
        summary: space
          ? `恢复物品“${resource.name}”至${space.pathLabel}`
          : `恢复物品“${resource.name}”，位置待补充`,
        payload: { before, after, reason: parsed.data.reason ?? null },
        source: "manual",
        occurredAt: now,
      }).returning();
      return { resource: { ...resource, space }, event, message: "物品已恢复" };
    });
    if ("error" in result && typeof result.error === "string") return apiError(result.error, result.status ?? 409);
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "恢复物品失败", 500);
  }
}
