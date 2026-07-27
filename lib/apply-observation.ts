import { and, eq, isNull, or } from "drizzle-orm";
import {
  confirmationTasks,
  mediaAssetResourceLinks,
  mediaAssets,
  observations,
  resourceEvents,
  resources,
  spaces,
} from "@/db/schema";
import { db } from "@/lib/db";
import {
  scopeObservationEdits,
  type ObservationEdits,
} from "@/lib/confirmation-edits";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { householdStructureLockQuery } from "@/lib/household-lock";
import { deriveInventoryState } from "@/lib/inventory-state";
import { parsedObservationSchema, type ParsedObservation } from "@/lib/minimax";
import { snapshotResource, uniqueResourceMatch } from "@/lib/resource-actions";
import {
  adjustBatchManagedTotal,
  consumeInventoryBatches,
  InventoryBatchError,
  receiveInventoryBatch,
  setOnlyActiveBatchExpiry,
  snapshotBatch,
  type BatchInventorySnapshot,
} from "@/lib/resource-batches";

export type { ObservationEdits } from "@/lib/confirmation-edits";

export class TaskApplicationError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "TaskApplicationError";
  }
}

function eventSummary(
  action: ParsedObservation["action"],
  name: string,
  spaceName?: string,
  existedBefore = false,
) {
  if (action === "create") return existedBefore ? `已确认“${name}”的盘点信息` : `已新增“${name}”`;
  if (action === "move") return spaceName ? `已将“${name}”移至${spaceName}` : `已更新“${name}”的位置`;
  if (action === "adjust_quantity") return `已更新“${name}”的数量`;
  if (action === "add_quantity") return `已增加“${name}”的库存`;
  if (action === "consume_quantity") return `已记录“${name}”的消耗`;
  if (action === "set_expiry") return `已更新“${name}”的保质期`;
  return `已更新“${name}”`;
}

function eventType(
  action: Exclude<ParsedObservation["action"], "unknown">,
  existedBefore: boolean,
  inventoryOperation: Record<string, unknown> | null,
) {
  if (inventoryOperation?.kind === "batch_total_adjusted") {
    if (inventoryOperation.operation === "add") return "batch_received";
    if (inventoryOperation.operation === "subtract") return "batch_consumed";
    return "batch_updated";
  }
  if (inventoryOperation?.kind === "batch_expiry_updated") return "batch_updated";
  if (action === "move") return "moved";
  if (action === "adjust_quantity") return "quantity";
  if (action === "add_quantity") return "batch_received";
  if (action === "consume_quantity") return "batch_consumed";
  if (action === "set_expiry") return "expiry";
  return existedBefore ? "updated" : "created";
}

