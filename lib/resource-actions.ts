import { z } from "zod";
import { resources } from "@/db/schema";

const noteSchema = z.string().trim().max(500, "备注最多 500 个字符").optional();

export const foundRequestSchema = z.object({
  confidence: z.number().int().min(0).max(100).default(100),
  note: noteSchema,
}).strict();

export const locationIssueRequestSchema = z.object({
  note: noteSchema,
}).strict();

export const expiryActionRequestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("used"),
    quantityUsed: z.number().int().min(1).max(1_000_000).default(1),
    note: noteSchema,
  }).strict(),
  z.object({
    action: z.literal("discarded"),
    note: noteSchema,
  }).strict(),
  z.object({
    action: z.literal("snooze"),
    snoozeDays: z.number().int().min(1).max(365).default(7),
    note: noteSchema,
  }).strict(),
  z.object({
    action: z.literal("wrong_date"),
    expiresAt: z.union([
      z.string().trim().refine((value) => !Number.isNaN(Date.parse(value)), "日期格式无效")
        .transform((value) => new Date(value)),
      z.null(),
    ]),
    note: noteSchema,
  }).strict(),
]);

const nullableIsoDateSchema = z.string().datetime({ offset: true }).nullable();

export const resourceSnapshotSchema = z.object({
  id: z.string().uuid(),
  currentSpaceId: z.string().uuid().nullable(),
  name: z.string(),
  category: z.string().nullable(),
  quantity: z.number().int(),
  unit: z.string(),
  state: z.string(),
  confidence: z.number().int(),
  lastConfirmedAt: nullableIsoDateSchema,
  expiresAt: nullableIsoDateSchema,
  purchasePriceCents: z.number().int().nullable(),
  estimatedValueCents: z.number().int().nullable(),
  currency: z.string(),
  acquiredAt: nullableIsoDateSchema,
  lastUsedAt: nullableIsoDateSchema,
  useCount: z.number().int(),
  sizeLabel: z.string().nullable(),
  notes: z.string().nullable(),
  tags: z.array(z.string()),
  minStock: z.number().int(),
  batchTracked: z.boolean().default(false),
  archivedAt: nullableIsoDateSchema,
}).strict();

export type ResourceSnapshot = z.infer<typeof resourceSnapshotSchema>;
export type ResourceRow = typeof resources.$inferSelect;

function toIsoString(value: Date | null) {
  return value?.toISOString() ?? null;
}

export function snapshotResource(resource: ResourceRow): ResourceSnapshot {
  return {
    id: resource.id,
    currentSpaceId: resource.currentSpaceId,
    name: resource.name,
    category: resource.category,
    quantity: resource.quantity,
    unit: resource.unit,
    state: resource.state,
    confidence: resource.confidence,
    lastConfirmedAt: toIsoString(resource.lastConfirmedAt),
    expiresAt: toIsoString(resource.expiresAt),
    purchasePriceCents: resource.purchasePriceCents,
    estimatedValueCents: resource.estimatedValueCents,
    currency: resource.currency,
    acquiredAt: toIsoString(resource.acquiredAt),
    lastUsedAt: toIsoString(resource.lastUsedAt),
    useCount: resource.useCount,
    sizeLabel: resource.sizeLabel,
    notes: resource.notes,
    tags: resource.tags,
    minStock: resource.minStock,
    batchTracked: resource.batchTracked,
    archivedAt: toIsoString(resource.archivedAt),
  };
}

export function snapshotMatchesResource(snapshot: ResourceSnapshot, resource: ResourceRow) {
  return JSON.stringify(snapshot) === JSON.stringify(snapshotResource(resource));
}

