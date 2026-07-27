import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  makeBackupFilename,
  resolveBackupRoot,
  resolveRestoreCandidate,
} from "../scripts/backup-common.mjs";

const projectRoot = path.resolve("/tmp/wangwuyou-project");

test("backup root must be a dedicated directory", () => {
  assert.throws(() => resolveBackupRoot("/", projectRoot), /专用子目录/);
  assert.throws(() => resolveBackupRoot(".", projectRoot), /专用子目录/);
  assert.equal(resolveBackupRoot("data/backups", projectRoot), path.join(projectRoot, "data/backups"));
});

test("restore source cannot escape the configured backup root", () => {
  const root = path.join(projectRoot, "data/backups");
  assert.equal(resolveRestoreCandidate(root, "safe.dump"), path.join(root, "safe.dump"));
  assert.throws(() => resolveRestoreCandidate(root, "../outside.dump"), /BACKUP_ROOT/);
  assert.throws(() => resolveRestoreCandidate(root, "notes.sql"), /\.dump/);
  assert.throws(() => resolveRestoreCandidate(root), /请指定/);
});

test("backup filename is deterministic and filesystem-safe", () => {
  const filename = makeBackupFilename(new Date("2026-07-21T04:05:06.789Z"));
  assert.equal(filename, "wangwuyou-2026-07-21T04-05-06-789Z.dump");
  assert.doesNotMatch(filename, /[:/]/);
});
