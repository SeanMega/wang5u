import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { resourceEvents, resources, spaces } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { householdStructureLockQuery } from "@/lib/household-lock";
import {
  isUndoableEventType,
  requiresBatchInventorySnapshot,
  resourceSnapshotSchema,
  snapshotMatchesResource,
  snapshotResource,
  valuesFromSnapshot,
} from "@/lib/resource-actions";
import {
  batchInventorySnapshotSchema,
  InventoryBatchError,
  projectBatchInventory,
  restoreResourceBatchSnapshotSet,
  type BatchInventorySnapshot,
} from "@/lib/resource-batches";

export class UndoEventError extends Error {
  constructor(message: string, readonly status: 404 | 409) {
    super(message);
    this.name = "UndoEventError";
  }
}

const snapshotPayloadSchema = z.object({
  before: resourceSnapshotSchema,
  after: resourceSnapshotSchema,
}).passthrough();

const legacyMovePayloadSchema = z.object({
  fromSpaceId: z.string().uuid().nullable(),
  toSpaceId: z.string().uuid().nullable(),
}).passthrough();

const observationMovePayloadSchema = z.object({
  before: z.object({ currentSpaceId: z.string().uuid().nullable() }).passthrough(),
  after: z.object({ currentSpaceId: z.string().uuid().nullable() }).passthrough(),
}).passthrough();

const batchInventoryPayloadSchema = z.object({
  batchInventory: batchInventorySnapshotSchema,
}).passthrough();

function payloadAction(payload: unknown) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const action = (payload as Record<string, unknown>).action;
  return typeof action === "string" ? action : null;
}

function assertRestoredBatchProjection(
  snapshot: z.infer<typeof resourceSnapshotSchema>,
  batches: Awaited<ReturnType<typeof restoreResourceBatchSnapshotSet>>,
) {
  if (!snapshot.batchTracked) return;
  const projection = projectBatchInventory(batches);
  const projectedExpiry = projection.expiresAt?.toISOString() ?? null;
  if (projection.quantity !== snapshot.quantity || projectedExpiry !== snapshot.expiresAt) {
    throw new UndoEventError("事件的资源与批次快照投影不一致，无法安全撤销", 409);
  }
}

async function assertRestorableSpace(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  spaceId: string | null,
) {
  if (!spaceId) return;
  const [space] = await tx.select({ id: spaces.id }).from(spaces).where(and(
    eq(spaces.id, spaceId),
    eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    isNull(spaces.archivedAt),
  )).limit(1);
  if (!space) throw new UndoEventError("原存放空间已不存在或已归档，无法安全撤销", 409);
}

