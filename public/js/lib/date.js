// 日付ユーティリティ（JST 基準）。DOM・fetch に依存しない純粋関数。
// 日付は 'YYYY-MM-DD' 文字列で扱う。日本は夏時間がないため JST = UTC+9 固定。

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toDate(now) {
  if (now instanceof Date) return now;
  if (now === undefined) return new Date();
  return new Date(now);
}

/** UTC の Date を 'YYYY-MM-DD'（UTC 日付）に */
function utcDateString(d) {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** 日本時間の今日 'YYYY-MM-DD' */
export function todayJst(now) {
  const d = toDate(now);
  return utcDateString(new Date(d.getTime() + JST_OFFSET_MS));
}

/** 日本時間の今日 0 時を UTC の Z 形式で返す（例 '2026-12-07T15:00:00.000Z'） */
export function jstMidnightIso(now) {
  const today = todayJst(now);
  const [y, m, d] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - JST_OFFSET_MS).toISOString();
}

/** 'YYYY-MM-DD' として実在する日付か */
export function isIsoDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function parseIso(s) {
  if (!isIsoDate(s)) throw new RangeError(`invalid date: ${s}`);
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** 'YYYY-MM-DD' に n 日足す */
export function addDays(iso, n) {
  return utcDateString(new Date(parseIso(iso) + n * DAY_MS));
}

/** to - from の日数（from, to は 'YYYY-MM-DD'） */
export function diffDays(from, to) {
  return Math.round((parseIso(to) - parseIso(from)) / DAY_MS);
}

/**
 * 年の書かれていない月日に、today に最も近い年を補う。
 * 例: today=2026-12-20 で 1/5 → 2027、today=2027-01-03 で 12/28 → 2026。
 * 実在しない日付（2/30 等）は null。
 */
export function inferYear(month, day, today) {
  const ty = Number(String(today).slice(0, 4));
  let best = null;
  let bestDiff = Infinity;
  for (const y of [ty - 1, ty, ty + 1]) {
    const iso = `${y}-${pad2(month)}-${pad2(day)}`;
    if (!isIsoDate(iso)) continue;
    const diff = Math.abs(diffDays(today, iso));
    if (diff < bestDiff) {
      best = iso;
      bestDiff = diff;
    }
  }
  return best;
}

/** '2026-12-12' → '12/12(土)' */
export function formatMd(iso) {
  if (!isIsoDate(iso)) return '';
  const [y, m, d] = iso.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${m}/${d}(${WEEKDAYS[wd]})`;
}
