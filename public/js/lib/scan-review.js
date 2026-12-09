// S09 読み取り結果確認・修正のロジック（設計書 2.4 S09・7.3）。純粋関数。
// 読み取り結果（parseScanResult の result）→ 確認用の品目 → rpc/save_prices の payload。
import { findCandidates, pickAutoMatch, nameKey } from './normalize.js';
import { toPer100 } from './units.js';
import { validatePriceInput, validateProduct, validateSavePricesPayload } from './validate.js';
import { formatYen } from './format.js';
import { mergeFlyerResults } from './flyer.js';

const MAX_NOTE = 200;

/** 確認画面で表示するフラグの文言 */
export const FLAG_LABELS = {
  tax_assumed: '税込表示がないため、税率（表示がなければ8%）で計算しました',
  price_missing: '価格を読み取れませんでした',
  dates_assumed: '期間を今日と仮定しました',
  low_confidence: '読み取りに自信がありません',
  unit_unknown: '単位を判別できませんでした',
  size_unverified: '内容量を読み取れなかったため同名の商品に紐づけました。内容量を確認してください',
  duplicate_suspect: '同じ名前の品目が別の価格でも読み取られています。重複ならどちらかの「登録する」を外してください',
};

function hasPack(it) {
  return Number.isFinite(it.packWeightG) && it.packWeightG > 0 && Number.isInteger(it.packPriceInclTax);
}

/** パック表示のメモ（「312g 468円」） */
export function packMemo(it) {
  return hasPack(it) ? `${it.packWeightG}g ${formatYen(it.packPriceInclTax)}` : '';
}

/**
 * 量り売りの ON/OFF を切り替えた品目を返す（パック値札は 100g 単価 ⇔ パック価格を換算）
 */
export function setPer100(it, on) {
  const out = { ...it, isPer100g: Boolean(on) };
  if (out.isPer100g) {
    out.quantity = null;
    out.unit = null;
    if (hasPack(it)) {
      out.priceInclTax = toPer100(it.packPriceInclTax, it.packWeightG);
      out.priceExclTax = null;
      out.taxRate = null;
      out.packConverted = true;
    }
  } else if (hasPack(it)) {
    out.priceInclTax = it.packPriceInclTax;
    out.priceExclTax = null;
    out.taxRate = null;
    out.packConverted = false;
    if (out.quantity === null || out.quantity === undefined) {
      out.quantity = it.packWeightG;
      out.unit = 'g';
    }
  }
  return out;
}

/** 照合用の入力（7.3） */
export function matchInput(it) {
  const input = { name: it.name, brand: it.brand, isPer100g: Boolean(it.isPer100g) };
  if (!it.isPer100g && it.quantity !== null && it.quantity !== undefined && it.unit) {
    input.quantity = it.quantity;
    input.unit = it.unit;
  }
  if (hasPack(it) && it.isPer100g) input.packWeightG = it.packWeightG;
  return input;
}

/**
 * 候補と自動選択
 * @returns {{candidates:object[], auto:{product:object, flag:null|'size_unverified'}|null}}
 */
export function matchReviewItem(it, products, aliases) {
  if (!String(it.name ?? '').trim()) return { candidates: [], auto: null };
  const candidates = findCandidates(matchInput(it), products, aliases);
  return { candidates, auto: pickAutoMatch(candidates) };
}

/** 自動選択を適用（productId = 既存商品 or null = 新しい商品） */
export function applyAutoLink(it, products, aliases) {
  const { auto } = matchReviewItem(it, products, aliases);
  let out = { ...it, productId: auto ? auto.product.id : null, linkManual: false, sizeUnverified: auto?.flag === 'size_unverified' };
  // 紐づけ先が量り売りなら量り売りとして登録（パック値札は 100g 単価へ換算）
  if (auto && auto.product.is_per_100g && !out.isPer100g && hasPack(out)) out = { ...setPer100(out, true), productId: out.productId };
  return out;
}

