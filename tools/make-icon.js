// Vygeneruje assets/icon.png a assets/icon.ico (bez externích závislostí).
// Spuštění: node tools/make-icon.js
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// ---- Návrh ikony (souřadnice 0..1) ----
const C1 = [99, 102, 241], C2 = [34, 211, 238];       // gradient indigo -> cyan (stejné barvy jako aplikace)
const WHITE = [255, 255, 255];
const RING_R = 0.27, STROKE = 0.085, GAP_DEG = 36;    // symbol vypnutí: prstenec s mezerou nahoře + svislá čárka
const CX = 0.5, CY = 0.54;

const sdRoundBox = (x, y, half, r) => {
  const qx = Math.abs(x - 0.5) - (half - r), qy = Math.abs(y - 0.5) - (half - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const sdCapsule = (x, y, ax, ay, bx, by, w) => {
  const pax = x - ax, pay = y - ay, bax = bx - ax, bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h) - w / 2;
};
// Symbol: monitor (správa PC) se sloupcovým grafem uvnitř
function symbolDist(x, y) {
  const T = 0.07;                                              // tloušťka čar
  const qx = Math.abs(x - 0.5) - (0.30 - 0.055), qy = Math.abs(y - 0.43) - (0.20 - 0.055);
  const sdScreen = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - 0.055;
  let d = Math.abs(sdScreen) - T / 2;                          // obrys obrazovky
  d = Math.min(d, sdCapsule(x, y, 0.5, 0.63, 0.5, 0.75, T));   // krk stojanu
  d = Math.min(d, sdCapsule(x, y, 0.35, 0.78, 0.65, 0.78, T)); // podstavec
  const bars = [[0.38, 0.46], [0.50, 0.36], [0.62, 0.41]];     // [x, vrchol]
  for (const [bx, top] of bars) d = Math.min(d, sdCapsule(x, y, bx, top, bx, 0.54, 0.07));
  return d;
}

function shade(x, y) { // vrací [r,g,b,a] 0..1 (neprémiované)
  const bg = sdRoundBox(x, y, 0.5, 0.22);
  if (bg > 0) return [0, 0, 0, 0];
  const t = Math.min(1, Math.max(0, (x * 0.6 + y * 0.8)));
  let col = C1.map((c, i) => c + (C2[i] - c) * t);
  // jemný světlý lesk v horní části
  const gloss = Math.max(0, 0.35 - y) * 0.35;
  col = col.map(c => c + (255 - c) * gloss);
  const sd = symbolDist(x, y);
  const aSym = sd < 0 ? 1 : 0;
  col = col.map((c, i) => c + (WHITE[i] - c) * aSym);
  return [col[0], col[1], col[2], 1];
}

function render(size, ss = 4) {
  const buf = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const c = shade((px + (sx + 0.5) / ss) / size, (py + (sy + 0.5) / ss) / size);
      r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
    }
    const n = ss * ss, o = (py * size + px) * 4;
    buf[o] = a ? Math.round(r / a) : 0; buf[o + 1] = a ? Math.round(g / a) : 0; buf[o + 2] = a ? Math.round(b / a) : 0;
    buf[o + 3] = Math.round(a / n * 255);
  }
  return buf;
}

// ---- PNG ----
const crcTable = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ---- ICO (PNG uvnitř) ----
function ico(images) {
  const head = Buffer.alloc(6); head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let offset = 6 + images.length * 16;
  const entries = images.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size; e[1] = size >= 256 ? 0 : size; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8); e.writeUInt32LE(offset, 12); offset += data.length;
    return e;
  });
  return Buffer.concat([head, ...entries, ...images.map(i => i.data)]);
}

const out = path.join(__dirname, '..', 'assets');
fs.mkdirSync(out, { recursive: true });
const sizes = [16, 24, 32, 48, 64, 128, 256];
const images = sizes.map(size => ({ size, data: png(size, render(size, size <= 48 ? 6 : 4)) }));
fs.writeFileSync(path.join(out, 'icon.png'), images[images.length - 1].data);
fs.writeFileSync(path.join(out, 'icon.ico'), ico(images));
console.log('OK:', fs.readdirSync(out).map(f => `${f} (${fs.statSync(path.join(out, f)).size} B)`).join(', '));
