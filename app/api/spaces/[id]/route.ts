import { NextResponse } from "next/server";
import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import { resourceEvents, resources, spaces } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { householdStructureLockQuery } from "@/lib/household-lock";
import { descendantPathUpdates, isDescendantCandidate, makeSpacePath } from "@/lib/space-path";
import { apiError, idSchema, parseJson, spaceUpdateSchema, validationError } from "@/lib/validation";

type Context = { params: Promise<{ id: string }> };

async function validId(context: Context) {
  return idSchema.safeParse((await context.params).id);
}

export async function GET(_request: Request, context: Context) {
  const id = await validId(context);
  if (!id.success) return validationError(id.error);
  try {
    const [space] = await db.select().from(spaces).where(and(
      eq(spaces.id, id.data),
      eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      isNull(spaces.archivedAt),
    )).limit(1);
    if (!space) return apiError("空间不存在或已归档", 404);
    const resourceRows = await db.select().from(resources).where(and(
      eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      eq(resources.currentSpaceId, space.id),
      isNull(resources.archivedAt),
    )).orderBy(asc(resources.name));
    const [{ value: childCount }] = await db.select({ value: count() }).from(spaces).where(and(
      eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      eq(spaces.parentId, space.id),
      isNull(spaces.archivedAt),
    ));
    return NextResponse.json({ space: { ...space, childCount: Number(childCount), resourceCount: resourceRows.length, resources: resourceRows } });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "读取空间失败", 500);
  }
}

export async function PATCH(request: Request, context: Context) {
  const id = await validId(context);
  if (!id.success) return validationError(id.error);
  const parsed = await parseJson(request, spaceUpdateSchema);
  if (!parsed.success) return validationError(parsed.error);

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(householdStructureLockQuery());
      const [current] = await tx.select().from(spaces).where(and(
        eq(spaces.id, id.data), eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID), isNull(spaces.archivedAt),
      )).limit(1);
      if (!current) return { error: "空间不存在或已归档", status: 404 as const };

      const allSpaces = await tx.select({
        id: spaces.id, parentId: spaces.parentId, name: spaces.name, pathLabel: spaces.pathLabel, archivedAt: spaces.archivedAt,
      }).from(spaces).where(eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID));
      const nextParentId = parsed.data.parentId === undefined ? current.parentId : parsed.data.parentId;
      if (isDescendantCandidate(allSpaces, current.id, nextParentId)) {
        return { error: "空间不能移动到自身或其下级空间中", status: 409 as const };
      }
      const parent = nextParentId ? allSpaces.find((row) => row.id === nextParentId && !row.archivedAt) : null;
      if (nextParentId && !parent) return { error: "上级空间不存在或已归档", status: 404 as const };

      const nextName = parsed.data.name ?? current.name;
      const duplicate = allSpaces.some((row) => row.id !== current.id && !row.archivedAt && row.parentId === nextParentId
        && row.name.localeCompare(nextName, undefined, { sensitivity: "accent" }) === 0);
      if (duplicate) return { error: "同一层级已有同名空间", status: 409 as const };

      const nextPath = makeSpacePath(nextName, parent?.pathLabel);
      const now = new Date();
      const parentChanged = nextParentId !== current.parentId;
      const [space] = await tx.update(spaces).set({
        name: nextName,
        kind: parsed.data.kind ?? current.kind,
        parentId: nextParentId,
        pathLabel: nextPath,
        floorKey: parsed.data.floorKey === undefined ? current.floorKey : parsed.data.floorKey,
        mapX: parsed.data.mapX === undefined ? current.mapX : parsed.data.mapX,
        mapY: parsed.data.mapY === undefined ? current.mapY : parsed.data.mapY,
        layoutOrder: parentChanged ? null : current.layoutOrder,
        layoutSpan: parentChanged ? null : current.layoutSpan,
        updatedAt: now,
      }).where(eq(spaces.id, current.id)).returning();
      for (const update of descendantPathUpdates(allSpaces, current.id, nextPath)) {
        await tx.update(spaces).set({ pathLabel: update.pathLabel, updatedAt: now }).where(and(
          eq(spaces.id, update.id), eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        ));
      }
      await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        eventType: "space_updated",
        summary: `更新空间：${space.pathLabel}`,
        payload: {
          spaceId: space.id,
          before: {
            name: current.name,
            parentId: current.parentId,
            kind: current.kind,
            floorKey: current.floorKey,
            mapX: current.mapX,
            mapY: current.mapY,
          },
          after: parsed.data,
        },
      });
      return { space };
    });
    if ("error" in result && typeof result.error === "string") return apiError(result.error, result.status ?? 409);
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "更新空间失败", 500);
  }
}

export async function DELETE(_request: Request, context: Context) {
  const id = await validId(context);
  if (!id.success) return validationError(id.error);
  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(householdStructureLockQuery());
      const [current] = await tx.select().from(spaces).where(and(
        eq(spaces.id, id.data), eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID), isNull(spaces.archivedAt),
      )).limit(1);
      if (!current) return { error: "空间不存在或已归档", status: 404 as const };
      const allSpaces = await tx.select({ id: spaces.id, parentId: spaces.parentId, archivedAt: spaces.archivedAt }).from(spaces)
        .where(eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID));
      const subtree = new Set([current.id]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const row of allSpaces) {
          if (row.parentId && subtree.has(row.parentId) && !subtree.has(row.id)) {
            subtree.add(row.id);
            changed = true;
          }
        }
      }
      const activeChild = allSpaces.some((row) => row.id !== current.id && subtree.has(row.id) && !row.archivedAt);
      if (activeChild) return { error: "请先移动或归档该空间下的子空间", status: 409 as const };
      const [{ value: resourceCount }] = await tx.select({ value: count() }).from(resources).where(and(
        eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        inArray(resources.currentSpaceId, [...subtree]),
        isNull(resources.archivedAt),
      ));
      if (Number(resourceCount) > 0) return { error: "请先移动或归档该空间内的物品", status: 409 as const };

      const now = new Date();
      const [space] = await tx.update(spaces).set({ archivedAt: now, updatedAt: now })
        .where(eq(spaces.id, current.id)).returning();
      await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        eventType: "space_archived",
        summary: `归档空间：${current.pathLabel}`,
        payload: { spaceId: current.id },
      });
      return { space };
    });
    if ("error" in result && typeof result.error === "string") return apiError(result.error, result.status ?? 409);
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "归档空间失败", 500);
  }
}
