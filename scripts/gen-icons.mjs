// アイコン PNG を生成して public/icons/ に書き出す（外部ツール不要。node:zlib のみ）
// 使い方: node scripts/gen-icons.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** RGBA ピクセル（Uint8Array, size*size*4）→ PNG */
export function encodePng(size, rgba) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const GREEN = [46, 125, 50, 255];
const WHITE = [255, 255, 255, 255];
const CLEAR = [0, 0, 0, 0];

function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

/** 値札の形（u,v は 0..1。s は図形の大きさの倍率） */
function tagColor(u, v, s, fg, bg) {
  const x = (u - 0.5) / s + 0.5;
  const y = (v - 0.5) / s + 0.5;
  // 札本体（上部を三角に）
  const body = inRoundRect(x, y, 0.2, 0.32, 0.8, 0.86, 0.08)
    || (y >= 0.14 && y < 0.34 && Math.abs(x - 0.5) <= (y - 0.14) * 1.5 + 0.0001);
  if (!body) return bg;
  if ((x - 0.5) ** 2 + (y - 0.3) ** 2 <= 0.05 ** 2) return bg; // 穴
  if (y >= 0.5 && y <= 0.57 && x >= 0.32 && x <= 0.68) return bg; // 線 1
  if (y >= 0.66 && y <= 0.73 && x >= 0.32 && x <= 0.58) return bg; // 線 2
  return fg;
}

function render(size, { scale, fg, bg, cornerRadius = 0 }) {
  const px = new Uint8Array(size * size * 4);
  const SS = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const acc = [0, 0, 0, 0];
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (x + (sx + 0.5) / SS) / size;
          const v = (y + (sy + 0.5) / SS) / size;
          let c = tagColor(u, v, scale, fg, bg);
          if (cornerRadius > 0 && !inRoundRect(u, v, 0, 0, 1, 1, cornerRadius)) c = CLEAR;
          // アルファで重み付けして平均
          acc[0] += c[0] * c[3];
          acc[1] += c[1] * c[3];
          acc[2] += c[2] * c[3];
          acc[3] += c[3];
        }
      }
      const i = (y * size + x) * 4;
      const a = acc[3];
      px[i] = a ? Math.round(acc[0] / a) : 0;
      px[i + 1] = a ? Math.round(acc[1] / a) : 0;
      px[i + 2] = a ? Math.round(acc[2] / a) : 0;
      px[i + 3] = Math.round(a / (SS * SS));
    }
  }
  return encodePng(size, px);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(OUT, { recursive: true });
  const files = {
    'icon-192.png': render(192, { scale: 0.85, fg: WHITE, bg: GREEN, cornerRadius: 0.18 }),
    'icon-512.png': render(512, { scale: 0.85, fg: WHITE, bg: GREEN, cornerRadius: 0.18 }),
    // maskable: 全面を背景色で塗り、図形は中央の安全領域（直径 80%）に収める
    'icon-maskable-512.png': render(512, { scale: 0.62, fg: WHITE, bg: GREEN }),
    // 通知バッジ（P3 で使用）: 透明背景に白の単色
    'badge-72.png': render(72, { scale: 1.0, fg: WHITE, bg: CLEAR }),
  };
  for (const [name, buf] of Object.entries(files)) {
    writeFileSync(join(OUT, name), buf);
    console.log(`wrote public/icons/${name} (${buf.length} bytes)`);
  }
}
