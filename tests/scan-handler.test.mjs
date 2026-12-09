import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScanHandler } from '../netlify/lib/scan-handler.mjs';
import { createMockFetch, createLog } from './helpers/mock-fetch.mjs';

const NOW = new Date('2026-12-09T03:00:00.000Z'); // 12:00 JST（冬: 窓の開始は 12/8 17:00 JST = 08:00Z）
const UID = '6f1c1f3e-0000-4000-8000-000000000001';
const TOKEN = 'user.jwt.TOKENSECRET';
const env = {
  SUPABASE_URL: 'https://p.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  GEMINI_API_KEY: 'AIza-GEMINI-SECRET',
};
const IMG = 'QUJD'.repeat(10);
const geminiOk = (items = [{ name: '明治おいしい牛乳', price_incl_tax: 257, price_excl_tax: 238, tax_rate: 8, quantity: 1, unit: 'L', is_sale: false, confidence: 0.92 }]) => ({
  status: 200,
  body: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ image_kind: 'price_tag', store_name: null, items }) }] } }] },
});

function routes({ count = 3, gemini = () => geminiOk(), members = [{ family_id: 'fam1', role: 'member' }], userStatus = 200, logStatus = 201, countStatus = 200 } = {}) {
  return createMockFetch([
    { method: 'GET', url: 'https://p.supabase.co/auth/v1/user', respond: () => ({ status: userStatus, body: { id: UID, email: 'a@example.com' } }) },
    { method: 'GET', url: /\/rest\/v1\/family_members/, respond: () => ({ status: 200, body: members }) },
    { method: 'GET', url: /\/rest\/v1\/scan_logs/, respond: () => ({ status: countStatus, headers: { 'Content-Range': `0-0/${count}` }, body: [] }) },
    { method: 'POST', url: /\/rest\/v1\/scan_logs/, respond: () => ({ status: logStatus }) },
    { method: 'POST', url: /generativelanguage\.googleapis\.com/, respond: (c) => gemini(c) },
  ]);
}

