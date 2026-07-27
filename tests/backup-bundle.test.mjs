import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertRootsDoNotOverlap,
  assertPhysicalRootsDoNotOverlap,
  buildSafeConfiguration,
  copyMediaTree,
  makeBundleFilename,
  normalizeHostDataPath,
  resolveMediaRoot,
} from "../scripts/backup.mjs";
import {
  parseChecksumFile,
  resolveRestoreInput,
  isIgnorablePlatformMetadataPath,
  validateManifest,
  verifyBackupBundle,
  writerServicesToQuiesce,
} from "../scripts/restore.mjs";

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

test("bundle paths are portable and backup/media roots cannot overlap", () => {
  const projectRoot = "/tmp/wangwuyou-project";
  const backupRoot = path.join(projectRoot, "data/backups");
  const mediaRoot = resolveMediaRoot("data/uploads", projectRoot);
  assert.equal(mediaRoot, path.join(projectRoot, "data/uploads"));
  assert.equal(
    normalizeHostDataPath("/app/data/backups", projectRoot),
    path.join(projectRoot, "data/backups"),
  );
  assert.equal(normalizeHostDataPath("/Volumes/NAS/backups", projectRoot), "/Volumes/NAS/backups");
  assert.doesNotThrow(() => assertRootsDoNotOverlap(backupRoot, mediaRoot));
  assert.throws(() => assertRootsDoNotOverlap(path.join(projectRoot, "data"), mediaRoot), /不能相互包含/);
  assert.equal(
    makeBundleFilename(new Date("2026-07-22T01:02:03.456Z")),
    "wangwuyou-2026-07-22T01-02-03-456Z.wwbackup",
  );
});

test("restore quiesces only database writers that were already running", () => {
  assert.deepEqual(
    writerServicesToQuiesce(["db", "feishu-bot", "app", "migrate", "ai-worker"]),
    ["app", "ai-worker", "feishu-bot"],
  );
  assert.deepEqual(writerServicesToQuiesce(["db", "app"]), ["app"]);
  assert.deepEqual(writerServicesToQuiesce(["db", "migrate"]), []);
});

test("backup verification ignores only known macOS filesystem metadata paths", () => {
  assert.equal(isIgnorablePlatformMetadataPath("._database.dump"), true);
  assert.equal(isIgnorablePlatformMetadataPath("media/._images"), true);
  assert.equal(isIgnorablePlatformMetadataPath("media/images/.DS_Store"), true);
  assert.equal(isIgnorablePlatformMetadataPath("media/images/photo.jpg"), false);
  assert.equal(isIgnorablePlatformMetadataPath("unexpected.txt"), false);
});

