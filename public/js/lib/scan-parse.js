// 読み取り結果のパース・正規化（設計書 5.6）。純粋関数。
// 入力は Gemini（本番）または Claude（デモ）が返した JSON テキスト（5.4 のスキーマ、snake_case）。
// 出力は /api/scan の result 形式（camelCase。4.4）。
import { parseYen, toInclTax } from './tax.js';
import { normalizeUnit, toBaseQuantity } from './units.js';
import { isIsoDate, inferYear, diffDays } from './date.js';
import { salvageJson, dedupeScanItems } from './flyer.js';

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

/** 自己申告が無い・読めない場合の既定値（低信頼の旗は立てない） */
export const DEFAULT_CONFIDENCE = 0.7;
const CONFIDENCE_WORDS = { high: 0.9, medium: 0.7, mid: 0.7, low: 0.4, '高': 0.9, '中': 0.7, '低': 0.4 };

/** 0〜1 に正規化。"high"/"高" 等の語、95 や "95%" の百分率も受け付ける。 */
export function clampConfidence(v) {
  if (typeof v === 'string') {
    const w = CONFIDENCE_WORDS[v.trim().toLowerCase()];
    if (w !== undefined) return w;
  }
  const pct = typeof v === 'string' && /%\s*$/.test(v);
  let n = parseNumber(pct ? v.replace(/%\s*$/, '') : v);
  if (n === null || !Number.isFinite(n)) return DEFAULT_CONFIDENCE;
  if (n > 1 && n <= 100 && (Number.isInteger(n) || pct)) n /= 100;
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

/** 出力が途中で切れたときの警告（4.4・P3） */
export function truncatedWarning(n) {
  return `出力が長すぎて途中で切れたため、読み取れた ${n}件だけを表示しています。残りはチラシを半分ずつ撮って読み取るか、手入力してください`;
}

/** 値札・POP モードでチラシが読まれたときの案内（P3） */
export const FLYER_IN_TAG_WARNING = 'チラシの画像のようです。チラシは「チラシ」を選んで（上下半分ずつ）読み取ると、品目が多くても読み取れ、期間もまとめて設定できます';

/** チラシモードで値札・POP が読まれたときの案内（P3。レビュー P3 L-4） */
export const TAG_IN_FLYER_WARNING = '値札・POP の画像のようです。チラシとして読んだため全品目をセールにしています。通常価格の値札は「値札・POP」で読み取ってください';

/**
 * @param {string} text モデルの出力テキスト（JSON）
 * @param {{mode:'tag'|'flyer', today:string, truncated?:boolean}} opts
 *   truncated: モデルが出力上限で止まった（Gemini の finishReason=MAX_TOKENS、デモの sample の truncated）
 * @returns {{ok:true, result:object} | {ok:false, code:'PARSE_ERROR'|'IMAGE_UNREADABLE'|'GEMINI_TRUNCATED'|'FLYER_IN_TAG_MODE'}}
 */
export function parseScanResult(text, { mode, today, truncated = false }) {
  let root;
  let cut = Boolean(truncated);
  try {
    root = JSON.parse(stripFences(text));
  } catch {
    // 途中で切れた JSON: 最後まで書かれた品目だけを救済する（P3）
    const s = salvageJson(text);
    if (s.root && Array.isArray(s.root.items) && s.root.items.length > 0) {
      root = s.root;
      // JSON の後ろの説明文などで parse に失敗しただけ（最後まで書かれている）なら「切れた」扱いにしない（レビュー P3 L-3）
      cut = Boolean(truncated) || !s.complete;
    } else if (s.root && mode === 'tag' && s.root.image_kind === 'flyer') {
      return { ok: false, code: 'FLYER_IN_TAG_MODE' };
    } else {
      return { ok: false, code: truncated ? 'GEMINI_TRUNCATED' : 'PARSE_ERROR' };
    }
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
  let items = [];
  for (const r of rawItems) {
    const it = parseItem(r, { mode, today, period });
    if (it) items.push(it);
  }
  if (imageKind === 'other' && items.length === 0) return { ok: false, code: 'IMAGE_UNREADABLE' };
  if (items.length === 0 && mode === 'tag' && imageKind === 'flyer') return { ok: false, code: 'FLYER_IN_TAG_MODE' };
  if (items.length === 0 && cut) return { ok: false, code: 'GEMINI_TRUNCATED' };
  // 同じ品目の繰り返し（チラシ・出力が切れたとき）をまとめる
  if (mode === 'flyer' || cut) {
    const d = dedupeScanItems(items);
    if (d.merged) warnings.push(`同じ品目が重複していたため ${d.merged}件をまとめました`);
    items = d.items;
  }
  if (cut) warnings.unshift(truncatedWarning(items.length));
  if (mode === 'tag' && imageKind === 'flyer') warnings.push(FLYER_IN_TAG_WARNING);
  if (mode === 'flyer' && imageKind === 'price_tag') warnings.push(TAG_IN_FLYER_WARNING);
  return {
    ok: true,
    result: {
      imageKind,
      storeNameHint: cleanText(root.store_name, 60),
      period,
      items,
      warnings,
      truncated: cut,
    },
  };
}
