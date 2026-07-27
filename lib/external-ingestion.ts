import { createHash } from "node:crypto";
import { and, eq, inArray, lt, or } from "drizzle-orm";
import { aiJobs, integrationIngestions, observations } from "@/db/schema";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";

const EXTERNAL_HASH_PATTERN = /^[0-9a-f]{64}$/;
const PROVIDER_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const CLAIM_STALE_AFTER_MS = 5 * 60_000;

export type ExternalIngestionStatus = "processing" | "imported" | "failed";
export type ExternalIngestion = typeof integrationIngestions.$inferSelect;
export type ExternalIngestionClaim = {
  claimed: boolean;
  ingestion: ExternalIngestion;
};

/**
 * Produce an irreversible, domain-separated identifier without persisting the
 * upstream message ID or its content. Length-prefixing prevents delimiter
 * ambiguity between provider-specific parts.
 */
export function hashExternalMessage(providerParts: string[]) {
  if (providerParts.length === 0 || providerParts.some((part) => typeof part !== "string")) {
    throw new Error("外部消息哈希至少需要一个字符串字段");
  }
  const hash = createHash("sha256");
  hash.update("wangwuyou/external-message/v1\0", "utf8");
  for (const part of providerParts) {
    const value = Buffer.from(part, "utf8");
    hash.update(String(value.byteLength), "ascii");
    hash.update(":", "ascii");
    hash.update(value);
  }
  return hash.digest("hex");
}

function validateProvider(provider: string) {
  const normalized = provider.trim().toLowerCase();
  if (!PROVIDER_PATTERN.test(normalized)) throw new Error("外部输入来源名称无效");
  return normalized;
}

function validateExternalHash(externalIdHash: string) {
  const normalized = externalIdHash.trim().toLowerCase();
  if (!EXTERNAL_HASH_PATTERN.test(normalized)) throw new Error("外部消息哈希无效");
  return normalized;
}

function validateSourceLabel(sourceLabel: string) {
  const normalized = sourceLabel.trim();
  if (!normalized || normalized.length > 160) throw new Error("外部输入来源标签无效");
  return normalized;
}

function validateOccurredAt(occurredAt: Date) {
  if (!(occurredAt instanceof Date) || !Number.isFinite(occurredAt.getTime())) {
    throw new Error("外部消息时间无效");
  }
  return occurredAt;
}

async function getDatabase() {
  return (await import("@/lib/db")).db;
}

/**
 * Claim one provider message exactly once. Failed claims and abandoned claims
 * older than five minutes are safely retryable; imported rows are immutable.
 */