test("physical root check catches a backup symlink that points into media", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "wangwuyou-root-safety-"));
  const mediaRoot = path.join(temporaryRoot, "data/uploads");
  const backupLink = path.join(temporaryRoot, "backup-link");
  try {
    await mkdir(mediaRoot, { recursive: true });
    await symlink(mediaRoot, backupLink, "dir");
    await assert.rejects(() => assertPhysicalRootsDoNotOverlap(backupLink, mediaRoot), /不能相互包含/);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("safe configuration records status but never secret values", () => {
  const configuration = buildSafeConfiguration({
    MINIMAX_MODEL: "MiniMax-M3",
    MINIMAX_API_KEY: "minimax-secret-value",
    HOME_ASSISTANT_URL: "http://home-assistant:8123",
    HOME_ASSISTANT_TOKEN: "ha-token-secret-value",
    HOME_ASSISTANT_WEBHOOK_SECRET: "webhook-secret-value",
    APP_ACCESS_TOKEN: "app-secret-value",
    POSTGRES_PASSWORD: "database-secret-value",
  });
  const serialized = JSON.stringify(configuration);
  assert.equal(configuration.secretsIncluded, false);
  assert.deepEqual(configuration.safeValues, { minimaxModel: "MiniMax-M3" });
  assert.equal(configuration.configured.minimaxApi, true);
  assert.equal(configuration.configured.homeAssistantOutbound, true);
  for (const secret of [
    "minimax-secret-value",
    "ha-token-secret-value",
    "webhook-secret-value",
    "app-secret-value",
    "database-secret-value",
  ]) {
    assert.doesNotMatch(serialized, new RegExp(secret));
  }
});

test("media backup copies nested regular files and rejects symlinks", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "wangwuyou-media-backup-"));
  const sourceRoot = path.join(temporaryRoot, "source");
  const targetRoot = path.join(temporaryRoot, "target");
  try {
    await mkdir(path.join(sourceRoot, "2026/07"), { recursive: true });
    await writeFile(path.join(sourceRoot, "2026/07/photo.jpg"), "photo-bytes");
    const entries = await copyMediaTree(sourceRoot, targetRoot);
    assert.deepEqual(entries, [
      {
        path: "media/2026/07/photo.jpg",
        size: 11,
        sha256: digest("photo-bytes"),
      },
    ]);

    await symlink(path.join(sourceRoot, "2026/07/photo.jpg"), path.join(sourceRoot, "linked.jpg"));
    await assert.rejects(() => copyMediaTree(sourceRoot, path.join(temporaryRoot, "unsafe-target")), /符号链接/);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("restore input and checksum parser reject traversal and unsupported paths", () => {
  const backupRoot = "/tmp/wangwuyou-project/data/backups";
  assert.equal(
    resolveRestoreInput(backupRoot, "safe.wwbackup"),
    path.join(backupRoot, "safe.wwbackup"),
  );
  assert.equal(resolveRestoreInput(backupRoot, "legacy.dump"), path.join(backupRoot, "legacy.dump"));
  assert.throws(() => resolveRestoreInput(backupRoot, "../outside.wwbackup"), /BACKUP_ROOT/);
  assert.throws(() => resolveRestoreInput(backupRoot, "backup.zip"), /只允许/);
  assert.throws(() => parseChecksumFile(`${"a".repeat(64)}  ../outside\n`), /不安全路径/);
  assert.throws(() => parseChecksumFile(`${"a".repeat(64)}  media/bad\rname.jpg\n`), /格式无效|不安全路径/);
  assert.throws(
    () => parseChecksumFile(`${"a".repeat(64)}  database.dump\n${"b".repeat(64)}  database.dump\n`),
    /重复/,
  );
});

test("manifest validation requires consistent media totals and a no-secrets declaration", () => {
  const manifest = {
    format: "wangwuyou-backup-bundle",
    formatVersion: 1,
    createdAt: "2026-07-22T01:02:03.456Z",
    database: { path: "database.dump", size: 4, sha256: "a".repeat(64) },
    media: {
      root: "media",
      fileCount: 1,
      totalBytes: 3,
      files: [{ path: "media/2026/07/photo.jpg", size: 3, sha256: "b".repeat(64) }],
    },
    configuration: { secretsIncluded: false },
  };
  assert.equal(validateManifest(JSON.stringify(manifest)).media.fileCount, 1);
  assert.throws(
    () => validateManifest(JSON.stringify({ ...manifest, media: { ...manifest.media, totalBytes: 99 } })),
    /统计/,
  );
  assert.throws(
    () => validateManifest(JSON.stringify({ ...manifest, configuration: { secretsIncluded: true } })),
    /非敏感配置/,
  );
});

test("bundle verifier checks every database, manifest and media byte", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "wangwuyou-backup-test-"));
  const bundleRoot = path.join(temporaryRoot, "fixture.wwbackup");
  const database = Buffer.from("test-database-dump");
  const media = Buffer.from("test-photo");
  try {
    await mkdir(path.join(bundleRoot, "media/2026/07"), { recursive: true });
    await writeFile(path.join(bundleRoot, "database.dump"), database);
    await writeFile(path.join(bundleRoot, "media/2026/07/photo.jpg"), media);
    await writeFile(path.join(bundleRoot, "._database.dump"), "macOS AppleDouble metadata");
    await writeFile(path.join(bundleRoot, "media/2026/.DS_Store"), "Finder metadata");
    const manifest = {
      format: "wangwuyou-backup-bundle",
      formatVersion: 1,
      createdAt: "2026-07-22T01:02:03.456Z",
      database: { path: "database.dump", size: database.length, sha256: digest(database) },
      media: {
        root: "media",
        fileCount: 1,
        totalBytes: media.length,
        files: [{ path: "media/2026/07/photo.jpg", size: media.length, sha256: digest(media) }],
      },
      configuration: { secretsIncluded: false },
    };
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    await writeFile(path.join(bundleRoot, "manifest.json"), manifestBytes);
    await writeFile(
      path.join(bundleRoot, "checksums.sha256"),
      [
        `${digest(database)}  database.dump`,
        `${digest(manifestBytes)}  manifest.json`,
        `${digest(media)}  media/2026/07/photo.jpg`,
        "",
      ].join("\n"),
    );

    const verified = await verifyBackupBundle(bundleRoot);
    assert.equal(verified.manifest.media.fileCount, 1);

    await writeFile(path.join(bundleRoot, "unexpected.txt"), "unlisted content");
    await assert.rejects(() => verifyBackupBundle(bundleRoot), /文件、清单与校验和不一致/);
    await rm(path.join(bundleRoot, "unexpected.txt"));

    await writeFile(path.join(bundleRoot, "media/2026/07/photo.jpg"), "tampered");
    await assert.rejects(() => verifyBackupBundle(bundleRoot), /SHA-256|清单校验/);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