export async function undoResourceEvent(eventId: string) {
  return db.transaction(async (tx) => {
    await tx.execute(householdStructureLockQuery());
    const [target] = await tx.select().from(resourceEvents).where(and(
      eq(resourceEvents.id, eventId),
      eq(resourceEvents.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    )).for("update").limit(1);
    if (!target) throw new UndoEventError("事件不存在", 404);
    if (!target.resourceId) throw new UndoEventError("该事件没有关联物品，无法撤销", 409);
    if (!isUndoableEventType(target.eventType)) {
      throw new UndoEventError("该类事件不支持撤销", 409);
    }

    const [current] = await tx.select().from(resources).where(and(
      eq(resources.id, target.resourceId),
      eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    )).for("update").limit(1);
    if (!current) throw new UndoEventError("关联物品已不存在，无法撤销", 409);

    const [latest] = await tx.select({ id: resourceEvents.id }).from(resourceEvents).where(and(
      eq(resourceEvents.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      eq(resourceEvents.resourceId, current.id),
    )).orderBy(desc(resourceEvents.createdAt)).limit(1);
    if (!latest || latest.id !== target.id) {
      throw new UndoEventError("该事件之后已有新的变化，请刷新后再处理", 409);
    }

    const beforeUndo = snapshotResource(current);
    const now = new Date();
    let resource: typeof resources.$inferSelect;
    let restoredBatchInventory: BatchInventorySnapshot | null = null;

    if (target.eventType === "created") {
      if (current.archivedAt) throw new UndoEventError("物品已归档，无法再次撤销新增操作", 409);
      [resource] = await tx.update(resources).set({
        archivedAt: now,
        updatedAt: now,
      }).where(and(
        eq(resources.id, current.id),
        eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      )).returning();
    } else {
      const snapshotPayload = snapshotPayloadSchema.safeParse(target.payload);
      if (snapshotPayload.success) {
        if (!snapshotMatchesResource(snapshotPayload.data.after, current)) {
          throw new UndoEventError("当前物品状态与事件结果不一致，无法安全撤销", 409);
        }
        const parsedBatchPayload = batchInventoryPayloadSchema.safeParse(target.payload);
        const batchInventoryRequired = requiresBatchInventorySnapshot(
          target.eventType,
          snapshotPayload.data.before.batchTracked,
          snapshotPayload.data.after.batchTracked,
          payloadAction(target.payload),
        );
        if (batchInventoryRequired && !parsedBatchPayload.success) {
          throw new UndoEventError("该旧事件缺少安全撤销所需的完整批次快照", 409);
        }
        if (parsedBatchPayload.success) {
          try {
            const restoredBatches = await restoreResourceBatchSnapshotSet(
              tx,
              current.id,
              parsedBatchPayload.data.batchInventory.before,
              parsedBatchPayload.data.batchInventory.after,
            );
            assertRestoredBatchProjection(snapshotPayload.data.before, restoredBatches);
            restoredBatchInventory = parsedBatchPayload.data.batchInventory;
          } catch (error) {
            if (error instanceof UndoEventError) throw error;
            if (error instanceof InventoryBatchError) {
              throw new UndoEventError(error.message, 409);
            }
            throw error;
          }
        }
        await assertRestorableSpace(tx, snapshotPayload.data.before.currentSpaceId);
        [resource] = await tx.update(resources).set({
          ...valuesFromSnapshot(snapshotPayload.data.before),
          updatedAt: now,
        }).where(and(
          eq(resources.id, current.id),
          eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        )).returning();
        if (!snapshotMatchesResource(snapshotPayload.data.before, resource)) {
          throw new UndoEventError("物品状态未能完整恢复，已取消撤销", 409);
        }
      } else if (target.eventType === "moved") {
        const observationPayload = observationMovePayloadSchema.safeParse(target.payload);
        const legacyPayload = legacyMovePayloadSchema.safeParse(target.payload);
        const fromSpaceId = observationPayload.success
          ? observationPayload.data.before.currentSpaceId
          : legacyPayload.success ? legacyPayload.data.fromSpaceId : undefined;
        const toSpaceId = observationPayload.success
          ? observationPayload.data.after.currentSpaceId
          : legacyPayload.success ? legacyPayload.data.toSpaceId : undefined;
        if (fromSpaceId === undefined || toSpaceId === undefined) {
          throw new UndoEventError("该移动事件缺少安全撤销所需的位置快照", 409);
        }
        if (current.currentSpaceId !== toSpaceId) {
          throw new UndoEventError("当前位置与移动事件结果不一致，无法安全撤销", 409);
        }
        await assertRestorableSpace(tx, fromSpaceId);
        [resource] = await tx.update(resources).set({
          currentSpaceId: fromSpaceId,
          updatedAt: now,
        }).where(and(
          eq(resources.id, current.id),
          eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        )).returning();
      } else {
        throw new UndoEventError("该旧事件缺少安全撤销所需的状态快照", 409);
      }
    }

    const afterUndo = snapshotResource(resource);
    const [compensationEvent] = await tx.insert(resourceEvents).values({
      householdId: PHASE_ZERO_HOUSEHOLD_ID,
      resourceId: resource.id,
      eventType: "undo",
      summary: `已撤销：${target.summary}`,
      payload: {
        undoneEventId: target.id,
        undoneEventType: target.eventType,
        before: beforeUndo,
        after: afterUndo,
        batchInventory: restoredBatchInventory ? {
          before: restoredBatchInventory.after,
          after: restoredBatchInventory.before,
        } : null,
      },
      source: "manual",
      occurredAt: now,
    }).returning();

    return {
      resource,
      event: compensationEvent,
      undoneEvent: target,
      message: "已通过补偿事件撤销该变化，原历史仍完整保留",
    };
  });
}
