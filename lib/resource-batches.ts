import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { resourceBatches, resources } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { deriveInventoryState } from "@/lib/inventory-state";

export type InventoryTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type ResourceRow = typeof resources.$inferSelect;
export type ResourceBatchRow = typeof resourceBatches.$inferSelect;

export class InventoryBatchError extends Error {
  constructor(message: string, readonly status: 404 | 409 | 422 = 409) {
    super(message);
    this.name = "InventoryBatchError";
  }
}

type BatchProjectionInput = Pick<
  ResourceBatchRow,
  "id" | "quantity" | "expiresAt" | "openedAt" | "acquiredAt" | "createdAt" | "archivedAt"
>;

export type BatchAllocation = {
  batchId: string;
  beforeQuantity: number;
  quantityConsumed: number;
  afterQuantity: number;
};

const nullableBatchDateSchema = z.string().datetime({ offset: true }).nullable();

/**
 * A batch snapshot intentionally contains every field that changes inventory
 * semantics, while omitting database bookkeeping timestamps. This makes an
 * event suitable for optimistic concurrency checks and deterministic restore.
 */
export const resourceBatchSnapshotSchema = z.object({
  id: z.string().uuid(),
  resourceId: z.string().uuid(),
  label: z.string().nullable(),
  quantity: z.number().int().min(0),
  unit: z.string(),
  // Defaults keep events written before food-photo metadata was introduced
  // parseable. New snapshots always emit these fields explicitly.
  producedAt: nullableBatchDateSchema.default(null),
  shelfLifeValue: z.number().int().min(1).max(10_000).nullable().default(null),
  shelfLifeUnit: z.enum(["day", "month", "year"]).nullable().default(null),
  openedShelfLifeDays: z.number().int().min(1).max(10_000).nullable().default(null),
  expiresAt: nullableBatchDateSchema,
  acquiredAt: nullableBatchDateSchema,
  openedAt: nullableBatchDateSchema,
  storageCondition: z.string().max(500).nullable().default(null),
  rawDateText: z.string().max(2_000).nullable().default(null),
  dateSource: z.enum([
    "explicit_expiry",
    "produced_plus_shelf_life",
    "ambiguous",
    "none",
  ]).nullable().default(null),
  source: z.string(),
  archivedAt: nullableBatchDateSchema,
}).strict();

export const batchInventorySnapshotSchema = z.object({
  before: z.array(resourceBatchSnapshotSchema),
  after: z.array(resourceBatchSnapshotSchema),
}).strict().superRefine((value, context) => {
  const resourceIds = new Set<string>();
  for (const [side, snapshots] of [["before", value.before], ["after", value.after]] as const) {
    const ids = new Set<string>();
    for (const snapshot of snapshots) {
      if (ids.has(snapshot.id)) {
        context.addIssue({
          code: "custom",
          path: [side],
          message: `批次快照包含重复 ID：${snapshot.id}`,
        });
      }
      ids.add(snapshot.id);
      resourceIds.add(snapshot.resourceId);
    }
  }
  if (resourceIds.size > 1) {
    context.addIssue({
      code: "custom",
      path: [],
      message: "同一事件的批次快照不能跨物品",
    });
  }
});

export type ResourceBatchSnapshot = z.infer<typeof resourceBatchSnapshotSchema>;
export type BatchInventorySnapshot = z.infer<typeof batchInventorySnapshotSchema>;

function dateValue(value: Date | string | null) {
  if (value === null) return Number.POSITIVE_INFINITY;
  const milliseconds = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isNaN(milliseconds) ? Number.POSITIVE_INFINITY : milliseconds;
}

/**
 * First-expire-first-out. Batches without an expiry are consumed last; equal
 * expiries prefer an already-opened batch and then the oldest acquired batch.
 */
