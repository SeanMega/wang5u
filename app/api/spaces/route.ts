import { NextResponse } from "next/server";
import { and, asc, count, eq, isNull } from "drizzle-orm";
import { resourceEvents, resources, spaces } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { householdStructureLockQuery } from "@/lib/household-lock";
import { makeSpacePath } from "@/lib/space-path";
import { apiError, parseJson, spaceCreateSchema, validationError } from "@/lib/validation";

export async function GET() {
  try {
    const rows = await db.select().from(spaces)
      .where(and(eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID), isNull(spaces.archivedAt)))
      .orderBy(asc(spaces.pathLabel), asc(spaces.createdAt));

    const resourceCounts = await db.select({ spaceId: resources.currentSpaceId, value: count() }).from(resources)
      .where(and(eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID), isNull(resources.archivedAt)))
      .groupBy(resources.currentSpaceId);
    const childCounts = await db.select({ parentId: spaces.parentId, value: count() }).from(spaces)
      .where(and(eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID), isNull(spaces.archivedAt)))
      .groupBy(spaces.parentId);

    const resourceCountBySpace = new Map(resourceCounts.map((row) => [row.spaceId, Number(row.value)]));
    const childCountBySpace = new Map(childCounts.map((row) => [row.parentId, Number(row.value)]));
    return NextResponse.json({
      spaces: rows.map((row) => ({
        ...row,
        resourceCount: resourceCountBySpace.get(row.id) ?? 0,
        childCount: childCountBySpace.get(row.id) ?? 0,
      })),
    });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "空间列表暂不可用", 500);
  }
}

export async function POST(request: Request) {
  const parsed = await parseJson(request, spaceCreateSchema);
  if (!parsed.success) return validationError(parsed.error);

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(householdStructureLockQuery());
      const parent = parsed.data.parentId
        ? (await tx.select().from(spaces).where(and(
          eq(spaces.id, parsed.data.parentId),
          eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
          isNull(spaces.archivedAt),
        )).limit(1))[0]
        : null;
      if (parsed.data.parentId && !parent) return { error: "上级空间不存在或已归档", status: 404 as const };

      const siblings = await tx.select({ name: spaces.name, layoutOrder: spaces.layoutOrder }).from(spaces).where(and(
        eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        parsed.data.parentId ? eq(spaces.parentId, parsed.data.parentId) : isNull(spaces.parentId),
        isNull(spaces.archivedAt),
      ));
      if (siblings.some((row) => row.name.localeCompare(parsed.data.name, undefined, { sensitivity: "accent" }) === 0)) {
        return { error: "同一层级已有同名空间", status: 409 as const };
      }

      const parentIsRoom = parent?.parentId === null && parent.kind === "room";
      const parentIsFurniture = Boolean(parent && parent.parentId !== null && parent.kind !== "room");
      const nextLayoutOrder = parentIsFurniture
        ? Math.max(-1, ...siblings.map((row) => row.layoutOrder ?? -1)) + 1
        : null;

      const [space] = await tx.insert(spaces).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        parentId: parsed.data.parentId,
        name: parsed.data.name,
        kind: parsed.data.kind,
        pathLabel: makeSpacePath(parsed.data.name, parent?.pathLabel),
        floorKey: parsed.data.floorKey,
        mapX: parsed.data.mapX,
        mapY: parsed.data.mapY,
        layoutColumns: parentIsRoom && parsed.data.kind !== "room" ? 2 : null,
        layoutOrder: nextLayoutOrder,
        layoutSpan: parentIsFurniture ? 1 : null,
      }).returning();

      const shouldCreateDefaultCell = parentIsRoom
        && space.kind !== "room";
      const [defaultCell] = shouldCreateDefaultCell
        ? await tx.insert(spaces).values({
          householdId: PHASE_ZERO_HOUSEHOLD_ID,
          parentId: space.id,
          name: "待整理格",
          kind: "shelf",
          pathLabel: makeSpacePath("待整理格", space.pathLabel),
          layoutOrder: 0,
          layoutSpan: 1,
        }).returning()
        : [];

      await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        eventType: "space_created",
        summary: `新增空间：${space.pathLabel}`,
        payload: {
          spaceId: space.id,
          parentId: space.parentId,
          kind: space.kind,
          defaultCellId: defaultCell?.id ?? null,
        },
      });
      return {
        space: { ...space, resourceCount: 0, childCount: defaultCell ? 1 : 0 },
        defaultCell: defaultCell
          ? { ...defaultCell, resourceCount: 0, childCount: 0 }
          : null,
      };
    });
    if ("error" in result && typeof result.error === "string") return apiError(result.error, result.status ?? 409);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "新增空间失败", 500);
  }
}