function req(body, { method = 'POST', auth = `Bearer ${TOKEN}` } = {}) {
  return new Request('https://x/api/scan', {
    method,
    headers: { ...(auth ? { Authorization: auth } : {}), 'Content-Type': 'application/json' },
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
}

async function run(fetch, body = { mode: 'tag', image: { mimeType: 'image/jpeg', data: IMG } }, { e = env, opts, log = createLog() } = {}) {
  const h = createScanHandler({ env: e, fetch, now: () => NOW, sleep: async () => {}, log });
  const res = await h(req(body, opts));
  const text = await res.text();
  return { res, status: res.status, body: JSON.parse(text), text, log };
}

const calledGemini = (f) => f.calls.some((c) => c.url.includes('generativelanguage'));
const logCalls = (f) => f.calls.filter((c) => c.method === 'POST' && c.url.includes('/scan_logs'));

test('GET は 405（何も呼ばない）', async () => {
  const f = routes();
  const { status, body, res } = await run(f, undefined, { opts: { method: 'GET' } });
  assert.equal(status, 405);
  assert.equal(body.error.code, 'METHOD_NOT_ALLOWED');
  assert.equal(res.headers.get('allow'), 'POST');
  assert.equal(f.calls.length, 0);
});

test('トークンなし 401、/auth/v1/user 401 → 401、非所属 403（Gemini を呼ばず記録もしない）', async () => {
  let f = routes();
  let r = await run(f, undefined, { opts: { auth: null } });
  assert.equal(r.status, 401);
  assert.equal(r.body.error.code, 'UNAUTHENTICATED');
  assert.equal(f.calls.length, 0);

  f = routes({ userStatus: 401 });
  r = await run(f);
  assert.equal(r.status, 401);
  assert.ok(!calledGemini(f));

  f = routes({ members: [] });
  r = await run(f);
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'NOT_MEMBER');
  assert.ok(!calledGemini(f));
  assert.equal(logCalls(f).length, 0);
});

test('入力不正は 400（認証より前に判定）: mode・MIME・base64 以外・3,500,001 文字・JSON 不正', async () => {
  const bad = [
    { mode: 'x', image: { mimeType: 'image/jpeg', data: IMG } },
    { mode: 'tag', image: { mimeType: 'image/gif', data: IMG } },
    { mode: 'tag', image: { mimeType: 'image/jpeg', data: 'abc$' } },
    { mode: 'tag', image: { mimeType: 'image/jpeg', data: '' } },
    { mode: 'tag' },
    { mode: 'tag', image: { mimeType: 'image/jpeg', data: 'A'.repeat(3_500_004) } },
    '{"mode":',
  ];
  for (const b of bad) {
    const f = routes();
    const r = await run(f, b);
    assert.equal(r.status, 400, JSON.stringify(b).slice(0, 80));
    assert.equal(r.body.error.code, 'INVALID_INPUT');
    assert.equal(r.body.error.message, '画像を読み込めませんでした。撮り直してください');
    assert.equal(f.calls.length, 0);
  }
  // ちょうど 3,500,000 文字は通る
  const f = routes();
  const r = await run(f, { mode: 'tag', image: { mimeType: 'image/jpeg', data: 'A'.repeat(3_500_000) } });
  assert.equal(r.status, 200);
});

test('日次上限: 件数クエリの日時は太平洋時間 0 時（Z 形式）、上限到達で 429 DAILY_LIMIT（Gemini を呼ばず記録しない）', async () => {
  const f = routes({ count: 100 });
  const r = await run(f);
  assert.equal(r.status, 429);
  assert.equal(r.body.error.code, 'DAILY_LIMIT');
  assert.deepEqual(r.body.usage, { count: 100, limit: 100, remaining: 0, resetsAt: '2026-12-09T08:00:00.000Z' });
  assert.ok(!calledGemini(f));
  assert.equal(logCalls(f).length, 0);
  const q = f.calls.find((c) => c.method === 'GET' && c.url.includes('/scan_logs'));
  const u = new URL(q.url);
  assert.equal(u.searchParams.get('created_at'), 'gte.2026-12-08T08:00:00.000Z');
  assert.equal(u.searchParams.get('limit'), '1');
  assert.equal(q.headers.prefer, 'count=exact');
  assert.equal(q.headers.authorization, `Bearer ${TOKEN}`); // ユーザー JWT（RLS 適用）
});

test('SCAN_DAILY_LIMIT で上限を変更できる（既定 100）', async () => {
  const f = routes({ count: 2 });
  const r = await run(f, undefined, { e: { ...env, SCAN_DAILY_LIMIT: '2' } });
  assert.equal(r.status, 429);
  assert.equal(r.body.usage.limit, 2);
  const f2 = routes({ count: 99 });
  const r2 = await run(f2);
  assert.equal(r2.status, 200);
  assert.deepEqual(r2.body.usage, { count: 100, limit: 100, remaining: 0, resetsAt: '2026-12-09T08:00:00.000Z' });
});

test('正常系: 200・result・usage（今回分を含む）・scan_logs に ok=true を記録・既定モデル', async () => {
  const f = routes({ count: 3 });
  const r = await run(f);
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.model, 'gemini-3.5-flash-lite');
  assert.deepEqual(r.body.usage, { count: 4, limit: 100, remaining: 96, resetsAt: '2026-12-09T08:00:00.000Z' });
  const it = r.body.result.items[0];
  assert.equal(it.name, '明治おいしい牛乳');
  assert.equal(it.priceInclTax, 257);
  assert.equal(it.quantity, 1000);
  assert.equal(it.unit, 'ml');
  const logs = logCalls(f);
  assert.equal(logs.length, 1);
  assert.deepEqual(logs[0].json, { mode: 'tag', ok: true, error_code: null });
  assert.equal(logs[0].headers.authorization, `Bearer ${TOKEN}`);
  // Gemini 呼び出し
  const g = f.calls.find((c) => c.url.includes('generativelanguage'));
  assert.ok(g.url.endsWith('/models/gemini-3.5-flash-lite:generateContent'));
  assert.equal(g.headers['x-goog-api-key'], env.GEMINI_API_KEY);
  assert.equal(g.json.contents[0].parts[0].inline_data.data, IMG);
  assert.ok(g.json.contents[0].parts[1].text.includes('今日の日付は 2026-12-09 です'));
  assert.equal(r.res.headers.get('cache-control'), 'no-store');
});

test('GEMINI_MODEL を env で変更できる。不正な値は SERVER_MISCONFIG', async () => {
  const f = routes();
  const r = await run(f, undefined, { e: { ...env, GEMINI_MODEL: 'gemini-3.1-flash-lite' } });
  assert.equal(r.body.model, 'gemini-3.1-flash-lite');
  assert.ok(f.calls.some((c) => c.url.includes('/models/gemini-3.1-flash-lite:generateContent')));
  const f2 = routes();
  const r2 = await run(f2, undefined, { e: { ...env, GEMINI_MODEL: 'x/../y' } });
  assert.equal(r2.status, 500);
  assert.equal(r2.body.error.code, 'SERVER_MISCONFIG');
});

