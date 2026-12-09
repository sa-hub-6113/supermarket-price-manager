// 停止監視（設計書 6.3・レビュー M-8）。毎日のジョブ（daily-job）の最終実行記録 system_heartbeat を判定する。純粋関数。
import { formatDateTimeJst } from './format.js';

/** これ以上前なら「止まっている」とみなす（毎日 07:00 に動くので 2 日 = 2 回分の取りこぼし） */
export const HEARTBEAT_STALE_MS = 48 * 3600 * 1000;

/**
 * @param {{last_run_at?:string|null, last_result?:object|null}|null} row
 * @param {Date} now
 * @returns {'ok'|'stale'|'failed'|'unknown'}
 */
export function heartbeatStatus(row, now) {
  const t = Date.parse(row?.last_run_at ?? '');
  if (!row || !Number.isFinite(t)) return 'unknown';
  if (now.getTime() - t >= HEARTBEAT_STALE_MS) return 'stale';
  if (row.last_result && row.last_result.ok === false) return 'failed';
  return 'ok';
}

/** 'stale' / 'failed' なら警告を出す */
export function heartbeatAlert(row, now) {
  const s = heartbeatStatus(row, now);
  return s === 'stale' || s === 'failed';
}

/**
 * S11 の稼働状況の文言
 * @returns {{status:string, alert:boolean, text:string, detail:string|null}}
 */
export function describeHeartbeat(row, now) {
  const status = heartbeatStatus(row, now);
  if (status === 'unknown') {
    return { status, alert: false, text: '毎日の自動処理: 実行記録がありません', detail: '設定直後は翌朝 7:00 の実行後に表示されます。' };
  }
  const when = formatDateTimeJst(row.last_run_at);
  const r = row.last_result;
  let result = '';
  if (r && r.ok === false) result = `失敗: ${String(r.error ?? '不明').slice(0, 80)}`;
  else if (r && r.ok === true) result = '成功';
  else result = '結果待ち';
  const text = `毎日の自動処理: 最終実行 ${when}（${result}）`;
  let detail = null;
  if (status === 'stale') {
    const days = Math.floor((now.getTime() - Date.parse(row.last_run_at)) / 86400000);
    detail = `${days}日以上動いていません。Netlify の使用量（クレジット切れ）と Functions の daily-job を確認してください。止まったままだと Supabase が停止することがあります。`;
  } else if (status === 'failed') {
    detail = '最後の実行で一部の処理に失敗しました。Netlify の Functions のログを確認してください。';
  } else if (r && Number.isInteger(r.sent)) {
    detail = `前回の通知: ${r.sent}件送信${r.failed ? `・失敗 ${r.failed}件` : ''}${r.gone ? `・無効な購読を ${r.gone}件削除` : ''}`;
  }
  return { status, alert: status === 'stale' || status === 'failed', text, detail };
}
