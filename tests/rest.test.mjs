import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRestUrl, withIdOrder, inList } from '../public/js/lib/rest-url.js';
import { createRestClient, RestError, PAGE_SIZE } from '../public/js/api/rest.js';
import { createRepo } from '../public/js/api/repo.js';
import { createMockFetch } from './helpers/mock-fetch.mjs';

const BASE = 'https://p.supabase.co';

test('buildRestUrl: +09:00 の + をエンコード（空白に化けない）', () => {
  const u = buildRestUrl(BASE, 'scan_logs', { created_at: 'gte.2026-12-08T00:00:00+09:00' });
  assert.ok(u.includes('%2B09%3A00'), u);
  assert.equal(new URL(u).searchParams.get('created_at'), 'gte.2026-12-08T00:00:00+09:00');
});

test('buildRestUrl: in.(a,b)・or=(...)・Z 形式の日時', () => {
  const u = buildRestUrl(BASE, 'prices', { id: 'in.(a,b)', or: '(kind.eq.regular,sale_end.gte.2026-12-08)', created_at: 'lt.2026-11-08T15:00:00.000Z' });
  const sp = new URL(u).searchParams;
  assert.equal(sp.get('id'), 'in.(a,b)');
  assert.equal(sp.get('or'), '(kind.eq.regular,sale_end.gte.2026-12-08)');
  assert.equal(sp.get('created_at'), 'lt.2026-11-08T15:00:00.000Z');
  assert.ok(u.startsWith(`${BASE}/rest/v1/prices?`));
});

test('buildRestUrl: FCM endpoint の : / を正しくエンコード', () => {
  const ep = 'https://fcm.googleapis.com/fcm/send/abc:APA91b-x_y?z=1&w=2';
  const u = buildRestUrl(BASE, 'push_subscriptions', { endpoint: `eq.${ep}` });
  assert.ok(!u.split('?')[1].includes('https://'));
  assert.equal(new URL(u).searchParams.get('endpoint'), `eq.${ep}`);
  assert.equal([...new URL(u).searchParams.keys()].length, 1); // & が分割されない
});

test('buildRestUrl: 配列・null 無視・末尾スラッシュ・rpc パス', () => {
  const u = buildRestUrl(`${BASE}/`, 'rpc/save_prices', {});
  assert.equal(u, `${BASE}/rest/v1/rpc/save_prices`);
  const u2 = buildRestUrl(BASE, 'prices', { sale_end: ['gte.2026-12-01', 'lte.2026-12-31'], x: null, y: undefined, limit: 10 });
  const sp = new URL(u2).searchParams;
  assert.deepEqual(sp.getAll('sale_end'), ['gte.2026-12-01', 'lte.2026-12-31']);
  assert.equal(sp.has('x'), false);
  assert.equal(sp.get('limit'), '10');
});

test('withIdOrder', () => {
  assert.equal(withIdOrder('name_key,quantity'), 'name_key,quantity,id');
  assert.equal(withIdOrder('sort_order,name,id'), 'sort_order,name,id');
  assert.equal(withIdOrder('id.desc'), 'id.desc');
  assert.equal(withIdOrder(''), 'id');
  assert.equal(withIdOrder(undefined), 'id');
  assert.equal(withIdOrder('created_at', 'user_id'), 'created_at,user_id');
  assert.equal(withIdOrder('created_at,user_id', 'user_id'), 'created_at,user_id');
  assert.equal(withIdOrder('identifier'), 'identifier,id'); // 列名の前方一致で誤判定しない
});

test('inList', () => {
  assert.equal(inList(['a', 'b']), 'in.(a,b)');
  assert.equal(inList(['a,b', 'c"d']), 'in.("a,b","c\\"d")');
});

function rows(n, start = 0) {
  return Array.from({ length: n }, (_, i) => ({ id: `id${start + i}` }));
}

test('fetchAll: 1000 件ずつ取得し最後のページで止まる（order 末尾に id）', async () => {
  const total = 2345;
  const f = createMockFetch([{
    method: 'GET', url: /\/rest\/v1\/products/, respond: (c) => {
      const sp = new URL(c.url).searchParams;
      const off = Number(sp.get('offset'));
      const lim = Number(sp.get('limit'));
      return { status: 200, body: rows(Math.max(0, Math.min(lim, total - off)), off) };
    },
  }]);
  const rest = createRestClient({ baseUrl: BASE, apiKey: 'anon', getAccessToken: async () => 'tok', fetch: f });
  const all = await rest.fetchAll('products', { select: 'id', order: 'name_key,quantity' });
  assert.equal(all.length, total);
  assert.equal(new Set(all.map((r) => r.id)).size, total);
  assert.equal(f.calls.length, 3);
  for (const [i, c] of f.calls.entries()) {
    const sp = new URL(c.url).searchParams;
    assert.equal(sp.get('order'), 'name_key,quantity,id');
    assert.equal(sp.get('limit'), String(PAGE_SIZE));
    assert.equal(sp.get('offset'), String(i * PAGE_SIZE));
    assert.equal(c.headers.authorization, 'Bearer tok');
    assert.equal(c.headers.apikey, 'anon');
  }
});

