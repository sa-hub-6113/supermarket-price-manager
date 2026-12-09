// POST /api/push-test の本体（設計書 4.5）: 自分の購読（この人の全端末）へテスト通知を送る。
// Supabase へはユーザー JWT でアクセスする（RLS で本人の購読しか見えない・消せない）。
import { postOnly, json, HttpError } from './http.mjs';
import { requireMember, userRest } from './supabase.mjs';
import { normalizeSupabaseUrl, optionalEnv } from './env.mjs';
import { vapidFromEnv, sendWebPush, mapLimit } from './webpush.mjs';
import { endpointHost } from '../../public/js/lib/push-sub.js';
import { inList } from '../../public/js/lib/rest-url.js';

export const TEST_PAYLOAD = { title: 'テスト通知', body: '通知は正しく届いています', url: '/#/settings', tag: 'test' };
const UPSTREAM_MSG = '一時的に処理できません。しばらくしてから再試行してください';
const COOLDOWN_MSG = 'テスト通知は 30 秒に 1 回までです。少し待ってから送ってください';

/**
 * @param {{env:object, fetch:Function, now:()=>Date, log?:Console}} deps
 */
export function createPushTestHandler(deps) {
  const log = deps.log ?? console;
  return postOnly(async (req) => {
    const started = deps.now().getTime();
    const member = await requireMember(req, { ...deps, log });
    let vapid;
    try {
      vapid = await vapidFromEnv(deps.env);
    } catch {
      log.error?.('push-test: SERVER_MISCONFIG vapid');
      throw new HttpError(500, 'SERVER_MISCONFIG');
    }
    const rest = userRest(member.token, {
      supabaseUrl: normalizeSupabaseUrl(deps.env.SUPABASE_URL),
      anonKey: optionalEnv(deps.env, 'SUPABASE_ANON_KEY', ''),
      fetch: deps.fetch,
    });
    // サーバー側の間隔制限（30 秒に 1 回。レビュー P3 L-8）
    let allowed;
    try {
      const c = await rest('rpc/push_test_reserve', { method: 'POST', body: {} });
      if (c.status === 401) throw new HttpError(401, 'UNAUTHENTICATED');
      allowed = c.ok ? c.data === true : null;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      allowed = null;
    }
    if (allowed === null) throw new HttpError(502, 'UPSTREAM_ERROR', UPSTREAM_MSG);
    if (!allowed) throw new HttpError(429, 'PUSH_TEST_COOLDOWN', COOLDOWN_MSG);

    // 本人の購読のみ（ユーザー JWT + RLS。user_id での絞り込みは念のため）
    let r;
    try {
      r = await rest('push_subscriptions', {
        params: { select: 'id,endpoint,p256dh,auth', user_id: `eq.${member.userId}`, order: 'created_at,id', limit: 20 },
      });
    } catch {
      throw new HttpError(502, 'UPSTREAM_ERROR', UPSTREAM_MSG);
    }
    if (r.status === 401) throw new HttpError(401, 'UNAUTHENTICATED');
    if (!r.ok || !Array.isArray(r.data)) throw new HttpError(502, 'UPSTREAM_ERROR', UPSTREAM_MSG);

    const nowSec = deps.now().getTime() / 1000;
    const sent = await mapLimit(r.data, 6, async (sub) => {
      const x = await sendWebPush({ subscription: sub, payload: TEST_PAYLOAD, vapid, fetchImpl: deps.fetch, nowSec, ttl: 600 });
      return { sub, x };
    });
    const gone = sent.filter((s) => s.x.gone).map((s) => s.sub.id);
    if (gone.length) {
      try {
        const d = await rest('push_subscriptions', { method: 'DELETE', params: { id: inList(gone) }, prefer: 'return=minimal' });
        if (!d.ok) log.error?.(`push-test: delete HTTP_${d.status}`);
      } catch {
        log.error?.('push-test: delete NETWORK');
      }
    }
    const results = sent.map(({ sub, x }) => ({
      endpointHost: endpointHost(sub.endpoint),
      status: x.status,
      ok: x.ok,
      ...(x.gone ? { removed: true } : {}),
      ...(x.authError ? { rejected: true } : {}),
      ...(x.error ? { error: x.error } : {}),
    }));
    log.log?.(`push-test: subs=${results.length} ok=${results.filter((x) => x.ok).length} gone=${gone.length} ${deps.now().getTime() - started}ms`);
    return json(200, { ok: true, results });
  }, { log });
}
