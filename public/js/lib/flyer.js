// チラシ取込（P3）の純粋ロジック:
//  - 途中で切れた JSON から、最後まで書かれた品目だけを取り出す（salvageJson）
//  - 同じ品目の統合（dedupeScanItems。1 枚の中の繰り返し・上下 2 枚の重なり）
//  - 上下半分ずつ撮った結果のマージ（mergeFlyerResults）
import { nameKey } from './normalize.js';

/** 1 枚のチラシで撮影・マージできる写真の数（上下 2 回を想定。余裕を見て 4） */
export const MAX_FLYER_PARTS = 4;
/** 1 回の読み取りでモデルに出力させる品目数の上限（プロンプトで指示。5.3） */
export const MAX_FLYER_ITEMS_PER_IMAGE = 60;
/** マージ後の上限（save_prices は 1 回 200 件まで） */
export const MAX_MERGED_ITEMS = 200;

// ---------------------------------------------------------------------------
// 途中で切れた JSON の救済
// ---------------------------------------------------------------------------

function skipWs(s, i) {
  while (i < s.length && /\s/.test(s[i])) i++;
  return i;
}

/** s[i] から始まる文字列リテラルの終わり（閉じ引用符の次）。閉じていなければ -1 */
function stringEnd(s, i) {
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') j++;
    else if (c === '"') return j + 1;
  }
  return -1;
}

/** s[i] から始まる JSON 値の終わり（次の位置）。途中で切れていれば -1 */
function valueEnd(s, i) {
  const c = s[i];
  if (c === undefined) return -1;
  if (c === '"') return stringEnd(s, i);
  if (c === '{' || c === '[') {
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      const d = s[j];
      if (d === '"') {
        const e = stringEnd(s, j);
        if (e < 0) return -1;
        j = e - 1;
      } else if (d === '{' || d === '[') depth++;
      else if (d === '}' || d === ']') {
        depth--;
        if (depth === 0) return j + 1;
      }
    }
    return -1;
  }
  // 数値・true/false/null: 区切り文字まで。末尾で終わっている場合は切れている可能性があるので -1
  let j = i;
  while (j < s.length && !/[\s,}\]]/.test(s[j])) j++;
  return j < s.length ? j : -1;
}

