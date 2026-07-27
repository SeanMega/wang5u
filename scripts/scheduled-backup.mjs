import { spawnSync } from "node:child_process";
import { lstat, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createBackupBundle } from "./backup.mjs";

const BUNDLE_PATTERN = /^wangwuyou-\d{4}-\d{2}-\d{2}T[\d-]+Z\.wwbackup$/;

function resolveStatusPath() {
  return path.resolve(process.cwd(), process.env.BACKUP_STATUS_PATH?.trim() || "data/backup-status.json");
}

async function writeBackupStatus(status) {
  const statusPath = resolveStatusPath();
  const statusDirectory = path.dirname(statusPath);
  const temporaryPath = `${statusPath}.${process.pid}.tmp`;
  await mkdir(statusDirectory, { recursive: true, mode: 0o700 });
  await writeFile(temporaryPath, `${JSON.stringify(status, null, 2)}\n`, { mode: 0o600 });
  await rename(temporaryPath, statusPath);
}

export function retainedBundleNames(names, keepCount) {
  const bundles = names.filter((name) => BUNDLE_PATTERN.test(name)).sort().reverse();
  return { retained: bundles.slice(0, keepCount), removable: bundles.slice(keepCount) };
}

function assertRequiredMount() {
  const required = process.env.BACKUP_REQUIRED_MOUNT?.trim();
  if (!required) return;
  const result = spawnSync("/sbin/mount", [], { encoding: "utf8" });
  if (result.status !== 0 || !result.stdout.includes(` on ${required} (`)) {
    throw new Error(`NAS 挂载不存在，已取消备份：${required}`);
  }
}

async function pruneBackups(backupRoot, keepCount) {
  const entries = await readdir(backupRoot, { withFileTypes: true });
  const candidates = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const { removable } = retainedBundleNames(candidates, keepCount);
  for (const name of removable) {
    const target = path.join(backupRoot, name);
    const relative = path.relative(backupRoot, target);
    const targetStat = await lstat(target);
    if (relative !== name || targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
      throw new Error(`拒绝清理不安全的备份路径：${name}`);
    }
    await rm(target, { recursive: true });
  }
  return removable;
}

async function main() {
  const attemptedAt = new Date().toISOString();
  assertRequiredMount();
  const keepCount = Number.parseInt(process.env.BACKUP_RETENTION_COUNT ?? "30", 10);
  if (!Number.isSafeInteger(keepCount) || keepCount < 2 || keepCount > 365) {
    throw new Error("BACKUP_RETENTION_COUNT 必须是 2 到 365 之间的整数");
  }
  const backup = await createBackupBundle();
  const removed = await pruneBackups(path.dirname(backup.path), keepCount);
  await writeBackupStatus({
    status: "ok",
    lastAttemptAt: attemptedAt,
    lastSuccessAt: new Date().toISOString(),
    bundleName: path.basename(backup.path),
    retainedLimit: keepCount,
    removedCount: removed.length,
  });
  console.log(`定时备份完成：${backup.path}`);
  console.log(`保留上限：${keepCount}；本次清理：${removed.length}`);
}

const isDirectExecution = process.argv[1]
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectExecution) {
  main().catch(async (error) => {
    await writeBackupStatus({
      status: "failed",
      lastAttemptAt: new Date().toISOString(),
      error: error instanceof Error ? error.message : "unknown",
    }).catch(() => undefined);
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
