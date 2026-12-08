// 表示用フォーマット（純粋関数）
import { sizeOf } from './units.js';

/** 1280 → '1,280円' */
export function formatYen(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '';
  return `${n.toLocaleString('ja-JP')}円`;
}

/** 量り売り商品は '63円/100g'、それ以外は '258円' */
export function formatPrice(price, product) {
  const s = formatYen(price);
  if (!s) return '';
  return sizeOf(product).isPer100g ? `${s}/100g` : s;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** ISO 日時 → JST 'M/D HH:MM' */
export function formatDateTimeJst(iso) {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '';
  const j = new Date(t.getTime() + 9 * 3600 * 1000);
  return `${j.getUTCMonth() + 1}/${j.getUTCDate()} ${pad2(j.getUTCHours())}:${pad2(j.getUTCMinutes())}`;
}

/** ISO 日時 or 日付 → JST 'M/D' */
export function formatMdJst(isoOrDate) {
  if (typeof isoOrDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(isoOrDate)) {
    const [, m, d] = isoOrDate.split('-').map(Number);
    return `${m}/${d}`;
  }
  const t = new Date(isoOrDate);
  if (Number.isNaN(t.getTime())) return '';
  const j = new Date(t.getTime() + 9 * 3600 * 1000);
  return `${j.getUTCMonth() + 1}/${j.getUTCDate()}`;
}

/** 文字数で切り詰め（超過時は末尾に …） */
export function truncate(s, max) {
  const str = String(s ?? '');
  const chars = Array.from(str);
  if (chars.length <= max) return str;
  if (max <= 1) return chars.slice(0, max).join('');
  return `${chars.slice(0, max - 1).join('')}…`;
}

/** 0.12 → '+12%'、-0.2 → '-20%' */
export function formatRate(rate) {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '';
  const pct = Math.round(rate * 100);
  return `${pct > 0 ? '+' : ''}${pct}%`;
}

/** 更新者表示 '表示名・M/D'。メンバーが見つからなければ「（退会メンバー）」 */
export function formatWho(members, userId, dateOrIso) {
  const m = (members || []).find((x) => x.user_id === userId);
  const name = m ? m.display_name : '（退会メンバー）';
  const md = dateOrIso ? formatMdJst(dateOrIso) : '';
  return md ? `${name}・${md}` : name;
}
