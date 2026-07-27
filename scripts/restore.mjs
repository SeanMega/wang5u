import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  access,
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { constants } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertPhysicalRootsDoNotOverlap,
  BUNDLE_EXTENSION,
  BUNDLE_FORMAT_VERSION,
  normalizeHostDataPath,
  resolveMediaRoot,
} from "./backup.mjs";
import { RESTORE_CONFIRMATION, resolveBackupRoot } from "./backup-common.mjs";

function runWithFileInput(command, args, filename, stdout = "inherit") {
  return new Promise((resolve, reject) => {
    const input = createReadStream(filename);
    const child = spawn(command, args, { stdio: ["pipe", stdout, "inherit"] });
    input.pipe(child.stdin);
    input.once("error", reject);
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`恢复命令失败（${signal ? `signal ${signal}` : `exit ${code}`}）`));
    });
  });
}

function run(command, args, stdout = "inherit") {
  const result = spawnSync(command, args, {
    stdio: ["ignore", stdout, "inherit"],
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`命令失败（exit ${result.status}）`);
  return result.stdout || "";
}

async function sha256(filename) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest("hex");
}

function hashesMatch(expected, actual) {
  if (!/^[a-f0-9]{64}$/i.test(expected) || !/^[a-f0-9]{64}$/i.test(actual)) return false;
  return timingSafeEqual(Buffer.from(expected.toLowerCase()), Buffer.from(actual.toLowerCase()));
}

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function assertSafePortablePath(value, expectedPrefix) {
  if (
    typeof value !== "string" ||
    !value ||
    value.includes("\0") ||
    value.includes("\r") ||
    value.includes("\n") ||
    value.includes("\\") ||
    path.posix.isAbsolute(value) ||
    path.posix.normalize(value) !== value ||
    value === ".." ||
    value.startsWith("../") ||
    (expectedPrefix && !value.startsWith(expectedPrefix))
  ) {
    throw new Error(`备份包包含不安全路径：${String(value)}`);
  }
}

export function resolveRestoreInput(backupRoot, value) {
  if (!value?.trim() || value.includes("\0")) {
    throw new Error(`请指定要验证或恢复的 ${BUNDLE_EXTENSION} 备份包或旧 .dump 文件`);
  }
  const candidate = path.isAbsolute(value) ? path.resolve(value) : path.resolve(backupRoot, value);
  if (!isInside(backupRoot, candidate)) throw new Error("恢复来源必须位于 BACKUP_ROOT 之内");
  const extension = path.extname(candidate).toLowerCase();
  if (extension !== BUNDLE_EXTENSION && extension !== ".dump") {
    throw new Error(`只允许恢复 ${BUNDLE_EXTENSION} 备份包或旧 .dump 文件`);
  }
  return candidate;
}

export function parseChecksumFile(value) {
  const checksums = new Map();
  for (const line of value.split(/\r?\n/)) {
    if (!line) continue;
    const match = /^([a-f0-9]{64})  (.+)$/i.exec(line);
    if (!match) throw new Error("checksums.sha256 格式无效");
    const [, digest, relative] = match;
    assertSafePortablePath(relative);
    if (relative === "checksums.sha256" || checksums.has(relative)) {
      throw new Error("checksums.sha256 包含重复或自引用条目");
    }
    checksums.set(relative, digest.toLowerCase());
  }
  if (checksums.size === 0) throw new Error("checksums.sha256 不能为空");
  return checksums;
}

function validateFileEntry(entry, expectedPath, expectedPrefix) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("备份清单文件条目无效");
  assertSafePortablePath(entry.path, expectedPrefix);
  if (expectedPath && entry.path !== expectedPath) throw new Error(`备份清单缺少 ${expectedPath}`);
  if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error(`备份清单文件大小无效：${entry.path}`);
  if (!/^[a-f0-9]{64}$/i.test(entry.sha256)) throw new Error(`备份清单哈希无效：${entry.path}`);
  return { path: entry.path, size: entry.size, sha256: entry.sha256.toLowerCase() };
}

