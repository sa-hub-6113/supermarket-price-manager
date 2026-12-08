// 商品名の正規化・照合（設計書 7.2, 7.3）。純粋関数。
import { formatQuantity, normalizeUnit, sameSize, sizeOf, toBaseQuantity } from './units.js';

const MAX_KEY = 80;

function hiraToKata(s) {
  return s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
}

// 内容量表現（ひらがな→カタカナ変換後の文字列に適用するため「入り」「あたり」はカタカナ形も含める）。
// 末尾の否定先読みで「1ケース」の「1ケ」のような語の途中を除去しない（レビュー L-18）。
// 複合単位（個パック・個入り 等）を単独単位より先に照合する。
const QTY_RE = /\d+(?:\.\d+)?\s*(?:kg|g|ml|l|個パック|個入[りリ]?|個|枚入[りリ]?|枚|本入[りリ]?|本|袋|パック|p|入[りリ]?|コ|ケ)(?![a-zァ-ヶー])/g;
const MULT_RE = /[x×*]\s*\d+/g;
const PER100_RE = /100g(?:あたり|当たり|当り|アタリ|当タリ|当リ)/g;
const SYMBOL_RE = /[\s・()（）[\]【】「」『』〈〉<>.,、。!?！？'"’”&＆/+:：;；~〜～\-‐]/g;

/**
 * 商品名の正規化キー（サイズ表記を除いた比較用文字列）
 */
export function nameKey(name, brand) {
  const n = String(name ?? '');
  const b = String(brand ?? '').trim();
  let s = n;
  if (b && !n.normalize('NFKC').toLowerCase().includes(b.normalize('NFKC').toLowerCase())) {
    s = b + n;
  }
  s = s.normalize('NFKC').toLowerCase();
  s = s.replace(PER100_RE, ''); // カナ変換前に「100gあたり」を除去
  s = hiraToKata(s);
  s = s.replace(PER100_RE, '');
  s = s.replace(QTY_RE, '').replace(MULT_RE, '');
  s = s.replace(SYMBOL_RE, '');
  s = Array.from(s).slice(0, MAX_KEY).join('');
  if (!s) {
    s = Array.from(n.normalize('NFKC').toLowerCase().trim()).slice(0, MAX_KEY).join('');
  }
  return s;
}

const NAME_QTY_RE = /(\d+(?:\.\d+)?)\s*(kg|g|ml|l|個入り?|個|枚切り?|枚入り?|枚|本入り?|本|袋|パック|p|コ)(?![a-zァ-ヶー])(?!\s*(?:あたり|当たり|当り))/gi;

/**
 * 名前中の最後の内容量表現を基準単位で返す。「牛乳1000ml」→ {1000,'ml'}、「1.5L」→ {1500,'ml'}
 * 「100gあたり」は内容量ではないので無視する。
 */
export function parseQuantityFromName(name) {
  const s = String(name ?? '').normalize('NFKC');
  let last = null;
  for (const m of s.matchAll(NAME_QTY_RE)) last = m;
  if (!last) return null;
  const unit = normalizeUnit(last[2]);
  if (!unit) return null;
  return toBaseQuantity(Number(last[1]), unit);
}

function grams(s) {
  const chars = Array.from(s);
  if (chars.length < 2) return chars;
  const out = [];
  for (let i = 0; i < chars.length - 1; i++) out.push(chars[i] + chars[i + 1]);
  return out;
}

/** 文字 bigram（多重集合）の Dice 係数。1 文字キーは unigram */
export function similarity(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  if (!x || !y) return 0;
  if (x === y) return 1;
  const A = grams(x);
  const B = grams(y);
  const counts = new Map();
  for (const g of A) counts.set(g, (counts.get(g) || 0) + 1);
  let inter = 0;
  for (const g of B) {
    const c = counts.get(g) || 0;
    if (c > 0) {
      inter++;
      counts.set(g, c - 1);
    }
  }
  return (2 * inter) / (A.length + B.length);
}

/** 入力のサイズ（量り売り/内容量）を確定。内容量がなければ名前から補完する */
export function resolveInputSize(input) {
  const s = sizeOf(input);
  if (s.isPer100g) return { isPer100g: true, quantity: null, unit: null };
  if (s.quantity !== null && s.unit) {
    const base = toBaseQuantity(s.quantity, s.unit);
    if (base) return { isPer100g: false, ...base };
  }
  const parsed = parseQuantityFromName(input?.name);
  if (parsed) return { isPer100g: false, ...parsed };
  return { isPer100g: false, quantity: null, unit: null };
}

function aliasMap(aliases) {
  const map = new Map();
  for (const a of aliases || []) {
    if (!map.has(a.product_id)) map.set(a.product_id, new Set());
    map.get(a.product_id).add(a.alias_key);
  }
  return map;
}

/**
 * 既存商品から候補を探す（score ≥ 0.5、降順、最大 5 件）
 * @param {{name:string, brand?:string, quantity?:number, unit?:string, isPer100g?:boolean, packWeightG?:number, key?:string}} input
 * @returns {{product:object, score:number, nameMatch:'exact'|'similar', sizeMatch:'same'|'different'|'unknown'}[]}
 */
export function findCandidates(input, products, aliases, { limit = 5, minScore = 0.5 } = {}) {
  const key = input?.key ?? nameKey(input?.name, input?.brand);
  if (!key) return [];
  const size = resolveInputSize(input);
  const hasSize = size.isPer100g || (size.quantity !== null && size.unit);
  const hasPack = typeof input?.packWeightG === 'number' && input.packWeightG > 0;
  const amap = aliasMap(aliases);
  const out = [];
  for (const p of products || []) {
    const keys = [p.name_key, ...(amap.get(p.id) || [])].filter(Boolean);
    let nameScore = 0;
    let exact = false;
    for (const k of keys) {
      if (k === key) {
        exact = true;
        nameScore = 1;
        break;
      }
      let s = similarity(key, k);
      if (k.includes(key) || key.includes(k)) s = Math.max(s, 0.8);
      if (s > nameScore) nameScore = s;
    }
    let sizeMatch;
    const productPer100 = sizeOf(p).isPer100g;
    if (hasPack && productPer100) sizeMatch = 'same';
    else if (hasSize) sizeMatch = sameSize(size, p) ? 'same' : 'different';
    else sizeMatch = 'unknown';
    const weight = sizeMatch === 'same' ? 1 : sizeMatch === 'unknown' ? 0.9 : 0.6;
    const score = Math.round(nameScore * weight * 1000) / 1000;
    if (score >= minScore) {
      out.push({ product: p, score, nameMatch: exact ? 'exact' : 'similar', sizeMatch });
    }
  }
  out.sort((a, b) => b.score - a.score || String(a.product.name).localeCompare(String(b.product.name), 'ja'));
  return out.slice(0, limit);
}

/**
 * 自動選択（7.3）
 * @returns {{product:object, flag:null|'size_unverified'}|null}
 */
export function pickAutoMatch(candidates) {
  const exact = (candidates || []).filter((c) => c.nameMatch === 'exact');
  const exactSame = exact.filter((c) => c.sizeMatch === 'same');
  if (exactSame.length === 1) return { product: exactSame[0].product, flag: null };
  if (exactSame.length === 0 && exact.length === 1 && exact[0].sizeMatch === 'unknown') {
    return { product: exact[0].product, flag: 'size_unverified' };
  }
  return null;
}

/**
 * 表示名。量り売りは「（100g）」、名前に内容量が含まれていなければ末尾に内容量を付ける
 */
export function displayName(product) {
  const name = String(product?.name ?? '');
  const s = sizeOf(product);
  if (s.isPer100g) return name.endsWith('（100g）') ? name : `${name}（100g）`;
  if (s.quantity === null || !s.unit) return name;
  const inName = parseQuantityFromName(name);
  if (inName && sameSize({ quantity: inName.quantity, unit: inName.unit }, s)) return name;
  return `${name} ${formatQuantity(s.quantity, s.unit)}`;
}
