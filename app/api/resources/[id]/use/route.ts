import { NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { resourceEvents, resources } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { deriveInventoryState } from "@/lib/inventory-state";
import { consumeInventoryBatches } from "@/lib/resource-batches";
import { apiError, idSchema, isoDateSchema, parseJson, validationError } from "@/lib/validation";

const requestSchema = z.object({
  usedAt: isoDateSchema.optional(),
  note: z.string().trim().max(500).optional(),
  quantityUsed: z.number().int().min(1).max(1_000_000).default(1),
  decrementStock: z.boolean().default(false),
}).strict();
type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  const id = idSchema.safeParse((await context.params).id);
  if (!id.success) return validationError(id.error);
  const parsed = await parseJson(request, requestSchema);
  if (!parsed.success) return validationError(parsed.error);
  const usedAt = parsed.data.usedAt ?? new Date();
  if (usedAt.getTime() > Date.now() + 5 * 60_000) return apiError("使用时间不能晚于当前时间", 400);
  try {
    const result = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(resources).where(and(
        eq(resources.id, id.data), eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID), isNull(resources.archivedAt),
      )).for("update").limit(1);
      if (!current) return { error: "物品不存在或已归档", status: 404 as const };
      if (parsed.data.decrementStock && current.quantity < parsed.data.quantityUsed) {
        return { error: `库存不足，当前仅有 ${current.quantity}${current.unit}`, status: 409 as const };
      }
      let allocations: Array<{ batchId: string; quantityConsumed: number }> = [];
      let resource: typeof resources.$inferSelect;
      if (parsed.data.decrementStock && current.batchTracked) {
        const consumed = await consumeInventoryBatches(tx, current, {
          quantity: parsed.data.quantityUsed,
          usedAt,
          recordUsage: true,
        });
        resource = consumed.resource;
        allocations = consumed.allocations;
      } else {
        const nextQuantity = parsed.data.decrementStock ? current.quantity - parsed.data.quantityUsed : current.quantity;
        [resource] = await tx.update(resources).set({
          quantity: nextQuantity,
          state: deriveInventoryState(nextQuantity, undefined, current.state),
          useCount: current.useCount + 1,
          lastUsedAt: usedAt,
          updatedAt: new Date(),
        }).where(eq(resources.id, current.id)).returning();
      }
      const [event] = await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId: resource.id,
        eventType: "used",
        summary: parsed.data.decrementStock
          ? `使用“${resource.name}” ${parsed.data.quantityUsed}${resource.unit}，剩余 ${resource.quantity}${resource.unit}`
          : `记录使用“${resource.name}”`,
        payload: {
          quantityUsed: parsed.data.quantityUsed,
          decrementStock: parsed.data.decrementStock,
          note: parsed.data.note,
          allocations,
        },
        occurredAt: usedAt,
      }).returning();
      return { resource: { ...resource, isLowStock: resource.minStock > 0 && resource.quantity <= resource.minStock }, event };
    });
    if ("error" in result && typeof result.error === "string") return apiError(result.error, result.status ?? 409);
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "记录使用失败", 500);
  }
}
