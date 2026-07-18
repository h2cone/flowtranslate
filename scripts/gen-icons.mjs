// Generate FlowTranslate extension icons (pure JS PNG encoder, no external deps).
// Look: mist-white paper + ink text direction + single teal (#0d9488) status color.
// Run: node scripts/gen-icons.mjs
import { deflateSync, crc32 } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(__dirname, '../public/icons');

const TEAL = [13, 148, 136, 255]; // #0d9488
const INK = [15, 23, 42, 255]; // #0f172a
const PAPER = [248, 250, 252, 255]; // #f8fafc
const TRANSPARENT = [0, 0, 0, 0];

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makePng(size, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const rowLen = size * 4;
  const raw = Buffer.alloc((rowLen + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (rowLen + 1)] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = rgba(x, y);
      const off = y * (rowLen + 1) + 1 + x * 4;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
      raw[off + 3] = a;
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Draw: rounded teal base + center "paper" square + two opposing flow lines (translate / flow)
function iconRgba(size) {
  const s = size;
  const r = s * 0.22; // corner radius
  const cy = s / 2;
  // Paper square
  const pad = s * 0.26;
  const pw = s - pad * 2;
  // Flow-line parameters
  const lineY1 = cy - s * 0.08;
  const lineY2 = cy + s * 0.1;
  const lineH = Math.max(1, Math.round(s * 0.07));

  return (x, y) => {
    // Rounded-rect mask
    const inCorner =
      x < r && y < r
        ? (r - x) ** 2 + (r - y) ** 2 > r * r
        : x > s - r && y < r
          ? (x - (s - r - 1)) ** 2 + (r - y) ** 2 > r * r
          : x < r && y > s - r
            ? (r - x) ** 2 + (y - (s - r - 1)) ** 2 > r * r
            : x > s - r && y > s - r
              ? (x - (s - r - 1)) ** 2 + (y - (s - r - 1)) ** 2 > r * r
              : false;
    if (inCorner || x < 0 || y < 0 || x >= s || y >= s) return TRANSPARENT;

    // Paper area
    if (x >= pad && x < pad + pw && y >= pad && y < pad + pw) {
      // Two flow lines: upper (left→right, ink) and lower (right→left, teal)
      if (y >= lineY1 - pad && y < lineY1 - pad + lineH) {
        return INK;
      }
      if (y >= lineY2 - pad && y < lineY2 - pad + lineH) {
        return TEAL;
      }
      return PAPER;
    }
    return TEAL;
  };
}

mkdirSync(OUT_DIR, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const png = makePng(size, iconRgba(size));
  const file = resolve(OUT_DIR, `icon-${size}.png`);
  writeFileSync(file, png);
  console.log(`wrote ${file} (${png.length} bytes)`);
}
// Default icon alias
writeFileSync(resolve(OUT_DIR, 'icon.png'), makePng(128, iconRgba(128)));
console.log('done');
