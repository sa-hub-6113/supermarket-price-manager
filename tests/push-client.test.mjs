// P3: クライアント側の通知まわり（repo の RPC・購読削除の URL、/api/push-test の呼び出し）と state の稼働状況の読み込み
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRestClient } from '../public/js/api/rest.js';
import { createRepo } from '../public/js/api/repo.js';
import { createPushTester } from '../public/js/api/functions.js';
import { createState } from '../public/js/state.js';
import { createMockFetch } from './helpers/mock-fetch.mjs';

const BASE = 'https://p.supabase.co';
function repoWith(routes) {
  const f = createMockFetch(routes);
  const rest = createRestClient({ baseUrl: BASE, apiKey: 'anon', getAccessToken: async () => 'tok', fetch: f });
  return { repo: createRepo(rest), f };
}

test('repo: register_push_subscription / mark_sales_seen / system_heartbeat / 購読の削除（endpoint をエンコード）', async () => {
  const { repo, f } = repoWith([
    { method: 'POST', url: `${BASE}/rest/v1/rpc/`, respond: () => ({ status: 204 }) },
    { method: 'GET', url: `${BASE}/rest/v1/system_heartbeat`, respond: () => ({ status: 200, body: [{ last_run_at: '2026-12-08T22:00:00Z', last_result: { ok: true } }] }) },
    { method: 'DELETE', url: `${BASE}/rest/v1/push_subscriptions`, respond: () => ({ status: 204 }) },
  ]);
  const args = { p_endpoint: 'https://fcm.googleapis.com/fcm/send/a:b', p_p256dh: 'x', p_auth: 'y', p_user_agent: null };
  await repo.registerPushSubscription(args);
  assert.equal(f.calls[0].url, `${BASE}/rest/v1/rpc/register_push_subscription`);
  assert.deepEqual(f.calls[0].json, args);
  await repo.markSalesSeen();
  assert.equal(f.calls[1].url, `${BASE}/rest/v1/rpc/mark_sales_seen`);
  const hb = await repo.getHeartbeat();
  assert.equal(hb.last_result.ok, true);
  assert.equal(new URL(f.calls[2].url).searchParams.get('select'), 'last_run_at,last_result');
  await repo.deletePushSubscription('https://fcm.googleapis.com/fcm/send/a:b+c&d');
  const del = f.calls[3];
  assert.equal(new URL(del.url).searchParams.get('endpoint'), 'eq.https://fcm.googleapis.com/fcm/send/a:b+c&d');
  assert.ok(del.url.includes('%2B') && del.url.includes('%26'));
});

test('state: 稼働状況は読めなくても（0003 未実行など）他の読み込みを失敗させない', async () => {
  const repo = {
    listStores: async () => [], listProducts: async () => [], listAliases: async () => [], listMembers: async () => [], listPrices: async () => [],
    getHeartbeat: async () => { throw Object.assign(new Error('permission denied'), { code: '42501' }); },
  };
  const s = createState(repo, { heartbeat: true });
  await s.reload();
  assert.equal(s.data.heartbeat, null);
  assert.ok(s.loadedAt > 0);
  repo.getHeartbeat = async () => ({ last_run_at: 'x' });
  await s.reload(['heartbeat']);
  assert.deepEqual(s.data.heartbeat, { last_run_at: 'x' });
  // heartbeat: false（P2 以前）なら呼ばない
  let called = 0;
  const s2 = createState({ ...repo, getHeartbeat: async () => { called++; return null; } });
  await s2.reload();
  assert.equal(called, 0);
});

test('createPushTester: JWT 付きで POST、401 は 1 回だけ更新、エラーは利用者向け文言', async () => {
  let n = 0;
  const f = createMockFetch([{ method: 'POST', url: '/api/push-test', respond: () => (n++ === 0 ? { status: 401, body: {} } : { status: 200, body: { ok: true, results: [{ endpointHost: 'fcm.googleapis.com', status: 201, ok: true }] } }) }]);
  const t = createPushTester({ fetch: f, getAccessToken: async (o) => (o?.force ? 'new' : 'old') });
  const r = await t.send();
  assert.equal(r[0].status, 201);
  assert.deepEqual(f.calls.map((c) => c.headers.authorization), ['Bearer old', 'Bearer new']);
  const f2 = createMockFetch([{ method: 'POST', url: '/api/push-test', respond: () => ({ status: 500, body: { ok: false, error: { code: 'SERVER_MISCONFIG', message: '設定に問題があります。管理者に連絡してください' } } }) }]);
  await assert.rejects(createPushTester({ fetch: f2, getAccessToken: async () => 't' }).send(), (e) => e.code === 'SERVER_MISCONFIG' && e.userMessage.includes('設定に問題'));
  const f3 = createMockFetch([{ method: 'POST', url: '/api/push-test', respond: () => new TypeError('offline') }]);
  await assert.rejects(createPushTester({ fetch: f3, getAccessToken: async () => 't' }).send(), (e) => e.code === 'NETWORK');
});
