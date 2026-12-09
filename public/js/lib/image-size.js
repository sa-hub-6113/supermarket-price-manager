// 画像縮小の寸法計算と縮小ループ（設計書 5.7）。純粋ロジック（canvas は呼び出し側が encode として注入）。

/** 長辺: 値札 1280px、チラシ 2048px */
export const MAX_LONG_EDGE = { tag: 1280, flyer: 2048 };
/** 縮小後の上限（サーバー側上限 3,500,000 文字 ≒ 2.6MB の base64 に収まる） */
export const MAX_IMAGE_BYTES = 2_500_000;
export const JPEG_QUALITY = 0.85;
export const JPEG_QUALITY_LOW = 0.7;
export const SHRINK_FACTOR = 0.8;
export const MAX_SHRINK_STEPS = 4;

/**
 * 長辺が maxLong 以下になるよう縮小した寸法（拡大はしない）
 * @returns {{width:number, height:number}}
 */
export function fitWithin(w, h, maxLong) {
  const W = Math.max(1, Math.round(Number(w) || 0));
  const H = Math.max(1, Math.round(Number(h) || 0));
  const long = Math.max(W, H);
  if (!(maxLong > 0) || long <= maxLong) return { width: W, height: H };
  const r = maxLong / long;
  return { width: Math.max(1, Math.round(W * r)), height: Math.max(1, Math.round(H * r)) };
}

/**
 * 縮小ループ: 品質 0.85 → 0.7 → 寸法 0.8 倍を最大 4 回。
 * @param {{width:number, height:number, mode?:'tag'|'flyer', maxBytes?:number,
 *          encode:(w:number, h:number, quality:number)=>Promise<{size:number}>}} o
 * @returns {Promise<{ok:true, blob:any, width:number, height:number, quality:number, attempts:number}
 *                  |{ok:false, code:'TOO_LARGE', attempts:number}>}
 */
export async function shrinkToLimit({ width, height, mode = 'tag', maxBytes = MAX_IMAGE_BYTES, encode }) {
  let { width: w, height: h } = fitWithin(width, height, MAX_LONG_EDGE[mode] ?? MAX_LONG_EDGE.tag);
  let attempts = 0;
  const tryEncode = async (q) => {
    attempts++;
    const blob = await encode(w, h, q);
    return blob && blob.size <= maxBytes ? blob : null;
  };
  let blob = await tryEncode(JPEG_QUALITY);
  if (blob) return { ok: true, blob, width: w, height: h, quality: JPEG_QUALITY, attempts };
  blob = await tryEncode(JPEG_QUALITY_LOW);
  if (blob) return { ok: true, blob, width: w, height: h, quality: JPEG_QUALITY_LOW, attempts };
  for (let i = 0; i < MAX_SHRINK_STEPS; i++) {
    w = Math.max(1, Math.round(w * SHRINK_FACTOR));
    h = Math.max(1, Math.round(h * SHRINK_FACTOR));
    blob = await tryEncode(JPEG_QUALITY_LOW);
    if (blob) return { ok: true, blob, width: w, height: h, quality: JPEG_QUALITY_LOW, attempts };
  }
  return { ok: false, code: 'TOO_LARGE', attempts };
}
