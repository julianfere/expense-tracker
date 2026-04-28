/**
 * gen-icon.js — Generates app icon PNG at multiple sizes and converts to ICO.
 */
const fs = require('fs');
const path = require('path');

const assetsDir = path.join(__dirname, '..', 'assets');
if (!fs.existsSync(assetsDir)) fs.mkdirSync(assetsDir);

// Build a PNG from scratch using raw pixel manipulation (no external deps needed for simple shapes)
// We'll generate SVG and use Electron's nativeImage or a pure-JS PNG encoder.

// Pure JS minimal PNG encoder
function encodePNG(width, height, pixels) {
  // pixels: Uint8Array of RGBA values, row by row
  const { deflateSync } = require('zlib');

  function crc32(buf) {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[i] = c;
    }
    let crc = 0xffffffff;
    for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  function chunk(type, data) {
    const typeBytes = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crcBuf = Buffer.concat([typeBytes, data]);
    const crcVal = Buffer.alloc(4); crcVal.writeUInt32BE(crc32(crcBuf));
    return Buffer.concat([len, typeBytes, data, crcVal]);
  }

  // IHDR
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 2;  // color type RGB (we'll drop alpha for simplicity, use 6 for RGBA)
  ihdr[9] = 6;  // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  // IDAT — filter byte 0 per row
  const raw = [];
  for (let y = 0; y < height; y++) {
    raw.push(0); // filter type None
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      raw.push(pixels[i], pixels[i+1], pixels[i+2], pixels[i+3]);
    }
  }
  const compressed = deflateSync(Buffer.from(raw));

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', compressed), chunk('IEND', Buffer.alloc(0))]);
}

function renderIcon(size) {
  const pixels = new Uint8Array(size * size * 4);

  const cx = size / 2;
  const cy = size / 2;

  // Background color: #11111b
  const bgR = 0x11, bgG = 0x11, bgB = 0x1b;
  // Accent color: #cba6f7
  const acR = 0xcb, acG = 0xa6, acB = 0xf7;
  // Secondary: #89b4fa (blue)
  const blR = 0x89, blG = 0xb4, blB = 0xfa;

  const radius = size * 0.46;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);

      // Rounded square background
      const rx = Math.abs(dx) / radius;
      const ry = Math.abs(dy) / radius;
      const inBg = Math.pow(rx, 6) + Math.pow(ry, 6) <= 1.0;

      if (!inBg) {
        pixels[idx+3] = 0; // transparent
        continue;
      }

      // Default: background
      let r = bgR, g = bgG, b = bgB, a = 255;

      // Triangle pointing up
      // Vertices: top-center, bottom-left, bottom-right
      const triScale = 0.60;
      const tx = cx;
      const ty = cy - radius * triScale * 0.65;
      const blx = cx - radius * triScale * 0.8;
      const bly = cy + radius * triScale * 0.55;
      const brx = cx + radius * triScale * 0.8;
      const bry = cy + radius * triScale * 0.55;

      // Point-in-triangle test
      function sign(p1x, p1y, p2x, p2y, p3x, p3y) {
        return (p1x - p3x) * (p2y - p3y) - (p2x - p3x) * (p1y - p3y);
      }
      const d1 = sign(x, y, tx, ty, blx, bly);
      const d2 = sign(x, y, blx, bly, brx, bry);
      const d3 = sign(x, y, brx, bry, tx, ty);
      const hasNeg = (d1 < 0) || (d2 < 0) || (d3 < 0);
      const hasPos = (d1 > 0) || (d2 > 0) || (d3 > 0);
      const inTri = !(hasNeg && hasPos);

      if (inTri) {
        // Gradient: top = blue tint, bottom = mauve
        const t = (y - ty) / (bly - ty);
        r = Math.round(acR + (blR - acR) * (1 - t));
        g = Math.round(acG + (blG - acG) * (1 - t));
        b = Math.round(acB + (blB - acB) * (1 - t));
      }

      // Thin horizontal bar under triangle (chart-like accent)
      const barY = cy + radius * 0.38;
      const barH = size * 0.055;
      const barW = radius * 0.85;
      if (Math.abs(y - barY) < barH / 2 && Math.abs(x - cx) < barW) {
        const barT = (x - (cx - barW)) / (barW * 2);
        r = Math.round(blR * barT + acR * (1 - barT));
        g = Math.round(blG * barT + acG * (1 - barT));
        b = Math.round(blB * barT + acB * (1 - barT));
        a = 220;
      }

      pixels[idx] = r;
      pixels[idx+1] = g;
      pixels[idx+2] = b;
      pixels[idx+3] = a;
    }
  }

  return encodePNG(size, size, pixels);
}

// Generate sizes
const sizes = [16, 32, 48, 64, 128, 256];
const pngBuffers = {};

for (const size of sizes) {
  const buf = renderIcon(size);
  const p = path.join(assetsDir, `icon-${size}.png`);
  fs.writeFileSync(p, buf);
  pngBuffers[size] = buf;
  console.log(`Generated icon-${size}.png`);
}

// Convert to ICO using png-to-ico (ESM)
const icoUrl = new URL('file:///' + path.join(__dirname, '..', 'node_modules', 'png-to-ico', 'index.js').replace(/\\/g, '/'));
import(icoUrl.href)
  .then(({ default: pngToIco }) => pngToIco(sizes.map(s => path.join(assetsDir, `icon-${s}.png`))))
  .then(icoBuffer => {
    const icoPath = path.join(assetsDir, 'icon.ico');
    fs.writeFileSync(icoPath, icoBuffer);
    console.log('Generated icon.ico');
  })
  .catch(err => console.error('ICO error:', err));
