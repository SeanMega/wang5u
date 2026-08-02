import { and, eq, inArray, isNull } from "drizzle-orm";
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
import { calculateExpiryDate } from "@/lib/food-date";
import { parsedObservationSchema, type ParsedObservation } from "@/lib/minimax";
import {
  resolveObservationStorageLocation,
  storageCellSpaces,
} from "@/lib/observation-location";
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

type FoodBatchMetadata = {
  producedAt?: Date | null;
  expiresAt?: Date | null;
  shelfLifeValue?: number | null;
  shelfLifeUnit?: "day" | "month" | "year" | null;
  storageCondition?: string | null;
  openedShelfLifeDays?: number | null;
  rawDateText?: string | null;
  dateSource?: "explicit_expiry" | "produced_plus_shelf_life" | "ambiguous" | "none" | null;
  acquiredAt?: Date | null;
  openedAt?: Date | null;
  batchLabel?: string | null;
};

function confirmedValue<T>(edited: T | undefined, extracted: T | undefined) {
  return edited !== undefined ? edited : extracted;
}

function confirmedDate(edited: string | null | undefined, extracted: string | null | undefined) {
  const value = confirmedValue(edited, extracted);
  return value === undefined ? undefined : value === null ? null : new Date(value);
}

export function hasFoodBatchMetadata(metadata: FoodBatchMetadata) {
  return metadata.producedAt != null
    || metadata.expiresAt != null
    || metadata.shelfLifeValue != null
    || metadata.shelfLifeUnit != null
    || metadata.storageCondition != null
    || metadata.openedShelfLifeDays != null
    || metadata.rawDateText != null
    || (metadata.dateSource != null && metadata.dateSource !== "none")
    || metadata.acquiredAt != null
    || metadata.openedAt != null
    || metadata.batchLabel != null;
}

