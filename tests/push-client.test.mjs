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

// ---------------- レビュー P3: M-1・M-2・T-3（push.js をモックした navigator で動かす） ----------------
import { createPushClient } from '../public/js/push.js';
import { b64urlToBytes, bytesToB64url } from '../public/js/lib/b64url.js';
import { currentFlyerUsage } from '../public/js/lib/quota.js';

const KEY_A = bytesToB64url(new Uint8Array(65).fill(4));
const KEY_B = bytesToB64url(Uint8Array.from({ length: 65 }, (_, i) => (i === 0 ? 4 : 7)));

function fakeBrowser({ permission = 'granted', existingKey = null, ask = 'granted' } = {}) {
  const log = [];
  let n = 0;
  const makeSub = (key) => {
    const id = ++n;
    return {
      endpoint: `https://fcm.googleapis.com/fcm/send/e${id}`,
      options: { applicationServerKey: b64urlToBytes(key).buffer },
      toJSON: () => ({ endpoint: `https://fcm.googleapis.com/fcm/send/e${id}`, keys: { p256dh: bytesToB64url(new Uint8Array(65).fill(4)), auth: bytesToB64url(new Uint8Array(16)) } }),
      async unsubscribe() { log.push(`unsubscribe:e${id}`); reg.pushManager.current = null; return true; },
    };
  };
  const reg = {
    pushManager: {
      current: existingKey ? makeSub(existingKey) : null,
      async getSubscription() { return this.current; },
      async subscribe({ applicationServerKey }) { this.current = makeSub(bytesToB64url(applicationServerKey)); log.push(`subscribe:${this.current.endpoint.slice(-2)}`); return this.current; },
    },
  };
  const Notification = { permission, async requestPermission() { log.push('ask'); this.permission = ask; return ask; } };
  const env = {
    supported: true,
    Notification,
    navigator: { userAgent: 'test', serviceWorker: { getRegistration: async () => reg, ready: Promise.resolve(reg) } },
    register: async () => reg,
  };
  const repo = {
    async registerPushSubscription(a) { log.push(`register:${a.p_endpoint.slice(-2)}`); },
    async deletePushSubscription(e) { log.push(`delete:${e.slice(-2)}`); },
  };
  return { env, repo, log, reg };
}

test('[M-1] enable: 鍵の違う既存の購読は解除・削除して今の鍵で作り直す。同じ鍵なら再利用', async () => {
  const b = fakeBrowser({ existingKey: KEY_B });
  const p = createPushClient({ config: { VAPID_PUBLIC_KEY: KEY_A }, repo: b.repo, tester: {}, env: b.env });
  assert.equal(await p.state(), 'granted'); // 鍵違いは「未登録」扱い（ボタンが出る）
  assert.equal(await p.enable(), 'subscribed');
  assert.deepEqual(b.log, ['ask', 'unsubscribe:e1', 'delete:e1', 'subscribe:e2', 'register:e2']);
  assert.equal(await p.state(), 'subscribed');
  const c = fakeBrowser({ existingKey: KEY_A });
  await createPushClient({ config: { VAPID_PUBLIC_KEY: KEY_A }, repo: c.repo, tester: {}, env: c.env }).enable();
  assert.deepEqual(c.log, ['ask', 'register:e1']);
});

test('[M-1] resync: 起動時、鍵が違えば自動で作り直す（利用者の操作は要らない）。許可がなければ何もしない', async () => {
  const b = fakeBrowser({ existingKey: KEY_B });
  await createPushClient({ config: { VAPID_PUBLIC_KEY: KEY_A }, repo: b.repo, tester: {}, env: b.env }).resync();
  assert.deepEqual(b.log, ['unsubscribe:e1', 'delete:e1', 'subscribe:e2', 'register:e2']);
  const c = fakeBrowser({ existingKey: KEY_A });
  await createPushClient({ config: { VAPID_PUBLIC_KEY: KEY_A }, repo: c.repo, tester: {}, env: c.env }).resync();
  assert.deepEqual(c.log, ['register:e1']);
  const d = fakeBrowser({ existingKey: KEY_B, permission: 'default' });
  await createPushClient({ config: { VAPID_PUBLIC_KEY: KEY_A }, repo: d.repo, tester: {}, env: d.env }).resync();
  assert.deepEqual(d.log, []);
});

test('[M-2] ログアウト: 端末の購読を解除し、サーバーの行も消す。強制ログアウトでは端末だけ。失敗しても例外を出さない', async () => {
  const b = fakeBrowser({ existingKey: KEY_A });
  const p = createPushClient({ config: { VAPID_PUBLIC_KEY: KEY_A }, repo: b.repo, tester: {}, env: b.env });
  await p.unsubscribeOnSignOut({ server: true });
  assert.deepEqual(b.log, ['unsubscribe:e1', 'delete:e1']);
  assert.equal(await p.state(), 'granted');
  const c = fakeBrowser({ existingKey: KEY_A });
  await createPushClient({ config: { VAPID_PUBLIC_KEY: KEY_A }, repo: c.repo, tester: {}, env: c.env }).unsubscribeOnSignOut({ server: false });
  assert.deepEqual(c.log, ['unsubscribe:e1']);
  const d = fakeBrowser({ existingKey: KEY_A });
  d.repo.deletePushSubscription = async () => { throw new Error('offline'); };
  await createPushClient({ config: { VAPID_PUBLIC_KEY: KEY_A }, repo: d.repo, tester: {}, env: d.env }).unsubscribeOnSignOut();
  // 購読がない・非対応でも何もしない
  await createPushClient({ config: { VAPID_PUBLIC_KEY: KEY_A }, repo: d.repo, tester: {}, env: { supported: false } }).unsubscribeOnSignOut();
});

test('[M-2] 本番のログアウトは ctx.signOut（購読の解除→サインアウト）を通る', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  assert.match(app, /async signOut\(\) \{\s*await push\?\.unsubscribeOnSignOut\?\.\(\{ server: true \}\);\s*await auth\.signOut\(\);/);
  assert.match(app, /onSignedOut\(\(\) => \{[\s\S]*?unsubscribeOnSignOut\?\.\(\{ server: false \}\)/);
  for (const v of ['settings', 'join']) {
    const s = readFileSync(new URL(`../public/js/views/${v}.js`, import.meta.url), 'utf8');
    assert.ok(!s.includes('ctx.auth.signOut('), v);
  }
});

test('[M-4] currentFlyerUsage: チラシの別枠の残り（リセット後・未記録は null）', () => {
  const u = { remaining: 50, limit: 100, resetsAt: '2026-12-09T08:00:00.000Z', flyer: { remaining: 0, limit: 20 } };
  assert.deepEqual(currentFlyerUsage(u, new Date('2026-12-09T03:00:00Z')), { remaining: 0, limit: 20, resetsAt: u.resetsAt, exhausted: true });
  assert.equal(currentFlyerUsage(u, new Date('2026-12-09T09:00:00Z')), null);
  assert.equal(currentFlyerUsage({ remaining: 1, limit: 2, resetsAt: u.resetsAt }, new Date('2026-12-09T03:00:00Z')), null);
});
