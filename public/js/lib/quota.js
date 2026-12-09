// 画像読み取りの日次上限の集計期間（設計書 4.4・5.8）。純粋関数。
// Gemini 無料枠の RPD は太平洋時間 0 時（JST 17:00、夏時間中は 16:00）にリセットされるため、
// アプリ側の集計も同じ境界にそろえる。

const PT_ZONE = 'America/Los_Angeles';
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

let ptFormat = null;
function formatter() {
  if (!ptFormat) {
    ptFormat = new Intl.DateTimeFormat('en-US', {
      timeZone: PT_ZONE,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23',
    });
  }
  return ptFormat;
}

/** 時刻 t（ms）の太平洋時間の壁時計 { y, m, d, hh, mm, ss } */
function ptParts(t) {
  const out = {};
  for (const p of formatter().formatToParts(new Date(t))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return { y: out.year, m: out.month, d: out.day, hh: out.hour % 24, mm: out.minute, ss: out.second };
}

/** 時刻 t における太平洋時間の UTC オフセット（ms。PST = -8h, PDT = -7h） */
function ptOffset(t) {
  const p = ptParts(t);
  const wall = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss);
  return wall - Math.floor(t / 1000) * 1000;
}

/** 太平洋時間の y-m-d 0:00 を UTC の ms に（夏時間の切替は 2 時なので 0 時は常に存在する） */
function ptMidnight(y, m, d) {
  const wall = Date.UTC(y, m - 1, d);
  let t = wall - ptOffset(wall);
  t = wall - ptOffset(t);
  return t;
}

/**
 * 現在時刻を含む太平洋時間の 1 日
 * @param {Date|number} now
 * @returns {{ start: Date, resetsAt: Date }} いずれも UTC の Date（toISOString() で Z 形式）
 */
export function quotaWindow(now) {
  const t = now instanceof Date ? now.getTime() : Number(now);
  const p = ptParts(t);
  return {
    start: new Date(ptMidnight(p.y, p.m, p.d)),
    resetsAt: new Date(ptMidnight(p.y, p.m, p.d + 1)),
  };
}

/** リセット時刻を JST の 'HH:MM' で（例 '17:00'） */
export function formatResetTimeJst(resetsAt) {
  const t = new Date(resetsAt);
  if (Number.isNaN(t.getTime())) return '';
  const j = new Date(t.getTime() + JST_OFFSET_MS);
  return `${String(j.getUTCHours()).padStart(2, '0')}:${String(j.getUTCMinutes()).padStart(2, '0')}`;
}

/** 日次上限の既定値（家族合計・太平洋時間の 1 日あたり） */
export const DEFAULT_SCAN_DAILY_LIMIT = 100;

/**
 * チラシの読み取りの別枠の日次上限（既定 20 回 = 上下 2 回撮影でチラシ 10 枚分。FLYER_DAILY_LIMIT で変更可。
 * 家族合計の上限 SCAN_DAILY_LIMIT の内数。チラシは 1 回 40 秒前後かかり Netlify のクレジットを多く使うため。レビュー P3 M-4）
 */
export const DEFAULT_FLYER_DAILY_LIMIT = 20;

/** 'SCAN_DAILY_LIMIT' の値を整数に（不正・未設定は既定値。1〜10000） */
export function parseDailyLimit(raw, def = DEFAULT_SCAN_DAILY_LIMIT) {
  const s = typeof raw === 'string' ? raw.trim() : raw;
  if (s === '' || s === null || s === undefined) return def;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 1 || n > 10000) return def;
  return n;
}

/**
 * 保存済みの usage（直近の応答）から、今の時点の残り回数の目安を求める。
 * resetsAt を過ぎていれば null（不明）。
 * @returns {{remaining:number, limit:number, resetsAt:string, exhausted:boolean}|null}
 */
export function currentUsage(usage, now) {
  if (!usage || typeof usage !== 'object') return null;
  const reset = new Date(usage.resetsAt).getTime();
  const t = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(reset) || t >= reset) return null;
  const limit = Number(usage.limit);
  const remaining = Number(usage.remaining);
  if (!Number.isInteger(limit) || !Number.isInteger(remaining)) return null;
  return { remaining: Math.max(0, remaining), limit, resetsAt: usage.resetsAt, exhausted: remaining <= 0 };
}

/**
 * 保存済みの usage からチラシの別枠の残り回数の目安（usage.flyer がなければ null）
 * @returns {{remaining:number, limit:number, resetsAt:string, exhausted:boolean}|null}
 */
export function currentFlyerUsage(usage, now) {
  if (!usage?.flyer) return null;
  return currentUsage({ ...usage.flyer, resetsAt: usage.resetsAt }, now);
}
