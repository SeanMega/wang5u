import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  lt,
  lte,
  or,
} from "drizzle-orm";
import { z } from "zod";
import {
  aiJobs,
  confirmationTasks,
  mediaAssets,
  observations,
  resources,
  spaces,
} from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { prepareImageInventoryCandidate } from "@/lib/image-inventory";
import { readStoredMedia } from "@/lib/media";
import {
  isMiniMaxConfigured,
  parseHouseholdInventoryImage,
  parseHouseholdObservation,
  type ImageInventoryResult,
  type ParsedObservation,
} from "@/lib/minimax";

const DEFAULT_MAX_ATTEMPTS = 5;
const LEASE_DURATION_MS = 3 * 60_000;
const MAX_MANUAL_RETRIES = 20;

const imagePayloadSchema = z.object({
  context: z.string().trim().max(500).optional(),
  targetSpaceId: z.string().uuid().optional(),
  dateMediaAssetId: z.string().uuid().optional(),
}).strict();

export type AiJobStatus = "pending" | "processing" | "retry_wait" | "blocked" | "failed" | "succeeded";
export type AiJobKind = "text_observation" | "image_inventory";

type ClaimedAiJob = typeof aiJobs.$inferSelect & {
  status: "processing";
  leaseToken: string;
  leaseExpiresAt: Date;
};

export type AiJobRunResult = {
  claimed: boolean;
  jobId?: string;
  status?: AiJobStatus;
  result?: Record<string, unknown> | null;
};

export class AiJobOperationError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "AiJobOperationError";
  }
}

export function retryDelayMs(attemptCount: number) {
  const delays = [30_000, 2 * 60_000, 5 * 60_000, 15 * 60_000];
  return delays[Math.min(Math.max(attemptCount - 1, 0), delays.length - 1)];
}