export function observationEvidenceAssetIds(
  extracted: Pick<ParsedObservation, "mediaAssetId" | "mediaAssetIds">,
) {
  return [...new Set([
    ...(extracted.mediaAssetIds ?? []),
    ...(extracted.mediaAssetId ? [extracted.mediaAssetId] : []),
  ])];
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
    const confirmedAction = edits.action ?? extracted.action;
    if (confirmedAction === "unknown") {
      throw new TaskApplicationError("请选择这条记录要执行的操作", 422);
    }

    const scopedEdits = scopeObservationEdits(confirmedAction, edits);
    const requestedResourceId = scopedEdits.resourceId ?? extracted.resourceId;
    const requestedResourceName = scopedEdits.resourceName?.trim() || extracted.resourceName;
    if (!requestedResourceName && !requestedResourceId) throw new TaskApplicationError("请补充物品名称或选择现有物品", 422);
    const brand = confirmedAction === "create"
      ? confirmedValue(scopedEdits.brand, extracted.brand)
      : undefined;
    const sizeLabel = confirmedAction === "create"
      ? confirmedValue(scopedEdits.sizeLabel, extracted.sizeLabel)
      : undefined;
    const confirmedUnit = scopedEdits.unit?.trim() || (
      ["create", "adjust_quantity", "add_quantity", "consume_quantity"].includes(confirmedAction)
        ? extracted.unit
        : undefined
    );
    const quantity = confirmedAction === "create" || confirmedAction === "adjust_quantity"
      ? (scopedEdits.quantity ?? extracted.quantity)
      : undefined;
    const quantityDelta = confirmedAction === "add_quantity" || confirmedAction === "consume_quantity"
      ? (scopedEdits.quantityDelta ?? extracted.quantityDelta)
      : undefined;
    let expiresAt = confirmedAction === "create" || confirmedAction === "set_expiry" || confirmedAction === "add_quantity"
      ? confirmedDate(scopedEdits.expiresAt, extracted.expiresAt)
      : undefined;
    const isBatchMetadataAction = confirmedAction === "create" || confirmedAction === "add_quantity";
    const producedAt = isBatchMetadataAction
      ? confirmedDate(scopedEdits.producedAt, extracted.producedAt)
      : undefined;
    const shelfLifeValue = isBatchMetadataAction
      ? confirmedValue(scopedEdits.shelfLifeValue, extracted.shelfLifeValue)
      : undefined;
    const shelfLifeUnit = isBatchMetadataAction
      ? confirmedValue(scopedEdits.shelfLifeUnit, extracted.shelfLifeUnit)
      : undefined;
    const storageCondition = isBatchMetadataAction
      ? confirmedValue(scopedEdits.storageCondition, extracted.storageCondition)
      : undefined;
    const openedShelfLifeDays = isBatchMetadataAction
      ? confirmedValue(scopedEdits.openedShelfLifeDays, extracted.openedShelfLifeDays)
      : undefined;
    const rawDateText = isBatchMetadataAction
      ? confirmedValue(scopedEdits.rawDateText, extracted.rawDateText)
      : undefined;
    const dateSource = isBatchMetadataAction
      ? confirmedValue(scopedEdits.dateSource, extracted.dateSource)
      : undefined;
    const acquiredAt = isBatchMetadataAction
      ? confirmedDate(scopedEdits.acquiredAt, extracted.acquiredAt)
      : undefined;
    const openedAt = isBatchMetadataAction
      ? confirmedDate(scopedEdits.openedAt, extracted.openedAt)
      : undefined;
    const batchLabel = isBatchMetadataAction
      ? confirmedValue(scopedEdits.batchLabel, extracted.batchLabel)
      : undefined;
    if (
      dateSource === "produced_plus_shelf_life"
      && producedAt
      && shelfLifeValue
      && shelfLifeUnit
    ) {
      try {
        expiresAt = calculateExpiryDate(producedAt, shelfLifeValue, shelfLifeUnit);
      } catch (error) {
        throw new TaskApplicationError(
          error instanceof Error ? error.message : "无法根据生产日期与保质期计算到期日",
          422,
        );
      }
    }
    if (confirmedAction === "adjust_quantity" && quantity === null) {
      throw new TaskApplicationError("请补充确认后的物品总数量", 422);
    }
    if (
      (confirmedAction === "add_quantity" || confirmedAction === "consume_quantity")
      && (quantityDelta === null || quantityDelta === undefined)
    ) {
      throw new TaskApplicationError("请补充本次增加或消耗的数量", 422);
    }
    if (confirmedAction === "set_expiry" && expiresAt === undefined) {
      throw new TaskApplicationError("请补充保质期，或明确清空现有保质期", 422);
    }
    const now = new Date();

    const evidenceAssetIds = observationEvidenceAssetIds(extracted);
    if (evidenceAssetIds.length > 2) {
      throw new TaskApplicationError("该待确认任务引用了过多图片证据", 422);
    }
    const evidenceAssets = evidenceAssetIds.length > 0
      ? await tx.select().from(mediaAssets).where(and(
        inArray(mediaAssets.id, evidenceAssetIds),
        eq(mediaAssets.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      )).for("update")
      : [];
    if (evidenceAssets.length !== evidenceAssetIds.length) {
      throw new TaskApplicationError("该待确认任务的图片证据不存在或不完整", 422);
    }

    const isSpaceAction = confirmedAction === "create" || confirmedAction === "move";
    const requestedTargetSpaceId = isSpaceAction
      ? (scopedEdits.targetSpaceId !== undefined ? scopedEdits.targetSpaceId : extracted.targetSpaceId)
      : undefined;
    const hasExplicitTargetSpace = isSpaceAction && Boolean(requestedTargetSpaceId);
    const activeSpaces = isSpaceAction
      ? await tx
        .select()
        .from(spaces)
        .where(and(
          eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
          isNull(spaces.archivedAt),
        ))
      : [];
    let targetSpace: typeof spaces.$inferSelect | undefined;
    if (requestedTargetSpaceId) {
      targetSpace = activeSpaces.find((space) => space.id === requestedTargetSpaceId);
      if (!targetSpace) throw new TaskApplicationError("目标空间不存在或已归档", 422);
    } else if (isSpaceAction && extracted.targetSpaceName) {
      const resolvedLocation = resolveObservationStorageLocation(
        observation.rawText ?? "",
        extracted.targetSpaceName,
        activeSpaces,
      );
      if (resolvedLocation.ambiguousSpaceIds.length > 1) {
        throw new TaskApplicationError(`存在多个匹配“${extracted.targetSpaceName}”的空间，请明确选择完整位置`, 422);
      }
      targetSpace = resolvedLocation.space ?? undefined;
      if (!targetSpace) {
        throw new TaskApplicationError(`未找到空间“${extracted.targetSpaceName}”，请在确认时选择正确空间`, 422);
      }
    }
    if (targetSpace && !storageCellSpaces(activeSpaces).some((space) => space.id === targetSpace?.id)) {
      throw new TaskApplicationError("请选择房间与家具下面的具体存放格", 422);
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
    } else if (confirmedAction !== "create" && requestedResourceName) {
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
    if (!existing && confirmedAction !== "create") {
      throw new TaskApplicationError(`未找到物品“${requestedResourceName ?? "未知物品"}”，请明确选择现有物品`, 422);
    }
    if (confirmedAction === "move" && !targetSpace) {
      throw new TaskApplicationError("请选择具体存放格后再确认移动", 422);
    }
    if (confirmedAction === "create" && !existing && !targetSpace) {
      throw new TaskApplicationError("请选择具体存放格后再确认新增物品", 422);
    }

    const before = existing ? snapshotResource(existing) : null;
    let resource: typeof resources.$inferSelect;
    let inventoryOperation: Record<string, unknown> | null = null;
    let batchInventory: BatchInventorySnapshot | null = null;
    const foodBatchMetadata: FoodBatchMetadata = {
      producedAt,
      expiresAt,
      shelfLifeValue,
      shelfLifeUnit,
      storageCondition,
      openedShelfLifeDays,
      rawDateText,
      dateSource,
      acquiredAt,
      openedAt,
      batchLabel,
    };

    if (!existing) {
      if (!requestedResourceName) throw new TaskApplicationError("请补充新物品名称", 422);
      const initialQuantity = quantity ?? 1;
      const createInitialBatch = hasFoodBatchMetadata(foodBatchMetadata);
      if (createInitialBatch && initialQuantity <= 0) {
        throw new TaskApplicationError("食品批次的入库数量必须大于 0", 422);
      }
      [resource] = await tx
        .insert(resources)
        .values({
          householdId: PHASE_ZERO_HOUSEHOLD_ID,
          currentSpaceId: targetSpace?.id ?? null,
          name: requestedResourceName,
          brand: brand ?? null,
          quantity: initialQuantity,
          unit: confirmedUnit || "件",
          state: initialQuantity === 0 ? "depleted" : "normal",
          confidence: Math.round(extracted.confidence * 100),
          lastConfirmedAt: now,
          expiresAt: expiresAt ?? null,
          sizeLabel: sizeLabel ?? null,
        })
        .returning();
      if (createInitialBatch) {
        try {
          const received = await receiveInventoryBatch(tx, resource, {
            quantity: initialQuantity,
            unit: confirmedUnit,
            label: batchLabel ?? null,
            producedAt,
            shelfLifeValue,
            shelfLifeUnit,
            openedShelfLifeDays,
            expiresAt,
            acquiredAt,
            openedAt,
            storageCondition,
            rawDateText,
            dateSource,
            replaceUnbatchedQuantity: true,
          }, "ai-confirmed");
          resource = received.resource;
          batchInventory = received.batchInventory;
          inventoryOperation = {
            kind: "batch_received",
            batch: snapshotBatch(received.batch),
            migratedInitialBatch: null,
          };
        } catch (error) {
          if (error instanceof InventoryBatchError) throw new TaskApplicationError(error.message, error.status);
          throw error;
        }
      }
    } else if (confirmedAction === "add_quantity") {
      try {
        const received = await receiveInventoryBatch(tx, existing, {
          quantity: quantityDelta!,
          unit: confirmedUnit,
          label: batchLabel ?? null,
          producedAt,
          shelfLifeValue,
          shelfLifeUnit,
          openedShelfLifeDays,
          expiresAt,
          acquiredAt,
          openedAt,
          storageCondition,
          rawDateText,
          dateSource,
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
    } else if (confirmedAction === "consume_quantity") {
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
    } else if (confirmedAction === "adjust_quantity" && existing.batchTracked) {
      try {
        const adjusted = await adjustBatchManagedTotal(tx, existing, quantity!, confirmedUnit, "ai-confirmed");
        resource = adjusted.resource;
        batchInventory = adjusted.batchInventory;
        inventoryOperation = { kind: "batch_total_adjusted", operation: adjusted.operation };
      } catch (error) {
        if (error instanceof InventoryBatchError) throw new TaskApplicationError(error.message, error.status);
        throw error;
      }
    } else if (confirmedAction === "set_expiry" && existing.batchTracked) {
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
      if (confirmedAction === "create") {
        if (scopedEdits.brand !== undefined) values.brand = brand ?? null;
        else if (!existing.brand && brand) values.brand = brand;
        if (scopedEdits.sizeLabel !== undefined) values.sizeLabel = sizeLabel ?? null;
        else if (!existing.sizeLabel && sizeLabel) values.sizeLabel = sizeLabel;
      }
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
    for (const evidenceAsset of evidenceAssets) {
      await tx.insert(mediaAssetResourceLinks).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        mediaAssetId: evidenceAsset.id,
        resourceId: resource.id,
      }).onConflictDoNothing();
      await tx.update(mediaAssets).set({ resourceId: resource.id })
        .where(and(
          eq(mediaAssets.id, evidenceAsset.id),
          eq(mediaAssets.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        ));
    }
    const [event] = await tx
      .insert(resourceEvents)
      .values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId: resource.id,
        observationId: observation.id,
        eventType: eventType(confirmedAction, before !== null, inventoryOperation),
        summary: eventSummary(confirmedAction, resource.name, targetSpace?.pathLabel, before !== null),
        payload: {
          action: confirmedAction,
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
