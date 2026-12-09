import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScanHandler, geminiBudgetMs, REQUEST_BUDGET_MS } from '../netlify/lib/scan-handler.mjs';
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

/** scan_reserve / scan_finish を模した DB（予約はアトミック: 件数の確認と追加を同時に行う） */
function createDb(count = 3) {
  const db = { count, rows: [], finished: [] };
  db.reserve = (c) => {
    const { p_limit: limit } = c.json;
    if (db.count >= limit) return { status: 200, body: { ok: false, count: db.count } };
    db.count += 1;
    const id = `r${db.count}`;
    db.rows.push({ id, ...c.json });
    return { status: 200, body: { ok: true, id, count: db.count } };
  };
  return db;
}

function routes({ count = 3, db = createDb(count), gemini = () => geminiOk(), members = [{ family_id: 'fam1', role: 'member' }], userStatus = 200, finishStatus = 204, reserveStatus = 200 } = {}) {
  const f = createMockFetch([
    { method: 'GET', url: 'https://p.supabase.co/auth/v1/user', respond: () => ({ status: userStatus, body: { id: UID, email: 'a@example.com' } }) },
    { method: 'GET', url: /\/rest\/v1\/family_members/, respond: () => ({ status: 200, body: members }) },
    { method: 'POST', url: /\/rest\/v1\/rpc\/scan_reserve$/, respond: (c) => (reserveStatus === 200 ? db.reserve(c) : { status: reserveStatus, body: { message: 'x' } }) },
    { method: 'POST', url: /\/rest\/v1\/rpc\/scan_finish$/, respond: (c) => { db.finished.push(c.json); return { status: finishStatus }; } },
    { method: 'POST', url: /generativelanguage\.googleapis\.com/, respond: (c) => gemini(c) },
  ]);
  f.db = db;
  return f;
}

function req(body, { method = 'POST', auth = `Bearer ${TOKEN}` } = {}) {
  return new Request('https://x/api/scan', {
    method,
    headers: { ...(auth ? { Authorization: auth } : {}), 'Content-Type': 'application/json' },
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
}

async function run(fetch, body = { mode: 'tag', image: { mimeType: 'image/jpeg', data: IMG } }, { e = env, opts, log = createLog(), now = () => NOW } = {}) {
  const h = createScanHandler({ env: e, fetch, now, sleep: async () => {}, log });
  const res = await h(req(body, opts));
  const text = await res.text();
  return { res, status: res.status, body: JSON.parse(text), text, log };
}

const calledGemini = (f) => f.calls.some((c) => c.url.includes('generativelanguage'));
const reserveCalls = (f) => f.calls.filter((c) => c.url.includes('/rpc/scan_reserve'));
const finishCalls = (f) => f.calls.filter((c) => c.url.includes('/rpc/scan_finish'));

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
  assert.equal(reserveCalls(f).length, 0);
});

