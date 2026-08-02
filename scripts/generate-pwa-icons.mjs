import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "..");
const sourcePath = path.join(projectRoot, "assets/brand/wangwuyou-logo-source.png");
const outputDirectory = path.join(projectRoot, "public/icons");
const faviconPath = path.join(projectRoot, "public/favicon.ico");

const palette = [
  [32, 59, 50], // deep forest green
  [244, 241, 232], // warm cream
  [215, 129, 69], // muted amber
];

function nearestPaletteColor(red, green, blue) {
  let best = palette[0];
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const color of palette) {
    const distance = (red - color[0]) ** 2 + (green - color[1]) ** 2 + (blue - color[2]) ** 2;
    if (distance < bestDistance) {
      best = color;
      bestDistance = distance;
    }
  }

  return best;
}

async function createFlatMaster() {
  const size = 1024;
  const pixels = await sharp(await readFile(sourcePath))
    .resize(size, size, { fit: "cover", position: "centre" })
    .removeAlpha()
    .raw()
    .toBuffer();

  for (let offset = 0; offset < pixels.length; offset += 3) {
    const color = nearestPaletteColor(pixels[offset], pixels[offset + 1], pixels[offset + 2]);
    pixels[offset] = color[0];
    pixels[offset + 1] = color[1];
    pixels[offset + 2] = color[2];
  }

  return sharp(pixels, { raw: { width: size, height: size, channels: 3 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

function resizePng(master, size) {
  return sharp(master)
    .resize(size, size, { kernel: sharp.kernel.lanczos3 })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function createMaskableIcon(master) {
  const safeMark = await resizePng(master, 384);
  return sharp({
    create: { width: 512, height: 512, channels: 3, background: { r: 244, g: 241, b: 232 } },
  })
    .composite([{ input: safeMark, left: 64, top: 64 }])
    .png({ compressionLevel: 9 })
    .toBuffer();
}

function createIco(png) {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header[6] = 64;
  header[7] = 64;
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(header.length, 18);
  return Buffer.concat([header, png]);
}

const master = await createFlatMaster();
const [logoMark, icon192, icon512, maskableIcon, appleTouchIcon, faviconPng] = await Promise.all([
  resizePng(master, 128),
  resizePng(master, 192),
  resizePng(master, 512),
  createMaskableIcon(master),
  resizePng(master, 180),
  resizePng(master, 64),
]);

await mkdir(outputDirectory, { recursive: true });
await Promise.all([
  writeFile(path.join(outputDirectory, "logo-mark-128.png"), logoMark),
  writeFile(path.join(outputDirectory, "icon-192.png"), icon192),
  writeFile(path.join(outputDirectory, "icon-512.png"), icon512),
  writeFile(path.join(outputDirectory, "icon-maskable-512.png"), maskableIcon),
  writeFile(path.join(outputDirectory, "apple-touch-icon.png"), appleTouchIcon),
  writeFile(faviconPath, createIco(faviconPng)),
]);

console.log(`Brand and PWA icons written to ${outputDirectory}`);
