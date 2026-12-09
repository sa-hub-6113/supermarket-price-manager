import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDailyJobHandler } from '../netlify/lib/daily-job-handler.mjs';
import { createMockFetch, createLog } from './helpers/mock-fetch.mjs';
import { vapidEnv, makeSub } from './helpers/push-keys.mjs';
import { groupDigestItems } from '../netlify/lib/sale-notify.mjs';
import { b64urlToBytes } from '../netlify/lib/b64url.mjs';

const NOW = new Date('2026-12-07T22:00:00.000Z'); // 07:00 JST
const baseEnv = { SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_x', FEATURES: 'heartbeat' };

function okFetch(status = 204, deleted = 0) {
  return createMockFetch([
    { method: 'PATCH', url: /\/rest\/v1\/system_heartbeat/, respond: () => ({ status }) },
    { method: 'DELETE', url: /\/rest\/v1\/scan_logs/, respond: () => ({ status: 204, headers: { 'Content-Range': `*/${deleted}` } }) },
  ]);
}

function run(env, fetch, log = createLog()) {
  let t = NOW.getTime();
  const h = createDailyJobHandler({ env, fetch, now: () => new Date((t += 5)), log });
  return h().then(async (res) => ({ res, body: await res.json(), log }));
}

test('heartbeat が最初に呼ばれ、Z 形式の時刻で last_run_at を更新する', async () => {
  const f = okFetch();
  const { res, body } = await run(baseEnv, f);
  assert.equal(res.status, 200);
  assert.equal(f.calls.length, 2);
  const hb = f.calls[0];
  assert.equal(hb.method, 'PATCH');
  assert.equal(hb.url, 'https://p.supabase.co/rest/v1/system_heartbeat?id=eq.1');
  assert.deepEqual(Object.keys(hb.json), ['last_run_at']);
  assert.match(hb.json.last_run_at, /^2026-12-07T22:00:00\.\d{3}Z$/);
  assert.equal(hb.headers.apikey, 'sb_secret_x');
  assert.equal(hb.headers.authorization, undefined); // sb_secret は apikey のみ
  assert.equal(hb.headers.prefer, 'return=minimal');
  assert.ok(hb.signal instanceof AbortSignal);
  assert.equal(body.ok, true);
  assert.deepEqual(body.features, ['heartbeat']);
  assert.equal(body.error, null);
});

test('last_result に ok / error を記録する', async () => {
  const f = okFetch();
  await run(baseEnv, f);
  const lr = f.calls[1];
  assert.equal(lr.url, 'https://p.supabase.co/rest/v1/system_heartbeat?id=eq.1');
  assert.deepEqual(Object.keys(lr.json), ['last_result']);
  assert.equal(lr.json.last_result.ok, true);
  assert.equal(typeof lr.json.last_result.ms, 'number');
});

test('heartbeat 失敗時は ok=false と error（処理名とコードのみ）', async () => {
  const f = createMockFetch([{ method: 'PATCH', url: /system_heartbeat/, respond: (c) => (c.json.last_run_at ? { status: 503, body: 'down' } : { status: 204 }) }]);
  const { body } = await run(baseEnv, f);
  assert.equal(body.ok, false);
  assert.equal(body.error, 'heartbeat:HTTP_503');
  assert.equal(f.calls[1].json.last_result.ok, false);
  assert.equal(f.calls[1].json.last_result.error, 'heartbeat:HTTP_503');
});

test('heartbeat の通信エラーでも last_result の記録を試み、例外を外に出さない', async () => {
  const f = createMockFetch([{ method: 'PATCH', url: /system_heartbeat/, respond: (c) => (c.json.last_run_at ? new TypeError('fetch failed') : { status: 204 }) }]);
  const { res, body } = await run(baseEnv, f);
  assert.equal(res.status, 200);
  assert.equal(body.error, 'heartbeat:NETWORK');
  assert.equal(f.calls.length, 2);
});

test('VAPID・Gemini 等の env が無くても heartbeat は実行される（M-8）', async () => {
  const f = okFetch();
  const { body } = await run({ SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'eyJabc.def.ghi' }, f);
  assert.equal(f.calls[0].json.last_run_at !== undefined, true);
  assert.equal(f.calls[0].headers.authorization, 'Bearer eyJabc.def.ghi'); // 旧形式キー
  // FEATURES 未設定 = 既定（全処理）。VAPID が無いので sale_notify だけが失敗し、確保（PATCH prices）もしない
  assert.deepEqual(body.features, ['heartbeat', 'sale_notify', 'scan_cleanup']);
  assert.deepEqual(body.skipped, []);
  assert.equal(body.ok, false);
  assert.equal(body.error, 'sale_notify:SERVER_MISCONFIG');
  assert.ok(!f.calls.some((c) => c.url.includes('/rest/v1/prices')));
  assert.ok(f.calls.some((c) => c.method === 'DELETE')); // 掃除は続ける
});

test('SUPABASE_URL / SERVICE_ROLE_KEY が無ければ SERVER_MISCONFIG で終了（何も呼ばない）', async () => {
  for (const env of [{}, { SUPABASE_URL: 'https://p.supabase.co' }, { SUPABASE_SERVICE_ROLE_KEY: 'k' }, { SUPABASE_URL: 'not a url', SUPABASE_SERVICE_ROLE_KEY: 'k' }]) {
    const f = okFetch();
    const log = createLog();
    const { res, body } = await run(env, f, log);
    assert.equal(res.status, 500);
    assert.equal(body.error, 'SERVER_MISCONFIG');
    assert.equal(f.calls.length, 0);
    assert.deepEqual(log.lines, [['error', 'daily-job: SERVER_MISCONFIG']]);
  }
});

test('FEATURES による処理の切替（heartbeat を外すと heartbeat しない）', async () => {
  const f = okFetch();
  const { body } = await run({ ...baseEnv, FEATURES: 'scan_cleanup,unknown' }, f);
  assert.deepEqual(body.features, ['scan_cleanup']);
  assert.deepEqual(body.skipped, ['unknown']);
  assert.deepEqual(f.calls.map((c) => c.method), ['DELETE', 'PATCH']); // heartbeat なし・last_result のみ
  assert.ok(f.calls[1].json.last_result);
});

test('[P2] scan_cleanup: 30 日より前の scan_logs を Z 形式の日時で削除し、件数を記録', async () => {
  const f = okFetch(204, 2);
  const { body } = await run({ ...baseEnv, FEATURES: 'heartbeat,scan_cleanup' }, f);
  assert.deepEqual(f.calls.map((c) => c.method), ['PATCH', 'DELETE', 'PATCH']); // heartbeat → 掃除 → last_result
  const del = new URL(f.calls[1].url);
  assert.equal(del.pathname, '/rest/v1/scan_logs');
  assert.match(del.searchParams.get('created_at'), /^lt\.2026-11-07T22:00:00\.\d{3}Z$/);
  assert.ok(f.calls[1].url.includes('created_at=lt.2026-11-07T22%3A00%3A00.'));
  assert.equal(f.calls[1].headers.prefer, 'return=minimal, count=exact'); // 件数だけ受け取る（L-8）
  assert.equal(body.ok, true);
  assert.equal(body.scanLogsDeleted, 2);
  assert.equal(f.calls[2].json.last_result.scanLogsDeleted, 2);
});

test('[P2] scan_cleanup が失敗しても heartbeat は済んでおり、error に記録される', async () => {
  const f = createMockFetch([
    { method: 'PATCH', url: /system_heartbeat/, respond: () => ({ status: 204 }) },
    { method: 'DELETE', url: /scan_logs/, respond: () => ({ status: 500, body: '{}' }) },
  ]);
  const { body } = await run({ ...baseEnv, FEATURES: 'heartbeat,scan_cleanup' }, f);
  assert.equal(f.calls[0].json.last_run_at !== undefined, true);
  assert.equal(body.ok, false);
  assert.equal(body.error, 'scan_cleanup:HTTP_500');
  assert.equal(body.scanLogsDeleted, null);
});

test('[P2] FEATURES=heartbeat（P1 の設定のまま）なら掃除しない', async () => {
  const f = okFetch();
  const { body } = await run(baseEnv, f);
  assert.ok(!f.calls.some((c) => c.method === 'DELETE'));
  assert.equal(body.scanLogsDeleted, null);
});

test('ログにキーを出さない', async () => {
  const f = okFetch();
  const { log } = await run({ ...baseEnv, SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_SHOULD_NOT_LEAK' }, f);
  assert.ok(log.lines.length > 0);
  assert.ok(!log.lines.some(([, l]) => l.includes('SHOULD_NOT_LEAK')));
});

// ---------------- [P3] sale_notify ----------------
const FAM1 = 'fam-1';
const FAM2 = 'fam-2';

function claimRow(id, family, product, store, price) {
  return { id, family_id: family, product_id: product, store_id: store, price_incl_tax: price, sale_start: '2026-12-08', sale_end: '2026-12-09', created_at: '2026-12-07T10:00:00Z' };
}

async function notifyWorld({ claimed, subs, pushStatus = () => 201, claimStatus = 200, deleteStatus = 204 } = {}) {
  const products = [
    { id: 'p1', name: '明治おいしい牛乳', quantity: 1000, unit: 'ml', is_per_100g: false, category: '乳製品' },
    { id: 'p2', name: '国産若鶏むね肉', quantity: null, unit: null, is_per_100g: true, category: '精肉' },
    { id: 'p3', name: 'たまご', quantity: 10, unit: '個', is_per_100g: false, category: '卵' },
  ];
  const stores = [{ id: 'A', name: 'Aスーパー' }, { id: 'B', name: 'Bマート' }];
  const regulars = [{ id: 'r1', product_id: 'p1', store_id: 'A', price_incl_tax: 250 }];
  const pushes = [];
  const f = createMockFetch([
    { method: 'PATCH', url: /\/rest\/v1\/system_heartbeat/, respond: () => ({ status: 204 }) },
    { method: 'PATCH', url: /\/rest\/v1\/prices\?/, respond: () => (claimStatus === 200 ? { status: 200, body: claimed } : { status: claimStatus, body: {} }) },
    { method: 'GET', url: /\/rest\/v1\/products\?/, respond: () => ({ status: 200, body: products }) },
    { method: 'GET', url: /\/rest\/v1\/stores\?/, respond: () => ({ status: 200, body: stores }) },
    { method: 'GET', url: /\/rest\/v1\/prices\?/, respond: () => ({ status: 200, body: regulars }) },
    { method: 'GET', url: /\/rest\/v1\/push_subscriptions\?/, respond: () => ({ status: 200, body: subs }) },
    { method: 'DELETE', url: /\/rest\/v1\/push_subscriptions\?/, respond: () => ({ status: deleteStatus }) },
    { method: 'DELETE', url: /\/rest\/v1\/scan_logs/, respond: () => ({ status: 204, headers: { 'Content-Range': '*/0' } }) },
    { method: 'POST', url: /^https:\/\/fcm\.googleapis\.com\//, respond: (c) => { pushes.push(c); return { status: pushStatus(c) }; } },
  ]);
  f.pushes = pushes;
  return f;
}

test('[P3] sale_notify: 確保の PATCH（未通知・開催中・Z 形式の時刻・return=representation）', async () => {
  const env = { ...baseEnv, FEATURES: 'heartbeat,sale_notify', ...(await vapidEnv()) };
  const f = await notifyWorld({ claimed: [], subs: [] });
  const { body } = await run(env, f);
  const claim = f.calls.find((c) => c.method === 'PATCH' && c.url.includes('/rest/v1/prices'));
  const q = new URL(claim.url).searchParams;
  assert.equal(q.get('kind'), 'eq.sale');
  assert.equal(q.get('push_notified_at'), 'is.null');
  assert.equal(q.get('sale_start'), 'lte.2026-12-08'); // 12/7 22:00Z = 12/8 07:00 JST → JST の今日は 12/8
  assert.equal(q.get('sale_end'), 'gte.2026-12-08');
  assert.match(claim.json.push_notified_at, /^2026-12-07T22:00:00\.\d{3}Z$/);
  assert.equal(claim.headers.prefer, 'return=representation');
  assert.match(q.get('select'), /^id,family_id,product_id,store_id,price_incl_tax/);
  // 0 件なら何も送らず、heartbeat は済み、ok
  assert.equal(body.ok, true);
  assert.equal(body.claimed, 0);
  assert.equal(body.sent, 0);
  assert.equal(f.pushes.length, 0);
  assert.deepEqual(f.calls.map((c) => c.method), ['PATCH', 'PATCH', 'PATCH']); // heartbeat → 確保 → last_result
});

test('[P3] sale_notify: 家族ごとに 1 通のダイジェストを家族全員の購読へ、410 は削除、FCM 以外は送らない', async () => {
  const env = { ...baseEnv, FEATURES: 'heartbeat,sale_notify,scan_cleanup', ...(await vapidEnv()) };
  const subs = [
    await makeSub('s1', undefined, { family_id: FAM1 }),
    await makeSub('s2', undefined, { family_id: FAM1 }),
    await makeSub('s3', undefined, { family_id: FAM2 }),
    await makeSub('s4', 'https://evil.example.com/x', { family_id: FAM2 }),
  ];
  const claimed = [claimRow('a', FAM1, 'p1', 'A', 200), claimRow('b', FAM1, 'p2', 'B', 58), claimRow('c', FAM2, 'p3', 'B', 198)];
  const f = await notifyWorld({ claimed, subs, pushStatus: (c) => (c.url.endsWith('/s2') ? 410 : 201) });
  const { body } = await run(env, f);
  assert.equal(f.pushes.length, 3);
  assert.ok(!f.calls.some((c) => c.url.includes('evil.example.com')));
  for (const p of f.pushes) {
    assert.equal(p.headers.topic, 'sale-digest');
    assert.equal(p.headers.ttl, '43200');
  }
  // 確保の後の参照は in.(...) で 1 回ずつ（service role）
  const prodQ = f.calls.find((c) => c.method === 'GET' && c.url.includes('/rest/v1/products'));
  assert.equal(new URL(prodQ.url).searchParams.get('id'), 'in.(p1,p2,p3)');
  const regQ = f.calls.find((c) => c.method === 'GET' && c.url.includes('/rest/v1/prices'));
  assert.equal(new URL(regQ.url).searchParams.get('kind'), 'eq.regular');
  const subQ = f.calls.find((c) => c.method === 'GET' && c.url.includes('/rest/v1/push_subscriptions'));
  assert.equal(new URL(subQ.url).searchParams.get('family_id'), `in.(${FAM1},${FAM2})`);
  const del = f.calls.find((c) => c.method === 'DELETE' && c.url.includes('push_subscriptions'));
  assert.equal(new URL(del.url).searchParams.get('id'), 'in.(s2)');
  assert.equal(body.ok, true);
  assert.deepEqual([body.claimed, body.families, body.sent, body.gone, body.failed], [3, 2, 2, 1, 0]);
  const last = f.calls.at(-1).json.last_result;
  assert.equal(last.sent, 2);
  // 掃除も実行
  assert.ok(f.calls.some((c) => c.method === 'DELETE' && c.url.includes('scan_logs')));
});

test('[P3] sale_notify: Push の失敗（5xx・通信エラー）でも他は続け、再送しない', async () => {
  const env = { ...baseEnv, FEATURES: 'heartbeat,sale_notify,scan_cleanup', ...(await vapidEnv()) };
  const subs = [await makeSub('s1', undefined, { family_id: FAM1 }), await makeSub('s2', undefined, { family_id: FAM1 })];
  const f = await notifyWorld({ claimed: [claimRow('a', FAM1, 'p1', 'A', 200)], subs, pushStatus: (c) => (c.url.endsWith('/s1') ? 503 : 201) });
  const { body } = await run(env, f);
  assert.equal(f.pushes.length, 2);
  assert.deepEqual([body.sent, body.failed, body.gone], [1, 1, 0]);
  assert.equal(body.ok, true); // 送信の一時失敗は処理の失敗にしない（件数で記録）
  assert.ok(f.calls.some((c) => c.method === 'DELETE' && c.url.includes('scan_logs')));
});

test('[P3] sale_notify: 確保に失敗したら送らず error、heartbeat と掃除は実行済み', async () => {
  const env = { ...baseEnv, FEATURES: 'heartbeat,sale_notify,scan_cleanup', ...(await vapidEnv()) };
  const f = await notifyWorld({ claimed: [], subs: [], claimStatus: 500 });
  const { body } = await run(env, f);
  assert.equal(body.ok, false);
  assert.equal(body.error, 'sale_notify:claim:HTTP_500');
  assert.equal(f.calls[0].json.last_run_at !== undefined, true);
  assert.ok(f.calls.some((c) => c.method === 'DELETE' && c.url.includes('scan_logs')));
  assert.equal(f.pushes.length, 0);
});

test('[P3] sale_notify: 同じ日に 2 回動いても、2 回目は確保 0 件なので 2 通目は送らない', async () => {
  const env = { ...baseEnv, FEATURES: 'sale_notify', ...(await vapidEnv()) };
  const subs = [await makeSub('s1', undefined, { family_id: FAM1 })];
  let left = [claimRow('a', FAM1, 'p1', 'A', 200)];
  const f = await notifyWorld({ claimed: null, subs });
  // 1 回目だけ行を返す（push_notified_at=is.null の条件付き UPDATE の挙動）
  const orig = f;
  const g = async (url, init) => {
    if (init?.method === 'PATCH' && String(url).includes('/rest/v1/prices?')) {
      const rows = left;
      left = [];
      return new Response(JSON.stringify(rows), { status: 200 });
    }
    return orig(url, init);
  };
  g.calls = orig.calls;
  await run(env, g);
  await run(env, g);
  assert.equal(f.pushes.length, 1);
});

test('[P3] ダイジェストの文面: 家族ごと・割引率（同じ店の通常価格）・量り売りの表記', async () => {
  const env = { ...baseEnv, FEATURES: 'sale_notify', ...(await vapidEnv()) };
  const sub = await makeSub('s1', undefined, { family_id: FAM1 });
  const groups = groupDigestItems([claimRow('a', FAM1, 'p1', 'A', 200), claimRow('b', FAM1, 'p2', 'B', 58), claimRow('z', FAM1, 'gone', 'A', 1)], {
    products: [{ id: 'p1', name: '牛乳', quantity: 1000, unit: 'ml' }, { id: 'p2', name: '鶏むね肉', is_per_100g: true }],
    stores: [{ id: 'A', name: 'A店' }, { id: 'B', name: 'B店' }],
    regulars: [{ product_id: 'p1', store_id: 'A', price_incl_tax: 250 }, { product_id: 'p2', store_id: 'A', price_incl_tax: 50 }],
  });
  const items = groups.get(FAM1);
  assert.equal(items.length, 2); // 削除済み商品は除外
  assert.ok(Math.abs(items[0].discountRate - 0.2) < 1e-9);
  assert.equal(items[1].discountRate, null); // 別の店の通常価格とは比べない
  assert.ok(sub.endpoint && env.VAPID_PUBLIC_KEY && b64urlToBytes(env.VAPID_PUBLIC_KEY).length === 65);
});

// ---------------- レビュー P3: M-1・M-3・T-4・T-5 ----------------
import { runSaleNotify } from '../netlify/lib/sale-notify.mjs';
import { budgetRest, STEP_END_MS, FINAL_END_MS } from '../netlify/lib/daily-job-handler.mjs';
import { heartbeatStatus, describeHeartbeat } from '../public/js/lib/heartbeat.js';

test('[M-1] 送信の半数以上が 401/403 なら sale_notify:VAPID_REJECTED（停止監視に出る）。購読は消さない', async () => {
  const env = { ...baseEnv, FEATURES: 'heartbeat,sale_notify', ...(await vapidEnv()) };
  const subs = [await makeSub('s1', undefined, { family_id: FAM1 }), await makeSub('s2', undefined, { family_id: FAM1 })];
  const f = await notifyWorld({ claimed: [claimRow('a', FAM1, 'p1', 'A', 200)], subs, pushStatus: () => 403 });
  const { body } = await run(env, f);
  assert.equal(body.ok, false);
  assert.equal(body.error, 'sale_notify:VAPID_REJECTED');
  assert.deepEqual([body.sent, body.rejected, body.failed, body.gone], [0, 2, 0, 0]);
  assert.ok(!f.calls.some((c) => c.method === 'DELETE'));
  const last = f.calls.at(-1).json.last_result;
  assert.equal(heartbeatStatus({ last_run_at: last.startedAt, last_result: last }, new Date(NOW.getTime() + 60e3)), 'failed');
  assert.match(describeHeartbeat({ last_run_at: last.startedAt, last_result: last }, new Date(NOW.getTime() + 60e3)).detail, /VAPID の鍵が合っていません/);
  // 一部（半数未満）だけなら ok のまま、rejected に数える
  const subs3 = [...subs, await makeSub('s3', undefined, { family_id: FAM1 }), await makeSub('s4', undefined, { family_id: FAM1 })];
  const f2 = await notifyWorld({ claimed: [claimRow('a', FAM1, 'p1', 'A', 200)], subs: subs3, pushStatus: (c) => (c.url.endsWith('/s1') ? 401 : 201) });
  const r2 = (await run(env, f2)).body;
  assert.equal(r2.ok, true);
  assert.deepEqual([r2.sent, r2.rejected], [3, 1]);
});

test('[M-3] last_result に startedAt（= last_run_at）を記録。食い違い（途中で止まった）なら failed', async () => {
  const f = okFetch();
  await run(baseEnv, f);
  const hb = f.calls[0].json.last_run_at;
  const last = f.calls.at(-1).json.last_result;
  assert.equal(last.startedAt, hb);
  const now = new Date('2026-12-08T00:00:00Z');
  assert.equal(heartbeatStatus({ last_run_at: '2026-12-07T22:00:00.000+00:00', last_result: { ok: true, startedAt: '2026-12-07T22:00:00.000Z' } }, now), 'ok');
  const stuck = { last_run_at: '2026-12-07T22:00:00Z', last_result: { ok: true, startedAt: '2026-12-06T22:00:00.000Z' } };
  assert.equal(heartbeatStatus(stuck, now), 'failed');
  assert.match(describeHeartbeat(stuck, now).text, /最後の実行が途中で止まりました/);
  // startedAt のない古い last_result（P2 以前）は判定に使わない
  assert.equal(heartbeatStatus({ last_run_at: '2026-12-07T22:00:00Z', last_result: { ok: true } }, now), 'ok');
});

test('[M-3] budgetRest: 残り時間に合わせてタイムアウトを縮め、足りなければ呼ばずに BUDGET', async () => {
  let t = 0;
  const seen = [];
  const rest = budgetRest(async (table, o) => { seen.push(o.timeoutMs); return { ok: true }; }, () => new Date(t), 10_000);
  await rest('x');
  t = 5_000;
  await rest('x');
  t = 6_800;
  await assert.rejects(rest('x'), (e) => e.code === 'BUDGET');
  assert.deepEqual(seen, [5000, 2000]);
});

test('[M-3] 遅い Supabase でも 30 秒以内に終え、last_result を「部分実施」で書く', async () => {
  const env = { ...baseEnv, FEATURES: 'heartbeat,sale_notify,scan_cleanup', ...(await vapidEnv()) };
  let t = NOW.getTime();
  const subs = Array.from({ length: 3 }, () => null);
  for (let i = 0; i < subs.length; i++) subs[i] = await makeSub(`s${i}`, undefined, { family_id: FAM1 });
  const inner = await notifyWorld({ claimed: [claimRow('a', FAM1, 'p1', 'A', 200)], subs });
  // すべての呼び出しが 4.5 秒かかる（タイムアウトはせず、時計だけ進める）
  const slow = async (url, init) => { t += 4500; return inner(url, init); };
  slow.calls = inner.calls;
  const h = createDailyJobHandler({ env, fetch: slow, now: () => new Date(t), log: createLog() });
  const body = await (await h()).json();
  const last = inner.calls.at(-1);
  assert.ok(last.json?.last_result, 'last_result を書く');
  assert.ok(t - NOW.getTime() <= FINAL_END_MS + 4500, `経過 ${t - NOW.getTime()}ms`);
  assert.equal(body.ok, false);
  assert.match(body.error, /BUDGET/);
  assert.ok(STEP_END_MS < 30_000);
});

test('[T-4] runSaleNotify: 送信期限を過ぎたら残りは送らず unsent・BUDGET。参照の失敗は確保後でも error', async () => {
  const env = await vapidEnv();
  let t = 0;
  const subs = [];
  for (let i = 0; i < 8; i++) subs.push(await makeSub(`s${i}`, undefined, { family_id: FAM1 }));
  const f = await notifyWorld({ claimed: [claimRow('a', FAM1, 'p1', 'A', 200)], subs, pushStatus: () => { t += 1000; return 201; } });
  const { adminRest } = await import('../netlify/lib/supabase.mjs');
  const rest = adminRest('sb_secret_x', { supabaseUrl: 'https://p.supabase.co', fetch: f });
  const r = await runSaleNotify({ rest, env, fetch: f, now: () => new Date(t), deadline: 500, log: createLog() });
  assert.ok(r.unsent > 0 && r.sent > 0, JSON.stringify(r));
  assert.equal(r.sent + r.unsent, 8);
  assert.equal(r.sent, 6); // 同時 6 本は期限前に開始済み
  assert.equal(r.error, 'BUDGET');
  // 参照の失敗（確保後）
  const f2 = createMockFetch([
    { method: 'PATCH', url: /\/rest\/v1\/prices\?/, respond: () => ({ status: 200, body: [claimRow('a', FAM1, 'p1', 'A', 200)] }) },
    { method: 'GET', url: /\/rest\/v1\/products\?/, respond: () => ({ status: 500, body: {} }) },
    { method: 'GET', respond: () => ({ status: 200, body: [] }) },
  ]);
  const r2 = await runSaleNotify({ rest: adminRest('k', { supabaseUrl: 'https://p.supabase.co', fetch: f2 }), env, fetch: f2, now: () => new Date(0), deadline: 1e9 });
  assert.equal(r2.claimed, 1);
  assert.equal(r2.error, 'products:HTTP_500');
});

test('[T-4] runSaleNotify: 100 件を超える参照は 100 件ずつに分割、ダイジェストは 3000 バイト以内', async () => {
  const env = await vapidEnv();
  const claimed = Array.from({ length: 230 }, (_, i) => claimRow(`c${i}`, FAM1, `p${i}`, 'A', 100 + i));
  const sub = await makeSub('s1', undefined, { family_id: FAM1 });
  const prodCalls = [];
  const f = createMockFetch([
    { method: 'PATCH', url: /\/rest\/v1\/prices\?/, respond: () => ({ status: 200, body: claimed }) },
    { method: 'GET', url: /\/rest\/v1\/products\?/, respond: (c) => { const ids = new URL(c.url).searchParams.get('id').slice(4, -1).split(','); prodCalls.push(ids.length); return { status: 200, body: ids.map((id) => ({ id, name: `${'とても長い商品名'.repeat(4)}${id}` })) }; } },
    { method: 'GET', url: /\/rest\/v1\/stores\?/, respond: () => ({ status: 200, body: [{ id: 'A', name: 'A店' }] }) },
    { method: 'GET', url: /\/rest\/v1\/prices\?/, respond: () => ({ status: 200, body: [] }) },
    { method: 'GET', url: /\/rest\/v1\/push_subscriptions\?/, respond: () => ({ status: 200, body: [sub] }) },
    { method: 'POST', url: /fcm/, respond: () => ({ status: 201 }) },
  ]);
  const { adminRest } = await import('../netlify/lib/supabase.mjs');
  const r = await runSaleNotify({ rest: adminRest('k', { supabaseUrl: 'https://p.supabase.co', fetch: f }), env, fetch: f, now: () => new Date(0), deadline: 1e9 });
  assert.deepEqual(prodCalls, [100, 100, 30]);
  assert.equal(r.sent, 1);
  assert.equal(r.error, null);
  const push = f.calls.find((c) => c.url.includes('fcm'));
  assert.ok(push.body.length <= 3000 + 86 + 17);
});
