import { NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { resourceEvents, resources, spaces } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { householdStructureLockQuery } from "@/lib/household-lock";
import { apiError, idSchema, parseJson, validationError } from "@/lib/validation";

const requestSchema = z.object({
  spaceId: idSchema.nullable(),
  expectedSpaceId: idSchema.nullable().optional(),
  containerId: idSchema.optional(),
  note: z.string().trim().max(500).optional(),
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
        eq(resources.id, id.data), eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID), isNull(resources.archivedAt),
      )).for("update").limit(1);
      if (!current) return { error: "物品不存在或已归档", status: 404 as const };
      if (
        parsed.data.expectedSpaceId !== undefined
        && current.currentSpaceId !== parsed.data.expectedSpaceId
      ) {
        return { error: "物品位置已被其他操作更新，请刷新后重试", status: 409 as const };
      }
      if (current.currentSpaceId === parsed.data.spaceId) return { error: "物品已经位于该空间", status: 409 as const };
      const space = parsed.data.spaceId ? (await tx.select().from(spaces).where(and(
        eq(spaces.id, parsed.data.spaceId), eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID), isNull(spaces.archivedAt),
      )).limit(1))[0] : null;
      if (parsed.data.spaceId && !space) return { error: "目标空间不存在或已归档", status: 404 as const };
      if (parsed.data.containerId) {
        const [container] = await tx.select().from(spaces).where(and(
          eq(spaces.id, parsed.data.containerId),
          eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
          isNull(spaces.archivedAt),
        )).limit(1);
        if (!container) return { error: "目标容器不存在或已归档", status: 404 as const };
        if (
          container.kind !== "refrigerator"
          || !space
          || space.parentId !== container.id
          || !["shelf", "freezer"].includes(space.kind)
        ) {
          return { error: "冰箱物品只能移动到该冰箱的冷藏层或冷冻层", status: 409 as const };
        }
      }
      const [resource] = await tx.update(resources).set({ currentSpaceId: parsed.data.spaceId, updatedAt: new Date() })
        .where(eq(resources.id, current.id)).returning();
      const [event] = await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId: resource.id,
        eventType: "moved",
        summary: space ? `将“${resource.name}”移动到${space.pathLabel}` : `将“${resource.name}”移出已知空间`,
        payload: { fromSpaceId: current.currentSpaceId, toSpaceId: resource.currentSpaceId, note: parsed.data.note },
      }).returning();
      return { resource: { ...resource, space }, event };
    });
    if ("error" in result && typeof result.error === "string") return apiError(result.error, result.status ?? 409);
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "移动物品失败", 500);
  }
}
