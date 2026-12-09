// 入力バリデーション（純粋関数）。戻り値 { ok, errors: { field: '日本語メッセージ' }, value }
import { BASE_UNITS, INPUT_UNITS, toBaseQuantity, normalizeUnit } from './units.js';
import { nameKey } from './normalize.js';
import { isIsoDate, diffDays } from './date.js';

export const MAX_SALE_DAYS = 62;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function isUuid(s) {
  return typeof s === 'string' && UUID_RE.test(s);
}

function result(errors, value) {
  const ok = Object.keys(errors).length === 0;
  return { ok, errors, value: ok ? value : undefined };
}

function str(v) {
  return v === null || v === undefined ? '' : String(v).trim();
}

function len(s) {
  return Array.from(s).length;
}

function optText(v, max, field, errors, label) {
  const s = str(v);
  if (!s) return null;
  if (len(s) > max) errors[field] = `${label}は${max}文字以内で入力してください`;
  return s;
}

/** 金額入力（文字列/数値）→ 整数。空は null、不正は NaN */
export function parseIntInput(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isInteger(v) ? v : NaN;
  const s = String(v).normalize('NFKC').replace(/[,\s]/g, '');
  if (!s) return null;
  if (!/^\d+$/.test(s)) return NaN;
  return Number(s);
}

/** 小数入力 → 数値。空は null、不正は NaN */
function parseDecimalInput(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  const s = String(v).normalize('NFKC').replace(/[,\s]/g, '');
  if (!s) return null;
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  return Number(s);
}

/** 小数 3 桁以内か */
export function hasAtMost3Decimals(n) {
  return Number.isFinite(n) && Number(n.toFixed(3)) === n;
}

export function validateStore(input) {
  const errors = {};
  const name = str(input?.name);
  if (!name) errors.name = '店舗名を入力してください';
  else if (len(name) > 40) errors.name = '店舗名は40文字以内で入力してください';
  const note = optText(input?.note, 200, 'note', errors, 'メモ');
  let sortOrder = 0;
  if (input?.sort_order !== undefined && input?.sort_order !== null && input?.sort_order !== '') {
    sortOrder = parseIntInput(input.sort_order);
    if (!Number.isInteger(sortOrder)) errors.sort_order = '並び順は整数で入力してください';
  }
  return result(errors, { name, note, sort_order: sortOrder });
}

/**
 * 商品（新規・編集）。kg・L は g・ml に換算した value を返す。
 * input: { name, quantity, unit, isPer100g, brand, category, note }
 */
export function validateProduct(input) {
  const errors = {};
  const name = str(input?.name);
  if (!name) errors.name = '商品名を入力してください';
  else if (len(name) > 80) errors.name = '商品名は80文字以内で入力してください';
  const isPer100g = Boolean(input?.isPer100g ?? input?.is_per_100g);
  const qRaw = parseDecimalInput(input?.quantity);
  const uRaw = str(input?.unit);
  let quantity = null;
  let unit = null;
  if (isPer100g) {
    if (qRaw !== null || uRaw) errors.quantity = '量り売りの商品には内容量を設定できません';
  } else if (qRaw === null && !uRaw) {
    // 内容量なし
  } else if (qRaw === null) {
    errors.quantity = '内容量を入力してください（単位だけは設定できません）';
  } else if (!uRaw) {
    errors.unit = '単位を選んでください';
  } else if (Number.isNaN(qRaw) || qRaw <= 0) {
    errors.quantity = '内容量は0より大きい数値で入力してください';
  } else if (!hasAtMost3Decimals(qRaw)) {
    errors.quantity = '内容量は小数3桁までで入力してください';
  } else {
    const u = normalizeUnit(uRaw);
    if (!u || !INPUT_UNITS.includes(u)) {
      errors.unit = '単位が正しくありません';
    } else {
      const base = toBaseQuantity(qRaw, u);
      if (!base || base.quantity > 100000) errors.quantity = '内容量が大きすぎます';
      else {
        quantity = base.quantity;
        unit = base.unit;
      }
    }
  }
  const brand = optText(input?.brand, 40, 'brand', errors, 'ブランド');
  const category = optText(input?.category, 20, 'category', errors, 'カテゴリ');
  const note = optText(input?.note, 200, 'note', errors, 'メモ');
  return result(errors, {
    name,
    name_key: name ? nameKey(name, brand) : '',
    quantity,
    unit,
    is_per_100g: isPer100g,
    brand,
    category,
    note,
  });
}

/**
 * 価格入力（内容量は含まない）。
 * input: { kind, priceInclTax, priceExclTax, taxRate, saleStart, saleEnd, observedOn, note }
 */
