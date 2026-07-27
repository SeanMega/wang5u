import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { makeBackupFilename, resolveBackupRoot } from "./backup-common.mjs";

export const BUNDLE_EXTENSION = ".wwbackup";
export const BUNDLE_FORMAT_VERSION = 1;

function runWithFileOutput(command, args, outputHandle) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", outputHandle.fd, "inherit"],
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`备份命令失败（${signal ? `signal ${signal}` : `exit ${code}`}）`));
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

export async function sha256(filename) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest("hex");
}

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

export function normalizeHostDataPath(value, cwd = process.cwd()) {
  const input = value.trim();
  const normalized = path.posix.normalize(input.replaceAll("\\", "/"));
  if (path.resolve(cwd) !== "/app" && (normalized === "/app/data" || normalized.startsWith("/app/data/"))) {
    return path.join(cwd, normalized.slice("/app/".length));
  }
  return input;
}

export function resolveMediaRoot(value = process.env.MEDIA_ROOT || "data/uploads", cwd = process.cwd()) {
  const input = normalizeHostDataPath(value, cwd);
  if (!input || input.includes("\0")) throw new Error("MEDIA_ROOT 不是有效路径");
  const root = path.resolve(cwd, input);
  const filesystemRoot = path.parse(root).root;
  if (root === filesystemRoot || root === path.resolve(cwd)) {
    throw new Error("MEDIA_ROOT 必须指向专用子目录");
  }
  return root;
}

export function assertRootsDoNotOverlap(backupRoot, mediaRoot) {
  if (isInside(backupRoot, mediaRoot) || isInside(mediaRoot, backupRoot)) {
    throw new Error("BACKUP_ROOT 与 MEDIA_ROOT 不能相互包含");
  }
}

async function resolvePhysicalPath(candidate) {
  let current = path.resolve(candidate);
  const missingSegments = [];
  while (true) {
    try {
      const physicalParent = await realpath(current);
      return path.join(physicalParent, ...missingSegments);
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missingSegments.unshift(path.basename(current));
      current = parent;
    }
  }
}

export async function assertPhysicalRootsDoNotOverlap(backupRoot, mediaRoot) {
  const [physicalBackupRoot, physicalMediaRoot] = await Promise.all([
    resolvePhysicalPath(backupRoot),
    resolvePhysicalPath(mediaRoot),
  ]);
  assertRootsDoNotOverlap(physicalBackupRoot, physicalMediaRoot);
  return { physicalBackupRoot, physicalMediaRoot };
}

export function makeBundleFilename(now = new Date()) {
  return makeBackupFilename(now).replace(/\.dump$/i, BUNDLE_EXTENSION);
}

export function buildSafeConfiguration(env = process.env) {
  const model = env.MINIMAX_MODEL?.trim();
  return {
    schemaVersion: 1,
    safeValues: model ? { minimaxModel: model.slice(0, 128) } : {},
    configured: {
      minimaxApi: Boolean(env.MINIMAX_API_KEY?.trim()),
      homeAssistantOutbound: Boolean(env.HOME_ASSISTANT_URL?.trim() && env.HOME_ASSISTANT_TOKEN?.trim()),
      homeAssistantWebhook: Boolean(env.HOME_ASSISTANT_WEBHOOK_SECRET?.trim()),
      accessProtection: Boolean(env.APP_ACCESS_TOKEN?.trim()),
    },
    environmentVariableNames: {
      required: ["POSTGRES_DB", "POSTGRES_USER", "POSTGRES_PASSWORD"],
      optional: [
        "MINIMAX_API_KEY",
        "MINIMAX_BASE_URL",
        "MINIMAX_MODEL",
        "MINIMAX_TIMEOUT_MS",
        "HOME_ASSISTANT_URL",
        "HOME_ASSISTANT_TOKEN",
        "HOME_ASSISTANT_WEBHOOK_SECRET",
        "APP_ORIGIN",
        "APP_ALLOWED_ORIGINS",
        "APP_ACCESS_TOKEN",
        "MEDIA_ROOT",
        "BACKUP_ROOT",
        "BACKUP_REQUIRED_MOUNT",
        "BACKUP_RETENTION_COUNT",
      ],
    },
    secretsIncluded: false,
  };
}

