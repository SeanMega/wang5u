import { NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { resourceBatches, resourceEvents, resources } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { deriveInventoryState } from "@/lib/inventory-state";
import {
  consumeInventoryBatches,
  lockAllResourceBatches,
  snapshotBatchSet,
  type BatchInventorySnapshot,
} from "@/lib/resource-batches";
import { expiryActionRequestSchema, snapshotResource } from "@/lib/resource-actions";
import { apiError, idSchema, parseJson, validationError } from "@/lib/validation";

type Context = { params: Promise<{ id: string }> };
const DAY_MS = 24 * 60 * 60 * 1_000;

export async function POST(request: Request, context: Context) {
  const id = idSchema.safeParse((await context.params).id);
  if (!id.success) return validationError(id.error);
  const parsed = await parseJson(request, expiryActionRequestSchema);
  if (!parsed.success) return validationError(parsed.error);

  try {
    const result = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(resources).where(and(
        eq(resources.id, id.data),
        eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        isNull(resources.archivedAt),
      )).for("update").limit(1);
      if (!current) return { error: "物品不存在或已归档", status: 404 as const };

      const now = new Date();
      const before = snapshotResource(current);
      const beforeBatches = current.batchTracked
        ? await lockAllResourceBatches(tx, current.id)
        : null;
      let resource = current;
      let batchInventory: BatchInventorySnapshot | null = null;
      let summary: string;
      let message: string;
      let snoozedUntil: Date | null = null;

      if (parsed.data.action === "used") {
        if (current.quantity < parsed.data.quantityUsed) {
          return { error: `库存不足，当前仅有 ${current.quantity}${current.unit}`, status: 409 as const };
        }
        const quantity = current.quantity - parsed.data.quantityUsed;
        if (current.batchTracked) {
          const consumed = await consumeInventoryBatches(tx, current, {
            quantity: parsed.data.quantityUsed,
            usedAt: now,
            recordUsage: true,
          });
          resource = consumed.resource;
          batchInventory = consumed.batchInventory;
        } else {
          [resource] = await tx.update(resources).set({
            quantity,
            state: deriveInventoryState(quantity, undefined, current.state),
            expiresAt: quantity === 0 ? null : current.expiresAt,
            lastUsedAt: now,
            useCount: current.useCount + 1,
            updatedAt: now,
          }).where(and(
            eq(resources.id, current.id),
            eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
          )).returning();
        }
        summary = `已使用“${resource.name}” ${parsed.data.quantityUsed}${resource.unit}`;
        message = quantity === 0 ? "已记为用完并清除临期提醒" : "已记录使用，剩余库存仍保留原到期日";
      } else if (parsed.data.action === "discarded") {
        if (current.batchTracked) {
          await tx.update(resourceBatches).set({ archivedAt: now, updatedAt: now }).where(and(
            eq(resourceBatches.resourceId, current.id),
            eq(resourceBatches.householdId, PHASE_ZERO_HOUSEHOLD_ID),
            isNull(resourceBatches.archivedAt),
          ));
          const afterBatches = await lockAllResourceBatches(tx, current.id);
          batchInventory = {
            before: snapshotBatchSet(beforeBatches ?? []),
            after: snapshotBatchSet(afterBatches),
          };
        }
        [resource] = await tx.update(resources).set({
          quantity: 0,
          state: "discarded",
          archivedAt: now,
          updatedAt: now,
        }).where(and(
          eq(resources.id, current.id),
          eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        )).returning();
        summary = `已丢弃并归档“${resource.name}”`;
        message = "已软归档物品，历史仍保留且可以撤销";
      } else if (parsed.data.action === "snooze") {
        if (!current.expiresAt) {
          return { error: "该物品没有到期日，无需推迟提醒", status: 409 as const };
        }
        snoozedUntil = new Date(now.getTime() + parsed.data.snoozeDays * DAY_MS);
        if (beforeBatches) {
          const snapshots = snapshotBatchSet(beforeBatches);
          batchInventory = { before: snapshots, after: snapshots };
        }
        summary = `将“${resource.name}”的临期提醒推迟 ${parsed.data.snoozeDays} 天`;
        message = `已推迟提醒至 ${snoozedUntil.toISOString()}`;
      } else {
        if (current.batchTracked) {
          return {
            error: "该物品有批次到期日，请在具体批次上纠正，避免覆盖其他批次",
            status: 409 as const,
          };
        }
        if (current.expiresAt?.getTime() === parsed.data.expiresAt?.getTime()
          || (current.expiresAt === null && parsed.data.expiresAt === null)) {
          return { error: "新的到期日与当前记录相同", status: 409 as const };
        }
        [resource] = await tx.update(resources).set({
          expiresAt: parsed.data.expiresAt,
          confidence: 100,
          lastConfirmedAt: now,
          updatedAt: now,
        }).where(and(
          eq(resources.id, current.id),
          eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        )).returning();
        summary = parsed.data.expiresAt
          ? `已纠正“${resource.name}”的到期日`
          : `已清除“${resource.name}”的错误到期日`;
        message = "到期日已纠正";
      }

      const after = snapshotResource(resource);
      const [event] = await tx.insert(resourceEvents).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId: resource.id,
        eventType: "expiry",
        summary,
        payload: {
          action: parsed.data.action,
          before,
          after,
          batchInventory,
          note: parsed.data.note ?? null,
          snoozedUntil: snoozedUntil?.toISOString() ?? null,
          ...("quantityUsed" in parsed.data ? { quantityUsed: parsed.data.quantityUsed } : {}),
        },
        source: "manual",
        occurredAt: now,
      }).returning();

      return {
        resource,
        event,
        snoozedUntil: snoozedUntil?.toISOString() ?? null,
        message,
      };
    });
    if ("error" in result && typeof result.error === "string") return apiError(result.error, result.status ?? 409);
    return NextResponse.json(result);
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "处理临期物品失败", 500);
  }
}
