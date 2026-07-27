import { and, asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { resourceBatches, resourceEvents, resources } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import {
  InventoryBatchError,
  lockInventoryResource,
  receiveInventoryBatch,
  snapshotBatch,
} from "@/lib/resource-batches";
import { snapshotResource } from "@/lib/resource-actions";
import {
  idSchema,
  parseJson,
  resourceBatchCreateSchema,
  validationError,
} from "@/lib/validation";

type Context = { params: Promise<{ id: string }> };

function errorResponse(error: unknown) {
  if (error instanceof InventoryBatchError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  return NextResponse.json({ error: error instanceof Error ? error.message : "批次库存暂不可用" }, { status: 500 });
}

export async function GET(_request: Request, context: Context) {
  const id = idSchema.safeParse((await context.params).id);
  if (!id.success) return validationError(id.error);
  try {
    const [resource] = await db.select().from(resources).where(and(
      eq(resources.id, id.data),
      eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    )).limit(1);
    if (!resource) return NextResponse.json({ error: "物品不存在" }, { status: 404 });
    const batches = await db.select().from(resourceBatches).where(and(
      eq(resourceBatches.resourceId, resource.id),
      eq(resourceBatches.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    )).orderBy(asc(resourceBatches.expiresAt), asc(resourceBatches.createdAt));
    return NextResponse.json({
      resource: {
        id: resource.id,
        name: resource.name,
        quantity: resource.quantity,
        unit: resource.unit,
        expiresAt: resource.expiresAt,
        batchTracked: resource.batchTracked,
      },
      consistency: {
        strategy: "batch_projection",
        quantity: "开启批次管理后，物品总量始终等于未归档批次数量之和",
        expiry: "物品到期日始终是有库存批次中最早的非空到期日",
        consumption: "默认按先到期先使用（FEFO）",
      },
      batches,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request, context: Context) {
  const id = idSchema.safeParse((await context.params).id);
  if (!id.success) return validationError(id.error);
  const parsed = await parseJson(request, resourceBatchCreateSchema);
  if (!parsed.success) return validationError(parsed.error);
  try {
    const result = await db.transaction(async (tx) => {
      const current = await lockInventoryResource(tx, id.data);
      const before = snapshotResource(current);
      const received = await receiveInventoryBatch(tx, current, parsed.data, "manual");
      const after = snapshotResource(received.resource);
      const [event] = await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId: current.id,
        eventType: "batch_received",
        summary: `入库“${current.name}” ${parsed.data.quantity}${current.unit}`,
        payload: {
          before,
          after,
          batchInventory: received.batchInventory,
          batch: snapshotBatch(received.batch),
          migratedInitialBatch: received.initialBatch ? snapshotBatch(received.initialBatch) : null,
          note: parsed.data.note ?? null,
          calculation: {
            previousQuantity: current.quantity,
            addedQuantity: parsed.data.quantity,
            nextQuantity: received.resource.quantity,
          },
        },
        source: "manual",
      }).returning();
      return { resource: received.resource, batch: received.batch, event };
    });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
