import { NextResponse } from "next/server";
import { and, asc, eq, isNull } from "drizzle-orm";
import { resourceEvents, spaces } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { householdStructureLockQuery } from "@/lib/household-lock";
import { apiError, idSchema, parseJson, spaceLayoutUpdateSchema, validationError } from "@/lib/validation";

type Context = { params: Promise<{ id: string }> };

export async function PUT(request: Request, context: Context) {
  const id = idSchema.safeParse((await context.params).id);
  if (!id.success) return validationError(id.error);
  const parsed = await parseJson(request, spaceLayoutUpdateSchema);
  if (!parsed.success) return validationError(parsed.error);

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(householdStructureLockQuery());
      const [furniture] = await tx.select().from(spaces).where(and(
        eq(spaces.id, id.data),
        eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        isNull(spaces.archivedAt),
      )).limit(1);
      if (!furniture) return { error: "家具不存在或已归档", status: 404 as const };
      if (!furniture.parentId) return { error: "只有家具可以设置格子布局", status: 409 as const };

      const [room] = await tx.select({ id: spaces.id, parentId: spaces.parentId, kind: spaces.kind }).from(spaces).where(and(
        eq(spaces.id, furniture.parentId),
        eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        isNull(spaces.archivedAt),
      )).limit(1);
      if (!room || room.parentId !== null || room.kind !== "room" || furniture.kind === "room") {
        return { error: "只有房间下的家具可以设置格子布局", status: 409 as const };
      }

      const activeCells = await tx.select({
        id: spaces.id,
        layoutOrder: spaces.layoutOrder,
        layoutSpan: spaces.layoutSpan,
      }).from(spaces).where(and(
        eq(spaces.parentId, furniture.id),
        eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        isNull(spaces.archivedAt),
      )).orderBy(asc(spaces.createdAt), asc(spaces.id));

      const existingIds = new Set(activeCells.map((cell) => cell.id));
      const requestedIds = new Set(parsed.data.cells.map((cell) => cell.id));
      const completeSnapshot = existingIds.size === requestedIds.size
        && [...existingIds].every((cellId) => requestedIds.has(cellId));
      if (!completeSnapshot) {
        return { error: "布局必须包含这个家具当前的全部格子", status: 409 as const };
      }

      const now = new Date();
      await tx.update(spaces).set({ layoutColumns: parsed.data.columns, updatedAt: now }).where(eq(spaces.id, furniture.id));
      for (const cell of parsed.data.cells) {
        await tx.update(spaces).set({
          layoutOrder: cell.order,
          layoutSpan: cell.span,
          updatedAt: now,
        }).where(and(
          eq(spaces.id, cell.id),
          eq(spaces.parentId, furniture.id),
          eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
          isNull(spaces.archivedAt),
        ));
      }

      await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        eventType: "space_layout_updated",
        summary: `更新家具布局：${furniture.pathLabel}`,
        payload: {
          furnitureId: furniture.id,
          before: {
            columns: furniture.layoutColumns,
            cells: activeCells,
          },
          after: parsed.data,
        },
      });

      return { layout: parsed.data };
    });
    if ("error" in result && typeof result.error === "string") return apiError(result.error, result.status ?? 409);
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "保存格子布局失败", 500);
  }
}
