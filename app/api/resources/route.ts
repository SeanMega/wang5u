import { NextResponse } from "next/server";
import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { resourceEvents, resources, spaces } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { householdStructureLockQuery } from "@/lib/household-lock";
import { deriveInventoryState } from "@/lib/inventory-state";
import { apiError, idSchema, parseJson, resourceCreateSchema, validationError } from "@/lib/validation";

const querySchema = z.object({
  spaceId: idSchema.optional(),
  includeArchived: z.enum(["true", "false"]).default("false"),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsed = querySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) return validationError(parsed.error);
  try {
    if (parsed.data.spaceId) {
      const [space] = await db.select({ id: spaces.id }).from(spaces).where(and(
        eq(spaces.id, parsed.data.spaceId), eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      )).limit(1);
      if (!space) return apiError("空间不存在", 404);
    }
    const conditions = [eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID)];
    if (parsed.data.spaceId) conditions.push(eq(resources.currentSpaceId, parsed.data.spaceId));
    if (parsed.data.includeArchived === "false") conditions.push(isNull(resources.archivedAt));
    const rows = await db.select({ resource: resources, space: { id: spaces.id, name: spaces.name, pathLabel: spaces.pathLabel } })
      .from(resources).leftJoin(spaces, eq(resources.currentSpaceId, spaces.id))
      .where(and(...conditions)).orderBy(asc(resources.name))
      .limit(parsed.data.limit).offset(parsed.data.offset);
    return NextResponse.json({
      resources: rows.map(({ resource, space }) => ({
        ...resource,
        space: space?.id ? space : null,
        isLowStock: resource.minStock > 0 && resource.quantity <= resource.minStock,
      })),
      limit: parsed.data.limit,
      offset: parsed.data.offset,
    });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "物品列表暂不可用", 500);
  }
}

export async function POST(request: Request) {
  const parsed = await parseJson(request, resourceCreateSchema);
  if (!parsed.success) return validationError(parsed.error);
  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(householdStructureLockQuery());
      const space = parsed.data.currentSpaceId ? (await tx.select().from(spaces).where(and(
        eq(spaces.id, parsed.data.currentSpaceId),
        eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        isNull(spaces.archivedAt),
      )).limit(1))[0] : null;
      if (parsed.data.currentSpaceId && !space) return { error: "目标空间不存在或已归档", status: 404 as const };

      const [resource] = await tx.insert(resources).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        ...parsed.data,
        state: deriveInventoryState(parsed.data.quantity, parsed.data.state),
        lastConfirmedAt: new Date(),
      }).returning();
      const [event] = await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId: resource.id,
        eventType: "created",
        summary: space ? `新增物品“${resource.name}”，存放于${space.pathLabel}` : `新增物品“${resource.name}”`,
        payload: { resourceId: resource.id, spaceId: resource.currentSpaceId, quantity: resource.quantity, unit: resource.unit },
      }).returning();
      return { resource: { ...resource, space, isLowStock: resource.minStock > 0 && resource.quantity <= resource.minStock }, event };
    });
    if ("error" in result && typeof result.error === "string") return apiError(result.error, result.status ?? 409);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "新增物品失败", 500);
  }
}