export function planBatchConsumption(
  batches: BatchProjectionInput[],
  requestedQuantity: number,
  requestedBatchId?: string,
): BatchAllocation[] {
  if (!Number.isInteger(requestedQuantity) || requestedQuantity <= 0) {
    throw new InventoryBatchError("使用数量必须是大于 0 的整数", 422);
  }

  const available = batches.filter((batch) => batch.archivedAt === null && batch.quantity > 0);
  const candidates = requestedBatchId
    ? available.filter((batch) => batch.id === requestedBatchId)
    : [...available].sort((left, right) => (
      dateValue(left.expiresAt) - dateValue(right.expiresAt)
      || dateValue(left.openedAt) - dateValue(right.openedAt)
      || dateValue(left.acquiredAt) - dateValue(right.acquiredAt)
      || dateValue(left.createdAt) - dateValue(right.createdAt)
      || left.id.localeCompare(right.id)
    ));

  if (requestedBatchId && candidates.length === 0) {
    throw new InventoryBatchError("指定批次不存在、已归档或已用完", 404);
  }
  const availableQuantity = candidates.reduce((sum, batch) => sum + batch.quantity, 0);
  if (availableQuantity < requestedQuantity) {
    const scope = requestedBatchId ? "该批次" : "当前库存";
    throw new InventoryBatchError(`${scope}不足，只有 ${availableQuantity}`, 409);
  }

  let remaining = requestedQuantity;
  const allocations: BatchAllocation[] = [];
  for (const batch of candidates) {
    if (remaining === 0) break;
    const quantityConsumed = Math.min(batch.quantity, remaining);
    allocations.push({
      batchId: batch.id,
      beforeQuantity: batch.quantity,
      quantityConsumed,
      afterQuantity: batch.quantity - quantityConsumed,
    });
    remaining -= quantityConsumed;
  }
  return allocations;
}

export function projectBatchInventory(batches: BatchProjectionInput[]) {
  const active = batches.filter((batch) => batch.archivedAt === null && batch.quantity > 0);
  const quantity = active.reduce((sum, batch) => sum + batch.quantity, 0);
  if (!Number.isSafeInteger(quantity) || quantity > 2_000_000_000) {
    throw new InventoryBatchError("批次合计数量超出系统上限", 409);
  }
  const expiryTimes = active
    .map((batch) => batch.expiresAt)
    .filter((value): value is Date => value !== null)
    .sort((left, right) => left.getTime() - right.getTime());
  return { quantity, expiresAt: expiryTimes[0] ?? null };
}

export function inventoryDeltaPreview(
  currentQuantity: number,
  delta: number,
  action: "add_quantity" | "consume_quantity",
) {
  if (!Number.isInteger(currentQuantity) || currentQuantity < 0 || !Number.isInteger(delta) || delta <= 0) {
    throw new InventoryBatchError("无法计算非法库存变化", 422);
  }
  const nextQuantity = action === "add_quantity" ? currentQuantity + delta : currentQuantity - delta;
  return {
    currentQuantity,
    delta: action === "add_quantity" ? delta : -delta,
    nextQuantity,
    sufficient: nextQuantity >= 0,
  };
}

export function snapshotBatch(batch: ResourceBatchRow) {
  return {
    id: batch.id,
    resourceId: batch.resourceId,
    label: batch.label,
    quantity: batch.quantity,
    unit: batch.unit,
    producedAt: batch.producedAt?.toISOString() ?? null,
    shelfLifeValue: batch.shelfLifeValue ?? null,
    shelfLifeUnit: (batch.shelfLifeUnit ?? null) as ResourceBatchSnapshot["shelfLifeUnit"],
    openedShelfLifeDays: batch.openedShelfLifeDays ?? null,
    expiresAt: batch.expiresAt?.toISOString() ?? null,
    acquiredAt: batch.acquiredAt?.toISOString() ?? null,
    openedAt: batch.openedAt?.toISOString() ?? null,
    storageCondition: batch.storageCondition ?? null,
    rawDateText: batch.rawDateText ?? null,
    dateSource: (batch.dateSource ?? null) as ResourceBatchSnapshot["dateSource"],
    source: batch.source,
    archivedAt: batch.archivedAt?.toISOString() ?? null,
  };
}

