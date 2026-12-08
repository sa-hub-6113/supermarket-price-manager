// 単位価格（純粋関数）
import { COUNT_UNITS, sizeOf } from './units.js';

function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * 単位価格を求める。
 * @returns {{dim:string, basisLabel:string, value:number}|null}
 *   dim: 'mass' | 'volume' | 'count:<unit>'
 */
export function unitPrice(priceInclTax, product) {
  if (typeof priceInclTax !== 'number' || !Number.isFinite(priceInclTax) || priceInclTax <= 0) return null;
  const s = sizeOf(product);
  if (s.isPer100g) return { dim: 'mass', basisLabel: '100gあたり', value: priceInclTax };
  if (s.quantity === null || !s.unit || s.quantity <= 0) return null;
  if (s.unit === 'g') return { dim: 'mass', basisLabel: '100gあたり', value: round2((priceInclTax * 100) / s.quantity) };
  if (s.unit === 'ml') return { dim: 'volume', basisLabel: '100mlあたり', value: round2((priceInclTax * 100) / s.quantity) };
  if (COUNT_UNITS.includes(s.unit)) {
    return { dim: `count:${s.unit}`, basisLabel: `1${s.unit}あたり`, value: round2(priceInclTax / s.quantity) };
  }
  return null;
}

/** 100 未満は小数 1 桁、以上は整数（3 桁区切り） */
export function formatUnitPrice(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '';
  if (v < 100) return (Math.round(v * 10) / 10).toFixed(1);
  return Math.round(v).toLocaleString('ja-JP');
}

/** '100mlあたり 25.8円' */
export function unitPriceLabel(up) {
  if (!up) return '';
  return `${up.basisLabel} ${formatUnitPrice(up.value)}円`;
}

/** 次元の表示名 */
export function dimLabel(dim) {
  if (dim === 'mass') return '重さ（100gあたり）';
  if (dim === 'volume') return '容量（100mlあたり）';
  if (dim && dim.startsWith('count:')) return `個数（1${dim.slice(6)}あたり）`;
  return dim || '';
}
