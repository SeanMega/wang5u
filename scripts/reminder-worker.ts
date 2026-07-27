import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  isReminderScheduleDue,
  hasReminderBeenDelivered,
  readHomeAssistantReminderConfig,
  reminderHasItems,
  reminderSummaryHash,
  sanitizeReminderError,
  sendHomeAssistantReminder,
  zonedDateAndTime,
  type HomeAssistantReminderSummary,
} from "../lib/ha-reminders";

const DEFAULT_HEARTBEAT_MS = 30_000;
const DEFAULT_RETRY_MS = 5 * 60_000;
const DELIVERY_LOCK_STALE_MS = 2 * 60_000;
const LEDGER_RETENTION_DAYS = 35;

type ReminderWorkerState =
  | "starting"
  | "running"
  | "disabled"
  | "not_configured"
  | "degraded"
  | "stopping"
  | "stopped"
  | "failed";

type ReminderActivity = "starting" | "waiting" | "checking" | "sending" | "stopping" | "stopped";
export type ReminderRunResult = "sent" | "empty" | "duplicate" | "already_scheduled" | "not_configured" | "disabled";

export type ReminderWorkerStatus = {
  version: 1;
  state: ReminderWorkerState;
  activity: ReminderActivity;
  pid: number;
  startedAt: string;
  updatedAt: string;
  schedule: string;
  timeZone: string;
  lastAttemptAt?: string;
  lastResult?: ReminderRunResult | "failed";
  lastSentAt?: string;
  lastCompletedLocalDate?: string;
  lastError?: string;
  stopSignal?: "SIGINT" | "SIGTERM";
};

type ReminderStatusInput = Omit<ReminderWorkerStatus, "updatedAt">;

type DeliveryLedger = {
  version: 1;
  deliveries: Array<{ localDate: string; summaryHash: string; sentAt: string }>;
  scheduledRuns: Array<{ localDate: string; completedAt: string; result: "sent" | "empty" | "duplicate" }>;
};

type ExecuteReminderOptions = {
  reason: "scheduled" | "manual";
  now?: Date;
  onActivity?: (activity: ReminderActivity) => Promise<void> | void;
};

function boundedInterval(value: string | undefined, fallback: number, minimum: number, maximum: number) {
  if (!value?.trim()) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum
    ? parsed
    : fallback;
}

export function parseReminderHeartbeatInterval(value = process.env.HOME_ASSISTANT_REMINDER_HEARTBEAT_MS) {
  return boundedInterval(value, DEFAULT_HEARTBEAT_MS, 5_000, 300_000);
}

export function parseReminderRetryInterval(value = process.env.HOME_ASSISTANT_REMINDER_RETRY_MS) {
  return boundedInterval(value, DEFAULT_RETRY_MS, 30_000, 60 * 60_000);
}

export function resolveReminderWorkerStatusPath(value = process.env.HOME_ASSISTANT_REMINDER_STATUS_PATH) {
  return path.resolve(process.cwd(), value?.trim() || "data/ha-reminder-worker-status.json");
}

export function resolveReminderLedgerPath(value = process.env.HOME_ASSISTANT_REMINDER_LEDGER_PATH) {
  return path.resolve(process.cwd(), value?.trim() || "data/ha-reminder-ledger.json");
}

function resolveReminderLockPath(value = process.env.HOME_ASSISTANT_REMINDER_LOCK_PATH) {
  return path.resolve(process.cwd(), value?.trim() || "data/ha-reminder-delivery.lock");
}

