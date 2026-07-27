import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;

type AiJobStatus = "pending" | "processing" | "retry_wait" | "blocked" | "failed" | "succeeded";
type WorkerState = "starting" | "running" | "degraded" | "stopping" | "stopped" | "failed";
type WorkerActivity = "starting" | "polling" | "waiting" | "stopping" | "stopped";

export type AiWorkerStatus = {
  version: 1;
  state: WorkerState;
  activity: WorkerActivity;
  workerId: string;
  pid: number;
  startedAt: string;
  updatedAt: string;
  consecutiveErrors: number;
  lastJobId?: string;
  lastJobStatus?: AiJobStatus;
  lastJobFinishedAt?: string;
  lastError?: string;
  stopSignal?: "SIGINT" | "SIGTERM";
};

type AiWorkerStatusInput = Omit<AiWorkerStatus, "updatedAt">;

function boundedInterval(
  value: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
) {
  if (!value?.trim()) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum
    ? parsed
    : fallback;
}

export function parseAiWorkerPollInterval(value = process.env.AI_WORKER_POLL_MS) {
  return boundedInterval(value, DEFAULT_POLL_INTERVAL_MS, 250, 30_000);
}

export function parseAiWorkerHeartbeatInterval(value = process.env.AI_WORKER_HEARTBEAT_MS) {
  return boundedInterval(value, DEFAULT_HEARTBEAT_INTERVAL_MS, 5_000, 300_000);
}

export function resolveAiWorkerStatusPath(value = process.env.AI_WORKER_STATUS_PATH) {
  return path.resolve(process.cwd(), value?.trim() || "data/ai-worker-status.json");
}