function tryParse(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/**
 * 途中で切れた（または一部が壊れた）JSON オブジェクトから、最後まで書かれたメンバーだけを取り出す。
 * items 配列は、閉じている要素だけを取り出す（書きかけの最後の要素は捨てる）。
 * @returns {{root:object|null, complete:boolean, droppedPartial:boolean}}
 */
export function salvageJson(text) {
  let s = String(text ?? '').trim();
  s = s.replace(/^```[a-zA-Z]*\s*/, '').replace(/\s*```\s*$/, '');
  const start = s.indexOf('{');
  if (start < 0) return { root: null, complete: false, droppedPartial: false };
  const root = {};
  let droppedPartial = false;
  let i = skipWs(s, start + 1);
  for (;;) {
    if (s[i] === '}') return { root, complete: true, droppedPartial };
    if (s[i] !== '"') break;
    const ke = stringEnd(s, i);
    if (ke < 0) break;
    const key = tryParse(s.slice(i, ke));
    if (!key.ok) break;
    i = skipWs(s, ke);
    if (s[i] !== ':') break;
    i = skipWs(s, i + 1);
    if (key.value === 'items' && s[i] === '[') {
      // 配列の要素を 1 つずつ
      const arr = [];
      root.items = arr;
      i = skipWs(s, i + 1);
      let closed = false;
      for (;;) {
        if (s[i] === ']') {
          closed = true;
          i++;
          break;
        }
        const ve = valueEnd(s, i);
        if (ve < 0) {
          droppedPartial = i < s.length;
          break;
        }
        const v = tryParse(s.slice(i, ve));
        if (v.ok) arr.push(v.value);
        else droppedPartial = true;
        i = skipWs(s, ve);
        if (s[i] === ',') i = skipWs(s, i + 1);
        else if (s[i] !== ']') break;
      }
      if (!closed) return { root, complete: false, droppedPartial };
    } else {
      const ve = valueEnd(s, i);
      if (ve < 0) break;
      const v = tryParse(s.slice(i, ve));
      if (!v.ok) break;
      root[key.value] = v.value;
      i = ve;
    }
    i = skipWs(s, i);
    if (s[i] === ',') i = skipWs(s, i + 1);
    else if (s[i] !== '}') break;
  }
  return { root, complete: false, droppedPartial };
}

// ---------------------------------------------------------------------------
// 同じ品目の統合
// ---------------------------------------------------------------------------

/** 品目の同一性（正規化名＋内容量）。価格は含めない */
export function itemIdentity(it) {
  const key = nameKey(it?.name ?? '', it?.brand ?? null);
  let size = '';
  if (it?.isPer100g) size = 'per100g';
  else if (it?.quantity !== null && it?.quantity !== undefined && it?.unit) size = `${it.quantity}${it.unit}`;
  return `${key}|${size}`;
}

function priceKey(it) {
  if (Number.isInteger(it.priceInclTax)) return `p${it.priceInclTax}`;
  if (Number.isInteger(it.packPriceInclTax)) return `k${it.packPriceInclTax}/${it.packWeightG}`;
  return `c${it.conditions ?? ''}`;
}

/** ブランドを除いた同一性（「明治 おいしい牛乳」と「おいしい牛乳」の重なりを重複の疑いとして拾う。レビュー P3 L-5） */
function looseIdentity(it) {
  const key = nameKey(it?.name ?? '');
  const brandKey = it?.brand ? nameKey(it.brand) : '';
  const k = brandKey && key.startsWith(brandKey) && key.length > brandKey.length ? key.slice(brandKey.length) : key;
  let size = '';
  if (it?.isPer100g) size = 'per100g';
  else if (it?.quantity !== null && it?.quantity !== undefined && it?.unit) size = `${it.quantity}${it.unit}`;
  return `${k}|${size}`;
}

/** 同じ品目を 1 つにまとめる（足りない項目を補い、確からしさは高い方） */
function absorb(base, dup) {
  const out = { ...base };
  for (const k of ['brand', 'conditions', 'priceExclTax', 'taxRate', 'saleStart', 'saleEnd']) {
    if ((out[k] === null || out[k] === undefined) && dup[k] !== null && dup[k] !== undefined) out[k] = dup[k];
  }
  out.confidence = Math.max(Number(base.confidence) || 0, Number(dup.confidence) || 0);
  const flags = new Set([...(base.flags || []), ...(dup.flags || [])]);
  if (out.confidence >= 0.6) flags.delete('low_confidence');
  out.flags = [...flags];
  return out;
}

/**
 * items（新しく読んだ品目）を、existing（既にある品目）と自分自身の中で重複統合する。
 * - 同じ品目（名前・内容量）で同じ価格 → 1 つにまとめる（merged に数える）
 * - 同じ品目で価格が違う → 両方残し、新しい方に duplicate_suspect を付ける
 * @returns {{items:object[], merged:number, suspects:number, existing:object[]}}
 *   items = 追加すべき品目、existing = 補完後の既存品目
 */
export function dedupeScanItems(items, existing = []) {
  const kept = existing.map((x) => ({ ...x }));
  const fromExisting = kept.length;
  const out = [];
  let merged = 0;
  let suspects = 0;
  for (const it of items || []) {
    const id = itemIdentity(it);
    const pk = priceKey(it);
    const all = kept.concat(out);
    const same = all.findIndex((x) => itemIdentity(x) === id && priceKey(x) === pk);
    if (same >= 0) {
      merged++;
      if (same < fromExisting) kept[same] = absorb(kept[same], it);
      else out[same - fromExisting] = absorb(out[same - fromExisting], it);
      continue;
    }
    const loose = looseIdentity(it);
    const similar = all.some((x) => itemIdentity(x) === id || looseIdentity(x) === loose);
    if (similar) {
      suspects++;
      out.push({ ...it, flags: [...new Set([...(it.flags || []), 'duplicate_suspect'])] });
    } else {
      out.push(it);
    }
  }
  return { items: out, merged, suspects, existing: kept };
}

// ---------------------------------------------------------------------------
// 上下半分ずつ撮った結果のマージ
// ---------------------------------------------------------------------------

const emptyPeriod = () => ({ start: null, end: null });

function samePeriod(a, b) {
  return (a?.start ?? null) === (b?.start ?? null) && (a?.end ?? null) === (b?.end ?? null);
}

function fmtPeriod(p) {
  return `${p.start ?? '?'}〜${p.end ?? '?'}`;
}

/** 品目の期間がチラシ期間（from）と同じなら、新しいチラシ期間（to）に付け替える */
function redate(items, from, to) {
  if (samePeriod(from, to)) return items;
  return items.map((it) => (it.saleStart === (from?.start ?? null) && it.saleEnd === (from?.end ?? null)
    ? { ...it, saleStart: to.start, saleEnd: to.end }
    : it));
}

/**
 * 1 枚目までの結果（prev）に、次の写真の結果（next）を足す
 * @returns {{result:object, added:object[], merged:number, suspects:number, dropped:number}}
 *   added = 新しく増えた品目（確認画面で既に編集中の品目に追加する分）
 */
export function mergeFlyerResults(prev, next) {
  const partNo = (Number(prev?.parts) || 1) + 1;
  const pp = prev?.period ?? emptyPeriod();
  const np = next?.period ?? emptyPeriod();
  const period = { start: pp.start ?? np.start ?? null, end: pp.end ?? np.end ?? null };
  if (period.start && period.end && period.start > period.end) {
    period.start = pp.start;
    period.end = pp.end;
  }
  const warnings = [...(prev?.warnings || [])];
  for (const w of next?.warnings || []) warnings.push(`${partNo}枚目: ${w}`);
  if (pp.start && np.start && !samePeriod(pp, np)) {
    warnings.push(`${partNo}枚目のチラシ期間（${fmtPeriod(np)}）が 1 枚目（${fmtPeriod(pp)}）と違います。期間を確認してください`);
  }
  const prevItems = redate(prev?.items || [], pp, period);
  // 2 枚目に独自の期間が書かれていればそのまま（同じチラシの別コーナーの期間かもしれない。警告で確認を促す）
  const nextItems = np.start && np.end ? (next?.items || []) : redate(next?.items || [], np, period);
  const d = dedupeScanItems(nextItems, prevItems);
  let added = d.items;
  let dropped = 0;
  const room = MAX_MERGED_ITEMS - d.existing.length;
  if (added.length > room) {
    dropped = added.length - Math.max(0, room);
    added = added.slice(0, Math.max(0, room));
    warnings.push(`品目が多いため ${dropped}件を読み込めませんでした（1 回に登録できるのは ${MAX_MERGED_ITEMS}件まで）`);
  }
  if (d.merged) warnings.push(`${partNo}枚目: 1 枚目と重なっていた ${d.merged}件をまとめました`);
  const imageKinds = [prev?.imageKind, next?.imageKind];
  return {
    result: {
      imageKind: imageKinds.includes('flyer') ? 'flyer' : (prev?.imageKind ?? next?.imageKind ?? null),
      storeNameHint: prev?.storeNameHint ?? next?.storeNameHint ?? null,
      period,
      items: d.existing.concat(added),
      warnings,
      truncated: Boolean(prev?.truncated || next?.truncated),
      parts: partNo,
    },
    added,
    merged: d.merged,
    suspects: d.suspects,
    dropped,
  };
}