/**
 * 読み取り結果 → 確認用の品目
 * @param {{items:object[], period?:{start:string|null, end:string|null}}} result
 * @param {{mode?:'tag'|'flyer', products?:object[], aliases?:object[], startIndex?:number,
 *          period?:{start:string|null, end:string|null}}} [o]
 *   チラシ（flyer）では、期間がチラシ期間（period。既定は result.period）と同じ品目を「チラシ期間に連動」（periodLinked）にする
 */
export function toReviewItems(result, { mode = 'tag', products = [], aliases = [], startIndex = 0, period } = {}) {
  const pp = period ?? result?.period ?? { start: null, end: null };
  return (result?.items || []).map((r, idx) => {
    const i = startIndex + idx;
    let it = {
      key: `i${i}`,
      include: !r.flags?.includes('price_missing'),
      name: r.name,
      brand: r.brand ?? null,
      quantity: r.quantity ?? null,
      unit: r.unit ?? null,
      isPer100g: Boolean(r.isPer100g),
      priceInclTax: r.priceInclTax ?? null,
      priceExclTax: r.priceExclTax ?? null,
      taxRate: r.taxRate ?? null,
      packWeightG: r.packWeightG ?? null,
      packPriceInclTax: r.packPriceInclTax ?? null,
      packConverted: false,
      kind: mode === 'flyer' || r.isSale ? 'sale' : 'regular',
      saleStart: r.saleStart ?? null,
      saleEnd: r.saleEnd ?? null,
      conditions: r.conditions ?? null,
      confidence: r.confidence ?? 0.5,
      flags: [...(r.flags || [])],
      productId: null,
      linkManual: false,
      sizeUnverified: false,
      saleAction: 'update',
      periodLinked: mode === 'flyer'
        && (r.saleStart ?? null) === (pp.start ?? null) && (r.saleEnd ?? null) === (pp.end ?? null),
    };
    // パック値札（価格なし）は 100g 単価への換算を既定 ON（7.3）
    if (!it.isPer100g && it.priceInclTax === null && hasPack(it)) {
      it = setPer100(it, true);
      it.include = true;
    }
    return applyAutoLink(it, products, aliases);
  });
}

/** 次に使う品目キーの番号（i0, i1, … の最大＋1） */
export function nextItemIndex(items) {
  let n = 0;
  for (const it of items || []) {
    const m = /^i(\d+)$/.exec(it.key ?? '');
    if (m) n = Math.max(n, Number(m[1]) + 1);
  }
  return n;
}

/**
 * チラシ期間を品目に反映する（チラシ期間に連動している品目だけ。force なら全品目を連動させる）
 * @param {object[]} items 確認用の品目
 * @param {{start:string|null, end:string|null}} period
 */
export function applyPeriod(items, period, { force = false } = {}) {
  const start = period?.start || null;
  const end = period?.end || null;
  return (items || []).map((it) => {
    if (it.kind !== 'sale' || !(force || it.periodLinked)) return it;
    return { ...it, saleStart: start, saleEnd: end, periodLinked: true };
  });
}

/**
 * 確認中のチラシ（sessionStorage の scan.review）に、次の写真の読み取り結果を足す（P3）。
 * 確認画面で既に編集中なら、編集内容は残し、新しく増えた品目だけを末尾に追加する。
 * @param {{result:object, items:object[]|null, period?:{start:string|null,end:string|null}|null}} review
 * @returns {{review:object, added:number, merged:number, suspects:number, parts:number}}
 */
