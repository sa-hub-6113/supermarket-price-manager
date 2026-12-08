// 内容量の単位（純粋関数）

/** 入力用の単位（kg・L は保存時に g・ml へ換算） */
export const INPUT_UNITS = ['g', 'kg', 'ml', 'L', '個', '枚', '本', '袋', 'パック'];
/** DB に保存する基準単位（products.unit の CHECK と一致） */
export const BASE_UNITS = ['g', 'ml', '個', '枚', '本', '袋', 'パック'];
/** 個数系の単位 */
export const COUNT_UNITS = ['個', '枚', '本', '袋', 'パック'];

const UNIT_ALIASES = new Map([
  ['g', 'g'], ['グラム', 'g'], ['gr', 'g'],
  ['kg', 'kg'], ['キロ', 'kg'], ['キログラム', 'kg'],
  ['ml', 'ml'], ['ミリリットル', 'ml'], ['ミリ', 'ml'], ['cc', 'ml'],
  ['l', 'L'], ['リットル', 'L'], ['ℓ', 'L'],
  ['個', '個'], ['コ', '個'], ['ケ', '個'], ['個入', '個'], ['個入り', '個'], ['入', '個'], ['入り', '個'],
  ['枚', '枚'], ['枚切', '枚'], ['枚切り', '枚'], ['枚入', '枚'], ['枚入り', '枚'],
  ['本', '本'], ['本入', '本'], ['本入り', '本'],
  ['袋', '袋'], ['袋入', '袋'], ['袋入り', '袋'],
  ['p', 'パック'], ['パック', 'パック'], ['pack', 'パック'], ['パック入', 'パック'],
]);

/** 単位の表記ゆれを INPUT_UNITS のいずれかに。不明なら null */
export function normalizeUnit(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.normalize('NFKC').trim();
  if (!s) return null;
  return UNIT_ALIASES.get(s) ?? UNIT_ALIASES.get(s.toLowerCase()) ?? null;
}

/** 小数 3 桁に丸める */
export function round3(n) {
  return Math.round(n * 1000) / 1000;
}

/**
 * kg→g、L→ml（×1000）に換算して基準単位で返す。不正なら null。
 * @returns {{quantity:number, unit:string}|null}
 */
export function toBaseQuantity(quantity, unit) {
  const q = typeof quantity === 'string' ? Number(quantity.normalize('NFKC').trim()) : quantity;
  if (typeof q !== 'number' || !Number.isFinite(q) || q <= 0) return null;
  const u = normalizeUnit(unit);
  if (!u) return null;
  if (u === 'kg') return { quantity: round3(q * 1000), unit: 'g' };
  if (u === 'L') return { quantity: round3(q * 1000), unit: 'ml' };
  return { quantity: round3(q), unit: u };
}

function trimNumber(n) {
  return String(round3(n));
}

/** 表示用: 1000g 以上は kg、1000ml 以上は L */
export function formatQuantity(quantity, unit) {
  if (quantity === null || quantity === undefined || !unit) return '';
  const q = Number(quantity);
  if (!Number.isFinite(q)) return '';
  if (unit === 'g' && q >= 1000) return `${trimNumber(q / 1000)}kg`;
  if (unit === 'ml' && q >= 1000) return `${trimNumber(q / 1000)}L`;
  return `${trimNumber(q)}${unit}`;
}

/** 商品（snake_case）・入力（camelCase）どちらからでもサイズ情報を取り出す */
export function sizeOf(x) {
  const per100 = Boolean(x?.is_per_100g ?? x?.isPer100g ?? false);
  const qRaw = x?.quantity;
  const quantity = qRaw === null || qRaw === undefined || qRaw === '' ? null : Number(qRaw);
  const unit = x?.unit || null;
  return { isPer100g: per100, quantity: Number.isFinite(quantity) ? quantity : null, unit };
}

/** 同じサイズか（量り売りフラグが等しく、内容量が両方なし or 単位同じで差 < 0.0005） */
export function sameSize(a, b) {
  const x = sizeOf(a);
  const y = sizeOf(b);
  if (x.isPer100g !== y.isPer100g) return false;
  const xNone = x.quantity === null || !x.unit;
  const yNone = y.quantity === null || !y.unit;
  if (xNone || yNone) return xNone && yNone;
  return x.unit === y.unit && Math.abs(x.quantity - y.quantity) < 0.0005;
}

/**
 * パック価格と重さから 100g あたりの価格を求める。312g 468円 → 150。
 * grams は 1〜10000、price は 1〜999,999 の整数。範囲外は null。1 未満は 1。
 */
export function toPer100(price, grams) {
  if (!Number.isInteger(price) || price < 1 || price > 999999) return null;
  if (typeof grams !== 'number' || !Number.isFinite(grams) || grams < 1 || grams > 10000) return null;
  return Math.max(1, Math.round((price * 100) / grams));
}
