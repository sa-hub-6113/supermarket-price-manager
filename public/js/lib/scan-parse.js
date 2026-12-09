// 読み取り結果のパース・正規化（設計書 5.6）。純粋関数。
// 入力は Gemini（本番）または Claude（デモ）が返した JSON テキスト（5.4 のスキーマ、snake_case）。
// 出力は /api/scan の result 形式（camelCase。4.4）。
import { parseYen, toInclTax } from './tax.js';
import { normalizeUnit, toBaseQuantity } from './units.js';
import { isIsoDate, inferYear, diffDays } from './date.js';

export const MAX_ITEMS = 200;
export const MAX_DATE_DISTANCE_DAYS = 200;
export const LOW_CONFIDENCE = 0.6;
export const FLAGS = ['tax_assumed', 'price_missing', 'dates_assumed', 'low_confidence', 'unit_unknown'];

/** JSON テキストからコードフェンス等を除く */
export function stripFences(text) {
  let s = String(text ?? '').trim();
  const m = /^```[a-zA-Z]*\s*\n?([\s\S]*?)\n?```$/.exec(s);
  if (m) s = m[1].trim();
  return s;
}

function cleanText(v, max) {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v).normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join('') : s;
}

/** 価格（数値・文字列）→ 1〜999,999 の整数円。それ以外は null */
export function parsePrice(v) {
  let n = null;
  if (typeof v === 'number') n = Number.isFinite(v) ? Math.floor(v) : null;
  else if (typeof v === 'string') n = parseYen(v);
  if (n === null || !Number.isInteger(n) || n < 1 || n > 999999) return null;
  return n;
}

function parseNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const s = v.normalize('NFKC').replace(/[,\s]/g, '');
    if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  }
  return null;
}

/**
 * 日付文字列 → YYYY-MM-DD。年なし（12-10, 12/10, 12月10日）は today に最も近い年で補う。
 * today から ±200 日を超える・不正な日付は null。
 */
export function parseScanDate(v, today) {
  if (typeof v !== 'string') return null;
  const s = v.normalize('NFKC').trim();
  let iso = null;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s) || /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(s);
  if (m) {
    iso = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    if (!isIsoDate(iso)) return null;
  } else {
    m = /^(\d{1,2})[-/.](\d{1,2})$/.exec(s) || /^(\d{1,2})月(\d{1,2})日$/.exec(s);
    if (!m) return null;
    iso = inferYear(Number(m[1]), Number(m[2]), today);
    if (!iso) return null;
  }
  if (isIsoDate(today) && Math.abs(diffDays(today, iso)) > MAX_DATE_DISTANCE_DAYS) return null;
  return iso;
}

function clampConfidence(v) {
  const n = parseNumber(v);
  if (n === null) return 0.5;
  return Math.min(1, Math.max(0, n));
}

