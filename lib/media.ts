import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const SUPPORTED_IMAGE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

export type SupportedImageMimeType = (typeof SUPPORTED_IMAGE_MIME_TYPES)[number];

const extensionByMimeType: Record<SupportedImageMimeType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export class MediaValidationError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "MediaValidationError";
  }
}

function hasPrefix(bytes: Uint8Array, prefix: number[]) {
  return bytes.length >= prefix.length && prefix.every((value, index) => bytes[index] === value);
}

export function detectImageMimeType(bytes: Uint8Array): SupportedImageMimeType | null {
  if (hasPrefix(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (hasPrefix(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (
    bytes.length >= 12
    && hasPrefix(bytes, [0x52, 0x49, 0x46, 0x46])
    && bytes[8] === 0x57
    && bytes[9] === 0x45
    && bytes[10] === 0x42
    && bytes[11] === 0x50
  ) return "image/webp";
  return null;
}

function normalizeDeclaredMimeType(value: string): SupportedImageMimeType | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === "image/jpg") return "image/jpeg";
  return SUPPORTED_IMAGE_MIME_TYPES.includes(normalized as SupportedImageMimeType)
    ? normalized as SupportedImageMimeType
    : null;
}

export function validateImageBytes(bytes: Uint8Array, declaredMimeType = "") {
  if (bytes.byteLength === 0) throw new MediaValidationError("图片文件不能为空");
  if (bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new MediaValidationError("图片不能超过 10 MB", 413);
  }

  const detectedMimeType = detectImageMimeType(bytes);
  if (!detectedMimeType) {
    throw new MediaValidationError("仅支持 JPEG、PNG 或 WebP 图片");
  }

  if (declaredMimeType) {
    const declared = normalizeDeclaredMimeType(declaredMimeType);
    if (!declared || declared !== detectedMimeType) {
      throw new MediaValidationError("图片类型与文件内容不一致");
    }
  }

  return {
    mimeType: detectedMimeType,
    extension: extensionByMimeType[detectedMimeType],
    byteSize: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

export function resolveMediaRoot(configuredRoot = process.env.MEDIA_ROOT, cwd = process.cwd()) {
  const root = path.resolve(/* turbopackIgnore: true */ cwd, configuredRoot?.trim() || "data/uploads");
  if (root === path.parse(root).root) {
    throw new MediaValidationError("MEDIA_ROOT 必须指向专用子目录", 500);
  }
  return root;
}

export function resolveMediaStoragePath(root: string, storageKey: string) {
  if (!storageKey || storageKey.includes("\0") || path.isAbsolute(storageKey)) {
    throw new MediaValidationError("无效的媒体存储路径", 500);
  }

  const portableKey = storageKey.replaceAll("\\", "/");
  if (portableKey.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new MediaValidationError("无效的媒体存储路径", 500);
  }

  const resolvedRoot = path.resolve(/* turbopackIgnore: true */ root);
  const resolvedFile = path.resolve(/* turbopackIgnore: true */ resolvedRoot, portableKey);
  if (!resolvedFile.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new MediaValidationError("媒体路径越界", 500);
  }
  return resolvedFile;
}

export function sanitizeOriginalFilename(filename: string) {
  const basename = path.basename(/* turbopackIgnore: true */ filename.replaceAll("\\", "/"));
  return basename.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 255) || null;
}

export type StoredMedia = {
  storageKey: string;
  absolutePath: string;
  originalFilename: string | null;
  mimeType: SupportedImageMimeType;
  byteSize: number;
  sha256: string;
};

export async function storeImageFile(file: File): Promise<StoredMedia> {
  if (file.size > MAX_IMAGE_BYTES) throw new MediaValidationError("图片不能超过 10 MB", 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const validated = validateImageBytes(bytes, file.type);
  const now = new Date();
  const directory = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const storageKey = path.posix.join(
    "images",
    directory,
    `${validated.sha256.slice(0, 24)}-${randomUUID()}.${validated.extension}`,
  );
  const root = resolveMediaRoot();
  const absolutePath = resolveMediaStoragePath(root, storageKey);
  await mkdir(
    path.dirname(/* turbopackIgnore: true */ absolutePath),
    { recursive: true, mode: 0o700 },
  );
  await writeFile(/* turbopackIgnore: true */ absolutePath, bytes, { flag: "wx", mode: 0o600 });

  return {
    storageKey,
    absolutePath,
    originalFilename: sanitizeOriginalFilename(file.name),
    mimeType: validated.mimeType,
    byteSize: validated.byteSize,
    sha256: validated.sha256,
  };
}

export async function readStoredMedia(storageKey: string) {
  return readFile(
    /* turbopackIgnore: true */ resolveMediaStoragePath(resolveMediaRoot(), storageKey),
  );
}

export async function removeStoredMedia(storageKey: string) {
  try {
    await unlink(
      /* turbopackIgnore: true */ resolveMediaStoragePath(resolveMediaRoot(), storageKey),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
