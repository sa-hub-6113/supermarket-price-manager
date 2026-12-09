// 画像の縮小（設計書 5.7）。canvas で JPEG に変換し、長辺 1280px（値札）/ 2048px（チラシ）・2.5MB 以下にする。
// 画像はどこにも保存しない（呼び出し側は送信後に参照を破棄する）。
import { shrinkToLimit } from './lib/image-size.js';
import { ScanError } from './lib/scan-errors.js';

async function decode(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    try {
      return await createImageBitmap(file);
    } catch {
      throw new ScanError('IMAGE_DECODE');
    }
  }
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/**
 * @param {Blob} file
 * @param {'tag'|'flyer'} mode
 * @returns {Promise<{blob:Blob, mimeType:'image/jpeg', width:number, height:number, sourceWidth:number, sourceHeight:number}>}
 */
export async function prepareImage(file, mode = 'tag') {
  const bmp = await decode(file);
  try {
    const encode = (w, h, quality) => new Promise((resolve) => {
      const c = makeCanvas(w, h);
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, w, h);
      g.drawImage(bmp, 0, 0, w, h);
      c.toBlob((b) => resolve(b), 'image/jpeg', quality);
    });
    const r = await shrinkToLimit({ width: bmp.width, height: bmp.height, mode, encode });
    if (!r.ok) throw new ScanError('TOO_LARGE');
    return { blob: r.blob, mimeType: 'image/jpeg', width: r.width, height: r.height, sourceWidth: bmp.width, sourceHeight: bmp.height };
  } finally {
    bmp.close?.();
  }
}

/** Blob → base64（data: 接頭辞なし） */
export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const s = String(fr.result || '');
      const i = s.indexOf(',');
      resolve(i >= 0 ? s.slice(i + 1) : '');
    };
    fr.onerror = () => reject(new ScanError('IMAGE_DECODE'));
    fr.readAsDataURL(blob);
  });
}