export async function copyMediaTree(sourceRoot, targetRoot) {
  const files = [];

  async function visit(sourceDir, targetDir, relativeDir = "") {
    await mkdir(targetDir, { recursive: true, mode: 0o700 });
    const entries = await readdir(sourceDir, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
      const source = path.join(sourceDir, entry.name);
      const target = path.join(targetDir, entry.name);
      const relative = path.posix.join(relativeDir.split(path.sep).join(path.posix.sep), entry.name);
      if (relative.includes("\0") || relative.includes("\r") || relative.includes("\n") || relative.includes("\\")) {
        throw new Error(`媒体目录包含不可移植路径：${JSON.stringify(relative)}`);
      }
      const sourceStat = await lstat(source);
      if (sourceStat.isSymbolicLink()) throw new Error(`媒体目录不允许符号链接：${relative}`);
      if (sourceStat.isDirectory()) {
        await visit(source, target, path.join(relativeDir, entry.name));
        continue;
      }
      if (!sourceStat.isFile()) throw new Error(`媒体目录包含不支持的文件类型：${relative}`);
      await copyFile(source, target);
      const copiedStat = await stat(target);
      files.push({
        path: `media/${relative}`,
        size: copiedStat.size,
        sha256: await sha256(target),
      });
    }
  }

  let sourceStat;
  try {
    sourceStat = await lstat(sourceRoot);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      await mkdir(targetRoot, { recursive: true, mode: 0o700 });
      return files;
    }
    throw error;
  }
  if (sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) {
    throw new Error("MEDIA_ROOT 必须是普通目录，不允许符号链接");
  }
  await visit(sourceRoot, targetRoot);

  return files;
}

async function writeChecksums(bundleRoot, entries) {
  const sorted = [...entries].sort((left, right) => left.path.localeCompare(right.path));
  const body = sorted.map((entry) => `${entry.sha256}  ${entry.path}`).join("\n");
  await writeFile(path.join(bundleRoot, "checksums.sha256"), `${body}\n`, { mode: 0o600 });
}

function runningServices() {
  return run("docker", ["compose", "ps", "--status", "running", "--services"], "pipe")
    .split("\n")
    .map((service) => service.trim())
    .filter(Boolean);
}

export async function createBackupBundle({
  backupRoot: configuredBackupRoot = process.env.BACKUP_ROOT || "data/backups",
  mediaRoot: configuredMediaRoot = process.env.MEDIA_ROOT || "data/uploads",
  now = new Date(),
} = {}) {
  const backupRoot = resolveBackupRoot(normalizeHostDataPath(configuredBackupRoot));
  const mediaRoot = resolveMediaRoot(configuredMediaRoot);
  assertRootsDoNotOverlap(backupRoot, mediaRoot);
  await mkdir(backupRoot, { recursive: true, mode: 0o700 });

  const { physicalBackupRoot: realBackupRoot } = await assertPhysicalRootsDoNotOverlap(backupRoot, mediaRoot);
  const finalPath = path.join(realBackupRoot, makeBundleFilename(now));
  const temporaryPath = `${finalPath}.partial-${randomUUID()}`;
  await mkdir(temporaryPath, { mode: 0o700 });

  const databasePath = path.join(temporaryPath, "database.dump");
  let output;
  let shouldRestartApp = false;

  try {
    shouldRestartApp = runningServices().includes("app");
    if (shouldRestartApp) run("docker", ["compose", "stop", "app"]);

    output = await open(databasePath, "wx", 0o600);
    await runWithFileOutput(
      "docker",
      [
        "compose",
        "exec",
        "-T",
        "db",
        "sh",
        "-c",
        'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --no-acl',
      ],
      output,
    );
    await output.close();
    output = undefined;

    const databaseStat = await stat(databasePath);
    const databaseEntry = {
      path: "database.dump",
      size: databaseStat.size,
      sha256: await sha256(databasePath),
    };
    const mediaEntries = await copyMediaTree(mediaRoot, path.join(temporaryPath, "media"));
    const mediaBytes = mediaEntries.reduce((total, entry) => total + entry.size, 0);

    const manifest = {
      format: "wangwuyou-backup-bundle",
      formatVersion: BUNDLE_FORMAT_VERSION,
      createdAt: now.toISOString(),
      database: databaseEntry,
      media: {
        root: "media",
        fileCount: mediaEntries.length,
        totalBytes: mediaBytes,
        files: mediaEntries,
      },
      configuration: buildSafeConfiguration(),
    };
    const manifestPath = path.join(temporaryPath, "manifest.json");
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    const manifestStat = await stat(manifestPath);
    const manifestEntry = {
      path: "manifest.json",
      size: manifestStat.size,
      sha256: await sha256(manifestPath),
    };
    await writeChecksums(temporaryPath, [databaseEntry, manifestEntry, ...mediaEntries]);
    await rename(temporaryPath, finalPath);

    return { path: finalPath, manifest };
  } catch (error) {
    await output?.close().catch(() => undefined);
    await rm(temporaryPath, { recursive: true, force: true });
    throw error;
  } finally {
    if (shouldRestartApp) run("docker", ["compose", "start", "app"]);
  }
}

async function main() {
  const result = await createBackupBundle();
  console.log(`备份已完成：${result.path}`);
  console.log(`内容：PostgreSQL + ${result.manifest.media.fileCount} 个媒体文件 + 非敏感配置清单`);
}

const isDirectExecution = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectExecution) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
