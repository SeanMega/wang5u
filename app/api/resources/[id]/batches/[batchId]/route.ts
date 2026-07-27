import { NextResponse } from "next/server";
import { resourceEvents } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import {
  archiveInventoryBatch,
  InventoryBatchError,
  lockInventoryResource,
  snapshotBatch,
  updateInventoryBatch,
} from "@/lib/resource-batches";
import { snapshotResource } from "@/lib/resource-actions";
import {
  idSchema,
  parseJson,
  resourceBatchUpdateSchema,
  validationError,
} from "@/lib/validation";

type Context = { params: Promise<{ id: string; batchId: string }> };

async function ids(context: Context) {
  const params = await context.params;
  return { resourceId: idSchema.safeParse(params.id), batchId: idSchema.safeParse(params.batchId) };
}

function errorResponse(error: unknown) {
  if (error instanceof InventoryBatchError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  return NextResponse.json({ error: error instanceof Error ? error.message : "批次操作失败" }, { status: 500 });
}

export async function PATCH(request: Request, context: Context) {
  const parsedIds = await ids(context);
  if (!parsedIds.resourceId.success) return validationError(parsedIds.resourceId.error);
  if (!parsedIds.batchId.success) return validationError(parsedIds.batchId.error);
  const resourceId = parsedIds.resourceId.data;
  const batchId = parsedIds.batchId.data;
  const parsed = await parseJson(request, resourceBatchUpdateSchema);
  if (!parsed.success) return validationError(parsed.error);
  try {
    const result = await db.transaction(async (tx) => {
      const current = await lockInventoryResource(tx, resourceId);
      const before = snapshotResource(current);
      const changes = { ...parsed.data };
      delete changes.note;
      const updated = await updateInventoryBatch(tx, current, batchId, changes);
      const after = snapshotResource(updated.resource);
      const [event] = await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId: current.id,
        eventType: "batch_updated",
        summary: `更新“${current.name}”的批次记录`,
        payload: {
          before,
          after,
          batchInventory: updated.batchInventory,
          beforeBatch: snapshotBatch(updated.beforeBatch),
          afterBatch: snapshotBatch(updated.batch),
          note: parsed.data.note ?? null,
        },
        source: "manual",
      }).returning();
      return { resource: updated.resource, batch: updated.batch, event };
    });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request, context: Context) {
  const parsedIds = await ids(context);
  if (!parsedIds.resourceId.success) return validationError(parsedIds.resourceId.error);
  if (!parsedIds.batchId.success) return validationError(parsedIds.batchId.error);
  const resourceId = parsedIds.resourceId.data;
  const batchId = parsedIds.batchId.data;
  const body = await request.json().catch(() => ({})) as { reason?: unknown };
  if (body.reason !== undefined && (typeof body.reason !== "string" || body.reason.trim().length > 500)) {
    return NextResponse.json({ error: "归档原因最多 500 个字符" }, { status: 400 });
  }
  try {
    const result = await db.transaction(async (tx) => {
      const current = await lockInventoryResource(tx, resourceId);
      const before = snapshotResource(current);
      const archived = await archiveInventoryBatch(tx, current, batchId);
      const after = snapshotResource(archived.resource);
      const [event] = await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId: current.id,
        eventType: "batch_archived",
        summary: `归档“${current.name}”的批次，总量剩余 ${archived.resource.quantity}${current.unit}`,
        payload: {
          before,
          after,
          batchInventory: archived.batchInventory,
          batch: snapshotBatch(archived.beforeBatch),
          reason: typeof body.reason === "string" ? body.reason.trim() : null,
        },
        source: "manual",
      }).returning();
      return { resource: archived.resource, batch: archived.batch, event };
    });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