function parseItem(raw, { mode, today, period }) {
  if (!raw || typeof raw !== 'object') return null;
  const name = cleanText(raw.name, 80);
  if (!name) return null;
  const flags = new Set();
  const brand = cleanText(raw.brand, 40);
  const taxRateRaw = parseNumber(raw.tax_rate);
  const taxRate = taxRateRaw === 8 || taxRateRaw === 10 ? taxRateRaw : null;
  let priceInclTax = parsePrice(raw.price_incl_tax);
  const priceExclTax = parsePrice(raw.price_excl_tax);
  const isPer100g = raw.is_per_100g === true;

  // パック値札（重さ＋パック価格）
  let packWeightG = null;
  let packPriceInclTax = null;
  if (!isPer100g) {
    const g = parseNumber(raw.pack_weight_g);
    if (g !== null && g >= 1 && g <= 10000) packWeightG = Math.round(g * 1000) / 1000;
    packPriceInclTax = parsePrice(raw.pack_price_incl_tax);
  }
  const isPack = packWeightG !== null;

  if (priceInclTax === null && priceExclTax !== null) {
    const incl = toInclTax(priceExclTax, taxRate ?? 8, 'floor');
    if (isPack && packPriceInclTax === null) {
      // パック値札で本体価格のみ → パック価格（税込）を補う
      packPriceInclTax = parsePrice(incl);
    } else {
      priceInclTax = parsePrice(incl);
    }
    flags.add('tax_assumed');
  }
  if (priceInclTax === null && !(isPack && packPriceInclTax !== null)) flags.add('price_missing');
  if (!isPack) packPriceInclTax = null;

  // 内容量（基準単位 g/ml/個… に換算）
  let quantity = null;
  let unit = null;
  if (!isPer100g) {
    const q = parseNumber(raw.quantity);
    const hasUnit = typeof raw.unit === 'string' && raw.unit.trim() !== '';
    if (q !== null && hasUnit) {
      const u = normalizeUnit(raw.unit);
      const base = u ? toBaseQuantity(q, u) : null;
      if (base && base.quantity <= 100000) {
        quantity = base.quantity;
        unit = base.unit;
      } else {
        flags.add('unit_unknown');
      }
    } else if (hasUnit && !normalizeUnit(raw.unit)) {
      flags.add('unit_unknown');
    }
  }

  // セール
  const isSale = mode === 'flyer' ? true : raw.is_sale === true;
  let saleStart = null;
  let saleEnd = null;
  if (isSale) {
    saleStart = parseScanDate(raw.sale_start, today) ?? period.start;
    saleEnd = parseScanDate(raw.sale_end, today) ?? period.end;
    if (saleStart && saleEnd && saleStart > saleEnd) {
      saleStart = null;
      saleEnd = null;
    }
    if (mode === 'tag' && (!saleStart || !saleEnd)) {
      if (!saleStart) saleStart = saleEnd && saleEnd < today ? saleEnd : today;
      if (!saleEnd) saleEnd = saleStart > today ? saleStart : today;
      flags.add('dates_assumed');
    }
  }

  const confidence = clampConfidence(raw.confidence);
  if (confidence < LOW_CONFIDENCE) flags.add('low_confidence');

  return {
    name,
    brand,
    priceInclTax,
    priceExclTax,
    taxRate,
    isPer100g,
    quantity,
    unit,
    packWeightG,
    packPriceInclTax,
    isSale,
    saleStart,
    saleEnd,
    conditions: cleanText(raw.conditions, 100),
    confidence,
    flags: FLAGS.filter((f) => flags.has(f)),
  };
}

/**
 * @param {string} text モデルの出力テキスト（JSON）
 * @param {{mode:'tag'|'flyer', today:string}} opts
 * @returns {{ok:true, result:object} | {ok:false, code:'PARSE_ERROR'|'IMAGE_UNREADABLE'}}
 */
export function parseScanResult(text, { mode, today }) {
  let root;
  try {
    root = JSON.parse(stripFences(text));
  } catch {
    return { ok: false, code: 'PARSE_ERROR' };
  }
  if (!root || typeof root !== 'object' || Array.isArray(root) || !Array.isArray(root.items)) {
    return { ok: false, code: 'PARSE_ERROR' };
  }
  const warnings = [];
  const imageKind = ['price_tag', 'flyer', 'other'].includes(root.image_kind) ? root.image_kind : null;
  let pStart = parseScanDate(root.period_start, today);
  let pEnd = parseScanDate(root.period_end, today);
  if (pStart && pEnd && pStart > pEnd) {
    pStart = null;
    pEnd = null;
  }
  const period = { start: pStart, end: pEnd };
  let rawItems = root.items;
  if (rawItems.length > MAX_ITEMS) {
    warnings.push(`品目が多いため先頭の${MAX_ITEMS}件だけを読み取りました`);
    rawItems = rawItems.slice(0, MAX_ITEMS);
  }
  const items = [];
  for (const r of rawItems) {
    const it = parseItem(r, { mode, today, period });
    if (it) items.push(it);
  }
  if (imageKind === 'other' && items.length === 0) return { ok: false, code: 'IMAGE_UNREADABLE' };
  return {
    ok: true,
    result: {
      imageKind,
      storeNameHint: cleanText(root.store_name, 60),
      period,
      items,
      warnings,
    },
  };
}