export function validateManifest(value) {
  let manifest;
  try {
    manifest = JSON.parse(value);
  } catch {
    throw new Error("manifest.json 不是有效 JSON");
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("备份清单无效");
  if (manifest.format !== "wangwuyou-backup-bundle" || manifest.formatVersion !== BUNDLE_FORMAT_VERSION) {
    throw new Error("备份包格式或版本不受支持");
  }
  if (typeof manifest.createdAt !== "string" || Number.isNaN(Date.parse(manifest.createdAt))) {
    throw new Error("备份时间无效");
  }

  const database = validateFileEntry(manifest.database, "database.dump");
  if (!manifest.media || typeof manifest.media !== "object" || manifest.media.root !== "media") {
    throw new Error("备份媒体清单无效");
  }
  if (!Array.isArray(manifest.media.files)) throw new Error("备份媒体文件清单无效");
  const mediaFiles = manifest.media.files.map((entry) => validateFileEntry(entry, undefined, "media/"));
  const uniquePaths = new Set(mediaFiles.map((entry) => entry.path));
  if (uniquePaths.size !== mediaFiles.length) throw new Error("备份媒体清单包含重复路径");
  const totalBytes = mediaFiles.reduce((total, entry) => total + entry.size, 0);
  if (manifest.media.fileCount !== mediaFiles.length || manifest.media.totalBytes !== totalBytes) {
    throw new Error("备份媒体统计与文件清单不一致");
  }
  if (!manifest.configuration || manifest.configuration.secretsIncluded !== false) {
    throw new Error("备份包缺少非敏感配置声明");
  }

  return { ...manifest, database, media: { ...manifest.media, files: mediaFiles } };
}

async function collectFiles(root, relativeDir = "") {
  const files = [];
  const directory = relativeDir ? path.join(root, ...relativeDir.split("/")) : root;
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of entries) {
    const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
    assertSafePortablePath(relative);
    const absolute = path.join(root, ...relative.split("/"));
    const entryStat = await lstat(absolute);
    if (entryStat.isSymbolicLink()) throw new Error(`备份包不允许符号链接：${relative}`);
    if (entryStat.isDirectory()) {
      files.push(...(await collectFiles(root, relative)));
    } else if (entryStat.isFile()) {
      files.push(relative);
    } else {
      throw new Error(`备份包包含不支持的文件类型：${relative}`);
    }
  }
  return files;
}

export function isIgnorablePlatformMetadataPath(relative) {
  return relative
    .split("/")
    .some((segment) => segment === ".DS_Store" || segment.startsWith("._"));
}

async function assertRegularFile(filename, label) {
  const fileStat = await lstat(filename);
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) throw new Error(`${label} 必须是普通文件`);
  return fileStat;
}