export function valuesFromSnapshot(snapshot: ResourceSnapshot): Partial<typeof resources.$inferInsert> {
  return {
    currentSpaceId: snapshot.currentSpaceId,
    name: snapshot.name,
    category: snapshot.category,
    quantity: snapshot.quantity,
    unit: snapshot.unit,
    state: snapshot.state,
    confidence: snapshot.confidence,
    lastConfirmedAt: snapshot.lastConfirmedAt ? new Date(snapshot.lastConfirmedAt) : null,
    expiresAt: snapshot.expiresAt ? new Date(snapshot.expiresAt) : null,
    purchasePriceCents: snapshot.purchasePriceCents,
    estimatedValueCents: snapshot.estimatedValueCents,
    currency: snapshot.currency,
    acquiredAt: snapshot.acquiredAt ? new Date(snapshot.acquiredAt) : null,
    lastUsedAt: snapshot.lastUsedAt ? new Date(snapshot.lastUsedAt) : null,
    useCount: snapshot.useCount,
    sizeLabel: snapshot.sizeLabel,
    notes: snapshot.notes,
    tags: snapshot.tags,
    minStock: snapshot.minStock,
    batchTracked: snapshot.batchTracked,
    archivedAt: snapshot.archivedAt ? new Date(snapshot.archivedAt) : null,
  };
}

export const undoableEventTypes = [
  "created",
  "moved",
  "updated",
  "quantity",
  "expiry",
  "batch_received",
  "batch_consumed",
  "batch_updated",
  "batch_archived",
] as const;
export type UndoableEventType = typeof undoableEventTypes[number];

export function isUndoableEventType(value: string): value is UndoableEventType {
  return (undoableEventTypes as readonly string[]).includes(value);
}

const batchMutationEventTypes = new Set([
  "batch_received",
  "batch_consumed",
  "batch_updated",
  "batch_archived",
]);

/**
 * Legacy events can be labelled as ordinary quantity/expiry changes even when
 * the resource was batch-managed. Those events must not fall back to restoring
 * only the resource row because that would break the batch projection.
 */
export function requiresBatchInventorySnapshot(
  eventType: string,
  beforeBatchTracked: boolean,
  afterBatchTracked: boolean,
  action: string | null = null,
) {
  if (batchMutationEventTypes.has(eventType)) return true;
  if (!beforeBatchTracked && !afterBatchTracked) return false;
  if (eventType === "quantity") return true;
  if (eventType === "expiry") return action !== "snooze";
  return false;
}

type ExpiryReminderEvent = {
  id: string;
  resourceId: string | null;
  eventType: string;
  payload: unknown;
  occurredAt: Date | string;
  createdAt: Date | string;
};

function objectPayload(payload: unknown): Record<string, unknown> | null {
  return payload !== null && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : null;
}

function timeValue(value: Date | string) {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

export function effectiveExpirySnoozes(events: ExpiryReminderEvent[], now = new Date()) {
  const undoneEventIds = new Set<string>();
  for (const event of events) {
    if (event.eventType !== "undo") continue;
    const undoneEventId = objectPayload(event.payload)?.undoneEventId;
    if (typeof undoneEventId === "string") undoneEventIds.add(undoneEventId);
  }

  const latestExpirySeen = new Set<string>();
  const snoozedUntilByResource = new Map<string, Date>();
  const ordered = [...events].sort((left, right) => {
    const occurredDifference = timeValue(right.occurredAt) - timeValue(left.occurredAt);
    return occurredDifference || timeValue(right.createdAt) - timeValue(left.createdAt);
  });
  for (const event of ordered) {
    if (event.eventType !== "expiry" || !event.resourceId || undoneEventIds.has(event.id)) continue;
    if (latestExpirySeen.has(event.resourceId)) continue;
    latestExpirySeen.add(event.resourceId);

    const payload = objectPayload(event.payload);
    if (payload?.action !== "snooze" || typeof payload.snoozedUntil !== "string") continue;
    const snoozedUntil = new Date(payload.snoozedUntil);
    if (!Number.isNaN(snoozedUntil.getTime()) && snoozedUntil.getTime() > now.getTime()) {
      snoozedUntilByResource.set(event.resourceId, snoozedUntil);
    }
  }
  return snoozedUntilByResource;
}

export function uniqueResourceMatch<T>(matches: T[]) {
  if (matches.length > 1) return { resource: null, ambiguous: true } as const;
  return { resource: matches[0] ?? null, ambiguous: false } as const;
}