export function validatePriceInput(input, { today } = {}) {
  const errors = {};
  const kind = input?.kind;
  if (kind !== 'regular' && kind !== 'sale') errors.kind = '種別を選んでください';
  const price = parseIntInput(input?.priceInclTax);
  if (price === null) errors.priceInclTax = '税込価格を入力してください';
  else if (!Number.isInteger(price) || price < 1 || price > 999999) errors.priceInclTax = '税込価格は1〜999,999円の整数で入力してください';
  let excl = parseIntInput(input?.priceExclTax);
  if (excl !== null && (!Number.isInteger(excl) || excl < 1 || excl > 999999)) {
    errors.priceExclTax = '税抜価格は1〜999,999円の整数で入力してください';
  }
  let taxRate = input?.taxRate === '' || input?.taxRate === undefined || input?.taxRate === null ? null : Number(input.taxRate);
  if (taxRate !== null && taxRate !== 8 && taxRate !== 10) errors.taxRate = '税率は8%か10%を選んでください';
  if (excl === null) taxRate = null;
  let saleStart = null;
  let saleEnd = null;
  if (kind === 'sale') {
    saleStart = str(input?.saleStart);
    saleEnd = str(input?.saleEnd);
    if (!isIsoDate(saleStart)) errors.saleStart = '開始日を入力してください';
    if (!isIsoDate(saleEnd)) errors.saleEnd = '終了日を入力してください';
    if (!errors.saleStart && !errors.saleEnd) {
      const d = diffDays(saleStart, saleEnd);
      if (d < 0) errors.saleEnd = '終了日は開始日以降にしてください';
      else if (d > MAX_SALE_DAYS) errors.saleEnd = `セール期間は最大${MAX_SALE_DAYS}日です`;
    }
  }
  let observedOn = str(input?.observedOn) || today || null;
  if (observedOn !== null && !isIsoDate(observedOn)) errors.observedOn = '確認日が正しくありません';
  if (!observedOn) errors.observedOn = '確認日を入力してください';
  const note = optText(input?.note, 200, 'note', errors, 'メモ');
  return result(errors, {
    kind,
    price_incl_tax: price,
    price_excl_tax: excl,
    tax_rate: taxRate,
    sale_start: saleStart,
    sale_end: saleEnd,
    observed_on: observedOn,
    note,
  });
}

export function validateEmail(input) {
  const errors = {};
  const email = str(input).toLowerCase();
  if (!email) errors.email = 'メールアドレスを入力してください';
  else if (email.length > 254 || !EMAIL_RE.test(email)) errors.email = 'メールアドレスの形式が正しくありません';
  return result(errors, email);
}

export function validateDisplayName(input) {
  const errors = {};
  const name = str(input);
  if (!name) errors.displayName = '表示名を入力してください';
  else if (len(name) > 30) errors.displayName = '表示名は30文字以内で入力してください';
  return result(errors, name);
}

/** 整数として扱える値（198, 198.0, '198'）を整数に。不可なら NaN。null/undefined は null */
function toIntStrict(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) && Number.isInteger(v) ? v : NaN;
  if (typeof v === 'string' && /^\d+(\.0+)?$/.test(v.trim())) return Number(v.trim());
  return NaN;
}

function toNumStrict(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim())) return Number(v.trim());
  return NaN;
}

/**
 * rpc/save_prices に送る payload を検証・正規化する（レビュー L-3）
 */
