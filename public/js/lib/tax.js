// 税込計算・金額文字列の解析（純粋関数）

/**
 * 税抜価格から税込価格を計算する。整数演算で浮動小数誤差を避ける。
 * @param {number} excl 税抜（円, 0 以上の整数）
 * @param {number} rate 税率（8 または 10）
 * @param {'floor'|'round'|'ceil'} rounding 端数処理（既定 floor）
 * @returns {number|null}
 */
export function toInclTax(excl, rate, rounding = 'floor') {
  if (!Number.isInteger(excl) || excl < 0) return null;
  if (rate !== 8 && rate !== 10) return null;
  const n = excl * (100 + rate); // 整数
  const q = Math.floor(n / 100);
  const r = n - q * 100;
  if (rounding === 'floor') return q;
  if (rounding === 'ceil') return r > 0 ? q + 1 : q;
  if (rounding === 'round') return r >= 50 ? q + 1 : q;
  return null;
}

/**
 * 「１，２８０円」「1280-」「¥1,280」などを整数円に。小数は切り捨て。不正なら null。
 */
export function parseYen(input) {
  if (typeof input === 'number') {
    return Number.isFinite(input) && input >= 0 ? Math.floor(input) : null;
  }
  if (typeof input !== 'string') return null;
  let s = input.normalize('NFKC').trim();
  s = s.replace(/[,\s]/g, '').replace(/^[¥￥]/, '').replace(/円$/, '').replace(/[-‐−ー]$/, '');
  s = s.replace(/^税込/, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Math.floor(Number(s));
  return Number.isFinite(n) ? n : null;
}
