// クライアント側の読み取りアダプタ（本番 /api/scan）・入力検証・保存ラッパ
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServerScanner } from '../public/js/api/functions.js';
import { validateScanRequest, MAX_SCAN_DATA_LENGTH } from '../public/js/lib/validate.js';
import { ScanError, NO_RETRY_CODES, SCAN_MESSAGES } from '../public/js/lib/scan-errors.js';
import { createStore } from '../public/js/storage.js';
import { createMockFetch } from './helpers/mock-fetch.mjs';

const image = { blob: { size: 3 }, mimeType: 'image/jpeg' };
function scanner(fetch, tokens = ['tok1', 'tok2']) {
  const asked = [];
  const s = createServerScanner({
    fetch,
    getAccessToken: async (o) => {
      asked.push(o?.force ? 'force' : 'normal');
      return o?.force ? tokens[1] : tokens[0];
    },
    toBase64: async () => 'QUJD',
  });
  return { s, asked };
}

test('scan: /api/scan に JWT 付きで {mode, image} を送り、result と usage を返す', async () => {
  const f = createMockFetch([{ method: 'POST', url: '/api/scan', respond: () => ({ status: 200, body: { ok: true, result: { items: [{ name: 'x' }] }, usage: { remaining: 9, limit: 10 }, model: 'm' } }) }]);
  const { s } = scanner(f);
  assert.equal(s.kind, 'server');
  assert.deepEqual(await s.status(), { available: true });
  const r = await s.scan({ mode: 'tag', image });
  assert.deepEqual(r, { result: { items: [{ name: 'x' }] }, usage: { remaining: 9, limit: 10 }, model: 'm' });
  assert.equal(f.calls[0].headers.authorization, 'Bearer tok1');
  assert.deepEqual(f.calls[0].json, { mode: 'tag', image: { mimeType: 'image/jpeg', data: 'QUJD' } });
  assert.ok(f.calls[0].signal instanceof AbortSignal);
});

test('scan: 401 なら 1 回だけトークンを更新して再送', async () => {
  let n = 0;
  const f = createMockFetch([{ method: 'POST', url: '/api/scan', respond: () => (n++ === 0 ? { status: 401, body: { ok: false, error: { code: 'UNAUTHENTICATED' } } } : { status: 200, body: { ok: true, result: { items: [] }, usage: null } }) }]);
  const { s, asked } = scanner(f);
  await s.scan({ mode: 'tag', image });
  assert.deepEqual(asked, ['normal', 'force']);
  assert.equal(f.calls[1].headers.authorization, 'Bearer tok2');
});

test('scan: エラー応答は ScanError（code・利用者向け文言・usage・Retry-After）', async () => {
  const f = createMockFetch([{ method: 'POST', url: '/api/scan', respond: () => ({ status: 429, headers: { 'Retry-After': '30' }, body: { ok: false, error: { code: 'DAILY_LIMIT', message: '今日の読み取り回数を使い切りました。手入力で登録してください' }, usage: { remaining: 0, limit: 100, resetsAt: '2026-12-09T08:00:00.000Z' } } }) }]);
  const { s } = scanner(f);
  await assert.rejects(s.scan({ mode: 'tag', image }), (e) => e instanceof ScanError && e.code === 'DAILY_LIMIT' && e.usage.limit === 100
    && e.retryAfter === 30 && e.retryable === false && e.userMessage.startsWith('今日の読み取り回数'));
});

test('scan: 通信エラー → NETWORK（再試行可）、タイムアウト → GEMINI_TIMEOUT、JSON でない 5xx → GEMINI_UNAVAILABLE', async () => {
  let { s } = scanner(createMockFetch([{ url: '/api/scan', respond: () => new TypeError('Failed to fetch') }]));
  await assert.rejects(s.scan({ mode: 'tag', image }), (e) => e.code === 'NETWORK' && e.retryable);
  ({ s } = scanner(createMockFetch([{ url: '/api/scan', respond: () => Object.assign(new Error('t'), { name: 'TimeoutError' }) }])));
  await assert.rejects(s.scan({ mode: 'tag', image }), (e) => e.code === 'GEMINI_TIMEOUT');
  ({ s } = scanner(createMockFetch([{ url: '/api/scan', respond: () => ({ status: 504, body: '<html>' }) }])));
  await assert.rejects(s.scan({ mode: 'tag', image }), (e) => e.code === 'GEMINI_UNAVAILABLE' && e.message === SCAN_MESSAGES.GEMINI_UNAVAILABLE);
});

