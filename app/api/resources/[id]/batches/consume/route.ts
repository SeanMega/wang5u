import { NextResponse } from "next/server";
import { resourceEvents } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import {
  consumeInventoryBatches,
  InventoryBatchError,
  lockInventoryResource,
} from "@/lib/resource-batches";
import { snapshotResource } from "@/lib/resource-actions";
import {
  idSchema,
  parseJson,
  resourceBatchConsumeSchema,
  validationError,
} from "@/lib/validation";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  const id = idSchema.safeParse((await context.params).id);
  if (!id.success) return validationError(id.error);
  const parsed = await parseJson(request, resourceBatchConsumeSchema);
  if (!parsed.success) return validationError(parsed.error);
  const usedAt = parsed.data.usedAt ?? new Date();
  if (usedAt.getTime() > Date.now() + 5 * 60_000) {
    return NextResponse.json({ error: "使用时间不能晚于当前时间" }, { status: 400 });
  }
  try {
    const result = await db.transaction(async (tx) => {
      const current = await lockInventoryResource(tx, id.data);
      const before = snapshotResource(current);
      const consumed = await consumeInventoryBatches(tx, current, {
        quantity: parsed.data.quantity,
        unit: parsed.data.unit,
        batchId: parsed.data.batchId,
        usedAt,
        recordUsage: true,
      });
      const after = snapshotResource(consumed.resource);
      const [event] = await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId: current.id,
        eventType: "batch_consumed",
        summary: `使用“${current.name}” ${parsed.data.quantity}${current.unit}，剩余 ${consumed.resource.quantity}${current.unit}`,
        payload: {
          before,
          after,
          batchInventory: consumed.batchInventory,
          allocations: consumed.allocations,
          changedBatches: consumed.changedBatches,
          migratedInitialBatch: consumed.initialBatch,
          note: parsed.data.note ?? null,
          strategy: parsed.data.batchId ? "specified_batch" : parsed.data.strategy,
          calculation: {
            previousQuantity: current.quantity,
            consumedQuantity: parsed.data.quantity,
            nextQuantity: consumed.resource.quantity,
          },
        },
        source: "manual",
        occurredAt: usedAt,
      }).returning();
      return { resource: consumed.resource, allocations: consumed.allocations, event };
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof InventoryBatchError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : "记录使用失败" }, { status: 500 });
  }
}