test('GEMINI_API_KEY が無ければ 500 SERVER_MISCONFIG（Gemini を呼ばない）', async () => {
  const f = routes();
  const { GEMINI_API_KEY, ...noKey } = env;
  const r = await run(f, undefined, { e: noKey });
  assert.equal(r.status, 500);
  assert.equal(r.body.error.code, 'SERVER_MISCONFIG');
  assert.ok(!calledGemini(f));
});

test('Gemini 失敗でも scan_logs に ok=false と error_code を記録し、usage を付ける', async () => {
  const f = routes({ count: 5, gemini: () => ({ status: 503, body: '{}' }) });
  const r = await run(f);
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, 'GEMINI_UNAVAILABLE');
  assert.equal(r.body.usage.count, 6);
  assert.deepEqual(logCalls(f)[0].json, { mode: 'tag', ok: false, error_code: 'GEMINI_UNAVAILABLE' });
  assert.equal(f.calls.filter((c) => c.url.includes('generativelanguage')).length, 2); // 1 回リトライ
});

test('Gemini 429 PerDay → 429 GEMINI_QUOTA_EXHAUSTED、PerMinute → GEMINI_RATE_LIMITED（Retry-After 転送）', async () => {
  const perDay = () => ({ status: 429, body: { error: { details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } } });
  let f = routes({ gemini: perDay });
  let r = await run(f);
  assert.equal(r.status, 429);
  assert.equal(r.body.error.code, 'GEMINI_QUOTA_EXHAUSTED');
  assert.ok(r.body.usage);
  assert.equal(logCalls(f)[0].json.error_code, 'GEMINI_QUOTA_EXHAUSTED');

  f = routes({ gemini: () => ({ status: 429, headers: { 'Retry-After': '20' }, body: { error: { message: 'per minute' } } }) });
  r = await run(f);
  assert.equal(r.status, 429);
  assert.equal(r.body.error.code, 'GEMINI_RATE_LIMITED');
  assert.equal(r.res.headers.get('retry-after'), '20');
});

test('Gemini の出力が JSON でない → 502 PARSE_ERROR、other → 422 IMAGE_UNREADABLE（どちらも記録）', async () => {
  let f = routes({ gemini: () => ({ status: 200, body: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'すみません' }] } }] } }) });
  let r = await run(f);
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, 'PARSE_ERROR');
  assert.equal(logCalls(f)[0].json.error_code, 'PARSE_ERROR');

  f = routes({ gemini: () => ({ status: 200, body: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"image_kind":"other","items":[]}' }] } }] } }) });
  r = await run(f);
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, 'IMAGE_UNREADABLE');
  assert.equal(r.body.error.message, '値札・チラシとして読み取れませんでした');
});

test('scan_logs の記録に失敗しても結果は返す', async () => {
  const f = routes({ logStatus: 500 });
  const r = await run(f);
  assert.equal(r.status, 200);
  assert.ok(r.log.lines.some(([k, l]) => k === 'error' && l.includes('scan_logs HTTP_500')));
});

test('件数の取得に失敗したら 502 UPSTREAM_ERROR（Gemini を呼ばない）', async () => {
  const f = routes({ countStatus: 500 });
  const r = await run(f);
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, 'UPSTREAM_ERROR');
  assert.ok(!calledGemini(f));
});

test('レスポンス・ログに API キー・トークン・画像データが含まれない', async () => {
  for (const gemini of [() => geminiOk(), () => ({ status: 403, body: { error: { message: 'API key not valid' } } }), () => ({ status: 503, body: '{}' })]) {
    const f = routes({ gemini });
    const r = await run(f);
    for (const secret of [env.GEMINI_API_KEY, 'TOKENSECRET', IMG, 'a@example.com']) {
      assert.ok(!r.text.includes(secret), secret);
      assert.ok(!r.log.lines.some(([, l]) => l.includes(secret)), secret);
    }
  }
});

test('Gemini の 401/403（キー不正）→ 500 SERVER_MISCONFIG', async () => {
  const f = routes({ gemini: () => ({ status: 403, body: { error: { message: 'API key not valid' } } }) });
  const r = await run(f);
  assert.equal(r.status, 500);
  assert.equal(r.body.error.code, 'SERVER_MISCONFIG');
  assert.equal(r.body.error.message, '設定に問題があります。管理者に連絡してください');
});
