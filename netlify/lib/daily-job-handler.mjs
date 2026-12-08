// Scheduled Function daily-job の本体（設計書 4.6）
// P1: heartbeat のみ（Supabase 無料枠の非アクティブ停止を防ぐ DB 書き込み）。
// P2 の scan_cleanup、P3 の sale_notify はこのファイルに処理を追加する（FEATURES で切替）。
import { adminRest } from './supabase.mjs';
import { normalizeSupabaseUrl, parseFeatures } from './env.mjs';

/** このフェーズで実装済みの処理（順に実行する） */
export const IMPLEMENTED_FEATURES = ['heartbeat'];

function errCode(e) {
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return 'TIMEOUT';
  if (e?.code) return String(e.code);
  return 'NETWORK';
}

/**
 * @param {{env:object, fetch:Function, now:()=>Date, log?:Console}} deps
 */
export function createDailyJobHandler(deps) {
  const log = deps.log ?? console;
  return async () => {
    const started = deps.now();
    const supabaseUrl = normalizeSupabaseUrl(deps.env?.SUPABASE_URL);
    const key = typeof deps.env?.SUPABASE_SERVICE_ROLE_KEY === 'string' ? deps.env.SUPABASE_SERVICE_ROLE_KEY.trim() : '';
    if (!supabaseUrl || !key) {
      log.error('daily-job: SERVER_MISCONFIG');
      return new Response(JSON.stringify({ ok: false, error: 'SERVER_MISCONFIG' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    const rest = adminRest(key, { supabaseUrl, fetch: deps.fetch });
    const requested = parseFeatures(deps.env?.FEATURES);
    const features = IMPLEMENTED_FEATURES.filter((f) => requested.has(f));
    const skipped = [...requested].filter((f) => !IMPLEMENTED_FEATURES.includes(f));
    const errors = [];

    // 1. heartbeat（他の環境変数の検証より前に、URL と service role キーだけで実行する。レビュー M-8）
    if (features.includes('heartbeat')) {
      try {
        const r = await rest('system_heartbeat', {
          method: 'PATCH',
          params: { id: 'eq.1' },
          body: { last_run_at: started.toISOString() },
          prefer: 'return=minimal',
        });
        if (!r.ok) errors.push(`heartbeat:HTTP_${r.status}`);
      } catch (e) {
        errors.push(`heartbeat:${errCode(e)}`);
      }
    }

    // [P2] scan_cleanup / [P3] sale_notify はここに追加する。

    const summary = {
      ok: errors.length === 0,
      features,
      skipped,
      ms: deps.now().getTime() - started.getTime(),
      error: errors.length ? errors.join(';') : null,
    };

    // 最終結果を記録（停止監視用）
    try {
      const r = await rest('system_heartbeat', {
        method: 'PATCH',
        params: { id: 'eq.1' },
        body: { last_result: summary },
        prefer: 'return=minimal',
      });
      if (!r.ok) log.error(`daily-job: last_result HTTP_${r.status}`);
    } catch (e) {
      log.error(`daily-job: last_result ${errCode(e)}`);
    }

    log.log(`daily-job: ${JSON.stringify(summary)}`);
    return new Response(JSON.stringify(summary), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  };
}