export function validateSavePricesPayload(p) {
  const errors = {};
  if (!p || typeof p !== 'object') return result({ payload: '不正なデータです' });
  if (!isUuid(p.store_id)) errors.store_id = '店舗を選んでください';
  const source = p.source ?? 'manual';
  if (!['manual', 'tag', 'flyer'].includes(source)) errors.source = '登録元が不正です';
  if (!Array.isArray(p.items) || p.items.length < 1 || p.items.length > 200) {
    errors.items = '登録する品目は1〜200件にしてください';
    return result(errors);
  }
  const items = p.items.map((it, i) => {
    const e = (field, msg) => {
      errors[`items.${i}.${field}`] = msg;
    };
    const out = {};
    if (it?.product_id) {
      if (!isUuid(it.product_id)) e('product_id', '商品が不正です');
      out.product_id = it.product_id;
      out.new_product = null;
    } else {
      out.product_id = null;
      const np = it?.new_product;
      if (!np || typeof np !== 'object') {
        e('new_product', '商品を選ぶか新しい商品を入力してください');
      } else {
        const name = str(np.name);
        if (!name || len(name) > 80) e('new_product.name', '商品名は1〜80文字で入力してください');
        const key = str(np.name_key) || (name ? nameKey(name, np.brand) : '');
        if (!key || len(key) > 80) e('new_product.name_key', '商品名が不正です');
        const per100 = np.is_per_100g === true;
        let q = toNumStrict(np.quantity);
        let u = np.unit ?? null;
        if (per100) {
          if (q !== null || u) e('new_product.quantity', '量り売りの商品には内容量を設定できません');
          q = null;
          u = null;
        } else if ((q === null) !== (u === null || u === '')) {
          e('new_product.quantity', '内容量と単位は両方入力してください');
        } else if (q !== null) {
          if (Number.isNaN(q) || q <= 0 || q > 100000) e('new_product.quantity', '内容量が正しくありません');
          else if (!hasAtMost3Decimals(q)) e('new_product.quantity', '内容量は小数3桁までです');
          if (!BASE_UNITS.includes(u)) e('new_product.unit', '単位が正しくありません');
        } else {
          u = null;
        }
        const brand = str(np.brand);
        const category = str(np.category);
        if (len(brand) > 40) e('new_product.brand', 'ブランドは40文字以内です');
        if (len(category) > 20) e('new_product.category', 'カテゴリは20文字以内です');
        out.new_product = {
          name,
          name_key: key,
          quantity: q,
          unit: u,
          is_per_100g: per100,
          brand: brand || null,
          category: category || null,
        };
      }
    }
    const alias = str(it?.alias_key);
    if (alias && len(alias) > 80) e('alias_key', '別名が長すぎます');
    out.alias_key = alias || null;
    const kind = it?.kind;
    if (kind !== 'regular' && kind !== 'sale') e('kind', '種別が不正です');
    out.kind = kind;
    const price = toIntStrict(it?.price_incl_tax);
    if (price === null || !Number.isInteger(price) || price < 1 || price > 999999) {
      e('price_incl_tax', '税込価格は1〜999,999円の整数で入力してください');
    }
    out.price_incl_tax = price;
    const excl = toIntStrict(it?.price_excl_tax);
    if (excl !== null && (!Number.isInteger(excl) || excl < 1 || excl > 999999)) e('price_excl_tax', '税抜価格が不正です');
    out.price_excl_tax = excl;
    const rate = toIntStrict(it?.tax_rate);
    if (rate !== null && rate !== 8 && rate !== 10) e('tax_rate', '税率が不正です');
    out.tax_rate = rate;
    if (kind === 'sale') {
      const s = it?.sale_start;
      const en = it?.sale_end;
      if (!isIsoDate(s) || !isIsoDate(en)) e('sale_start', 'セール期間を入力してください');
      else {
        const d = diffDays(s, en);
        if (d < 0 || d > MAX_SALE_DAYS) e('sale_end', `セール期間は開始日以降・最大${MAX_SALE_DAYS}日です`);
      }
      out.sale_start = s ?? null;
      out.sale_end = en ?? null;
    } else {
      out.sale_start = null;
      out.sale_end = null;
    }
    const obs = it?.observed_on ?? null;
    if (obs !== null && !isIsoDate(obs)) e('observed_on', '確認日が不正です');
    out.observed_on = obs;
    const note = str(it?.note);
    if (len(note) > 200) e('note', 'メモは200文字以内です');
    out.note = note || null;
    return out;
  });
  return result(errors, { store_id: p.store_id, source, items });
}

/** /api/scan の画像データ（base64 文字列）の上限（約 2.6MB。設計書 4.4・レビュー L-15） */
export const MAX_SCAN_DATA_LENGTH = 3_500_000;
export const SCAN_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * POST /api/scan の本文 { mode, image: { mimeType, data } }
 */
export function validateScanRequest(body) {
  const errors = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return result({ body: '不正なデータです' });
  const mode = body.mode;
  if (mode !== 'tag' && mode !== 'flyer') errors.mode = '読み取り対象が不正です';
  const img = body.image;
  if (!img || typeof img !== 'object') {
    errors.image = '画像がありません';
    return result(errors);
  }
  if (!SCAN_MIME_TYPES.includes(img.mimeType)) errors.mimeType = '画像の形式が不正です';
  const data = img.data;
  if (typeof data !== 'string' || data.length === 0) errors.data = '画像がありません';
  else if (data.length > MAX_SCAN_DATA_LENGTH) errors.data = '画像が大きすぎます';
  else if (data.length % 4 !== 0 || !BASE64_RE.test(data)) errors.data = '画像データが不正です';
  return result(errors, { mode, mimeType: img.mimeType, data });
}