test('fetchAll: ちょうど 1000 件なら空ページを 1 回読んで止まる、0 件は 1 回', async () => {
  let total = 1000;
  const f = createMockFetch([{ url: /rest/, respond: (c) => {
    const off = Number(new URL(c.url).searchParams.get('offset'));
    return { status: 200, body: rows(Math.max(0, Math.min(1000, total - off)), off) };
  } }]);
  const rest = createRestClient({ baseUrl: BASE, apiKey: 'anon', getAccessToken: async () => 't', fetch: f });
  assert.equal((await rest.fetchAll('stores')).length, 1000);
  assert.equal(f.calls.length, 2);
  total = 0;
  f.calls.length = 0;
  assert.equal((await rest.fetchAll('stores')).length, 0);
  assert.equal(f.calls.length, 1);
  assert.equal(new URL(f.calls[0].url).searchParams.get('order'), 'id');
});

test('request: 401 なら 1 回だけトークンを更新して再試行', async () => {
  let n = 0;
  const f = createMockFetch([{ url: /rest/, respond: (c) => (c.headers.authorization === 'Bearer new' ? { status: 200, body: [{ id: 1 }] } : { status: 401, body: { code: 'PGRST301', message: 'JWT expired' } }) }]);
  const tokens = [];
  const rest = createRestClient({ baseUrl: BASE, apiKey: 'anon', fetch: f, getAccessToken: async (o) => { tokens.push(o?.force ?? false); n++; return o?.force ? 'new' : 'old'; } });
  const r = await rest.request('stores');
  assert.deepEqual(r.data, [{ id: 1 }]);
  assert.deepEqual(tokens, [false, true]);
  assert.equal(f.calls.length, 2);
  // 再試行も 401 ならエラー（無限ループしない）
  const f2 = createMockFetch([{ url: /rest/, respond: () => ({ status: 401, body: { code: 'PGRST301' } }) }]);
  const rest2 = createRestClient({ baseUrl: BASE, apiKey: 'anon', fetch: f2, getAccessToken: async () => 'x' });
  await assert.rejects(rest2.request('stores'), (e) => e instanceof RestError && e.status === 401 && e.userMessage === '再ログインしてください');
  assert.equal(f2.calls.length, 2);
});

test('request: エラー本文 → RestError（利用者向け文言）、ネットワークエラーは status 0', async () => {
  const f = createMockFetch([{ url: /rest/, respond: () => ({ status: 409, body: { code: '23505', message: 'duplicate key value violates unique constraint "products_identity_uq"' } }) }]);
  const rest = createRestClient({ baseUrl: BASE, apiKey: 'anon', fetch: f, getAccessToken: async () => 't' });
  await assert.rejects(rest.request('products', { method: 'PATCH', body: { name: 'x' } }), (e) => e.code === '23505' && e.userMessage === '同じ名前・内容量の商品が既にあります');
  assert.equal(f.calls[0].headers['content-type'], 'application/json');
  const f2 = createMockFetch([{ url: /rest/, respond: () => new TypeError('Failed to fetch') }]);
  const rest2 = createRestClient({ baseUrl: BASE, apiKey: 'anon', fetch: f2, getAccessToken: async () => 't' });
  await assert.rejects(rest2.request('x'), (e) => e.status === 0 && e.code === 'NETWORK');
});

test('request: Content-Range から総数、rpc は POST', async () => {
  const f = createMockFetch([
    { method: 'GET', url: /prices/, respond: () => ({ status: 200, body: [{ id: 'a' }], headers: { 'content-range': '0-0/12' } }) },
    { method: 'POST', url: /rpc\/save_prices/, respond: (c) => ({ status: 200, body: { saved: c.json.p.items.length } }) },
  ]);
  const rest = createRestClient({ baseUrl: BASE, apiKey: 'anon', fetch: f, getAccessToken: async () => null });
  const r = await rest.request('prices', { prefer: 'count=exact' });
  assert.equal(r.total, 12);
  assert.equal(f.calls[0].headers.prefer, 'count=exact');
  assert.equal(f.calls[0].headers.authorization, undefined); // トークンなし
  const repo = createRepo(rest);
  assert.deepEqual(await repo.savePrices({ items: [1, 2] }), { saved: 2 });
  assert.equal(await repo.countPricesForProduct('p1'), 12);
});

test('repo: クエリの組み立て（8.3 の取得条件）', async () => {
  const f = createMockFetch([{ url: /rest/, respond: () => ({ status: 200, body: [] }) }]);
  const rest = createRestClient({ baseUrl: BASE, apiKey: 'anon', fetch: f, getAccessToken: async () => 't' });
  const repo = createRepo(rest);
  await repo.listPrices('2026-12-08');
  await repo.listMembers();
  await repo.listProducts();
  await repo.listStores();
  await repo.updatePrice('pid', { price_incl_tax: 1, product_id: 'evil', family_id: 'evil', push_notified_at: 'x' });
  await repo.addAllowedEmail('x@example.com');
  const sp = (i) => new URL(f.calls[i].url).searchParams;
  assert.equal(sp(0).get('or'), '(kind.eq.regular,sale_end.gte.2026-12-08)');
  assert.equal(sp(0).get('order'), 'id');
  assert.equal(sp(1).get('order'), 'created_at,user_id');
  assert.equal(sp(2).get('order'), 'name_key,quantity,id');
  assert.equal(sp(2).get('select'), 'id,name,name_key,quantity,unit,is_per_100g,brand,category,note,updated_at,updated_by');
  assert.equal(sp(3).get('order'), 'sort_order,name,id');
  assert.equal(f.calls[4].method, 'PATCH');
  assert.equal(sp(4).get('id'), 'eq.pid');
  assert.deepEqual(f.calls[4].json, { price_incl_tax: 1 }); // 書き込み可能な列だけ送る
  assert.deepEqual(f.calls[5].json, { email: 'x@example.com', role: 'member' }); // family_id は送らない
});
