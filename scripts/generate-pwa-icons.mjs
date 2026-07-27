import { deflateSync } from "node:zlib";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const palette = {
  green: [32, 59, 50, 255],
  cream: [244, 241, 232, 255],
  orange: [215, 129, 69, 255],
};

const crcTable = Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data = Buffer.alloc(0)) {
  const name = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

function encodePng(size, pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND"),
  ]);
}

function createCanvas(size, color) {
  const pixels = Buffer.alloc(size * size * 4);
  for (let index = 0; index < pixels.length; index += 4) {
    pixels[index] = color[0];
    pixels[index + 1] = color[1];
    pixels[index + 2] = color[2];
    pixels[index + 3] = color[3];
  }
  return pixels;
}

function setPixel(pixels, size, x, y, color) {
  if (x < 0 || y < 0 || x >= size || y >= size) return;
  const index = (Math.floor(y) * size + Math.floor(x)) * 4;
  pixels[index] = color[0];
  pixels[index + 1] = color[1];
  pixels[index + 2] = color[2];
  pixels[index + 3] = color[3];
}

function roundedRect(pixels, size, left, top, right, bottom, radius, color) {
  for (let y = Math.floor(top); y < Math.ceil(bottom); y += 1) {
    for (let x = Math.floor(left); x < Math.ceil(right); x += 1) {
      const closestX = Math.max(left + radius, Math.min(x + 0.5, right - radius));
      const closestY = Math.max(top + radius, Math.min(y + 0.5, bottom - radius));
      const dx = x + 0.5 - closestX;
      const dy = y + 0.5 - closestY;
      if (dx * dx + dy * dy <= radius * radius) setPixel(pixels, size, x, y, color);
    }
  }
}

function polygon(pixels, size, points, color) {
  const minY = Math.floor(Math.min(...points.map((point) => point[1])));
  const maxY = Math.ceil(Math.max(...points.map((point) => point[1])));
  for (let y = minY; y <= maxY; y += 1) {
    const intersections = [];
    for (let index = 0; index < points.length; index += 1) {
      const [x1, y1] = points[index];
      const [x2, y2] = points[(index + 1) % points.length];
      if ((y1 <= y + 0.5 && y2 > y + 0.5) || (y2 <= y + 0.5 && y1 > y + 0.5)) {
        intersections.push(x1 + ((y + 0.5 - y1) * (x2 - x1)) / (y2 - y1));
      }
    }
    intersections.sort((a, b) => a - b);
    for (let pair = 0; pair < intersections.length; pair += 2) {
      for (let x = Math.ceil(intersections[pair]); x < intersections[pair + 1]; x += 1) setPixel(pixels, size, x, y, color);
    }
  }
}

function circle(pixels, size, centerX, centerY, radius, color) {
  const radiusSquared = radius * radius;
  for (let y = Math.floor(centerY - radius); y <= Math.ceil(centerY + radius); y += 1) {
    for (let x = Math.floor(centerX - radius); x <= Math.ceil(centerX + radius); x += 1) {
      const dx = x + 0.5 - centerX;
      const dy = y + 0.5 - centerY;
      if (dx * dx + dy * dy <= radiusSquared) setPixel(pixels, size, x, y, color);
    }
  }
}

function downsample(source, sourceSize, targetSize) {
  const scale = sourceSize / targetSize;
  const target = Buffer.alloc(targetSize * targetSize * 4);
  for (let y = 0; y < targetSize; y += 1) {
    for (let x = 0; x < targetSize; x += 1) {
      const totals = [0, 0, 0, 0];
      let samples = 0;
      for (let sy = Math.floor(y * scale); sy < Math.floor((y + 1) * scale); sy += 1) {
        for (let sx = Math.floor(x * scale); sx < Math.floor((x + 1) * scale); sx += 1) {
          const sourceIndex = (sy * sourceSize + sx) * 4;
          for (let channel = 0; channel < 4; channel += 1) totals[channel] += source[sourceIndex + channel];
          samples += 1;
        }
      }
      const targetIndex = (y * targetSize + x) * 4;
      for (let channel = 0; channel < 4; channel += 1) target[targetIndex + channel] = Math.round(totals[channel] / samples);
    }
  }
  return target;
}

function renderIcon(size, maskable = false) {
  const supersample = 4;
  const canvasSize = size * supersample;
  const unit = canvasSize;
  const pixels = createCanvas(canvasSize, maskable ? palette.green : palette.cream);
  if (!maskable) roundedRect(pixels, canvasSize, unit * 0.06, unit * 0.06, unit * 0.94, unit * 0.94, unit * 0.22, palette.green);

  const inset = maskable ? 0.22 : 0.19;
  polygon(
    pixels,
    canvasSize,
    [
      [unit * (inset + 0.02), unit * 0.45],
      [unit * 0.5, unit * 0.25],
      [unit * (0.98 - inset), unit * 0.45],
    ],
    palette.cream,
  );
  roundedRect(pixels, canvasSize, unit * (inset + 0.05), unit * 0.42, unit * (0.95 - inset), unit * 0.76, unit * 0.055, palette.cream);
  roundedRect(pixels, canvasSize, unit * 0.46, unit * 0.51, unit * 0.54, unit * 0.76, unit * 0.018, palette.green);
  circle(pixels, canvasSize, unit * 0.585, unit * 0.59, unit * 0.038, palette.orange);
  return encodePng(size, downsample(pixels, canvasSize, size));
}

const outputDirectory = path.resolve("public/icons");
await mkdir(outputDirectory, { recursive: true });
await Promise.all([
  writeFile(path.join(outputDirectory, "icon-192.png"), renderIcon(192)),
  writeFile(path.join(outputDirectory, "icon-512.png"), renderIcon(512)),
  writeFile(path.join(outputDirectory, "icon-maskable-512.png"), renderIcon(512, true)),
  writeFile(path.join(outputDirectory, "apple-touch-icon.png"), renderIcon(180)),
]);
console.log(`PWA icons written to ${outputDirectory}`);
