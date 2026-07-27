import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  detectImageMimeType,
  MAX_IMAGE_BYTES,
  MediaValidationError,
  resolveMediaRoot,
  resolveMediaStoragePath,
  sanitizeOriginalFilename,
  validateImageBytes,
} from "../lib/media.ts";

test("image types are detected from file signatures instead of extensions", () => {
  assert.equal(detectImageMimeType(Uint8Array.from([0xff, 0xd8, 0xff, 0x00])), "image/jpeg");
  assert.equal(detectImageMimeType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])), "image/png");
  assert.equal(detectImageMimeType(Uint8Array.from([
    0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50,
  ])), "image/webp");
  assert.equal(detectImageMimeType(Uint8Array.from([0x47, 0x49, 0x46, 0x38])), null);
});

test("image validation rejects spoofed or oversized uploads", () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
  assert.throws(() => validateImageBytes(png, "image/jpeg"), MediaValidationError);
  assert.throws(() => validateImageBytes(new Uint8Array(MAX_IMAGE_BYTES + 1), "image/png"), /10 MB/);
  const validated = validateImageBytes(png, "image/png");
  assert.equal(validated.mimeType, "image/png");
  assert.match(validated.sha256, /^[0-9a-f]{64}$/);
});

test("media storage paths cannot escape their dedicated root", () => {
  const root = resolveMediaRoot("data/uploads", "/tmp/wangwuyou");
  assert.equal(root, "/tmp/wangwuyou/data/uploads");
  assert.equal(
    resolveMediaStoragePath(root, "images/2026/07/asset.webp"),
    path.join(root, "images/2026/07/asset.webp"),
  );
  assert.throws(() => resolveMediaStoragePath(root, "../private/.env"), /无效/);
  assert.throws(() => resolveMediaStoragePath(root, "/etc/passwd"), /无效/);
  assert.throws(() => resolveMediaStoragePath(root, "images\\..\\secret"), /无效/);
  assert.throws(() => resolveMediaRoot("/", "/tmp/wangwuyou"), /专用子目录/);
});

test("original filenames are metadata-only and sanitized", () => {
  assert.equal(sanitizeOriginalFilename("../../camera\u0000.jpg"), "camera.jpg");
  assert.equal(sanitizeOriginalFilename("C:\\fake\\family.png"), "family.png");
});
