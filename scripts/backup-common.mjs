import path from "node:path";

export const DEFAULT_BACKUP_ROOT = "data/backups";
export const RESTORE_CONFIRMATION = "RESTORE_WANGWUYOU";

export function resolveBackupRoot(value = DEFAULT_BACKUP_ROOT, cwd = process.cwd()) {
  const input = value.trim();
  if (!input || input.includes("\0")) throw new Error("BACKUP_ROOT 不是有效路径");

  const root = path.resolve(cwd, input);
  const filesystemRoot = path.parse(root).root;
  if (root === filesystemRoot || root === path.resolve(cwd)) {
    throw new Error("BACKUP_ROOT 必须指向专用子目录，不能是根目录或项目目录");
  }
  return root;
}

export function resolveRestoreCandidate(backupRoot, value) {
  if (!value?.trim() || value.includes("\0")) throw new Error("请指定要恢复的 .dump 备份文件");
  const candidate = path.isAbsolute(value) ? path.resolve(value) : path.resolve(backupRoot, value);
  const relative = path.relative(backupRoot, candidate);
  if (relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) {
    throw new Error("恢复文件必须位于 BACKUP_ROOT 之内");
  }
  if (path.extname(candidate).toLowerCase() !== ".dump") {
    throw new Error("只允许恢复 .dump 备份文件");
  }
  return candidate;
}

export function makeBackupFilename(now = new Date()) {
  const timestamp = now.toISOString().replace(/[:.]/g, "-");
  return `wangwuyou-${timestamp}.dump`;
}
