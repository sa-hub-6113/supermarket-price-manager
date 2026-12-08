// 価格比較（設計書 7.5）。純粋関数。
// prices 行: { id, product_id, store_id, kind, price_incl_tax, sale_start, sale_end, observed_on, ... }
import { unitPrice } from './unit-price.js';
import { diffDays, isIsoDate } from './date.js';
import { nameKey } from './normalize.js';

export const STALE_DAYS = 90;

/** observed_on が today から 90 日超前なら true */
export function isStale(observedOn, today) {
  if (!isIsoDate(observedOn) || !isIsoDate(today)) return false;
  return diffDays(observedOn, today) > STALE_DAYS;
}

/** セールの状態 */
export function saleState(row, today) {
  if (row.kind !== 'sale') return null;
  if (today < row.sale_start) return 'upcoming';
  if (today > row.sale_end) return 'ended';
  return 'active';
}

function newer(a, b) {
  return String(a.observed_on ?? '') > String(b.observed_on ?? '') ? a : b;
}

/**
 * 店舗ごとに 通常価格＋開催中セールの最安 を集め、有効価格を決める（1 商品分の prices を渡す）
 * @returns {{storeId, regular, sale, effective, isSale, effectiveRow, observedOn}[]}
 */
export function effectiveRows(prices, today) {
  const byStore = new Map();
  for (const p of prices || []) {
    if (!byStore.has(p.store_id)) byStore.set(p.store_id, { regular: null, sale: null });
    const g = byStore.get(p.store_id);
    if (p.kind === 'regular') {
      g.regular = g.regular ? newer(p, g.regular) : p;
    } else if (p.kind === 'sale' && saleState(p, today) === 'active') {
      if (!g.sale || p.price_incl_tax < g.sale.price_incl_tax
          || (p.price_incl_tax === g.sale.price_incl_tax && newer(p, g.sale) === p)) {
        g.sale = p;
      }
    }
  }
  const out = [];
  for (const [storeId, g] of byStore) {
    if (!g.regular && !g.sale) continue;
    const useSale = g.sale && (!g.regular || g.sale.price_incl_tax < g.regular.price_incl_tax);
    const row = useSale ? g.sale : g.regular;
    out.push({
      storeId,
      regular: g.regular,
      sale: g.sale,
      effective: row.price_incl_tax,
      isSale: Boolean(useSale),
      effectiveRow: row,
      observedOn: row.observed_on ?? null,
    });
  }
  return out;
}

/** 開催予定のセール（開始日順） */
export function upcomingSales(prices, today) {
  return (prices || [])
    .filter((p) => p.kind === 'sale' && saleState(p, today) === 'upcoming')
    .sort((a, b) => (a.sale_start < b.sale_start ? -1 : a.sale_start > b.sale_start ? 1 : a.price_incl_tax - b.price_incl_tax));
}

/**
 * 同一商品の店舗間順位。有効価格昇順（同値は observed_on 降順）。
 * 各行に rank, cheapest, diffRate, unitPrice を付与。
 */
export function rankStoreRows(rows, product) {
  const sorted = [...(rows || [])].sort((a, b) => {
    if (a.effective !== b.effective) return a.effective - b.effective;
    const ao = String(a.observedOn ?? '');
    const bo = String(b.observedOn ?? '');
    if (ao !== bo) return ao > bo ? -1 : 1;
    return String(a.storeId).localeCompare(String(b.storeId));
  });
  if (sorted.length === 0) return [];
  const min = sorted[0].effective;
  return sorted.map((r) => ({
    ...r,
    rank: 1 + sorted.filter((x) => x.effective < r.effective).length,
    cheapest: r.effective === min,
    diffRate: r.effective / min - 1,
    unitPrice: unitPrice(r.effective, product),
  }));
}

/**
 * その商品の最安店
 * @returns {{storeId, effective, isSale, unitPrice, stale, observedOn}|null}
 */
export function productBest(product, prices, today, { includeSale = true } = {}) {
  let list = (prices || []).filter((p) => p.product_id === undefined || p.product_id === product.id);
  if (!includeSale) list = list.filter((p) => p.kind === 'regular');
  const ranked = rankStoreRows(effectiveRows(list, today), product);
  if (ranked.length === 0) return null;
  const r = ranked[0];
  return {
    storeId: r.storeId,
    effective: r.effective,
    isSale: r.isSale,
    unitPrice: r.unitPrice,
    stale: isStale(r.observedOn, today),
    observedOn: r.observedOn,
  };
}

/** prices を product_id ごとの Map に */
export function groupPricesByProduct(prices) {
  const m = new Map();
  for (const p of prices || []) {
    if (!m.has(p.product_id)) m.set(p.product_id, []);
    m.get(p.product_id).push(p);
  }
  return m;
}

export const OTHER_CATEGORY = 'その他';

/**
 * S13 の絞り込み。category: 未指定=全件 / 'その他'=未設定 / それ以外=一致。q: name_key 部分一致
 */
export function makeProductFilter({ category, q } = {}) {
  const cat = category ? String(category) : '';
  const key = q ? nameKey(q) : '';
  return (p) => {
    if (cat) {
      if (cat === OTHER_CATEGORY) {
        if (p.category && p.category !== OTHER_CATEGORY) return false;
      } else if (p.category !== cat) return false;
    }
    if (key && !String(p.name_key ?? '').includes(key)) return false;
    return true;
  };
}

const DIM_ORDER = (dim) => (dim === 'mass' ? 0 : dim === 'volume' ? 1 : 2);

/**
 * 異なる商品同士の単位価格比較
 * @param {object[]} products
 * @param {Map<string, object[]>|Record<string, object[]>} pricesByProduct
 */
export function compareProducts(products, pricesByProduct, today, { includeSale = true, filter } = {}) {
  const get = (id) => (pricesByProduct instanceof Map ? pricesByProduct.get(id) : pricesByProduct?.[id]) || [];
  const groups = new Map();
  const notComparable = [];
  for (const product of products || []) {
    if (filter && !filter(product)) continue;
    const best = productBest(product, get(product.id), today, { includeSale });
    if (!best || !best.unitPrice) {
      notComparable.push(product);
      continue;
    }
    const dim = best.unitPrice.dim;
    if (!groups.has(dim)) groups.set(dim, { dim, basisLabel: best.unitPrice.basisLabel, rows: [] });
    groups.get(dim).rows.push({ product, best, unitPrice: best.unitPrice });
  }
  const out = [];
  for (const g of groups.values()) {
    g.rows.sort((a, b) => a.unitPrice.value - b.unitPrice.value
      || a.best.effective - b.best.effective
      || String(a.product.name).localeCompare(String(b.product.name), 'ja'));
    const min = g.rows[0].unitPrice.value;
    g.rows = g.rows.map((r) => ({
      ...r,
      rank: 1 + g.rows.filter((x) => x.unitPrice.value < r.unitPrice.value).length,
      cheapestUnit: r.unitPrice.value === min,
      diffRate: r.unitPrice.value / min - 1,
    }));
    out.push(g);
  }
  out.sort((a, b) => b.rows.length - a.rows.length || DIM_ORDER(a.dim) - DIM_ORDER(b.dim) || a.dim.localeCompare(b.dim));
  return { groups: out, notComparable };
}
