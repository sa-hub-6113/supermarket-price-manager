import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitWithin, shrinkToLimit, MAX_IMAGE_BYTES } from '../public/js/lib/image-size.js';

test('fitWithin: 横長・縦長は長辺を合わせ、比率を保つ', () => {
  assert.deepEqual(fitWithin(4000, 3000, 1280), { width: 1280, height: 960 });
  assert.deepEqual(fitWithin(3000, 4000, 1280), { width: 960, height: 1280 });
  assert.deepEqual(fitWithin(4032, 3024, 2048), { width: 2048, height: 1536 });
});

test('fitWithin: 小さい画像は拡大しない', () => {
  assert.deepEqual(fitWithin(800, 600, 1280), { width: 800, height: 600 });
  assert.deepEqual(fitWithin(1280, 720, 1280), { width: 1280, height: 720 });
});

test('fitWithin: 極端な比率でも 1px 以上', () => {
  assert.deepEqual(fitWithin(10000, 1, 1000), { width: 1000, height: 1 });
});

/** 面積×品質に比例するサイズを返す擬似エンコーダ */
function fakeEncoder(bytesPerPixelAt085) {
  const calls = [];
  const encode = async (w, h, q) => {
    calls.push([w, h, q]);
    return { size: Math.round(w * h * bytesPerPixelAt085 * (q / 0.85)) };
  };
  return { encode, calls };
}

test('shrinkToLimit: 最初の品質 0.85 で収まればそのまま（値札は長辺 1280）', async () => {
  const { encode, calls } = fakeEncoder(0.5);
  const r = await shrinkToLimit({ width: 4000, height: 3000, mode: 'tag', encode });
  assert.equal(r.ok, true);
  assert.deepEqual([r.width, r.height, r.quality, r.attempts], [1280, 960, 0.85, 1]);
  assert.deepEqual(calls, [[1280, 960, 0.85]]);
});

test('shrinkToLimit: チラシは長辺 2048', async () => {
  const { encode } = fakeEncoder(0.1);
  const r = await shrinkToLimit({ width: 3024, height: 4032, mode: 'flyer', encode });
  assert.deepEqual([r.width, r.height], [1536, 2048]);
});

test('shrinkToLimit: 0.85 → 0.7 → 寸法 0.8 倍の順に試す', async () => {
  // 2.2 bytes/px: 0.85 は 2.70MB（超過）、0.7 は 2.23MB
  const { encode, calls } = fakeEncoder(2.2);
  const r = await shrinkToLimit({ width: 1280, height: 960, encode });
  assert.equal(r.ok, true);
  assert.equal(r.quality, 0.7);
  assert.deepEqual(calls.map((c) => c[2]), [0.85, 0.7]);

  const big = fakeEncoder(3.5);
  const r2 = await shrinkToLimit({ width: 1280, height: 960, encode: big.encode });
  assert.equal(r2.ok, true);
  assert.deepEqual(big.calls.map((c) => [c[0], c[2]]), [[1280, 0.85], [1280, 0.7], [1024, 0.7]]);
  assert.ok(r2.blob.size <= MAX_IMAGE_BYTES);
});

test('shrinkToLimit: 4 回縮小しても超えるなら TOO_LARGE（合計 6 回）', async () => {
  const { encode, calls } = fakeEncoder(100);
  const r = await shrinkToLimit({ width: 1280, height: 960, encode });
  assert.deepEqual(r, { ok: false, code: 'TOO_LARGE', attempts: 6 });
  assert.equal(calls.length, 6);
  assert.deepEqual(calls.at(-1).slice(0, 2), [524, 393]); // 1280*0.8^4 ≒ 524
});

test('shrinkToLimit: encode が null を返したら次を試す', async () => {
  let n = 0;
  const r = await shrinkToLimit({ width: 100, height: 100, encode: async () => (n++ === 0 ? null : { size: 10 }) });
  assert.equal(r.ok, true);
  assert.equal(r.attempts, 2);
});