test('scan: ログアウト状態なら送信しない', async () => {
  const f = createMockFetch([]);
  const s = createServerScanner({ fetch: f, getAccessToken: async () => null, toBase64: async () => 'x' });
  await assert.rejects(s.scan({ mode: 'tag', image }), (e) => e.code === 'UNAUTHENTICATED');
  assert.equal(f.calls.length, 0);
});

test('ScanError: 上限・設定不備・デモの不許可は再試行させない', () => {
  for (const c of ['DAILY_LIMIT', 'GEMINI_QUOTA_EXHAUSTED', 'SAMPLE_NOT_GRANTED', 'SAMPLE_RATE_LIMITED']) {
    assert.ok(NO_RETRY_CODES.has(c));
    assert.equal(new ScanError(c).retryable, false);
  }
  assert.equal(new ScanError('GEMINI_RATE_LIMITED').retryable, true);
  assert.equal(new ScanError('UNKNOWN_X').message, 'エラーが発生しました');
});

test('validateScanRequest', () => {
  const ok = validateScanRequest({ mode: 'tag', image: { mimeType: 'image/jpeg', data: 'QUJD' } });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value, { mode: 'tag', mimeType: 'image/jpeg', data: 'QUJD' });
  assert.equal(validateScanRequest({ mode: 'flyer', image: { mimeType: 'image/webp', data: 'QUI=' } }).ok, true);
  assert.equal(validateScanRequest(null).ok, false);
  assert.equal(validateScanRequest([]).ok, false);
  assert.ok(validateScanRequest({ mode: 'x', image: { mimeType: 'image/jpeg', data: 'QUJD' } }).errors.mode);
  assert.ok(validateScanRequest({ mode: 'tag', image: { mimeType: 'image/gif', data: 'QUJD' } }).errors.mimeType);
  assert.ok(validateScanRequest({ mode: 'tag', image: { mimeType: 'image/jpeg', data: 'data:image/jpeg;base64,QUJD' } }).errors.data);
  assert.ok(validateScanRequest({ mode: 'tag', image: { mimeType: 'image/jpeg', data: 'QUJ' } }).errors.data); // 長さが 4 の倍数でない
  assert.ok(validateScanRequest({ mode: 'tag', image: { mimeType: 'image/jpeg', data: 'A'.repeat(MAX_SCAN_DATA_LENGTH + 4) } }).errors.data);
  assert.equal(validateScanRequest({ mode: 'tag', image: { mimeType: 'image/jpeg', data: 'A'.repeat(MAX_SCAN_DATA_LENGTH) } }).ok, true);
});

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}

test('createStore: 接頭辞付きで JSON 保存。backend が例外を投げたらメモリにフォールバック', () => {
  const b = memStorage();
  const s = createStore('local', { prefix: 'p:', backend: b });
  assert.equal(s.persistent, true);
  s.set('a', { x: 1 });
  assert.equal(b.m.get('p:a'), '{"x":1}');
  assert.deepEqual(s.get('a'), { x: 1 });
  s.remove('a');
  assert.equal(s.get('a'), null);

  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); }, removeItem() { throw new Error('denied'); } };
  const t = createStore('local', { prefix: 'p:', backend: broken });
  assert.equal(t.set('a', [1]), false);
  assert.deepEqual(t.get('a'), [1]);
  t.remove('a');
  assert.equal(t.get('a'), null);

  // getItem は成功し setItem だけ例外（容量超過）: 新しい値を返し、古い値を返さない（M-5）
  const quota = memStorage();
  quota.setItem('p:a', '"old"');
  const realSet = quota.setItem;
  quota.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
  const q = createStore('session', { prefix: 'p:', backend: quota });
  assert.equal(q.persistent, true);
  assert.equal(q.set('a', 'new'), false);
  assert.equal(q.get('a'), 'new');
  assert.equal(q.set('b', 1), false);
  assert.equal(q.get('b'), 1);
  assert.equal(q.persistent, false);
  q.remove('a');
  assert.equal(quota.m.has('p:a'), false);
  assert.equal(q.get('a'), null);
  // 書き込みが回復したら backend に保存し、メモリの古い値は使わない
  quota.setItem = realSet;
  assert.equal(q.set('b', 2), true);
  assert.equal(q.get('b'), 2);

  const none = createStore('session', { backend: null });
  assert.equal(none.persistent, false);
  none.set('k', 'v');
  assert.equal(none.get('k'), 'v');
  // 既定（Node には localStorage が無い / 例外）でも動く
  const def = createStore('local', { prefix: 'z:' });
  def.set('k', 1);
  assert.equal(def.get('k'), 1);
});
