// Scheduled Function daily-job の本体（設計書 4.6）
// P1: heartbeat（Supabase 無料枠の非アクティブ停止を防ぐ DB 書き込み）
// P2: scan_cleanup（30 日より古い scan_logs を削除）
// P3: sale_notify（当日開催中で未通知のセールを家族ごとに 1 通にまとめて Web Push。sale-notify.mjs）
// 実行する処理は FEATURES（既定 heartbeat,scan_cleanup,sale_notify）で切り替える。
import { adminRest } from './supabase.mjs';
import { runSaleNotify } from './sale-notify.mjs';
import { normalizeSupabaseUrl, parseFeatures } from './env.mjs';
import { parseContentRangeTotal } from '../../public/js/lib/rest-errors.js';

/** このフェーズで実装済みの処理（順に実行する） */
export const IMPLEMENTED_FEATURES = ['heartbeat', 'sale_notify', 'scan_cleanup'];

/** 全体の時間予算（Scheduled Function の上限 30 秒）。通知の送信はこの手前で打ち切る */
export const JOB_BUDGET_MS = 25_000;
export const NOTIFY_DEADLINE_MS = 20_000;

/** scan_logs の保持日数 */
export const SCAN_LOG_RETENTION_DAYS = 30;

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

    // 3〜6. [P3] セール通知（VAPID 等の不備は heartbeat の後でここだけが失敗する）
    let notify = null;
    if (features.includes('sale_notify')) {
      try {
        notify = await runSaleNotify({
          rest, env: deps.env, fetch: deps.fetch, now: deps.now, deadline: started.getTime() + NOTIFY_DEADLINE_MS, log,
        });
        if (notify.error) errors.push(`sale_notify:${notify.error}`);
      } catch (e) {
        errors.push(`sale_notify:${errCode(e)}`);
      }
    }

    // 7. [P2] 後片付け: 30 日より古い scan_logs を削除（日時は UTC の Z 形式）
    let scanLogsDeleted = null;
    if (features.includes('scan_cleanup')) {
      try {
        const before = new Date(started.getTime() - SCAN_LOG_RETENTION_DAYS * 24 * 3600 * 1000).toISOString();
        const r = await rest('scan_logs', {
          method: 'DELETE',
          params: { created_at: `lt.${before}` },
          prefer: 'return=minimal, count=exact',
        });
        if (!r.ok) errors.push(`scan_cleanup:HTTP_${r.status}`);
        else scanLogsDeleted = parseContentRangeTotal(r.headers.get('content-range')) ?? 0;
      } catch (e) {
        errors.push(`scan_cleanup:${errCode(e)}`);
      }
    }

    const summary = {
      ok: errors.length === 0,
      features,
      skipped,
      claimed: notify?.claimed ?? null,
      families: notify?.families ?? null,
      sent: notify?.sent ?? null,
      gone: notify?.gone ?? null,
      failed: notify?.failed ?? null,
      scanLogsDeleted,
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
