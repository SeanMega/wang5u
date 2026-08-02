import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import manifestModule from "../app/manifest.ts";

const manifest = manifestModule.default ?? manifestModule;

function pngDimensions(buffer) {
  assert.deepEqual([...buffer.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

test("manifest exposes installable PNG icons including a maskable icon", () => {
  const value = manifest();
  assert.equal(value.display, "standalone");
  assert.equal(value.start_url, "/");
  assert.equal(value.scope, "/");
  assert.ok(value.icons?.some((icon) => icon.sizes === "192x192" && icon.type === "image/png"));
  assert.ok(value.icons?.some((icon) => icon.sizes === "512x512" && icon.purpose === "maskable"));
});

test("generated icon files are valid PNGs with declared dimensions", async () => {
  const files = [
    ["public/icons/logo-mark-128.png", 128],
    ["public/icons/icon-192.png", 192],
    ["public/icons/icon-512.png", 512],
    ["public/icons/icon-maskable-512.png", 512],
    ["public/icons/apple-touch-icon.png", 180],
  ];

  for (const [filename, expectedSize] of files) {
    const dimensions = pngDimensions(await readFile(filename));
    assert.deepEqual(dimensions, { width: expectedSize, height: expectedSize });
  }

  const [regular, maskable] = await Promise.all([
    readFile("public/icons/icon-512.png"),
    readFile("public/icons/icon-maskable-512.png"),
  ]);
  assert.equal(regular.equals(maskable), false);
});

test("favicon is a valid single-image ICO file", async () => {
  const favicon = await readFile("public/favicon.ico");
  assert.deepEqual([...favicon.subarray(0, 6)], [0, 0, 1, 0, 1, 0]);
  assert.ok(favicon.length > 22);
});

test("the generated logo is used consistently across the app shell", async () => {
  const files = await Promise.all([
    readFile("components/home-dashboard.tsx", "utf8"),
    readFile("components/app-drawer.tsx", "utf8"),
    readFile("app/login/page.tsx", "utf8"),
    readFile("public/offline.html", "utf8"),
  ]);

  for (const source of files) assert.match(source, /\/icons\/logo-mark-128\.png/);
});

test("service worker never caches API responses and has an offline fallback", async () => {
  const [worker, offline] = await Promise.all([
    readFile("public/sw.js", "utf8"),
    readFile("public/offline.html", "utf8"),
  ]);
  assert.match(worker, /url\.pathname\.startsWith\("\/api\/"\)/);
  assert.match(worker, /request\.mode === "navigate"/);
  assert.match(worker, /caches\.match\("\/offline\.html"\)/);
  assert.match(worker, /wangwuyou-shell-v2/);
  assert.match(worker, /\/icons\/logo-mark-128\.png/);
  assert.match(offline, /现在暂时连不上家庭服务/);
});