export function appendFlyerPart(review, partResult, { products = [], aliases = [] } = {}) {
  const m = mergeFlyerResults(review.result, partResult);
  const next = { ...review, result: m.result };
  if (Array.isArray(review.items)) {
    // 確認画面のチラシ期間が未入力なら、読み取れた期間で補う
    const cur = review.period ?? { start: null, end: null };
    const period = { start: cur.start || m.result.period.start, end: cur.end || m.result.period.end };
    const changed = period.start !== cur.start || period.end !== cur.end;
    let items = changed ? applyPeriod(review.items, period) : review.items;
    const more = applyPeriod(
      toReviewItems({ items: m.added }, { mode: 'flyer', products, aliases, startIndex: nextItemIndex(items), period: m.result.period }),
      period,
    );
    items = items.concat(more);
    next.items = items;
    next.period = period;
  }
  return { review: next, added: m.added.length, merged: m.merged, suspects: m.suspects, parts: m.result.parts };
}

/** チラシ期間に連動している品目があるのにチラシ期間が未入力か */
export function needsPeriod(items, period) {
  return (items || []).some((it) => it.include && it.kind === 'sale' && it.periodLinked && (!it.saleStart || !it.saleEnd))
    && (!period?.start || !period?.end);
}

/** 品目の表示用フラグ（読み取り時のフラグ＋照合で付くフラグ） */
export function itemFlags(it) {
  const f = [...(it.flags || [])];
  if (it.sizeUnverified && it.productId) f.push('size_unverified');
  return f;
}

/** メモ（条件・パック表示）。200 文字で切り詰め */
export function itemNote(it) {
  const parts = [];
  if (it.conditions) parts.push(String(it.conditions));
  if (it.isPer100g && it.packConverted) {
    const m = packMemo(it);
    if (m) parts.push(m);
  }
  const s = parts.join(' ').trim();
  return s ? Array.from(s).slice(0, MAX_NOTE).join('') : null;
}

/**
 * 同じ商品×店舗×期間で価格だけ違う既存セール（L-8）。同じ価格のものがあれば null（save_prices で重複スキップ）
 */
export function findSaleConflict(it, storeId, prices) {
  if (!it.productId || it.kind !== 'sale' || !storeId) return null;
  const same = (prices || []).filter((p) => p.product_id === it.productId && p.store_id === storeId && p.kind === 'sale'
    && p.sale_start === it.saleStart && p.sale_end === it.saleEnd);
  if (!same.length) return null;
  if (same.some((p) => p.price_incl_tax === Number(it.priceInclTax))) return null;
  return same[0];
}

/**
 * 1 品目を検証して save_prices の item に変換
 * @returns {{ok:true, item:object, price:object} | {ok:false, errors:Record<string,string>}}
 */
export function reviewItemToSaveItem(it, { products = [], today }) {
  const errors = {};
  const vp = validatePriceInput({
    kind: it.kind,
    priceInclTax: it.priceInclTax ?? '',
    priceExclTax: it.priceExclTax ?? '',
    taxRate: it.priceExclTax ? it.taxRate ?? '' : '',
    saleStart: it.saleStart ?? '',
    saleEnd: it.saleEnd ?? '',
    observedOn: today,
    note: itemNote(it) ?? '',
  }, { today });
  if (!vp.ok) Object.assign(errors, vp.errors);
  const key = nameKey(it.name, it.brand);
  let productId = null;
  let newProduct = null;
  let aliasKey = null;
  if (it.productId) {
    const p = products.find((x) => x.id === it.productId);
    if (!p) errors.product = '紐づけ先の商品が見つかりません';
    else {
      if (Boolean(p.is_per_100g) !== Boolean(it.isPer100g)) {
        errors.product = p.is_per_100g
          ? '紐づけ先は量り売りの商品です。「量り売り」をオンにしてください'
          : '紐づけ先は量り売りではない商品です。「量り売り」をオフにするか、新しい商品として登録してください';
      }
      productId = p.id;
      if (key && key !== p.name_key) aliasKey = key;
    }
  } else {
    const v = validateProduct({ name: it.name, brand: it.brand, isPer100g: it.isPer100g, quantity: it.quantity ?? '', unit: it.unit ?? '' });
    if (!v.ok) Object.assign(errors, v.errors);
    else {
      newProduct = {
        name: v.value.name, name_key: v.value.name_key, quantity: v.value.quantity, unit: v.value.unit,
        is_per_100g: v.value.is_per_100g, brand: v.value.brand, category: null,
      };
    }
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    price: vp.value,
    item: { product_id: productId, new_product: newProduct, alias_key: aliasKey, ...vp.value },
  };
}

