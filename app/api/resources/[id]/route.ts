import { NextResponse } from "next/server";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { mediaAssetResourceLinks, mediaAssets, resourceEvents, resources, spaces } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { householdStructureLockQuery } from "@/lib/household-lock";
import { deriveInventoryState } from "@/lib/inventory-state";
import { isUndoableEventType, snapshotResource } from "@/lib/resource-actions";
import { apiError, idSchema, parseJson, resourceUpdateSchema, validationError } from "@/lib/validation";

type Context = { params: Promise<{ id: string }> };
const archiveSchema = z.object({ reason: z.string().trim().max(500).optional() }).strict();

async function validId(context: Context) {
  return idSchema.safeParse((await context.params).id);
}

export async function GET(_request: Request, context: Context) {
  const id = await validId(context);
  if (!id.success) return validationError(id.error);
  try {
    const [row] = await db.select({ resource: resources, space: { id: spaces.id, name: spaces.name, pathLabel: spaces.pathLabel } })
      .from(resources).leftJoin(spaces, eq(resources.currentSpaceId, spaces.id)).where(and(
        eq(resources.id, id.data), eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      )).limit(1);
    if (!row) return apiError("物品不存在", 404);
    const eventRows = await db.select().from(resourceEvents).where(and(
      eq(resourceEvents.householdId, PHASE_ZERO_HOUSEHOLD_ID), eq(resourceEvents.resourceId, row.resource.id),
    )).orderBy(desc(resourceEvents.occurredAt), desc(resourceEvents.createdAt)).limit(50);
    const [latestEvent] = await db.select({ id: resourceEvents.id }).from(resourceEvents).where(and(
      eq(resourceEvents.householdId, PHASE_ZERO_HOUSEHOLD_ID), eq(resourceEvents.resourceId, row.resource.id),
    )).orderBy(desc(resourceEvents.createdAt)).limit(1);
    const events = eventRows.map((event) => ({
      ...event,
      canUndo: event.id === latestEvent?.id && isUndoableEventType(event.eventType),
    }));
    const linkedRows = await db.select({ mediaAssetId: mediaAssetResourceLinks.mediaAssetId })
      .from(mediaAssetResourceLinks).where(and(
        eq(mediaAssetResourceLinks.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        eq(mediaAssetResourceLinks.resourceId, row.resource.id),
      ));
    const linkedIds = linkedRows.map((linked) => linked.mediaAssetId);
    const media = linkedIds.length > 0
      ? await db.select({
          id: mediaAssets.id,
          kind: mediaAssets.kind,
          mimeType: mediaAssets.mimeType,
          byteSize: mediaAssets.byteSize,
          width: mediaAssets.width,
          height: mediaAssets.height,
          originalFilename: mediaAssets.originalFilename,
          createdAt: mediaAssets.createdAt,
        }).from(mediaAssets).where(and(
          eq(mediaAssets.householdId, PHASE_ZERO_HOUSEHOLD_ID),
          inArray(mediaAssets.id, linkedIds),
        )).orderBy(desc(mediaAssets.createdAt))
      : [];
    return NextResponse.json({
      resource: {
        ...row.resource,
        space: row.space?.id ? row.space : null,
        isLowStock: row.resource.minStock > 0 && row.resource.quantity <= row.resource.minStock,
        events,
        media: media.map((asset) => ({ ...asset, url: `/api/media/${asset.id}` })),
      },
    });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "读取物品失败", 500);
  }
}

export async function PATCH(request: Request, context: Context) {
  const id = await validId(context);
  if (!id.success) return validationError(id.error);
  const parsed = await parseJson(request, resourceUpdateSchema);
  if (!parsed.success) return validationError(parsed.error);
  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(householdStructureLockQuery());
      const [current] = await tx.select().from(resources).where(and(
        eq(resources.id, id.data), eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID), isNull(resources.archivedAt),
      )).for("update").limit(1);
      if (!current) return { error: "物品不存在或已归档", status: 404 as const };
      if (current.batchTracked && (
        parsed.data.quantity !== undefined
        || parsed.data.unit !== undefined
        || parsed.data.expiresAt !== undefined
      )) {
        return {
          error: "该物品已启用批次管理，请通过批次入库、使用或编辑功能修改数量、单位和到期日",
          status: 409 as const,
        };
      }

      const spaceId = parsed.data.currentSpaceId === undefined ? current.currentSpaceId : parsed.data.currentSpaceId;
      const space = spaceId ? (await tx.select().from(spaces).where(and(
        eq(spaces.id, spaceId), eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID), isNull(spaces.archivedAt),
      )).limit(1))[0] : null;
      if (spaceId && !space) return { error: "目标空间不存在或已归档", status: 404 as const };

      const nextQuantity = parsed.data.quantity ?? current.quantity;
      const nextState = deriveInventoryState(nextQuantity, parsed.data.state, current.state);
      const [resource] = await tx.update(resources).set({ ...parsed.data, state: nextState, updatedAt: new Date() })
        .where(eq(resources.id, current.id)).returning();
      const moved = current.currentSpaceId !== resource.currentSpaceId;
      const before = snapshotResource(current);
      const after = snapshotResource(resource);
      const [event] = await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId: resource.id,
        eventType: moved ? "moved" : "updated",
        summary: moved
          ? (space ? `将“${resource.name}”移动到${space.pathLabel}` : `将“${resource.name}”移出已知空间`)
          : `更新物品“${resource.name}”`,
        payload: {
          changes: parsed.data,
          fromSpaceId: current.currentSpaceId,
          toSpaceId: resource.currentSpaceId,
          before,
          after,
        },
      }).returning();
      return { resource: { ...resource, space, isLowStock: resource.minStock > 0 && resource.quantity <= resource.minStock }, event };
    });
    if ("error" in result && typeof result.error === "string") return apiError(result.error, result.status ?? 409);
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "更新物品失败", 500);
  }
}

export async function DELETE(request: Request, context: Context) {
  const id = await validId(context);
  if (!id.success) return validationError(id.error);
  const parsedArchive = archiveSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsedArchive.success) return validationError(parsedArchive.error);
  try {
    const result = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(resources).where(and(
        eq(resources.id, id.data), eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID), isNull(resources.archivedAt),
      )).limit(1);
      if (!current) return { error: "物品不存在或已归档", status: 404 as const };
      const now = new Date();
      const [resource] = await tx.update(resources).set({ archivedAt: now, updatedAt: now })
        .where(eq(resources.id, current.id)).returning();
      const [event] = await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId: resource.id,
        eventType: "archived",
        summary: `归档物品“${resource.name}”`,
        payload: {
          resourceId: resource.id,
          previousSpaceId: current.currentSpaceId,
          reason: parsedArchive.data.reason ?? null,
        },
      }).returning();
      return { resource, event };
    });
    if ("error" in result && typeof result.error === "string") return apiError(result.error, result.status ?? 409);
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "归档物品失败", 500);
  }
}