async function atomicWriteJson(filePath: string, value: unknown) {
  const resolvedPath = path.resolve(filePath);
  const directory = path.dirname(resolvedPath);
  const temporaryPath = `${resolvedPath}.${process.pid}.${randomUUID()}.tmp`;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporaryPath, resolvedPath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function writeReminderWorkerStatus(
  status: ReminderStatusInput,
  statusPath = resolveReminderWorkerStatusPath(),
) {
  const payload: ReminderWorkerStatus = { ...status, updatedAt: new Date().toISOString() };
  await atomicWriteJson(statusPath, payload);
  return payload;
}

function emptyLedger(): DeliveryLedger {
  return { version: 1, deliveries: [], scheduledRuns: [] };
}

export async function readReminderLedger(ledgerPath = resolveReminderLedgerPath()) {
  try {
    const parsed = JSON.parse(await readFile(ledgerPath, "utf8")) as Partial<DeliveryLedger>;
    return {
      version: 1 as const,
      deliveries: Array.isArray(parsed.deliveries)
        ? parsed.deliveries.filter((entry) => (
          typeof entry?.localDate === "string"
          && typeof entry?.summaryHash === "string"
          && typeof entry?.sentAt === "string"
        ))
        : [],
      scheduledRuns: Array.isArray(parsed.scheduledRuns)
        ? parsed.scheduledRuns.filter((entry) => (
          typeof entry?.localDate === "string"
          && typeof entry?.completedAt === "string"
          && ["sent", "empty", "duplicate"].includes(entry?.result)
        ))
        : [],
    } satisfies DeliveryLedger;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return emptyLedger();
    throw error;
  }
}

function pruneLedger(ledger: DeliveryLedger, now: Date) {
  const cutoff = new Date(now.getTime() - LEDGER_RETENTION_DAYS * 24 * 60 * 60_000)
    .toISOString().slice(0, 10);
  return {
    version: 1 as const,
    deliveries: ledger.deliveries.filter((entry) => entry.localDate >= cutoff),
    scheduledRuns: ledger.scheduledRuns.filter((entry) => entry.localDate >= cutoff),
  } satisfies DeliveryLedger;
}

async function acquireDeliveryLock(lockPath = resolveReminderLockPath()) {
  await mkdir(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await mkdir(lockPath, { mode: 0o700 });
      try {
        await writeFile(path.join(lockPath, "owner.json"), JSON.stringify({
          pid: process.pid,
          acquiredAt: new Date().toISOString(),
        }), { encoding: "utf8", mode: 0o600 });
      } catch (error) {
        await rm(lockPath, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
      return async () => rm(lockPath, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const lockStats = await stat(lockPath).catch(() => null);
      if (attempt === 0 && lockStats && Date.now() - lockStats.mtimeMs > DELIVERY_LOCK_STALE_MS) {
        await rm(lockPath, { recursive: true, force: true });
        continue;
      }
      throw new Error("主动提醒正在由另一个进程处理");
    }
  }
  throw new Error("主动提醒暂时无法取得发送锁");
}

function recordScheduledResult(
  ledger: DeliveryLedger,
  localDate: string,
  result: "sent" | "empty" | "duplicate",
  completedAt: string,
) {
  ledger.scheduledRuns = ledger.scheduledRuns.filter((entry) => entry.localDate !== localDate);
  ledger.scheduledRuns.push({ localDate, result, completedAt });
}

export async function executeHomeAssistantReminder(options: ExecuteReminderOptions) {
  const config = readHomeAssistantReminderConfig();
  if (!config.enabled) return { result: "disabled" as const };
  if (!config.configured) return { result: "not_configured" as const };

  const now = options.now ?? new Date();
  const localDate = zonedDateAndTime(now, config.timeZone).date;
  const release = await acquireDeliveryLock();
  try {
    let ledger = pruneLedger(await readReminderLedger(), now);
    if (options.reason === "scheduled" && ledger.scheduledRuns.some((entry) => entry.localDate === localDate)) {
      return { result: "already_scheduled" as const, localDate };
    }

    await options.onActivity?.("checking");
    const {
      getHouseholdReminderSummary,
      isHomeAssistantIntegrationEnabled,
    } = await import("../lib/reminder-service");
    if (!await isHomeAssistantIntegrationEnabled()) {
      return { result: "disabled" as const, localDate };
    }
    const summary = await getHouseholdReminderSummary(now) as HomeAssistantReminderSummary;
    const completedAt = new Date().toISOString();
    if (!reminderHasItems(summary)) {
      if (options.reason === "scheduled") {
        recordScheduledResult(ledger, localDate, "empty", completedAt);
        await atomicWriteJson(resolveReminderLedgerPath(), ledger);
      }
      return { result: "empty" as const, localDate };
    }

    const summaryHash = reminderSummaryHash(summary);
    const duplicate = hasReminderBeenDelivered(ledger.deliveries, localDate, summaryHash);
    if (duplicate) {
      if (options.reason === "scheduled") {
        recordScheduledResult(ledger, localDate, "duplicate", completedAt);
        await atomicWriteJson(resolveReminderLedgerPath(), ledger);
      }
      return { result: "duplicate" as const, localDate, summaryHash };
    }

    await options.onActivity?.("sending");
    await sendHomeAssistantReminder(summary, localDate, config);
    const sentAt = new Date().toISOString();
    ledger.deliveries.push({ localDate, summaryHash, sentAt });
    if (options.reason === "scheduled") {
      recordScheduledResult(ledger, localDate, "sent", sentAt);
    }
    ledger = pruneLedger(ledger, now);
    await atomicWriteJson(resolveReminderLedgerPath(), ledger);
    return { result: "sent" as const, localDate, summaryHash, sentAt };
  } finally {
    await release();
  }
}

export async function runReminderOnce(now = new Date()) {
  try {
    return await executeHomeAssistantReminder({ reason: "manual", now });
  } finally {
    const { sqlClient } = await import("../lib/db").catch(() => ({ sqlClient: null }));
    await sqlClient?.end().catch(() => undefined);
  }
}

export async function runReminderWorker() {
  const startedAt = new Date().toISOString();
  let state: ReminderWorkerState = "starting";
  let activity: ReminderActivity = "starting";
  let lastAttemptAt: string | undefined;
  let lastResult: ReminderWorkerStatus["lastResult"];
  let lastSentAt: string | undefined;
  let lastCompletedLocalDate: string | undefined;
  let lastError: string | undefined;
  let stopSignal: "SIGINT" | "SIGTERM" | undefined;
  let wakeWait: (() => void) | undefined;
  let fatalError: unknown;

  let schedule = "09:00";
  let timeZone = "Asia/Shanghai";
  const snapshot = (): ReminderStatusInput => ({
    version: 1,
    state,
    activity,
    pid: process.pid,
    startedAt,
    schedule,
    timeZone,
    ...(lastAttemptAt ? { lastAttemptAt } : {}),
    ...(lastResult ? { lastResult } : {}),
    ...(lastSentAt ? { lastSentAt } : {}),
    ...(lastCompletedLocalDate ? { lastCompletedLocalDate } : {}),
    ...(lastError ? { lastError } : {}),
    ...(stopSignal ? { stopSignal } : {}),
  });
  const persist = () => writeReminderWorkerStatus(snapshot());
  const requestStop = (signal: "SIGINT" | "SIGTERM") => {
    stopSignal ??= signal;
    wakeWait?.();
  };
  const onSigint = () => requestStop("SIGINT");
  const onSigterm = () => requestStop("SIGTERM");
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);

  const wait = (milliseconds: number) => new Promise<void>((resolve) => {
    if (stopSignal) return resolve();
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
    await persist();
    const config = readHomeAssistantReminderConfig();
    schedule = config.schedule.label;
    timeZone = config.timeZone;
    if (!config.enabled) {
      state = "disabled";
      activity = "waiting";
      await persist();
      while (!stopSignal) {
        await wait(parseReminderHeartbeatInterval());
        if (!stopSignal) await persist();
      }
    } else if (!config.configured) {
      state = "not_configured";
      activity = "waiting";
      await persist();
      while (!stopSignal) {
        await wait(parseReminderHeartbeatInterval());
        if (!stopSignal) await persist();
      }
    } else {
      state = "running";
      activity = "waiting";
      await persist();
      let retryAfter = 0;
      while (!stopSignal) {
        try {
          const ledger = await readReminderLedger();
          const due = isReminderScheduleDue(
            new Date(),
            config.schedule,
            config.timeZone,
            ledger.scheduledRuns.map((entry) => entry.localDate),
          );
          if (due.due && Date.now() >= retryAfter) {
            lastAttemptAt = new Date().toISOString();
            activity = "checking";
            await persist();
            const run = await executeHomeAssistantReminder({
              reason: "scheduled",
              onActivity: async (nextActivity) => {
                activity = nextActivity;
                await persist();
              },
            });
            lastResult = run.result;
            if ("localDate" in run) lastCompletedLocalDate = run.localDate;
            if (run.result === "sent") lastSentAt = run.sentAt;
            lastError = undefined;
            state = run.result === "disabled" ? "disabled" : "running";
            activity = "waiting";
            retryAfter = run.result === "disabled"
              ? Date.now() + parseReminderRetryInterval()
              : 0;
            await persist();
          }
        } catch (error) {
          lastResult = "failed";
          lastError = sanitizeReminderError(error);
          state = "degraded";
          activity = "waiting";
          retryAfter = Date.now() + parseReminderRetryInterval();
          await persist();
          process.stderr.write("[ha-reminder-worker] notification attempt failed; inspect the private status file\n");
        }
        await wait(parseReminderHeartbeatInterval());
        if (!stopSignal) await persist();
      }
    }
    state = "stopping";
    activity = "stopping";
    await persist();
  } catch (error) {
    fatalError = error;
  } finally {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
    wakeWait?.();
    const { sqlClient } = await import("../lib/db").catch(() => ({ sqlClient: null }));
    await sqlClient?.end().catch(() => undefined);
    if (fatalError) {
      state = "failed";
      activity = "stopped";
      lastResult = "failed";
      lastError = sanitizeReminderError(fatalError);
      await persist().catch(() => undefined);
    } else {
      state = "stopped";
      activity = "stopped";
      await persist();
    }
  }

  if (fatalError) throw fatalError;
}

const isDirectExecution = process.argv[1]
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectExecution) {
  const runOnce = process.argv.includes("--once");
  (runOnce ? runReminderOnce() : runReminderWorker())
    .then((result) => {
      if (runOnce && result) process.stdout.write(`${JSON.stringify(result)}\n`);
    })
    .catch((error) => {
      const safeError = sanitizeReminderError(error);
      process.stderr.write(`[ha-reminder-worker] ${safeError}\n`);
      process.exitCode = 1;
    });
}