export async function claimExternalIngestion(
  provider: string,
  externalIdHash: string,
  sourceLabel: string,
  occurredAt: Date,
): Promise<ExternalIngestionClaim> {
  const normalizedProvider = validateProvider(provider);
  const normalizedHash = validateExternalHash(externalIdHash);
  const normalizedLabel = validateSourceLabel(sourceLabel);
  const normalizedOccurredAt = validateOccurredAt(occurredAt);
  const db = await getDatabase();

  const [inserted] = await db.insert(integrationIngestions).values({
    householdId: PHASE_ZERO_HOUSEHOLD_ID,
    provider: normalizedProvider,
    externalIdHash: normalizedHash,
    sourceLabel: normalizedLabel,
    occurredAt: normalizedOccurredAt,
  }).onConflictDoNothing().returning();
  if (inserted) return { claimed: true, ingestion: inserted };

  const [existing] = await db.select().from(integrationIngestions).where(and(
    eq(integrationIngestions.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    eq(integrationIngestions.provider, normalizedProvider),
    eq(integrationIngestions.externalIdHash, normalizedHash),
  )).limit(1);
  if (!existing) throw new Error("外部输入去重状态暂不可用");
  if (existing.status === "imported") return { claimed: false, ingestion: existing };

  const now = new Date();
  const staleBefore = new Date(now.getTime() - CLAIM_STALE_AFTER_MS);
  const [reclaimed] = await db.update(integrationIngestions).set({
    sourceLabel: normalizedLabel,
    status: "processing",
    observationId: null,
    errorMessage: null,
    occurredAt: normalizedOccurredAt,
    updatedAt: now,
    completedAt: null,
  }).where(and(
    eq(integrationIngestions.id, existing.id),
    or(
      eq(integrationIngestions.status, "failed"),
      and(
        eq(integrationIngestions.status, "processing"),
        lt(integrationIngestions.updatedAt, staleBefore),
      ),
    ),
  )).returning();

  if (reclaimed) return { claimed: true, ingestion: reclaimed };
  const [current] = await db.select().from(integrationIngestions)
    .where(eq(integrationIngestions.id, existing.id)).limit(1);
  return { claimed: false, ingestion: current ?? existing };
}

export async function completeExternalIngestion(ingestionId: string, observationId: string) {
  const db = await getDatabase();
  const now = new Date();
  const [completed] = await db.update(integrationIngestions).set({
    status: "imported",
    observationId,
    errorMessage: null,
    updatedAt: now,
    completedAt: now,
  }).where(and(
    eq(integrationIngestions.id, ingestionId),
    eq(integrationIngestions.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    eq(integrationIngestions.status, "processing"),
  )).returning();
  if (completed) return completed;

  const [existing] = await db.select().from(integrationIngestions).where(and(
    eq(integrationIngestions.id, ingestionId),
    eq(integrationIngestions.householdId, PHASE_ZERO_HOUSEHOLD_ID),
  )).limit(1);
  if (existing?.status === "imported" && existing.observationId === observationId) return existing;
  throw new Error("外部输入完成状态冲突");
}

/**
 * Atomically persist a claimed external text message, create its AI job and
 * mark the provider message imported. Using one transaction closes the crash
 * window that would otherwise create duplicate observations between enqueue
 * and idempotency completion.
 */
export async function enqueueClaimedExternalTextObservation(
  ingestionId: string,
  text: string,
  source: string,
) {
  if (!text.trim() || text.length > 2_000) throw new Error("外部输入文本无效");
  const normalizedSource = source.trim();
  if (!normalizedSource || normalizedSource.length > 80) throw new Error("观测来源无效");
  const db = await getDatabase();

  return db.transaction(async (tx) => {
    const [ingestion] = await tx.select().from(integrationIngestions).where(and(
      eq(integrationIngestions.id, ingestionId),
      eq(integrationIngestions.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    )).for("update").limit(1);
    if (!ingestion) throw new Error("外部输入去重记录不存在");
    if (ingestion.status !== "processing") throw new Error("外部输入未处于可导入状态");

    const [observation] = await tx.insert(observations).values({
      householdId: PHASE_ZERO_HOUSEHOLD_ID,
      source: normalizedSource,
      rawText: text,
      observedAt: ingestion.occurredAt,
      status: "pending",
    }).returning();
    const [job] = await tx.insert(aiJobs).values({
      householdId: PHASE_ZERO_HOUSEHOLD_ID,
      observationId: observation.id,
      jobKind: "text_observation",
      payload: { source: normalizedSource },
      maxAttempts: 5,
    }).returning();
    const now = new Date();
    const [completed] = await tx.update(integrationIngestions).set({
      status: "imported",
      observationId: observation.id,
      errorMessage: null,
      updatedAt: now,
      completedAt: now,
    }).where(and(
      eq(integrationIngestions.id, ingestion.id),
      eq(integrationIngestions.status, "processing"),
    )).returning();
    if (!completed) throw new Error("外部输入完成状态冲突");
    return { ingestion: completed, observation, job };
  });
}

export function sanitizeExternalIngestionError(error: unknown) {
  const raw = error instanceof Error ? error.message : "外部输入导入失败";
  let sanitized = raw
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/(?:api[_ -]?key|token|authorization|secret)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]")
    .slice(0, 500);
  for (const secret of [
    process.env.HOME_ASSISTANT_TOKEN,
    process.env.HOME_ASSISTANT_WEBHOOK_SECRET,
    process.env.FEISHU_APP_SECRET,
  ]) {
    if (secret) sanitized = sanitized.replaceAll(secret, "[REDACTED]");
  }
  return sanitized || "外部输入导入失败";
}

export async function failExternalIngestion(ingestionId: string, error: unknown) {
  const db = await getDatabase();
  const now = new Date();
  const [failed] = await db.update(integrationIngestions).set({
    status: "failed",
    errorMessage: sanitizeExternalIngestionError(error),
    updatedAt: now,
    completedAt: now,
  }).where(and(
    eq(integrationIngestions.id, ingestionId),
    eq(integrationIngestions.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    eq(integrationIngestions.status, "processing"),
  )).returning();
  return failed ?? null;
}

export async function listExternalIngestionStatuses(provider: string, externalIdHashes: string[]) {
  const normalizedProvider = validateProvider(provider);
  const hashes = [...new Set(externalIdHashes.map(validateExternalHash))];
  if (hashes.length === 0) return new Map<string, ExternalIngestion>();
  const db = await getDatabase();
  const rows = await db.select().from(integrationIngestions).where(and(
    eq(integrationIngestions.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    eq(integrationIngestions.provider, normalizedProvider),
    inArray(integrationIngestions.externalIdHash, hashes),
  ));
  return new Map(rows.map((row) => [row.externalIdHash, row]));
}
