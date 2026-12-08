import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDailyJobHandler } from '../netlify/lib/daily-job-handler.mjs';
import { createMockFetch, createLog } from './helpers/mock-fetch.mjs';

const NOW = new Date('2026-12-07T22:00:00.000Z'); // 07:00 JST
const baseEnv = { SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_x', FEATURES: 'heartbeat' };

function okFetch(status = 204) {
  return createMockFetch([{ method: 'PATCH', url: /\/rest\/v1\/system_heartbeat/, respond: () => ({ status }) }]);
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
  // FEATURES 未設定 = 既定（P3 完成時の全処理）。P1 未実装の処理は skipped として ok を落とさない
  assert.equal(body.ok, true);
  assert.deepEqual(body.features, ['heartbeat']);
  assert.deepEqual(body.skipped, ['scan_cleanup', 'sale_notify']);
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
  const { body } = await run({ ...baseEnv, FEATURES: 'scan_cleanup' }, f);
  assert.deepEqual(body.features, []);
  assert.deepEqual(body.skipped, ['scan_cleanup']);
  assert.equal(f.calls.length, 1); // last_result のみ
  assert.ok(f.calls[0].json.last_result);
});

test('ログにキーを出さない', async () => {
  const f = okFetch();
  const { log } = await run({ ...baseEnv, SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_SHOULD_NOT_LEAK' }, f);
  assert.ok(log.lines.length > 0);
  assert.ok(!log.lines.some(([, l]) => l.includes('SHOULD_NOT_LEAK')));
});