/**
 * 登録計画: 選択された品目を検証し、save_prices の payload と「既存セールの更新」（PATCH）に分ける
 * @returns {{ok:boolean, errors:Record<string, Record<string,string>>, payload:object|null,
 *            updates:{id:string, value:object, key:string}[], selected:number}}
 */
export function buildSavePlan(items, { storeId, mode = 'tag', products = [], prices = [], today }) {
  const errors = {};
  const saveItems = [];
  const updates = [];
  const selected = (items || []).filter((it) => it.include);
  if (!storeId) errors._store = { store: '店舗を選んでください' };
  for (const it of selected) {
    const r = reviewItemToSaveItem(it, { products, today });
    if (!r.ok) {
      errors[it.key] = r.errors;
      continue;
    }
    const conflict = findSaleConflict(it, storeId, prices);
    if (conflict && it.saleAction !== 'add') updates.push({ id: conflict.id, value: r.price, key: it.key });
    else saveItems.push(r.item);
  }
  if (selected.length === 0) errors._items = { items: '登録する品目を選んでください' };
  let payload = null;
  if (!Object.keys(errors).length && saveItems.length) {
    const v = validateSavePricesPayload({ store_id: storeId, source: mode === 'flyer' ? 'flyer' : 'tag', items: saveItems });
    if (!v.ok) errors._payload = v.errors;
    else payload = v.value;
  }
  return { ok: Object.keys(errors).length === 0, errors, payload, updates, selected: selected.length };
}

/**
 * 登録計画を実行する（レビュー P2 L-4）。新規・追加分（save_prices。1 トランザクション）を先に行い、
 * 成功したら既存セールの更新（PATCH）を行う。save_prices が失敗したら何も変更されない。
 * PATCH の一部が失敗した場合は、どこまで終わったかを返す（呼び出し側で表示する）。
 * @param {{payload:object|null, updates:{id:string, value:object, key:string}[]}} plan
 * @param {{savePrices:(p:object)=>Promise<object>, updatePrice:(id:string, v:object)=>Promise<void>}} repo
 * @returns {Promise<{ok:boolean, result:object|null, updated:number, failed:{key:string, error:any}[], error?:any}>}
 */
export async function executeSavePlan(plan, repo) {
  let result = null;
  if (plan.payload) {
    try {
      result = await repo.savePrices(plan.payload);
    } catch (error) {
      return { ok: false, result: null, updated: 0, failed: [], error };
    }
  }
  let updated = 0;
  const failed = [];
  for (const u of plan.updates || []) {
    try {
      await repo.updatePrice(u.id, u.value);
      updated++;
    } catch (error) {
      failed.push({ key: u.key, error });
    }
  }
  return { ok: failed.length === 0, result, updated, failed, error: failed[0]?.error };
}

/** 登録結果の文言（「登録 n件 / 新規商品 k件 / 重複スキップ m件」） */
export function summarizeSave(result, updatedCount = 0) {
  const saved = (Number(result?.saved) || 0) + updatedCount;
  const created = Number(result?.products_created) || 0;
  const skipped = Number(result?.skipped_duplicates) || 0;
  return `登録 ${saved}件 / 新規商品 ${created}件 / 重複スキップ ${skipped}件`;
}

/** 候補の表示ラベル */
export function candidateLabel(c, display) {
  const pct = Math.round(c.score * 100);
  const size = c.sizeMatch === 'different' ? '・サイズ違い' : '';
  return `既存: ${display(c.product)}（一致度 ${pct}%${size}）`;
}
