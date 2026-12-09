// セール判定・未読・一覧・通知文面（設計書 6.1）。純粋関数。
// 日付はすべて JST の 'YYYY-MM-DD' 文字列で比較する。
import { displayName } from './normalize.js';
import { formatPrice, truncate } from './format.js';
import { effectiveRows } from './compare.js';
import { unitPrice } from './unit-price.js';

/** 'upcoming' | 'active' | 'ended'（開始日・終了日の当日は active） */
export function saleStatus(sale, today) {
  if (today < sale.sale_start) return 'upcoming';
  if (today > sale.sale_end) return 'ended';
  return 'active';
}

/** 通知対象: セール行・未通知・開催中（チラシ由来に限らない） */
export function isNotifiable(sale, today) {
  return sale?.kind === 'sale' && (sale.push_notified_at === null || sale.push_notified_at === undefined)
    && saleStatus(sale, today) === 'active';
}

/** 同一商品・同一店舗の通常価格に対する割引率（0.2 = 20% 引き）。通常価格がなければ null */
export function discountRate(sale, regularSameStore) {
  const r = regularSameStore?.price_incl_tax;
  if (!Number.isFinite(r) || r <= 0 || !Number.isFinite(sale?.price_incl_tax)) return null;
  return 1 - sale.price_incl_tax / r;
}

/** 同一商品の全店舗の有効価格（compare.js の effectiveRows）の中で最安（同率含む）か */
export function isLowest(sale, rows) {
  const vals = (rows || []).map((r) => r.effective).filter((v) => Number.isFinite(v));
  if (!vals.length) return true;
  return sale.price_incl_tax <= Math.min(...vals);
}

/** 未読（NEW）か: 自分以外が登録し、最後にセール一覧を見た後に登録された、終了していないセール */
export function isUnseen(sale, { lastSeenAt, myUserId, today }) {
  if (sale?.kind !== 'sale') return false;
  if (sale.created_by && sale.created_by === myUserId) return false;
  if (saleStatus(sale, today) === 'ended') return false;
  const seen = Date.parse(lastSeenAt ?? '');
  if (!Number.isFinite(seen)) return true;
  return Date.parse(sale.created_at ?? '') > seen;
}

/**
 * 既読にする時刻: 一覧の読み込み時刻（端末の時計）と、読み込んだセールの created_at（サーバーの時計）の新しい方。
 * 端末の時計が遅れていても、表示したセールは既読になる。サーバーは未来の値を now() に切り詰める（レビュー P3 L-7）
 * @returns {string|undefined} ISO（Z 形式）
 */
export function salesSeenAt(prices, loadedAtIso) {
  let t = Date.parse(loadedAtIso ?? '');
  for (const p of prices || []) {
    if (p.kind !== 'sale') continue;
    const c = Date.parse(p.created_at ?? '');
    if (Number.isFinite(c) && !(c <= t)) t = c;
  }
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

/** 未読のセール件数（タブのバッジ・S03 のバナー） */
export function unseenCount(sales, opts) {
  let n = 0;
  for (const s of sales || []) if (isUnseen(s, opts)) n++;
  return n;
}

/**
 * S10 の一覧行
 * @param {{prices:object[], products:object[], stores:object[], today:string, tab?:'active'|'upcoming',
 *          storeId?:string, lastSeenAt?:string|null, myUserId?:string|null}} o
 * @returns {{sale, product, storeName, status, unseen, discount, lowest, unitPrice}[]}
 */
export function saleListRows({ prices, products, stores, today, tab = 'active', storeId = '', lastSeenAt = null, myUserId = null }) {
  const productById = new Map((products || []).map((p) => [p.id, p]));
  const storeById = new Map((stores || []).map((s) => [s.id, s]));
  const byProduct = new Map();
  for (const p of prices || []) {
    if (!byProduct.has(p.product_id)) byProduct.set(p.product_id, []);
    byProduct.get(p.product_id).push(p);
  }
  const rows = [];
  for (const sale of prices || []) {
    if (sale.kind !== 'sale') continue;
    const status = saleStatus(sale, today);
    if (status !== tab) continue;
    if (storeId && sale.store_id !== storeId) continue;
    const product = productById.get(sale.product_id);
    if (!product) continue;
    const same = byProduct.get(sale.product_id) || [];
    const regular = same.find((x) => x.kind === 'regular' && x.store_id === sale.store_id) || null;
    rows.push({
      sale,
      product,
      storeName: storeById.get(sale.store_id)?.name ?? '（削除された店舗）',
      status,
      unseen: isUnseen(sale, { lastSeenAt, myUserId, today }),
      discount: discountRate(sale, regular),
      // 開催中: 今日の全店舗の有効価格と比べる。予定: 開始日時点の有効価格（予定のセール自身を含む）と比べる
      lowest: isLowest(sale, effectiveRows(same, status === 'active' ? today : sale.sale_start)),
      unitPrice: product.is_per_100g ? null : unitPrice(sale.price_incl_tax, product),
    });
  }
  const name = (r) => displayName(r.product);
  rows.sort((a, b) => {
    // 開催中: 新着 → 終了が近い順、予定: 開始が近い順。同じなら商品名
    if (tab === 'active' && a.unseen !== b.unseen) return a.unseen ? -1 : 1;
    const ka = tab === 'active' ? a.sale.sale_end : a.sale.sale_start;
    const kb = tab === 'active' ? b.sale.sale_end : b.sale.sale_start;
    if (ka !== kb) return ka < kb ? -1 : 1;
    return name(a).localeCompare(name(b), 'ja') || a.sale.price_incl_tax - b.sale.price_incl_tax;
  });
  return rows;
}

export const DIGEST_MAX_BYTES = 3000;
export const DIGEST_NAME_CHARS = 20;

function utf8Length(s) {
  return new TextEncoder().encode(s).length;
}

/**
 * 1 家族分のダイジェスト通知（6.1）
 * @param {{product:object, storeName:string, price:number, discountRate:number|null}[]} items
 * @returns {{title:string, body:string, url:string, tag:string}|null} 0 件なら null
 */
export function buildSaleDigest(items, { maxLines = 3, maxBytes = DIGEST_MAX_BYTES } = {}) {
  const list = [...(items || [])].filter((x) => x && x.product);
  const n = list.length;
  if (n === 0) return null;
  const sorted = list.map((x) => ({ ...x, label: truncate(displayName(x.product), DIGEST_NAME_CHARS) }))
    .sort((a, b) => {
      const da = Number.isFinite(a.discountRate) ? a.discountRate : null;
      const db = Number.isFinite(b.discountRate) ? b.discountRate : null;
      if (da !== db) {
        if (da === null) return 1;
        if (db === null) return -1;
        return db - da;
      }
      return a.label.localeCompare(b.label, 'ja');
    });
  const make = (lines) => {
    const shown = sorted.slice(0, lines).map((x) => `${x.label} ${formatPrice(x.price, x.product)}（${truncate(x.storeName ?? '', 20)}）`);
    if (n > lines) shown.push(lines > 0 ? `ほか${n - lines}件` : `${n}件のセールがあります`);
    return { title: `今日のセール ${n}件`, body: shown.join('\n'), url: '/#/sales', tag: 'sale-digest' };
  };
  for (let lines = Math.min(maxLines, n); lines >= 0; lines--) {
    const d = make(lines);
    if (utf8Length(JSON.stringify(d)) <= maxBytes) return d;
  }
  return make(0);
}