function orderedBatchSnapshots(snapshots: ResourceBatchSnapshot[]) {
  return [...snapshots].sort((left, right) => left.id.localeCompare(right.id));
}

export function snapshotBatchSet(batches: ResourceBatchRow[]): ResourceBatchSnapshot[] {
  return orderedBatchSnapshots(batches.map(snapshotBatch));
}

export function batchSnapshotSetMatches(
  snapshots: ResourceBatchSnapshot[],
  batches: ResourceBatchRow[],
) {
  return JSON.stringify(orderedBatchSnapshots(snapshots)) === JSON.stringify(snapshotBatchSet(batches));
}

function dateFromSnapshot(value: string | null) {
  return value ? new Date(value) : null;
}

function batchValuesFromSnapshot(snapshot: ResourceBatchSnapshot) {
  return {
    label: snapshot.label,
    quantity: snapshot.quantity,
    unit: snapshot.unit,
    producedAt: dateFromSnapshot(snapshot.producedAt),
    shelfLifeValue: snapshot.shelfLifeValue,
    shelfLifeUnit: snapshot.shelfLifeUnit,
    openedShelfLifeDays: snapshot.openedShelfLifeDays,
    expiresAt: dateFromSnapshot(snapshot.expiresAt),
    acquiredAt: dateFromSnapshot(snapshot.acquiredAt),
    openedAt: dateFromSnapshot(snapshot.openedAt),
    storageCondition: snapshot.storageCondition,
    rawDateText: snapshot.rawDateText,
    dateSource: snapshot.dateSource,
    source: snapshot.source,
    archivedAt: dateFromSnapshot(snapshot.archivedAt),
  };
}

export async function lockInventoryResource(tx: InventoryTransaction, resourceId: string) {
  const [resource] = await tx.select().from(resources).where(and(
    eq(resources.id, resourceId),
    eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    isNull(resources.archivedAt),
  )).for("update").limit(1);
  if (!resource) throw new InventoryBatchError("物品不存在或已归档", 404);
  return resource;
}

export async function lockResourceBatches(tx: InventoryTransaction, resourceId: string) {
  const batches = await lockAllResourceBatches(tx, resourceId);
  return batches.filter((batch) => batch.archivedAt === null);
}