test('トークンが無ければ本文を読まずに 401（L-3）', async () => {
  const f = routes();
  let read = false;
  const h = createScanHandler({ env, fetch: f, now: () => NOW, log: createLog() });
  const fakeReq = {
    method: 'POST',
    headers: new Headers({ 'Content-Type': 'application/json' }),
    arrayBuffer: async () => { read = true; return new ArrayBuffer(0); },
  };
  const res = await h(fakeReq);
  assert.equal(res.status, 401);
  assert.equal(read, false);
  assert.equal(f.calls.length, 0);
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

test('日次上限: scan_reserve に太平洋時間の 1 日（下限・上限とも Z 形式）を渡し、上限到達で 429 DAILY_LIMIT（Gemini を呼ばない）', async () => {
  const f = routes({ count: 100 });
  const r = await run(f);
  assert.equal(r.status, 429);
  assert.equal(r.body.error.code, 'DAILY_LIMIT');
  assert.deepEqual(r.body.usage, { count: 100, limit: 100, remaining: 0, resetsAt: '2026-12-09T08:00:00.000Z' });
  assert.ok(!calledGemini(f));
  assert.equal(finishCalls(f).length, 0);
  const q = reserveCalls(f)[0];
  assert.deepEqual(q.json, { p_mode: 'tag', p_limit: 100, p_since: '2026-12-08T08:00:00.000Z', p_until: '2026-12-09T08:00:00.000Z' });
  assert.equal(q.headers.authorization, `Bearer ${TOKEN}`); // ユーザー JWT（RPC 内で家族を判定）
  // 直接の scan_logs への書き込み・件数取得はしない（確認と予約は RPC で一度に）
  assert.ok(!f.calls.some((c) => c.url.includes('/rest/v1/scan_logs')));
});

test('同時リクエスト: 残り 2 回のところへ 5 件同時に来ても Gemini を呼ぶのは 2 件だけ（M-1）', async () => {
  const db = createDb(98);
  let geminiCalls = 0;
  const f = routes({
    db,
    gemini: async () => {
      geminiCalls++;
      await new Promise((r) => setTimeout(r, 20)); // Gemini の待ち時間の間に他のリクエストが来る
      return geminiOk();
    },
  });
  const h = createScanHandler({ env, fetch: f, now: () => NOW, sleep: async () => {}, log: createLog() });
  const body = { mode: 'tag', image: { mimeType: 'image/jpeg', data: IMG } };
  const res = await Promise.all(Array.from({ length: 5 }, () => h(req(body))));
  const statuses = res.map((x) => x.status).sort();
  assert.deepEqual(statuses, [200, 200, 429, 429, 429]);
  assert.equal(geminiCalls, 2);
  assert.equal(db.count, 100);
  assert.equal(db.finished.length, 2);
});

test('scan_reserve が 401 → 401、通信失敗・不正な応答 → 502 UPSTREAM_ERROR（Gemini を呼ばない）', async () => {
  let f = routes({ reserveStatus: 401 });
  let r = await run(f);
  assert.equal(r.status, 401);
  assert.equal(r.body.error.code, 'UNAUTHENTICATED');
  assert.ok(!calledGemini(f));
  f = routes({ reserveStatus: 404 }); // 0002 未実行（関数がない）
  r = await run(f);
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, 'UPSTREAM_ERROR');
  assert.ok(!calledGemini(f));
});

test('時間予算: Gemini の待ち時間はリクエスト開始から 50 秒まで（L-1）', async () => {
  assert.equal(geminiBudgetMs(0, 10_000, 45_000), 40_000);
  assert.equal(geminiBudgetMs(0, 1_000, 45_000), 45_000);
  assert.equal(geminiBudgetMs(0, 60_000, 45_000), 0);
  assert.equal(REQUEST_BUDGET_MS, 50_000);
  // 認証・予約が遅く残りが 3 秒未満 → Gemini を呼ばず 504、予約行には結果を記録
  let t = NOW.getTime();
  const f = routes();
  const wrapped = async (url, init) => {
    if (!String(url).includes('scan_finish')) t += 16_000; // 認証・所属・予約でそれぞれ 16 秒
    return f(url, init);
  };
  wrapped.calls = f.calls;
  const r = await run(wrapped, undefined, { now: () => new Date(t) });
  assert.equal(r.status, 504);
  assert.equal(r.body.error.code, 'GEMINI_TIMEOUT');
  assert.ok(!calledGemini(f));
  assert.deepEqual(finishCalls(f)[0].json, { p_id: 'r4', p_ok: false, p_error_code: 'GEMINI_TIMEOUT' });
  // 経過 30 秒（認証・所属・予約で各 10 秒）なら Gemini は呼ばれ、成功する
  let t2 = NOW.getTime();
  let signalMs = null;
  const f2 = routes({ gemini: (c) => { signalMs = c.signal; return geminiOk(); } });
  const w2 = async (url, init) => {
    if (String(url).includes('/rest/v1/') || String(url).includes('/auth/')) t2 += 10_000;
    return f2(url, init);
  };
  const r2 = await run(w2, undefined, { now: () => new Date(t2) });
  assert.equal(r2.status, 200);
  assert.ok(signalMs instanceof AbortSignal);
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

test('正常系: 200・result・usage（今回分を含む）・scan_finish で ok=true を記録・既定モデル', async () => {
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
  const logs = finishCalls(f);
  assert.equal(logs.length, 1);
  assert.deepEqual(logs[0].json, { p_id: 'r4', p_ok: true, p_error_code: null });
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

test('Gemini 失敗でも scan_finish で ok=false と error_code を記録し、usage を付ける', async () => {
  const f = routes({ count: 5, gemini: () => ({ status: 503, body: '{}' }) });
  const r = await run(f);
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, 'GEMINI_UNAVAILABLE');
  assert.equal(r.body.usage.count, 6);
  assert.deepEqual(finishCalls(f)[0].json, { p_id: 'r6', p_ok: false, p_error_code: 'GEMINI_UNAVAILABLE' });
  assert.equal(f.calls.filter((c) => c.url.includes('generativelanguage')).length, 2); // 1 回リトライ
});

test('Gemini 429 PerDay → 429 GEMINI_QUOTA_EXHAUSTED、PerMinute → GEMINI_RATE_LIMITED（Retry-After 転送）', async () => {
  const perDay = () => ({ status: 429, body: { error: { details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } } });
  let f = routes({ gemini: perDay });
  let r = await run(f);
  assert.equal(r.status, 429);
  assert.equal(r.body.error.code, 'GEMINI_QUOTA_EXHAUSTED');
  assert.ok(r.body.usage);
  assert.equal(finishCalls(f)[0].json.p_error_code, 'GEMINI_QUOTA_EXHAUSTED');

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
  assert.equal(finishCalls(f)[0].json.p_error_code, 'PARSE_ERROR');

  f = routes({ gemini: () => ({ status: 200, body: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"image_kind":"other","items":[]}' }] } }] } }) });
  r = await run(f);
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, 'IMAGE_UNREADABLE');
  assert.equal(r.body.error.message, '値札・チラシとして読み取れませんでした');
});

test('結果の記録（scan_finish）に失敗しても結果は返す', async () => {
  const f = routes({ finishStatus: 500 });
  const r = await run(f);
  assert.equal(r.status, 200);
  assert.ok(r.log.lines.some(([k, l]) => k === 'error' && l.includes('scan_finish HTTP_500')));
});

test('予約に失敗したら 502 UPSTREAM_ERROR（Gemini を呼ばない）', async () => {
  const f = routes({ reserveStatus: 500 });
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

// ---------------- レビュー P3 M-4: チラシの別枠の上限 ----------------
function flyerRoutes({ count = 3, flyer = 0, gemini = () => geminiOk() } = {}) {
  const st = { count, flyer, calls: [] };
  return Object.assign(createMockFetch([
    { method: 'GET', url: 'https://p.supabase.co/auth/v1/user', respond: () => ({ status: 200, body: { id: UID } }) },
    { method: 'GET', url: /\/rest\/v1\/family_members/, respond: () => ({ status: 200, body: [{ family_id: 'fam1', role: 'member' }] }) },
    {
      method: 'POST', url: /\/rest\/v1\/rpc\/scan_reserve$/,
      respond: (c) => {
        st.calls.push(c.json);
        const { p_limit: limit, p_flyer_limit: fl } = c.json;
        if (st.count >= limit) return { status: 200, body: { ok: false, reason: 'total', count: st.count, flyer_count: st.flyer } };
        if (st.flyer >= fl) return { status: 200, body: { ok: false, reason: 'flyer', count: st.count, flyer_count: st.flyer } };
        st.count++; st.flyer++;
        return { status: 200, body: { ok: true, id: 'rf', count: st.count, flyer_count: st.flyer } };
      },
    },
    { method: 'POST', url: /\/rest\/v1\/rpc\/scan_finish$/, respond: () => ({ status: 204 }) },
    { method: 'POST', url: /generativelanguage\.googleapis\.com/, respond: (c) => gemini(c) },
  ]), { st });
}
const flyerBody = { mode: 'flyer', image: { mimeType: 'image/jpeg', data: IMG } };

test('[M-4] チラシは p_flyer_limit（既定 20、FLYER_DAILY_LIMIT で変更）付きで予約し、usage.flyer を返す', async () => {
  const f = flyerRoutes({ count: 10, flyer: 4 });
  const r = await run(f, flyerBody);
  assert.equal(r.status, 200);
  assert.equal(f.st.calls[0].p_flyer_limit, 20);
  assert.equal(f.st.calls[0].p_limit, 100);
  assert.deepEqual(r.body.usage, { count: 11, limit: 100, remaining: 89, resetsAt: '2026-12-09T08:00:00.000Z', flyer: { count: 5, limit: 20, remaining: 15 } });
  const f2 = flyerRoutes({ flyer: 0 });
  await run(f2, flyerBody, { e: { ...env, FLYER_DAILY_LIMIT: '6' } });
  assert.equal(f2.st.calls[0].p_flyer_limit, 6);
  // 値札は従来の 4 引数のまま
  const f3 = routes();
  await run(f3);
  assert.equal(reserveCalls(f3)[0].json.p_flyer_limit, undefined);
});

test('[M-4] チラシの別枠を使い切ると 429 FLYER_DAILY_LIMIT（Gemini を呼ばない）。家族合計が先なら DAILY_LIMIT', async () => {
  const f = flyerRoutes({ count: 30, flyer: 20 });
  const r = await run(f, flyerBody);
  assert.equal(r.status, 429);
  assert.equal(r.body.error.code, 'FLYER_DAILY_LIMIT');
  assert.deepEqual(r.body.usage.flyer, { count: 20, limit: 20, remaining: 0 });
  assert.equal(r.body.usage.remaining, 70);
  assert.ok(!calledGemini(f));
  const r2 = await run(flyerRoutes({ count: 100, flyer: 3 }), flyerBody);
  assert.equal(r2.body.error.code, 'DAILY_LIMIT');
  // 0003 の 5 引数版がない（flyer_count が返らない）→ 502
  const f4 = createMockFetch([
    { method: 'GET', url: /auth\/v1\/user/, respond: () => ({ status: 200, body: { id: UID } }) },
    { method: 'GET', url: /family_members/, respond: () => ({ status: 200, body: [{ family_id: 'f', role: 'member' }] }) },
    { method: 'POST', url: /scan_reserve$/, respond: () => ({ status: 200, body: { ok: true, id: 'x', count: 1 } }) },
  ]);
  assert.equal((await run(f4, flyerBody)).body.error.code, 'UPSTREAM_ERROR');
});