export async function verifyBackupBundle(bundleRoot) {
  const rootStat = await lstat(bundleRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error("备份包必须是普通目录");
  const manifestPath = path.join(bundleRoot, "manifest.json");
  const checksumPath = path.join(bundleRoot, "checksums.sha256");
  const databasePath = path.join(bundleRoot, "database.dump");
  await Promise.all([
    assertRegularFile(manifestPath, "manifest.json"),
    assertRegularFile(checksumPath, "checksums.sha256"),
    assertRegularFile(databasePath, "database.dump"),
  ]);

  const manifest = validateManifest(await readFile(manifestPath, "utf8"));
  const checksums = parseChecksumFile(await readFile(checksumPath, "utf8"));
  const actualFiles = await collectFiles(bundleRoot);
  const expectedFiles = ["database.dump", "manifest.json", ...manifest.media.files.map((entry) => entry.path)].sort();
  const checksummedFiles = [...checksums.keys()].sort();
  const contentFiles = actualFiles
    .filter((entry) => entry !== "checksums.sha256" && !isIgnorablePlatformMetadataPath(entry))
    .sort();
  if (JSON.stringify(expectedFiles) !== JSON.stringify(checksummedFiles) || JSON.stringify(expectedFiles) !== JSON.stringify(contentFiles)) {
    throw new Error("备份包文件、清单与校验和不一致");
  }

  const manifestEntries = new Map([
    [manifest.database.path, manifest.database],
    ...manifest.media.files.map((entry) => [entry.path, entry]),
  ]);
  for (const relative of expectedFiles) {
    const absolute = path.join(bundleRoot, ...relative.split("/"));
    const fileStat = await assertRegularFile(absolute, relative);
    const digest = await sha256(absolute);
    if (!hashesMatch(checksums.get(relative), digest)) throw new Error(`备份文件 SHA-256 校验失败：${relative}`);
    const manifestEntry = manifestEntries.get(relative);
    if (manifestEntry && (manifestEntry.size !== fileStat.size || !hashesMatch(manifestEntry.sha256, digest))) {
      throw new Error(`备份清单校验失败：${relative}`);
    }
  }

  return { bundleRoot, databasePath, manifest };
}

async function verifyLegacyDump(filename) {
  await assertRegularFile(filename, "PostgreSQL 备份");
  const checksumPath = `${filename}.sha256`;
  try {
    await access(checksumPath, constants.R_OK);
  } catch {
    console.warn("未找到 SHA-256 校验文件；将仅验证 PostgreSQL 归档格式。");
    return;
  }
  await assertRegularFile(checksumPath, "SHA-256 校验文件");
  const expected = (await readFile(checksumPath, "utf8")).trim().split(/\s+/)[0];
  const actual = await sha256(filename);
  if (!hashesMatch(expected, actual)) throw new Error("备份文件 SHA-256 校验失败，已拒绝恢复");
}

async function stageMedia(verified, mediaRoot) {
  const parent = path.dirname(mediaRoot);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const stage = path.join(parent, `.${path.basename(mediaRoot)}.restore-new-${randomUUID()}`);
  await mkdir(stage, { mode: 0o700 });
  try {
    for (const entry of verified.manifest.media.files) {
      const relative = entry.path.slice("media/".length);
      const source = path.join(verified.bundleRoot, "media", ...relative.split("/"));
      const target = path.join(stage, ...relative.split("/"));
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await copyFile(source, target);
    }
    return stage;
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}

async function swapMedia(mediaRoot, stage) {
  const oldPath = path.join(path.dirname(mediaRoot), `.${path.basename(mediaRoot)}.restore-old-${randomUUID()}`);
  let hadOriginal = false;
  try {
    const currentStat = await lstat(mediaRoot);
    if (currentStat.isSymbolicLink() || !currentStat.isDirectory()) {
      throw new Error("MEDIA_ROOT 必须是普通目录，不允许符号链接");
    }
    hadOriginal = true;
    await rename(mediaRoot, oldPath);
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
  }

  try {
    await rename(stage, mediaRoot);
  } catch (error) {
    if (hadOriginal) await rename(oldPath, mediaRoot).catch(() => undefined);
    throw error;
  }
  return { oldPath, hadOriginal };
}

async function rollbackMedia(mediaRoot, swap) {
  await rm(mediaRoot, { recursive: true, force: true });
  if (swap.hadOriginal) await rename(swap.oldPath, mediaRoot);
}

function runningServices() {
  return run("docker", ["compose", "ps", "--status", "running", "--services"], "pipe")
    .split("\n")
    .map((service) => service.trim())
    .filter(Boolean);
}

const DATABASE_WRITER_SERVICES = ["app", "ai-worker", "feishu-bot"];

export function writerServicesToQuiesce(services) {
  const running = new Set(services);
  return DATABASE_WRITER_SERVICES.filter((service) => running.has(service));
}

function parseArguments(argv) {
  let verifyOnly = false;
  let source;
  for (const argument of argv) {
    if (argument === "--verify-only") verifyOnly = true;
    else if (argument.startsWith("--")) throw new Error(`未知参数：${argument}`);
    else if (source) throw new Error("只能指定一个备份来源");
    else source = argument;
  }
  return { source, verifyOnly };
}

export async function verifyRestoreSource({ backupRoot, source }) {
  const configuredRoot = resolveBackupRoot(
    normalizeHostDataPath(backupRoot || process.env.BACKUP_ROOT || "data/backups"),
  );
  const requested = resolveRestoreInput(configuredRoot, source);
  const requestedStat = await lstat(requested);
  if (requestedStat.isSymbolicLink()) throw new Error("备份来源不允许符号链接");
  const [realBackupRoot, realSource] = await Promise.all([realpath(configuredRoot), realpath(requested)]);
  resolveRestoreInput(realBackupRoot, realSource);
  const sourceStat = await lstat(realSource);
  const isLegacy = path.extname(realSource).toLowerCase() === ".dump";

  let verified;
  if (isLegacy) {
    if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) throw new Error("旧备份路径必须是普通 .dump 文件");
    await verifyLegacyDump(realSource);
    verified = { type: "legacy", databasePath: realSource, realBackupRoot, realSource };
  } else {
    if (sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) throw new Error(`备份路径必须是 ${BUNDLE_EXTENSION} 目录`);
    verified = { type: "bundle", ...(await verifyBackupBundle(realSource)), realBackupRoot, realSource };
  }

  await runWithFileInput(
    "docker",
    ["compose", "exec", "-T", "db", "pg_restore", "--list"],
    verified.databasePath,
    "ignore",
  );
  return verified;
}

export async function restoreBackup({ backupRoot, mediaRoot, source, verifyOnly = false } = {}) {
  const verified = await verifyRestoreSource({ backupRoot, source });
  if (verifyOnly) return { verified, restored: false };
  if (process.env.RESTORE_CONFIRM !== RESTORE_CONFIRMATION) {
    throw new Error(`恢复会覆盖当前数据。确认时请设置 RESTORE_CONFIRM=${RESTORE_CONFIRMATION}`);
  }

  let resolvedMediaRoot;
  let mediaStage;
  if (verified.type === "bundle") {
    resolvedMediaRoot = resolveMediaRoot(mediaRoot || process.env.MEDIA_ROOT || "data/uploads");
    await assertPhysicalRootsDoNotOverlap(verified.realBackupRoot, resolvedMediaRoot);
    mediaStage = await stageMedia(verified, resolvedMediaRoot);
  }

  const servicesToRestart = writerServicesToQuiesce(runningServices());
  let mediaSwap;
  let databaseRestored = false;
  let migrationsCompleted = false;
  let quiesceAttempted = false;
  try {
    if (servicesToRestart.length > 0) {
      quiesceAttempted = true;
      run("docker", ["compose", "stop", ...servicesToRestart]);
    }
    if (verified.type === "bundle") mediaSwap = await swapMedia(resolvedMediaRoot, mediaStage);
    await runWithFileInput(
      "docker",
      [
        "compose",
        "exec",
        "-T",
        "db",
        "sh",
        "-c",
        'exec pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner --no-acl --single-transaction',
      ],
      verified.databasePath,
    );
    databaseRestored = true;
    run("docker", ["compose", "run", "--rm", "--no-deps", "migrate", "npm", "run", "db:migrate"]);
    migrationsCompleted = true;
    if (mediaSwap?.hadOriginal) {
      await rm(mediaSwap.oldPath, { recursive: true, force: true }).catch((error) => {
        console.warn(`旧媒体目录未能自动清理：${error instanceof Error ? error.message : error}`);
      });
    }
  } catch (error) {
    if (!databaseRestored && verified.type === "bundle" && mediaSwap) {
      try {
        await rollbackMedia(resolvedMediaRoot, mediaSwap);
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], "数据库恢复失败，媒体回滚也未完成");
      }
    }
    if (databaseRestored && !migrationsCompleted) {
      const retained = mediaSwap?.hadOriginal ? `原媒体保留在 ${mediaSwap.oldPath}。` : "";
      throw new Error(`备份数据已恢复，但当前版本的数据库迁移失败；为避免不兼容读写，应用保持停止。${retained}`, {
        cause: error,
      });
    }
    throw error;
  } finally {
    if (mediaStage) await rm(mediaStage, { recursive: true, force: true });
    if (quiesceAttempted && (!databaseRestored || migrationsCompleted)) {
      run("docker", ["compose", "start", ...servicesToRestart]);
    }
  }

  return { verified, restored: true };
}

async function main() {
  const { source, verifyOnly } = parseArguments(process.argv.slice(2));
  const result = await restoreBackup({ source, verifyOnly });
  if (verifyOnly) {
    const kind = result.verified.type === "bundle" ? "数据库、媒体与清单" : "旧数据库归档";
    console.log(`备份验证通过（${kind}）：${path.basename(result.verified.realSource)}`);
  } else {
    console.log(`恢复已完成：${path.basename(result.verified.realSource)}`);
  }
}

const isDirectExecution = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectExecution) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