export async function lockAllResourceBatches(tx: InventoryTransaction, resourceId: string) {
  return tx.select().from(resourceBatches).where(and(
    eq(resourceBatches.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    eq(resourceBatches.resourceId, resourceId),
  )).for("update");
}

/**
 * Restore the complete batch set only when it still exactly matches the
 * event's expected `after` snapshot. Rows introduced by the event are removed;
 * rows that existed before are restored (or recreated defensively).
 */
export async function restoreResourceBatchSnapshotSet(
  tx: InventoryTransaction,
  resourceId: string,
  beforeSnapshots: ResourceBatchSnapshot[],
  expectedAfterSnapshots: ResourceBatchSnapshot[],
) {
  const parsed = batchInventorySnapshotSchema.safeParse({
    before: beforeSnapshots,
    after: expectedAfterSnapshots,
  });
  if (!parsed.success) throw new InventoryBatchError("批次事件快照无效，无法安全撤销", 409);
  const before = orderedBatchSnapshots(parsed.data.before);
  const expectedAfter = orderedBatchSnapshots(parsed.data.after);
  if ([...before, ...expectedAfter].some((snapshot) => snapshot.resourceId !== resourceId)) {
    throw new InventoryBatchError("批次事件快照与物品不匹配，无法安全撤销", 409);
  }

  const current = await lockAllResourceBatches(tx, resourceId);
  if (!batchSnapshotSetMatches(expectedAfter, current)) {
    throw new InventoryBatchError("当前批次状态与事件结果不一致，无法安全撤销", 409);
  }

  const now = new Date();
  const beforeById = new Map(before.map((snapshot) => [snapshot.id, snapshot]));
  const currentById = new Map(current.map((batch) => [batch.id, batch]));

  for (const batch of current) {
    if (beforeById.has(batch.id)) continue;
    await tx.delete(resourceBatches).where(and(
      eq(resourceBatches.id, batch.id),
      eq(resourceBatches.resourceId, resourceId),
      eq(resourceBatches.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    ));
  }

  for (const snapshot of before) {
    const values = batchValuesFromSnapshot(snapshot);
    if (currentById.has(snapshot.id)) {
      await tx.update(resourceBatches).set({ ...values, updatedAt: now }).where(and(
        eq(resourceBatches.id, snapshot.id),
        eq(resourceBatches.resourceId, resourceId),
        eq(resourceBatches.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      ));
    } else {
      await tx.insert(resourceBatches).values({
        id: snapshot.id,
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        resourceId,
        ...values,
        updatedAt: now,
      });
    }
  }

  const restored = await lockAllResourceBatches(tx, resourceId);
  if (!batchSnapshotSetMatches(before, restored)) {
    throw new InventoryBatchError("批次快照未能完整恢复，已取消撤销", 409);
  }
  return restored;
}

async function updateResourceProjection(
  tx: InventoryTransaction,
  resource: ResourceRow,
  batches: ResourceBatchRow[],
  extra: Partial<typeof resources.$inferInsert> = {},
) {
  const projection = projectBatchInventory(batches);
  const [updated] = await tx.update(resources).set({
    ...extra,
    batchTracked: true,
    quantity: projection.quantity,
    expiresAt: projection.expiresAt,
    state: deriveInventoryState(projection.quantity, undefined, resource.state),
    updatedAt: new Date(),
  }).where(and(
    eq(resources.id, resource.id),
    eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
  )).returning();
  return updated;
}

function assertUnit(resource: ResourceRow, requestedUnit?: string | null) {
  if (requestedUnit && requestedUnit !== resource.unit) {
    throw new InventoryBatchError(`单位不一致：该物品使用“${resource.unit}”，不能以“${requestedUnit}”记录批次`, 409);
  }
}

function assertBatchDates(
  producedAt?: Date | null,
  expiresAt?: Date | null,
  acquiredAt?: Date | null,
  openedAt?: Date | null,
) {
  if (producedAt && expiresAt && expiresAt.getTime() < producedAt.getTime()) {
    throw new InventoryBatchError("到期时间不能早于生产时间", 422);
  }
  if (producedAt && acquiredAt && acquiredAt.getTime() < producedAt.getTime()) {
    throw new InventoryBatchError("购入时间不能早于生产时间", 422);
  }
  if (producedAt && openedAt && openedAt.getTime() < producedAt.getTime()) {
    throw new InventoryBatchError("开封时间不能早于生产时间", 422);
  }
  if (acquiredAt && openedAt && openedAt.getTime() < acquiredAt.getTime()) {
    throw new InventoryBatchError("开封时间不能早于购入时间", 422);
  }
}

function assertShelfLife(
  shelfLifeValue?: number | null,
  shelfLifeUnit?: string | null,
) {
  if ((shelfLifeValue === null || shelfLifeValue === undefined) !== (shelfLifeUnit === null || shelfLifeUnit === undefined)) {
    throw new InventoryBatchError("保质期数值与单位必须同时填写或同时清除", 422);
  }
  if (shelfLifeValue !== null && shelfLifeValue !== undefined && (
    !Number.isInteger(shelfLifeValue) || shelfLifeValue < 1 || shelfLifeValue > 10_000
  )) {
    throw new InventoryBatchError("保质期数值必须是 1 到 10000 的整数", 422);
  }
  if (shelfLifeUnit !== null && shelfLifeUnit !== undefined && !["day", "month", "year"].includes(shelfLifeUnit)) {
    throw new InventoryBatchError("保质期单位仅支持日、月或年", 422);
  }
}

export type ReceiveBatchInput = {
  quantity: number;
  unit?: string | null;
  label?: string | null;
  producedAt?: Date | null;
  shelfLifeValue?: number | null;
  shelfLifeUnit?: "day" | "month" | "year" | null;
  openedShelfLifeDays?: number | null;
  expiresAt?: Date | null;
  acquiredAt?: Date | null;
  openedAt?: Date | null;
  storageCondition?: string | null;
  rawDateText?: string | null;
  dateSource?: "explicit_expiry" | "produced_plus_shelf_life" | "ambiguous" | "none" | null;
  replaceUnbatchedQuantity?: boolean;
};

export async function receiveInventoryBatch(
  tx: InventoryTransaction,
  lockedResource: ResourceRow,
  input: ReceiveBatchInput,
  source = "manual",
) {
  if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
    throw new InventoryBatchError("入库数量必须是大于 0 的整数", 422);
  }
  assertUnit(lockedResource, input.unit);
  assertShelfLife(input.shelfLifeValue, input.shelfLifeUnit);
  assertBatchDates(input.producedAt, input.expiresAt, input.acquiredAt, input.openedAt);

  const beforeAllBatches = await lockAllResourceBatches(tx, lockedResource.id);
  const beforeBatches = beforeAllBatches.filter((batch) => batch.archivedAt === null);
  let initialBatch: ResourceBatchRow | null = null;
  if (!lockedResource.batchTracked && !input.replaceUnbatchedQuantity && lockedResource.quantity > 0) {
    [initialBatch] = await tx.insert(resourceBatches).values({
      householdId: PHASE_ZERO_HOUSEHOLD_ID,
      resourceId: lockedResource.id,
      label: "期初库存（自动迁移）",
      quantity: lockedResource.quantity,
      unit: lockedResource.unit,
      expiresAt: lockedResource.expiresAt,
      acquiredAt: lockedResource.acquiredAt,
      source: "system-migration",
    }).returning();
  }

  const [batch] = await tx.insert(resourceBatches).values({
    householdId: PHASE_ZERO_HOUSEHOLD_ID,
    resourceId: lockedResource.id,
    label: input.label ?? null,
    quantity: input.quantity,
    unit: lockedResource.unit,
    producedAt: input.producedAt ?? null,
    shelfLifeValue: input.shelfLifeValue ?? null,
    shelfLifeUnit: input.shelfLifeUnit ?? null,
    openedShelfLifeDays: input.openedShelfLifeDays ?? null,
    expiresAt: input.expiresAt ?? null,
    acquiredAt: input.acquiredAt ?? null,
    openedAt: input.openedAt ?? null,
    storageCondition: input.storageCondition ?? null,
    rawDateText: input.rawDateText ?? null,
    dateSource: input.dateSource ?? null,
    source,
  }).returning();
  const afterBatches = [...beforeBatches, ...(initialBatch ? [initialBatch] : []), batch];
  const resource = await updateResourceProjection(tx, lockedResource, afterBatches, {
    lastConfirmedAt: new Date(),
  });
  const afterAllBatches = await lockAllResourceBatches(tx, lockedResource.id);
  return {
    resource,
    batch,
    initialBatch,
    beforeBatches,
    afterBatches,
    batchInventory: {
      before: snapshotBatchSet(beforeAllBatches),
      after: snapshotBatchSet(afterAllBatches),
    },
  };
}

export type ConsumeBatchInput = {
  quantity: number;
  unit?: string | null;
  batchId?: string;
  usedAt?: Date;
  recordUsage?: boolean;
};

export async function consumeInventoryBatches(
  tx: InventoryTransaction,
  lockedResource: ResourceRow,
  input: ConsumeBatchInput,
  source = "manual",
) {
  assertUnit(lockedResource, input.unit);
  const beforeAllBatches = await lockAllResourceBatches(tx, lockedResource.id);
  let batches = beforeAllBatches.filter((batch) => batch.archivedAt === null);
  let initialBatch: ResourceBatchRow | null = null;
  if (!lockedResource.batchTracked && lockedResource.quantity > 0) {
    [initialBatch] = await tx.insert(resourceBatches).values({
      householdId: PHASE_ZERO_HOUSEHOLD_ID,
      resourceId: lockedResource.id,
      label: "期初库存（自动迁移）",
      quantity: lockedResource.quantity,
      unit: lockedResource.unit,
      expiresAt: lockedResource.expiresAt,
      acquiredAt: lockedResource.acquiredAt,
      source: "system-migration",
    }).returning();
    batches = [initialBatch];
  }

  const allocations = planBatchConsumption(batches, input.quantity, input.batchId);
  const byId = new Map(batches.map((batch) => [batch.id, batch]));
  const changedBatches: Array<{ before: ReturnType<typeof snapshotBatch>; after: ReturnType<typeof snapshotBatch> }> = [];
  for (const allocation of allocations) {
    const before = byId.get(allocation.batchId)!;
    const [after] = await tx.update(resourceBatches).set({
      quantity: allocation.afterQuantity,
      updatedAt: new Date(),
    }).where(and(
      eq(resourceBatches.id, allocation.batchId),
      eq(resourceBatches.resourceId, lockedResource.id),
      eq(resourceBatches.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      isNull(resourceBatches.archivedAt),
    )).returning();
    byId.set(after.id, after);
    changedBatches.push({ before: snapshotBatch(before), after: snapshotBatch(after) });
  }

  const recordUsage = input.recordUsage ?? true;
  const usedAt = input.usedAt ?? new Date();
  const resource = await updateResourceProjection(tx, lockedResource, [...byId.values()], recordUsage ? {
    lastUsedAt: usedAt,
    useCount: lockedResource.useCount + 1,
    lastConfirmedAt: usedAt,
  } : { lastConfirmedAt: usedAt });
  const afterAllBatches = await lockAllResourceBatches(tx, lockedResource.id);
  return {
    resource,
    allocations,
    changedBatches,
    initialBatch,
    source,
    batchInventory: {
      before: snapshotBatchSet(beforeAllBatches),
      after: snapshotBatchSet(afterAllBatches),
    },
  };
}

export async function adjustBatchManagedTotal(
  tx: InventoryTransaction,
  lockedResource: ResourceRow,
  desiredQuantity: number,
  unit?: string | null,
  source = "ai-confirmed",
) {
  if (!lockedResource.batchTracked) {
    throw new InventoryBatchError("该物品尚未启用批次管理", 409);
  }
  assertUnit(lockedResource, unit);
  if (desiredQuantity === lockedResource.quantity) {
    const beforeAllBatches = await lockAllResourceBatches(tx, lockedResource.id);
    const batches = beforeAllBatches.filter((batch) => batch.archivedAt === null);
    const resource = await updateResourceProjection(tx, lockedResource, batches, { lastConfirmedAt: new Date() });
    const afterAllBatches = await lockAllResourceBatches(tx, lockedResource.id);
    return {
      resource,
      operation: "none" as const,
      batchResult: null,
      batchInventory: {
        before: snapshotBatchSet(beforeAllBatches),
        after: snapshotBatchSet(afterAllBatches),
      },
    };
  }
  if (desiredQuantity > lockedResource.quantity) {
    const batchResult = await receiveInventoryBatch(tx, lockedResource, {
      quantity: desiredQuantity - lockedResource.quantity,
      unit,
      label: "数量校准增加",
    }, source);
    return {
      resource: batchResult.resource,
      operation: "add" as const,
      batchResult,
      batchInventory: batchResult.batchInventory,
    };
  }
  const batchResult = await consumeInventoryBatches(tx, lockedResource, {
    quantity: lockedResource.quantity - desiredQuantity,
    unit,
    recordUsage: false,
  }, source);
  return {
    resource: batchResult.resource,
    operation: "subtract" as const,
    batchResult,
    batchInventory: batchResult.batchInventory,
  };
}

export async function updateInventoryBatch(
  tx: InventoryTransaction,
  lockedResource: ResourceRow,
  batchId: string,
  input: Partial<Pick<
    ResourceBatchRow,
    | "quantity"
    | "unit"
    | "label"
    | "producedAt"
    | "shelfLifeValue"
    | "shelfLifeUnit"
    | "openedShelfLifeDays"
    | "expiresAt"
    | "acquiredAt"
    | "openedAt"
    | "storageCondition"
    | "rawDateText"
    | "dateSource"
  >>,
) {
  const beforeAllBatches = await lockAllResourceBatches(tx, lockedResource.id);
  const batches = beforeAllBatches.filter((batch) => batch.archivedAt === null);
  const current = batches.find((batch) => batch.id === batchId);
  if (!current) throw new InventoryBatchError("批次不存在或已归档", 404);
  assertUnit(lockedResource, input.unit);
  const producedAt = input.producedAt === undefined ? current.producedAt : input.producedAt;
  const expiresAt = input.expiresAt === undefined ? current.expiresAt : input.expiresAt;
  const acquiredAt = input.acquiredAt === undefined ? current.acquiredAt : input.acquiredAt;
  const openedAt = input.openedAt === undefined ? current.openedAt : input.openedAt;
  const shelfLifeValue = input.shelfLifeValue === undefined ? current.shelfLifeValue : input.shelfLifeValue;
  const shelfLifeUnit = input.shelfLifeUnit === undefined ? current.shelfLifeUnit : input.shelfLifeUnit;
  assertShelfLife(shelfLifeValue, shelfLifeUnit);
  assertBatchDates(producedAt, expiresAt, acquiredAt, openedAt);
  const [batch] = await tx.update(resourceBatches).set({
    ...input,
    unit: lockedResource.unit,
    updatedAt: new Date(),
  }).where(and(
    eq(resourceBatches.id, current.id),
    eq(resourceBatches.resourceId, lockedResource.id),
    eq(resourceBatches.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    isNull(resourceBatches.archivedAt),
  )).returning();
  const nextBatches = batches.map((candidate) => candidate.id === batch.id ? batch : candidate);
  const resource = await updateResourceProjection(tx, lockedResource, nextBatches, { lastConfirmedAt: new Date() });
  const afterAllBatches = await lockAllResourceBatches(tx, lockedResource.id);
  return {
    resource,
    beforeBatch: current,
    batch,
    batchInventory: {
      before: snapshotBatchSet(beforeAllBatches),
      after: snapshotBatchSet(afterAllBatches),
    },
  };
}

export async function archiveInventoryBatch(
  tx: InventoryTransaction,
  lockedResource: ResourceRow,
  batchId: string,
) {
  const beforeAllBatches = await lockAllResourceBatches(tx, lockedResource.id);
  const batches = beforeAllBatches.filter((batch) => batch.archivedAt === null);
  const current = batches.find((batch) => batch.id === batchId);
  if (!current) throw new InventoryBatchError("批次不存在或已归档", 404);
  const now = new Date();
  const [batch] = await tx.update(resourceBatches).set({ archivedAt: now, updatedAt: now }).where(and(
    eq(resourceBatches.id, current.id),
    eq(resourceBatches.resourceId, lockedResource.id),
    eq(resourceBatches.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    isNull(resourceBatches.archivedAt),
  )).returning();
  const nextBatches = batches.map((candidate) => candidate.id === batch.id ? batch : candidate);
  const resource = await updateResourceProjection(tx, lockedResource, nextBatches, { lastConfirmedAt: now });
  const afterAllBatches = await lockAllResourceBatches(tx, lockedResource.id);
  return {
    resource,
    beforeBatch: current,
    batch,
    batchInventory: {
      before: snapshotBatchSet(beforeAllBatches),
      after: snapshotBatchSet(afterAllBatches),
    },
  };
}

export async function setOnlyActiveBatchExpiry(
  tx: InventoryTransaction,
  lockedResource: ResourceRow,
  expiresAt: Date | null,
) {
  const batches = await lockResourceBatches(tx, lockedResource.id);
  const nonempty = batches.filter((batch) => batch.quantity > 0);
  if (nonempty.length !== 1) {
    throw new InventoryBatchError("该物品有多个有库存的批次，请指定批次后再修改到期日", 422);
  }
  return updateInventoryBatch(tx, lockedResource, nonempty[0].id, { expiresAt });
}
