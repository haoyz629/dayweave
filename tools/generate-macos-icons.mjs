import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const iconsDir = path.join(root, "src-tauri", "icons");
const TRAY_SIZE = 44;

function sampleCubic(p0, p1, p2, p3, steps = 64) {
  const pts = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x =
      mt * mt * mt * p0[0] +
      3 * mt * mt * t * p1[0] +
      3 * mt * t * t * p2[0] +
      t * t * t * p3[0];
    const y =
      mt * mt * mt * p0[1] +
      3 * mt * mt * t * p1[1] +
      3 * mt * t * t * p2[1] +
      t * t * t * p3[1];
    pts.push([x, y]);
  }
  return pts;
}

// Exact subpaths from src-tauri/icons/tray-macos.svg transformed by:
// translate(1, 1) scale(1.25) in viewBox 0 0 22 22 -> scaled to TRAY_SIZE x TRAY_SIZE.
function buildTrayPolygons(size) {
  const toPx = ([x, y]) => [((x * 1.25 + 1) * size) / 22, ((y * 1.25 + 1) * size) / 22];

  const outer = [[4.5, 2], [8.1, 2]];
  outer.push(...sampleCubic([8.1, 2], [11.9, 2], [14.2, 4.2], [14.2, 7.8]));
  outer.push(...sampleCubic([14.2, 7.8], [14.2, 11.5], [11.8, 14], [7.8, 14]));
  outer.push([2.7, 14]);
  outer.push(...sampleCubic([2.7, 14], [2.0, 14], [1.7, 13.6], [1.8, 13]));
  outer.push([3.4, 3]);
  outer.push(...sampleCubic([3.4, 3], [3.5, 2.3], [3.8, 2], [4.5, 2]));

  const innerW = [
    [4.6, 5],
    [5.7, 11],
    [7.3, 11],
    [8.4, 8.4],
    [9.4, 11],
    [11.0, 11],
    [12.3, 5],
    [10.8, 5],
    [10.1, 8.7],
    [9.1, 6.2],
    [7.9, 6.2],
    [6.8, 8.7],
    [6.1, 5],
  ];

  return [outer.map(toPx), innerW.map(toPx)];
}

function pointInPolygon(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function rasterizeMacTrayRgba(size = TRAY_SIZE) {
  const polys = buildTrayPolygons(size);
  const rgba = Buffer.alloc(size * size * 4);
  const samples = 8;
  const invTotal = 1 / (samples * samples);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let covered = 0;
      for (let sy = 0; sy < samples; sy++) {
        const py = y + (sy + 0.5) / samples;
        for (let sx = 0; sx < samples; sx++) {
          const px = x + (sx + 0.5) / samples;
          let inside = false;
          for (const poly of polys) {
            if (pointInPolygon(px, py, poly)) inside = !inside;
          }
          if (inside) covered++;
        }
      }
      const alpha = Math.round(covered * invTotal * 255);
      const offset = (y * size + x) * 4;
      // Template icon pixels are pure black (#000000) with coverage in alpha.
      rgba[offset] = 0;
      rgba[offset + 1] = 0;
      rgba[offset + 2] = 0;
      rgba[offset + 3] = alpha;
    }
  }
  return rgba;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let k = 0; k < 8; k++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodeRgbaPng(rgba, width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function generateIcns() {
  if (process.platform !== "darwin") {
    console.log("Skipping icon.icns regeneration on non-macOS host.");
    return;
  }
  const srcPng = path.join(iconsDir, "icon.png");
  const tmpDir = mkdtempSync(path.join(tmpdir(), "dayweave-icns-"));
  const iconset = path.join(tmpDir, "dayweave.iconset");
  try {
    execFileSync("mkdir", ["-p", iconset]);
    const specs = [
      [16, "icon_16x16.png"],
      [32, "icon_16x16@2x.png"],
      [32, "icon_32x32.png"],
      [64, "icon_32x32@2x.png"],
      [128, "icon_128x128.png"],
      [256, "icon_128x128@2x.png"],
      [256, "icon_256x256.png"],
      [512, "icon_256x256@2x.png"],
      [512, "icon_512x512.png"],
    ];
    for (const [sz, name] of specs) {
      execFileSync("sips", ["-z", String(sz), String(sz), srcPng, "--out", path.join(iconset, name)], {
        stdio: "ignore",
      });
    }
    copyFileSync(srcPng, path.join(iconset, "icon_512x512@2x.png"));
    execFileSync("iconutil", ["-c", "icns", iconset, "-o", path.join(iconsDir, "icon.icns")]);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

const check = process.argv.includes("--check");
const rgba = rasterizeMacTrayRgba(TRAY_SIZE);
const png = encodeRgbaPng(rgba, TRAY_SIZE, TRAY_SIZE);
const rgbaPath = path.join(iconsDir, "tray-macos.rgba");
const pngPath = path.join(iconsDir, "tray-macos.png");

if (check) {
  if (!readFileSync(rgbaPath).equals(rgba)) throw new Error("tray-macos.rgba differs from generated template");
  if (!readFileSync(pngPath).equals(png)) throw new Error("tray-macos.png differs from generated template");
  console.log("macOS template tray assets verified.");
} else {
  writeFileSync(rgbaPath, rgba);
  writeFileSync(pngPath, png);
  if (process.argv.includes("--icns")) {
    generateIcns();
  }
  console.log("Generated macOS template tray RGBA and PNG (44x44).");
}