function sanitizeWorkerError(error: unknown) {
  const raw = error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : "AI worker failed";
  let redacted = raw
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/\b(api[_ -]?key|access[_ -]?token|token|authorization|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]")
    .replace(/([?&](?:api[_-]?key|access[_-]?token|token|key)=)[^&#\s]+/gi, "$1[REDACTED]")
    .replace(/:\/\/([^/\s:@]+):([^@/\s]+)@/g, "://[REDACTED]@")
    .replace(/\b(?:sk|eyJ)[A-Za-z0-9._-]{12,}\b/g, "[REDACTED]");
  for (const environmentName of ["MINIMAX_API_KEY", "DATABASE_URL"] as const) {
    const secret = process.env[environmentName];
    if (secret) redacted = redacted.replaceAll(secret, "[REDACTED]");
  }
  return redacted.slice(0, 1_000) || "AI worker failed";
}

/** Atomically replaces the status file so health readers never observe partial JSON. */
export async function writeAiWorkerStatus(
  status: AiWorkerStatusInput,
  statusPath = resolveAiWorkerStatusPath(),
) {
  const resolvedPath = path.resolve(statusPath);
  const statusDirectory = path.dirname(resolvedPath);
  const temporaryPath = `${resolvedPath}.${process.pid}.${randomUUID()}.tmp`;
  const payload: AiWorkerStatus = {
    ...status,
    updatedAt: new Date().toISOString(),
  };

  await mkdir(statusDirectory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporaryPath, `${JSON.stringify(payload, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporaryPath, resolvedPath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
  return payload;
}

function errorBackoffMs(pollIntervalMs: number, consecutiveErrors: number) {
  const multiplier = 2 ** Math.min(Math.max(consecutiveErrors - 1, 0), 4);
  return Math.min(Math.max(pollIntervalMs * multiplier, 1_000), 30_000);
}

export async function runAiWorker() {
  const workerId = `ai-worker-${process.pid}-${randomUUID()}`;
  const startedAt = new Date().toISOString();
  const pollIntervalMs = parseAiWorkerPollInterval();
  const heartbeatIntervalMs = parseAiWorkerHeartbeatInterval();
  let consecutiveErrors = 0;
  let lastHeartbeatAt = 0;
  let lastJobId: string | undefined;
  let lastJobStatus: AiJobStatus | undefined;
  let lastJobFinishedAt: string | undefined;
  let stopSignal: "SIGINT" | "SIGTERM" | undefined;
  let wakeWait: (() => void) | undefined;
  let closeDatabase: (() => Promise<void>) | undefined;
  let fatalError: unknown;

  const statusSnapshot = (
    state: WorkerState,
    activity: WorkerActivity,
    lastError?: string,
  ): AiWorkerStatusInput => ({
    version: 1,
    state,
    activity,
    workerId,
    pid: process.pid,
    startedAt,
    consecutiveErrors,
    ...(lastJobId ? { lastJobId } : {}),
    ...(lastJobStatus ? { lastJobStatus } : {}),
    ...(lastJobFinishedAt ? { lastJobFinishedAt } : {}),
    ...(lastError ? { lastError } : {}),
    ...(stopSignal ? { stopSignal } : {}),
  });

  const requestStop = (signal: "SIGINT" | "SIGTERM") => {
    stopSignal ??= signal;
    wakeWait?.();
  };
  const onSigint = () => requestStop("SIGINT");
  const onSigterm = () => requestStop("SIGTERM");
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);

  const wait = (milliseconds: number) => new Promise<void>((resolve) => {
    if (stopSignal) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      wakeWait = undefined;
      resolve();
    }, milliseconds);
    wakeWait = () => {
      clearTimeout(timer);
      wakeWait = undefined;
      resolve();
    };
  });

  try {
    await writeAiWorkerStatus(statusSnapshot("starting", "starting"));
    const [{ processNextAiJob, sanitizeAiError }, { sqlClient }] = await Promise.all([
      import("../lib/ai-jobs"),
      import("../lib/db"),
    ]);
    closeDatabase = () => sqlClient.end();

    await writeAiWorkerStatus(statusSnapshot("running", "polling"));
    lastHeartbeatAt = Date.now();

    while (!stopSignal) {
      try {
        const run = await processNextAiJob(workerId);
        consecutiveErrors = 0;
        if (run.claimed) {
          lastJobId = run.jobId;
          lastJobStatus = run.status;
          lastJobFinishedAt = new Date().toISOString();
          await writeAiWorkerStatus(statusSnapshot("running", "waiting"));
          lastHeartbeatAt = Date.now();
        } else if (Date.now() - lastHeartbeatAt >= heartbeatIntervalMs) {
          await writeAiWorkerStatus(statusSnapshot("running", "waiting"));
          lastHeartbeatAt = Date.now();
        }
        await wait(pollIntervalMs);
      } catch (error) {
        consecutiveErrors += 1;
        const safeError = sanitizeAiError(error);
        await writeAiWorkerStatus(statusSnapshot("degraded", "waiting", safeError));
        process.stderr.write(`[ai-worker] ${safeError}\n`);
        lastHeartbeatAt = Date.now();
        await wait(errorBackoffMs(pollIntervalMs, consecutiveErrors));
      }
    }

    await writeAiWorkerStatus(statusSnapshot("stopping", "stopping"));
  } catch (error) {
    fatalError = error;
  } finally {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
    wakeWait?.();
    if (closeDatabase) {
      try {
        await closeDatabase();
      } catch (error) {
        fatalError ??= error;
      }
    }

    if (fatalError) {
      const safeError = sanitizeWorkerError(fatalError);
      await writeAiWorkerStatus(statusSnapshot("failed", "stopped", safeError)).catch(() => undefined);
    } else {
      await writeAiWorkerStatus(statusSnapshot("stopped", "stopped"));
    }
  }

  if (fatalError) throw fatalError;
}

const isDirectExecution = process.argv[1]
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectExecution) {
  runAiWorker().catch((error) => {
    process.stderr.write(`[ai-worker] ${sanitizeWorkerError(error)}\n`);
    process.exitCode = 1;
  });
}