export async function rejectConfirmationTask(taskId: string) {
  return db.transaction(async (tx) => {
    const [taskRow] = await tx
      .select()
      .from(confirmationTasks)
      .where(and(
        eq(confirmationTasks.id, taskId),
        eq(confirmationTasks.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      ))
      .for("update")
      .limit(1);

    if (!taskRow) throw new TaskApplicationError("待确认任务不存在", 404);
    if (taskRow.status !== "open") throw new TaskApplicationError("该任务已处理", 409);
    const [observation] = taskRow.observationId
      ? await tx.select().from(observations).where(eq(observations.id, taskRow.observationId)).limit(1)
      : [];

    const now = new Date();
    const [task] = await tx
      .update(confirmationTasks)
      .set({
        status: "dismissed",
        resolution: { action: "reject" },
        resolvedAt: now,
        updatedAt: now,
      })
      .where(eq(confirmationTasks.id, taskId))
      .returning();

    if (observation) {
      await tx
        .update(observations)
        .set({ status: "rejected" })
        .where(eq(observations.id, observation.id));
    }

    return { task, resource: null, event: null, message: "已驳回该条记录" };
  });
}

export async function acceptConfirmationTask(taskId: string, edits: ObservationEdits = {}) {
  return db.transaction(async (tx) => {
    await tx.execute(householdStructureLockQuery());
    const [taskRow] = await tx
      .select()
      .from(confirmationTasks)
      .where(and(
        eq(confirmationTasks.id, taskId),
        eq(confirmationTasks.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      ))
      .for("update")
      .limit(1);

    if (!taskRow) throw new TaskApplicationError("待确认任务不存在", 404);
    if (taskRow.status !== "open") throw new TaskApplicationError("该任务已处理", 409);
    const [observation] = taskRow.observationId
      ? await tx.select().from(observations).where(eq(observations.id, taskRow.observationId)).limit(1)
      : [];
    if (!observation) throw new TaskApplicationError("任务缺少原始观测记录", 422);

    const extractedResult = parsedObservationSchema.safeParse(observation.extractedData);
    if (!extractedResult.success) throw new TaskApplicationError("观测的结构化数据无效，请驳回后重新记录", 422);
    const extracted = extractedResult.data;
    if (extracted.action === "unknown") throw new TaskApplicationError("无法应用未知操作，请驳回后重新记录", 422);

    const scopedEdits = scopeObservationEdits(extracted.action, edits);
    const requestedResourceId = scopedEdits.resourceId ?? extracted.resourceId;
    const requestedResourceName = scopedEdits.resourceName?.trim() || extracted.resourceName;
    if (!requestedResourceName && !requestedResourceId) throw new TaskApplicationError("请补充物品名称或选择现有物品", 422);
    const confirmedUnit = scopedEdits.unit?.trim() || (
      ["create", "adjust_quantity", "add_quantity", "consume_quantity"].includes(extracted.action)
        ? extracted.unit
        : undefined
    );
    const quantity = extracted.action === "create" || extracted.action === "adjust_quantity"
      ? (scopedEdits.quantity ?? extracted.quantity)
      : undefined;
    const quantityDelta = extracted.action === "add_quantity" || extracted.action === "consume_quantity"
      ? (scopedEdits.quantityDelta ?? extracted.quantityDelta)
      : undefined;
    const expiresAt = extracted.action === "create" || extracted.action === "set_expiry" || extracted.action === "add_quantity"
      ? (scopedEdits.expiresAt !== undefined
          ? (scopedEdits.expiresAt === null ? null : new Date(scopedEdits.expiresAt))
          : (extracted.expiresAt ? new Date(extracted.expiresAt) : undefined))
      : undefined;
    const acquiredAt = extracted.action === "add_quantity"
      ? (scopedEdits.acquiredAt !== undefined
          ? (scopedEdits.acquiredAt === null ? null : new Date(scopedEdits.acquiredAt))
          : (extracted.acquiredAt ? new Date(extracted.acquiredAt) : undefined))
      : undefined;
    const openedAt = extracted.action === "add_quantity"
      ? (scopedEdits.openedAt !== undefined
          ? (scopedEdits.openedAt === null ? null : new Date(scopedEdits.openedAt))
          : (extracted.openedAt ? new Date(extracted.openedAt) : undefined))
      : undefined;
    if (extracted.action === "adjust_quantity" && quantity === null) {
      throw new TaskApplicationError("请补充确认后的物品总数量", 422);
    }
    if (
      (extracted.action === "add_quantity" || extracted.action === "consume_quantity")
      && (quantityDelta === null || quantityDelta === undefined)
    ) {
      throw new TaskApplicationError("请补充本次增加或消耗的数量", 422);
    }
    if (extracted.action === "set_expiry" && expiresAt === undefined) {
      throw new TaskApplicationError("请补充保质期，或明确清空现有保质期", 422);
    }
    if (
      extracted.action === "move"
      && scopedEdits.targetSpaceId === undefined
      && !extracted.targetSpaceId
      && !extracted.targetSpaceName
    ) {
      throw new TaskApplicationError("请选择目标空间，或明确将位置设为未知", 422);
    }
    const now = new Date();

    let evidenceAsset: typeof mediaAssets.$inferSelect | undefined;
    if (extracted.mediaAssetId) {
      [evidenceAsset] = await tx.select().from(mediaAssets).where(and(
        eq(mediaAssets.id, extracted.mediaAssetId),
        eq(mediaAssets.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      )).for("update").limit(1);
      if (!evidenceAsset) throw new TaskApplicationError("该待确认任务的图片证据不存在", 422);
    }

    const isSpaceAction = extracted.action === "create" || extracted.action === "move";
    const requestedTargetSpaceId = isSpaceAction
      ? (scopedEdits.targetSpaceId !== undefined ? scopedEdits.targetSpaceId : extracted.targetSpaceId)
      : undefined;
    const hasExplicitTargetSpace = isSpaceAction && requestedTargetSpaceId !== undefined;
    let targetSpace: typeof spaces.$inferSelect | undefined;
    if (requestedTargetSpaceId) {
      [targetSpace] = await tx
        .select()
        .from(spaces)
        .where(and(
          eq(spaces.id, requestedTargetSpaceId),
          eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
          isNull(spaces.archivedAt),
        ))
        .limit(1);
      if (!targetSpace) throw new TaskApplicationError("目标空间不存在或已归档", 422);
    } else if (isSpaceAction && !hasExplicitTargetSpace && extracted.targetSpaceName) {
      const matchingSpaces = await tx
        .select()
        .from(spaces)
        .where(and(
          eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
          isNull(spaces.archivedAt),
          or(
            eq(spaces.name, extracted.targetSpaceName),
            eq(spaces.pathLabel, extracted.targetSpaceName),
          ),
        ))
        .limit(2);
      if (matchingSpaces.length > 1) {
        throw new TaskApplicationError(`存在多个匹配“${extracted.targetSpaceName}”的空间，请明确选择完整位置`, 422);
      }
      [targetSpace] = matchingSpaces;
      if (!targetSpace) {
        throw new TaskApplicationError(`未找到空间“${extracted.targetSpaceName}”，请在确认时选择正确空间`, 422);
      }
    }

    let existing: typeof resources.$inferSelect | undefined;
    if (requestedResourceId) {
      [existing] = await tx
        .select()
        .from(resources)
        .where(and(
          eq(resources.id, requestedResourceId),
          eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
          isNull(resources.archivedAt),
        ))
        .for("update")
        .limit(1);
      if (!existing) throw new TaskApplicationError("所选物品不存在或已归档", 422);
    } else if (extracted.action !== "create" && requestedResourceName) {
      const matches = await tx
        .select()
        .from(resources)
        .where(and(
          eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
          isNull(resources.archivedAt),
          eq(resources.name, requestedResourceName),
        ))
        .for("update")
        .limit(2);
      const match = uniqueResourceMatch(matches);
      if (match.ambiguous) {
        throw new TaskApplicationError(`存在多个名为“${requestedResourceName}”的物品，请明确选择要更新的物品`, 422);
      }
      existing = match.resource ?? undefined;
    }
    if (!existing && extracted.action !== "create") {
      throw new TaskApplicationError(`未找到物品“${requestedResourceName ?? "未知物品"}”，请明确选择现有物品`, 422);
    }

    const before = existing ? snapshotResource(existing) : null;
    let resource: typeof resources.$inferSelect;
    let inventoryOperation: Record<string, unknown> | null = null;
    let batchInventory: BatchInventorySnapshot | null = null;

    if (!existing) {
      if (!requestedResourceName) throw new TaskApplicationError("请补充新物品名称", 422);
      const initialQuantity = quantity ?? 1;
      [resource] = await tx
        .insert(resources)
        .values({
          householdId: PHASE_ZERO_HOUSEHOLD_ID,
          currentSpaceId: targetSpace?.id ?? null,
          name: requestedResourceName,
          quantity: initialQuantity,
          unit: confirmedUnit || "件",
          state: initialQuantity === 0 ? "depleted" : "normal",
          confidence: Math.round(extracted.confidence * 100),
          lastConfirmedAt: now,
          expiresAt: expiresAt ?? null,
        })
        .returning();
    } else if (extracted.action === "add_quantity") {
      try {
        const received = await receiveInventoryBatch(tx, existing, {
          quantity: quantityDelta!,
          unit: confirmedUnit,
          label: scopedEdits.batchLabel ?? extracted.batchLabel ?? null,
          expiresAt,
          acquiredAt,
          openedAt,
        }, "ai-confirmed");
        resource = received.resource;
        batchInventory = received.batchInventory;
        inventoryOperation = {
          kind: "batch_received",
          batch: snapshotBatch(received.batch),
          migratedInitialBatch: received.initialBatch ? snapshotBatch(received.initialBatch) : null,
        };
      } catch (error) {
        if (error instanceof InventoryBatchError) throw new TaskApplicationError(error.message, error.status);
        throw error;
      }
    } else if (extracted.action === "consume_quantity") {
      try {
        const consumed = await consumeInventoryBatches(tx, existing, {
          quantity: quantityDelta!,
          unit: confirmedUnit,
          recordUsage: true,
        }, "ai-confirmed");
        resource = consumed.resource;
        batchInventory = consumed.batchInventory;
        inventoryOperation = {
          kind: "batch_consumed",
          allocations: consumed.allocations,
          changedBatches: consumed.changedBatches,
          migratedInitialBatch: consumed.initialBatch ? snapshotBatch(consumed.initialBatch) : null,
        };
      } catch (error) {
        if (error instanceof InventoryBatchError) throw new TaskApplicationError(error.message, error.status);
        throw error;
      }
    } else if (extracted.action === "adjust_quantity" && existing.batchTracked) {
      try {
        const adjusted = await adjustBatchManagedTotal(tx, existing, quantity!, confirmedUnit, "ai-confirmed");
        resource = adjusted.resource;
        batchInventory = adjusted.batchInventory;
        inventoryOperation = { kind: "batch_total_adjusted", operation: adjusted.operation };
      } catch (error) {
        if (error instanceof InventoryBatchError) throw new TaskApplicationError(error.message, error.status);
        throw error;
      }
    } else if (extracted.action === "set_expiry" && existing.batchTracked) {
      try {
        const updated = await setOnlyActiveBatchExpiry(tx, existing, expiresAt ?? null);
        resource = updated.resource;
        batchInventory = updated.batchInventory;
        inventoryOperation = {
          kind: "batch_expiry_updated",
          beforeBatch: snapshotBatch(updated.beforeBatch),
          afterBatch: snapshotBatch(updated.batch),
        };
      } catch (error) {
        if (error instanceof InventoryBatchError) throw new TaskApplicationError(error.message, error.status);
        throw error;
      }
    } else {
      const nextQuantity = quantity ?? existing.quantity;
      const values: Partial<typeof resources.$inferInsert> = {
        confidence: Math.round(extracted.confidence * 100),
        lastConfirmedAt: now,
        updatedAt: now,
      };
      if (confirmedUnit) values.unit = confirmedUnit;
      if (isSpaceAction && hasExplicitTargetSpace) values.currentSpaceId = targetSpace?.id ?? null;
      else if (targetSpace) values.currentSpaceId = targetSpace.id;
      if (quantity !== null && quantity !== undefined) {
        values.quantity = nextQuantity;
        values.state = deriveInventoryState(nextQuantity, undefined, existing.state);
      }
      if (expiresAt !== undefined) values.expiresAt = expiresAt;

      [resource] = await tx
        .update(resources)
        .set(values)
        .where(eq(resources.id, existing.id))
        .returning();
    }

    const after = snapshotResource(resource);
    if (evidenceAsset) {
      await tx.insert(mediaAssetResourceLinks).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        mediaAssetId: evidenceAsset.id,
        resourceId: resource.id,
      }).onConflictDoNothing();
      await tx.update(mediaAssets).set({ resourceId: resource.id })
        .where(eq(mediaAssets.id, evidenceAsset.id));
    }
    const [event] = await tx
      .insert(resourceEvents)
      .values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId: resource.id,
        observationId: observation.id,
        eventType: eventType(extracted.action, before !== null, inventoryOperation),
        summary: eventSummary(extracted.action, resource.name, targetSpace?.pathLabel, before !== null),
        payload: {
          action: extracted.action,
          before,
          after,
          edits: scopedEdits,
          inventoryOperation,
          batchInventory,
        },
        source: "ai-confirmed",
        occurredAt: observation.observedAt,
      })
      .returning();

    await tx
      .update(observations)
      .set({ status: "accepted" })
      .where(eq(observations.id, observation.id));

    const [task] = await tx
      .update(confirmationTasks)
      .set({
        status: "resolved",
        resolution: { action: "accept", resourceId: resource.id, eventId: event.id, edits: scopedEdits },
        resolvedAt: now,
        updatedAt: now,
      })
      .where(eq(confirmationTasks.id, taskId))
      .returning();

    return { task, resource, event, message: "已确认并更新家庭资源" };
  });
}