export function sanitizeAiError(error: unknown) {
  const raw = error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : "AI processing failed";
  let redacted = raw
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/\b(api[_ -]?key|access[_ -]?token|token|authorization|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]")
    .replace(/([?&](?:api[_-]?key|access[_-]?token|token|key)=)[^&#\s]+/gi, "$1[REDACTED]")
    .replace(/:\/\/([^/\s:@]+):([^@/\s]+)@/g, "://[REDACTED]@")
    .replace(/\b(?:sk|eyJ)[A-Za-z0-9._-]{12,}\b/g, "[REDACTED]");
  for (const environmentName of ["MINIMAX_API_KEY", "DATABASE_URL"] as const) {
    const configuredSecret = process.env[environmentName];
    if (configuredSecret) redacted = redacted.replaceAll(configuredSecret, "[REDACTED]");
  }
  return redacted.slice(0, 1_000) || "AI processing failed";
}

export async function enqueueTextObservation(text: string, source = "text", observedAt = new Date()) {
  if (!Number.isFinite(observedAt.getTime())) throw new AiJobOperationError("观测时间无效", 400);
  return db.transaction(async (tx) => {
    const [observation] = await tx.insert(observations).values({
      householdId: PHASE_ZERO_HOUSEHOLD_ID,
      source,
      rawText: text,
      observedAt,
      status: "pending",
    }).returning();
    const [job] = await tx.insert(aiJobs).values({
      householdId: PHASE_ZERO_HOUSEHOLD_ID,
      observationId: observation.id,
      jobKind: "text_observation",
      payload: { source },
      maxAttempts: DEFAULT_MAX_ATTEMPTS,
    }).returning();
    return { observation, job };
  });
}

export async function enqueueImageInventoryJob(
  mediaAssetId: string,
  context?: string,
  targetSpaceId?: string,
  dateMediaAssetId?: string,
) {
  return db.transaction(async (tx) => {
    const [asset] = await tx.select().from(mediaAssets).where(and(
      eq(mediaAssets.id, mediaAssetId),
      eq(mediaAssets.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    )).for("update").limit(1);
    if (!asset) throw new AiJobOperationError("媒体资产不存在", 404);
    if (dateMediaAssetId === mediaAssetId) {
      throw new AiJobOperationError("商品照片与日期特写不能是同一媒体资产", 400);
    }
    const [dateAsset] = dateMediaAssetId
      ? await tx.select().from(mediaAssets).where(and(
        eq(mediaAssets.id, dateMediaAssetId),
        eq(mediaAssets.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      )).for("update").limit(1)
      : [];
    if (dateMediaAssetId && !dateAsset) throw new AiJobOperationError("日期特写媒体资产不存在", 404);

    const [existingJob] = await tx.select().from(aiJobs).where(eq(aiJobs.mediaAssetId, mediaAssetId)).limit(1);
    if (existingJob) return { observation: null, job: existingJob };

    const [observation] = await tx.insert(observations).values({
      householdId: PHASE_ZERO_HOUSEHOLD_ID,
      source: "image",
      rawText: context?.trim() ? `图片盘点：${context.trim()}` : "图片盘点",
      extractedData: {
        mediaAssetId,
        mediaAssetIds: [mediaAssetId, ...(dateAsset ? [dateAsset.id] : [])],
      },
      status: "pending",
    }).returning();
    const [job] = await tx.insert(aiJobs).values({
      householdId: PHASE_ZERO_HOUSEHOLD_ID,
      observationId: observation.id,
      mediaAssetId,
      jobKind: "image_inventory",
      payload: {
        ...(context?.trim() ? { context: context.trim() } : {}),
        ...(targetSpaceId ? { targetSpaceId } : {}),
        ...(dateAsset ? { dateMediaAssetId: dateAsset.id } : {}),
      },
      maxAttempts: DEFAULT_MAX_ATTEMPTS,
    }).returning();
    await tx.update(mediaAssets).set({
      observationId: observation.id,
      metadata: { ...asset.metadata, analysisStatus: "pending", aiJobId: job.id },
    }).where(eq(mediaAssets.id, asset.id));
    if (dateAsset) {
      await tx.update(mediaAssets).set({
        observationId: observation.id,
        metadata: { ...dateAsset.metadata, analysisStatus: "pending", aiJobId: job.id },
      }).where(eq(mediaAssets.id, dateAsset.id));
    }
    return { observation, job };
  });
}

async function claimAiJob(workerId: string, jobId?: string): Promise<ClaimedAiJob | null> {
  const now = new Date();
  const readyStatuses = isMiniMaxConfigured()
    ? ["pending", "retry_wait", "blocked"]
    : ["pending", "retry_wait"];
  return db.transaction(async (tx) => {
    const conditions = [
      eq(aiJobs.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      or(
        and(inArray(aiJobs.status, readyStatuses), lte(aiJobs.availableAt, now)),
        and(eq(aiJobs.status, "processing"), lt(aiJobs.leaseExpiresAt, now)),
      ),
    ];
    if (jobId) conditions.push(eq(aiJobs.id, jobId));

    const [candidate] = await tx.select().from(aiJobs)
      .where(and(...conditions))
      .orderBy(asc(aiJobs.availableAt), asc(aiJobs.createdAt))
      .for("update", { skipLocked: true })
      .limit(1);
    if (!candidate) return null;

    const leaseToken = randomUUID();
    const leaseExpiresAt = new Date(now.getTime() + LEASE_DURATION_MS);
    const [claimed] = await tx.update(aiJobs).set({
      status: "processing",
      attemptCount: candidate.attemptCount + 1,
      leaseToken,
      leaseExpiresAt,
      errorCode: null,
      errorMessage: null,
      updatedAt: now,
    }).where(eq(aiJobs.id, candidate.id)).returning();
    if (claimed.observationId) {
      await tx.update(observations).set({
        status: "processing",
        errorMessage: null,
        processedAt: null,
      }).where(eq(observations.id, claimed.observationId));
    }
    if (claimed.mediaAssetId) {
      const parsedImagePayload = claimed.jobKind === "image_inventory"
        ? imagePayloadSchema.safeParse(claimed.payload)
        : null;
      const mediaAssetIds = [
        claimed.mediaAssetId,
        ...(parsedImagePayload?.success && parsedImagePayload.data.dateMediaAssetId
          ? [parsedImagePayload.data.dateMediaAssetId]
          : []),
      ];
      const jobAssets = await tx.select().from(mediaAssets).where(and(
        inArray(mediaAssets.id, mediaAssetIds),
        eq(mediaAssets.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      ));
      for (const asset of jobAssets) {
        await tx.update(mediaAssets).set({
          metadata: {
            ...asset.metadata,
            analysisStatus: "processing",
            aiJobId: claimed.id,
            worker: workerId.slice(0, 80),
          },
        }).where(eq(mediaAssets.id, asset.id));
      }
    }
    return claimed as ClaimedAiJob;
  });
}

async function completeTextJob(job: ClaimedAiJob, extracted: ParsedObservation) {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(aiJobs).where(eq(aiJobs.id, job.id)).for("update").limit(1);
    if (current?.status !== "processing" || current.leaseToken !== job.leaseToken) return null;
    if (!current.observationId) throw new Error("Text AI job is missing its observation");
    const [observation] = await tx.select().from(observations)
      .where(eq(observations.id, current.observationId)).for("update").limit(1);
    if (!observation) throw new Error("Text AI job observation was removed");

    const now = new Date();
    await tx.update(observations).set({
      extractedData: extracted,
      modelProvider: "minimax",
      modelName: process.env.MINIMAX_MODEL || "MiniMax-M3",
      status: "awaiting_confirmation",
      errorMessage: null,
      processedAt: now,
    }).where(eq(observations.id, observation.id));

    const [existingTask] = await tx.select({ id: confirmationTasks.id }).from(confirmationTasks)
      .where(eq(confirmationTasks.observationId, observation.id)).limit(1);
    let taskId = existingTask?.id;
    if (!taskId) {
      const [task] = await tx.insert(confirmationTasks).values({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        observationId: observation.id,
        title: extracted.resourceName ? `确认：${extracted.resourceName}` : "确认解析结果",
        summary: extracted.explanation || observation.rawText || "AI 解析结果待确认",
        riskLevel: extracted.riskLevel,
      }).returning({ id: confirmationTasks.id });
      taskId = task.id;
    }

    const result = { observationId: observation.id, taskId, extracted };
    await tx.update(aiJobs).set({
      status: "succeeded",
      result,
      leaseToken: null,
      leaseExpiresAt: null,
      errorCode: null,
      errorMessage: null,
      updatedAt: now,
      completedAt: now,
    }).where(eq(aiJobs.id, current.id));
    return result;
  });
}

async function completeImageJob(job: ClaimedAiJob, inventory: ImageInventoryResult) {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(aiJobs).where(eq(aiJobs.id, job.id)).for("update").limit(1);
    if (current?.status !== "processing" || current.leaseToken !== job.leaseToken) return null;
    if (!current.observationId || !current.mediaAssetId) throw new Error("Image AI job target is incomplete");
    const parsedPayload = imagePayloadSchema.parse(current.payload);
    const mediaAssetIds = [
      current.mediaAssetId,
      ...(parsedPayload.dateMediaAssetId ? [parsedPayload.dateMediaAssetId] : []),
    ];
    const now = new Date();
    const candidateResults: Array<{ observationId: string; taskId: string; extracted: Record<string, unknown> }> = [];
    const currentResources = await tx.select({
      id: resources.id,
      name: resources.name,
      currentSpaceId: resources.currentSpaceId,
      unit: resources.unit,
      brand: resources.brand,
      sizeLabel: resources.sizeLabel,
    }).from(resources).where(and(
      eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      isNull(resources.archivedAt),
    )).limit(500);

    for (const [candidateIndex, candidate] of inventory.candidates.entries()) {
      const preparedCandidate = prepareImageInventoryCandidate(
        candidate,
        currentResources,
        parsedPayload.targetSpaceId,
      );
      const extracted = {
        ...preparedCandidate,
        mediaAssetId: current.mediaAssetId,
        mediaAssetIds,
      };
      let [candidateObservation] = await tx.select().from(observations).where(and(
        eq(observations.aiJobId, current.id),
        eq(observations.candidateIndex, candidateIndex),
      )).limit(1);
      if (!candidateObservation) {
        [candidateObservation] = await tx.insert(observations).values({
          householdId: PHASE_ZERO_HOUSEHOLD_ID,
          source: "image",
          rawText: parsedPayload.context ? `图片盘点：${parsedPayload.context}` : "图片盘点",
          extractedData: extracted,
          modelProvider: "minimax",
          modelName: process.env.MINIMAX_MODEL || "MiniMax-M3",
          aiJobId: current.id,
          candidateIndex,
          status: "awaiting_confirmation",
          processedAt: now,
        }).returning();
      }
      let [task] = await tx.select().from(confirmationTasks)
        .where(eq(confirmationTasks.observationId, candidateObservation.id)).limit(1);
      if (!task) {
        [task] = await tx.insert(confirmationTasks).values({
          householdId: PHASE_ZERO_HOUSEHOLD_ID,
          observationId: candidateObservation.id,
          title: `确认图片候选：${preparedCandidate.resourceName}`,
          summary: preparedCandidate.explanation,
          riskLevel: preparedCandidate.riskLevel,
        }).returning();
      }
      candidateResults.push({ observationId: candidateObservation.id, taskId: task.id, extracted });
    }

    const candidateObservationIds = candidateResults.map((candidate) => candidate.observationId);
    await tx.update(observations).set({
      extractedData: {
        mediaAssetId: current.mediaAssetId,
        mediaAssetIds,
        summary: inventory.summary,
        candidateObservationIds,
      },
      modelProvider: "minimax",
      modelName: process.env.MINIMAX_MODEL || "MiniMax-M3",
      status: candidateResults.length > 0 ? "awaiting_confirmation" : "accepted",
      errorMessage: null,
      processedAt: now,
    }).where(eq(observations.id, current.observationId));

    const jobAssets = await tx.select().from(mediaAssets).where(and(
      inArray(mediaAssets.id, mediaAssetIds),
      eq(mediaAssets.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    ));
    if (jobAssets.length !== mediaAssetIds.length) throw new Error("Image AI job media asset was removed");
    for (const asset of jobAssets) {
      await tx.update(mediaAssets).set({
        observationId: current.observationId,
        metadata: {
          ...asset.metadata,
          analysisStatus: "completed",
          aiJobId: current.id,
          summary: inventory.summary,
          candidateCount: candidateResults.length,
          candidateObservationIds,
        },
      }).where(eq(mediaAssets.id, asset.id));
    }

    const result = {
      mediaAssetId: current.mediaAssetId,
      mediaAssetIds,
      summary: inventory.summary,
      candidates: candidateResults,
    };
    await tx.update(aiJobs).set({
      status: "succeeded",
      result,
      leaseToken: null,
      leaseExpiresAt: null,
      errorCode: null,
      errorMessage: null,
      updatedAt: now,
      completedAt: now,
    }).where(eq(aiJobs.id, current.id));
    return result;
  });
}

async function failClaimedJob(job: ClaimedAiJob, error: unknown, blocked = false) {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(aiJobs).where(eq(aiJobs.id, job.id)).for("update").limit(1);
    if (current?.status !== "processing" || current.leaseToken !== job.leaseToken) return current?.status as AiJobStatus | undefined;
    const now = new Date();
    const retrying = !blocked && current.attemptCount < current.maxAttempts;
    const nextStatus: AiJobStatus = blocked ? "blocked" : retrying ? "retry_wait" : "failed";
    const errorMessage = sanitizeAiError(error);
    const errorCode = blocked ? "not_configured" : "model_error";
    await tx.update(aiJobs).set({
      status: nextStatus,
      availableAt: retrying ? new Date(now.getTime() + retryDelayMs(current.attemptCount)) : now,
      leaseToken: null,
      leaseExpiresAt: null,
      errorCode,
      errorMessage,
      updatedAt: now,
      completedAt: nextStatus === "failed" ? now : null,
    }).where(eq(aiJobs.id, current.id));

    if (current.observationId) {
      await tx.update(observations).set({
        status: nextStatus === "failed" ? "failed" : "pending",
        errorMessage,
        processedAt: nextStatus === "failed" ? now : null,
      }).where(eq(observations.id, current.observationId));
    }
    if (current.mediaAssetId) {
      const parsedImagePayload = current.jobKind === "image_inventory"
        ? imagePayloadSchema.safeParse(current.payload)
        : null;
      const mediaAssetIds = [
        current.mediaAssetId,
        ...(parsedImagePayload?.success && parsedImagePayload.data.dateMediaAssetId
          ? [parsedImagePayload.data.dateMediaAssetId]
          : []),
      ];
      const jobAssets = await tx.select().from(mediaAssets).where(and(
        inArray(mediaAssets.id, mediaAssetIds),
        eq(mediaAssets.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      ));
      for (const asset of jobAssets) {
        await tx.update(mediaAssets).set({
          metadata: {
            ...asset.metadata,
            analysisStatus: nextStatus,
            aiJobId: current.id,
          },
        }).where(eq(mediaAssets.id, asset.id));
      }
    }
    return nextStatus;
  });
}

async function processClaimedAiJob(job: ClaimedAiJob): Promise<AiJobRunResult> {
  if (!isMiniMaxConfigured()) {
    const status = await failClaimedJob(job, new Error("MiniMax 尚未配置"), true);
    return { claimed: true, jobId: job.id, status: status ?? "blocked" };
  }

  try {
    if (job.jobKind === "text_observation") {
      if (!job.observationId) throw new Error("Text AI job is missing its observation");
      const [[observation], resourceRows, spaceRows] = await Promise.all([
        db.select({ rawText: observations.rawText }).from(observations)
          .where(and(
            eq(observations.id, job.observationId),
            eq(observations.householdId, PHASE_ZERO_HOUSEHOLD_ID),
          )).limit(1),
        db.select({
          id: resources.id,
          name: resources.name,
          quantity: resources.quantity,
          unit: resources.unit,
          batchTracked: resources.batchTracked,
          expiresAt: resources.expiresAt,
          spaceName: spaces.name,
        }).from(resources)
          .leftJoin(spaces, eq(resources.currentSpaceId, spaces.id))
          .where(and(
            eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
            isNull(resources.archivedAt),
          ))
          .orderBy(asc(resources.name))
          .limit(300),
        db.select({
          id: spaces.id,
          parentId: spaces.parentId,
          name: spaces.name,
          kind: spaces.kind,
          pathLabel: spaces.pathLabel,
        }).from(spaces)
          .where(and(
            eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
            isNull(spaces.archivedAt),
          ))
          .orderBy(asc(spaces.pathLabel))
          .limit(500),
      ]);
      if (!observation?.rawText) throw new Error("Text AI job has no text to parse");
      const extracted = await parseHouseholdObservation(
        observation.rawText,
        resourceRows.map((resource) => ({
          ...resource,
          expiresAt: resource.expiresAt?.toISOString() ?? null,
        })),
        spaceRows,
      );
      const result = await completeTextJob(job, extracted);
      return { claimed: true, jobId: job.id, status: result ? "succeeded" : "processing", result };
    }

    if (job.jobKind === "image_inventory") {
      if (!job.mediaAssetId) throw new Error("Image AI job is missing its media asset");
      const payload = imagePayloadSchema.parse(job.payload);
      const mediaAssetIds = [
        job.mediaAssetId,
        ...(payload.dateMediaAssetId ? [payload.dateMediaAssetId] : []),
      ];
      const jobAssets = await db.select().from(mediaAssets).where(and(
        inArray(mediaAssets.id, mediaAssetIds),
        eq(mediaAssets.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      ));
      if (jobAssets.length !== mediaAssetIds.length) throw new Error("Image AI job media asset was removed");
      const assetsById = new Map(jobAssets.map((asset) => [asset.id, asset]));
      const images = await Promise.all(mediaAssetIds.map(async (mediaAssetId) => {
        const asset = assetsById.get(mediaAssetId);
        if (!asset) throw new Error("Image AI job media asset was removed");
        return {
          bytes: await readStoredMedia(asset.storageKey),
          mimeType: asset.mimeType as "image/jpeg" | "image/png" | "image/webp",
        };
      }));
      const inventory = await parseHouseholdInventoryImage(
        images,
        payload.context,
      );
      const result = await completeImageJob(job, inventory);
      return { claimed: true, jobId: job.id, status: result ? "succeeded" : "processing", result };
    }

    throw new Error("Unsupported AI job kind");
  } catch (error) {
    const status = await failClaimedJob(job, error);
    return { claimed: true, jobId: job.id, status: status ?? "failed" };
  }
}

export async function processNextAiJob(workerId: string): Promise<AiJobRunResult> {
  const claimed = await claimAiJob(workerId);
  return claimed ? processClaimedAiJob(claimed) : { claimed: false };
}

export async function processAiJobById(jobId: string, workerId: string): Promise<AiJobRunResult> {
  const claimed = await claimAiJob(workerId, jobId);
  if (!claimed) {
    const [job] = await db.select({ status: aiJobs.status, result: aiJobs.result }).from(aiJobs).where(and(
      eq(aiJobs.id, jobId),
      eq(aiJobs.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    )).limit(1);
    return { claimed: false, jobId, status: job?.status as AiJobStatus | undefined, result: job?.result };
  }
  return processClaimedAiJob(claimed);
}

export async function retryAiJob(jobId: string) {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(aiJobs).where(and(
      eq(aiJobs.id, jobId),
      eq(aiJobs.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    )).for("update").limit(1);
    if (!current) throw new AiJobOperationError("AI 任务不存在", 404);
    if (current.status === "succeeded") throw new AiJobOperationError("该任务已成功，无需重试", 409);
    if (current.status === "processing" && current.leaseExpiresAt && current.leaseExpiresAt > new Date()) {
      throw new AiJobOperationError("该任务正在处理，请稍后", 409);
    }
    if (current.manualRetryCount >= MAX_MANUAL_RETRIES) {
      throw new AiJobOperationError("重试次数已达安全上限，请检查 AI 配置或媒体文件", 429);
    }
    const now = new Date();
    const [job] = await tx.update(aiJobs).set({
      status: "pending",
      attemptCount: 0,
      manualRetryCount: current.manualRetryCount + 1,
      availableAt: now,
      leaseToken: null,
      leaseExpiresAt: null,
      errorCode: null,
      errorMessage: null,
      completedAt: null,
      updatedAt: now,
    }).where(eq(aiJobs.id, current.id)).returning();
    if (job.observationId) {
      await tx.update(observations).set({ status: "pending", errorMessage: null, processedAt: null })
        .where(eq(observations.id, job.observationId));
    }
    if (job.mediaAssetId) {
      const parsedImagePayload = job.jobKind === "image_inventory"
        ? imagePayloadSchema.safeParse(job.payload)
        : null;
      const mediaAssetIds = [
        job.mediaAssetId,
        ...(parsedImagePayload?.success && parsedImagePayload.data.dateMediaAssetId
          ? [parsedImagePayload.data.dateMediaAssetId]
          : []),
      ];
      const jobAssets = await tx.select().from(mediaAssets).where(and(
        inArray(mediaAssets.id, mediaAssetIds),
        eq(mediaAssets.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      ));
      for (const asset of jobAssets) {
        await tx.update(mediaAssets).set({
          metadata: { ...asset.metadata, analysisStatus: "pending", aiJobId: job.id },
        }).where(eq(mediaAssets.id, asset.id));
      }
    }
    return job;
  });
}

export async function listAiJobs(status: "active" | "failed" | "all", limit: number) {
  const conditions = [eq(aiJobs.householdId, PHASE_ZERO_HOUSEHOLD_ID)];
  if (status === "active") {
    conditions.push(inArray(aiJobs.status, ["pending", "processing", "retry_wait", "blocked", "failed"]));
  } else if (status === "failed") {
    conditions.push(inArray(aiJobs.status, ["blocked", "failed"]));
  }
  const rows = await db.select({
    job: aiJobs,
    observation: {
      rawText: observations.rawText,
    },
    media: {
      id: mediaAssets.id,
      originalFilename: mediaAssets.originalFilename,
    },
  }).from(aiJobs)
    .leftJoin(observations, eq(aiJobs.observationId, observations.id))
    .leftJoin(mediaAssets, eq(aiJobs.mediaAssetId, mediaAssets.id))
    .where(and(...conditions))
    .orderBy(desc(aiJobs.createdAt))
    .limit(limit);

  return rows.map(({ job, observation, media }) => ({
    id: job.id,
    kind: job.jobKind as AiJobKind,
    status: job.status as AiJobStatus,
    attemptCount: job.attemptCount,
    maxAttempts: job.maxAttempts,
    manualRetryCount: job.manualRetryCount,
    availableAt: job.availableAt,
    leaseExpiresAt: job.leaseExpiresAt,
    errorCode: job.errorCode,
    errorMessage: job.errorMessage ? sanitizeAiError(job.errorMessage) : null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    completedAt: job.completedAt,
    label: job.jobKind === "image_inventory"
      ? (media?.originalFilename || "图片盘点")
      : (observation?.rawText?.slice(0, 120) || "文字记录"),
    mediaUrl: media?.id ? `/api/media/${media.id}` : null,
    canRetry: ["blocked", "failed", "retry_wait"].includes(job.status),
  }));
}

export async function countActiveAiJobs() {
  const rows = await db.select({ id: aiJobs.id }).from(aiJobs).where(and(
    eq(aiJobs.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    inArray(aiJobs.status, ["pending", "processing", "retry_wait", "blocked", "failed"]),
  ));
  return rows.length;
}
