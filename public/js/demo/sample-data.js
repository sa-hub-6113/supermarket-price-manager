// デモ版の初期データ（初回起動時と「デモデータをリセット」で投入する）。
// 日付は起動日（日本時間）からの相対で作るので、いつ開いても開催中・開催予定のセールがある。
import { nameKey } from '../lib/normalize.js';
import { addDays, todayJst } from '../lib/date.js';

export const DEMO_USER = { id: '00000000-0000-4000-8000-0000000000d1', email: 'demo@example.com' };
export const DEMO_MEMBER = { id: '00000000-0000-4000-8000-0000000000d2', email: 'hanako@example.com' };
export const DEMO_FAMILY_NAME = 'デモ家族';

/**
 * @param {{now:Date, uuid:()=>string}} o
 */
export function createSeed({ now, uuid }) {
  const today = todayJst(now);
  const day = (n) => addDays(today, n);
  const at = (n) => new Date(now.getTime() + n * 86400000).toISOString();
  const familyId = uuid();
  const me = DEMO_USER.id;
  const hanako = DEMO_MEMBER.id;

  const store = (name, sort) => ({
    id: uuid(), name, note: null, sort_order: sort,
    created_at: at(-30), created_by: me, updated_at: at(-30), updated_by: me,
  });
  const stores = [store('Aスーパー 駅前店', 0), store('Bマート', 1), store('Cストア', 2)];
  const [A, B, C] = stores.map((s) => s.id);

  const product = (name, { quantity = null, unit = null, per100 = false, brand = null, category = null, who = me, ago = -20 } = {}) => ({
    id: uuid(), name, name_key: nameKey(name, brand), quantity, unit, is_per_100g: per100, brand, category, note: null,
    created_at: at(ago), created_by: who, updated_at: at(ago), updated_by: who,
  });
  const P = {
    milk1l: product('明治おいしい牛乳', { quantity: 1000, unit: 'ml', brand: '明治', category: '乳製品' }),
    milk450: product('明治おいしい牛乳', { quantity: 450, unit: 'ml', brand: '明治', category: '乳製品' }),
    pbMilk: product('成分無調整牛乳', { quantity: 1000, unit: 'ml', category: '乳製品', who: hanako }),
    egg: product('たまご', { quantity: 10, unit: '個', category: '卵' }),
    chicken: product('国産若鶏むね肉', { per100: true, category: '精肉' }),
    chicken2kg: product('若鶏むね肉 業務用', { quantity: 2000, unit: 'g', category: '精肉', who: hanako }),
    bread: product('食パン', { quantity: 6, unit: '枚', category: 'パン' }),
    banana: product('バナナ', { category: '果物' }),
    tofu: product('絹豆腐', { quantity: 300, unit: 'g', category: '豆腐' }),
    natto: product('納豆', { quantity: 3, unit: 'パック', category: '豆腐', who: hanako }),
  };
  const products = Object.values(P);

  let seq = 0;
  const price = (p, storeId, priceInclTax, { kind = 'regular', start = null, end = null, observed = 0, who = me, excl = null, rate = null, note = null, source = 'manual' } = {}) => {
    seq++;
    return {
      id: uuid(), product_id: p.id, store_id: storeId, kind, price_incl_tax: priceInclTax,
      price_excl_tax: excl, tax_rate: rate, sale_start: start, sale_end: end, source,
      observed_on: day(observed), note, push_notified_at: null,
      created_at: at(observed - 0.01 * seq), created_by: who, updated_at: at(observed - 0.01 * seq), updated_by: who,
    };
  };
  const prices = [
    price(P.milk1l, A, 257, { excl: 238, rate: 8, observed: -3 }),
    price(P.milk1l, B, 268, { observed: -10, who: hanako }),
    price(P.milk1l, C, 278, { observed: -100 }), // 古い?
    price(P.milk1l, B, 228, { kind: 'sale', start: day(-1), end: day(2), observed: -1, who: hanako, note: 'お一人様2本限り' }),
    price(P.milk450, A, 148, { observed: -3 }),
    price(P.milk450, C, 138, { observed: -5 }),
    price(P.pbMilk, A, 214, { observed: -3, who: hanako }),
    price(P.pbMilk, B, 198, { observed: -8 }),
    price(P.egg, A, 248, { observed: -2 }),
    price(P.egg, B, 268, { observed: -6 }),
    price(P.egg, C, 238, { observed: -4, who: hanako }),
    price(P.egg, A, 198, { kind: 'sale', start: day(3), end: day(3), observed: 0, note: '火曜市' }), // 開催予定
    price(P.chicken, A, 98, { observed: -2, note: '312g 306円' }),
    price(P.chicken, B, 88, { observed: -6, who: hanako }),
    price(P.chicken, C, 69, { kind: 'sale', start: day(0), end: day(1), observed: 0 }),
    price(P.chicken2kg, C, 1580, { observed: -12, who: hanako }),
    price(P.bread, A, 158, { observed: -2 }),
    price(P.bread, C, 148, { observed: -9 }),
    price(P.banana, B, 198, { observed: -1 }),
    price(P.tofu, A, 68, { observed: -2 }),
    price(P.tofu, B, 58, { observed: -7, who: hanako }),
    price(P.natto, A, 98, { observed: -2 }),
    price(P.natto, B, 88, { kind: 'sale', start: day(-2), end: day(4), observed: -2 }),
    // P3: セール一覧・新着バッジ用（ハナコが今日チラシから登録 = 自分にとっての新着）
    price(P.egg, C, 198, { kind: 'sale', start: day(0), end: day(2), observed: 0, who: hanako, note: 'お一人様1パック限り', source: 'flyer' }),
    price(P.bread, A, 128, { kind: 'sale', start: day(-1), end: day(1), observed: 0, who: hanako, source: 'flyer' }),
    price(P.tofu, B, 48, { kind: 'sale', start: day(0), end: day(0), observed: 0, note: '本日限り' }),
    price(P.pbMilk, B, 178, { kind: 'sale', start: day(2), end: day(4), observed: 0, who: hanako, source: 'flyer' }), // 開催予定
  ];

  const aliases = [
    { id: uuid(), product_id: P.egg.id, alias_key: nameKey('新鮮たまご'), created_at: at(-10), created_by: me },
  ];

  return {
    version: 2,
    me,
    family: { id: familyId, name: DEMO_FAMILY_NAME },
    members: [
      // 最後にセール一覧を見たのは 3 日前（それ以降にハナコが登録したセールが「新着」）
      { user_id: me, email: DEMO_USER.email, display_name: 'デモユーザー', role: 'owner', last_seen_sales_at: at(-3), created_at: at(-40) },
      { user_id: hanako, email: DEMO_MEMBER.email, display_name: 'ハナコ', role: 'member', last_seen_sales_at: at(-1), created_at: at(-35) },
    ],
    allowed: [
      { email: DEMO_USER.email, role: 'owner', created_at: at(-40), invited_by: null },
      { email: DEMO_MEMBER.email, role: 'member', created_at: at(-36), invited_by: me },
      { email: 'jiro@example.com', role: 'member', created_at: at(-5), invited_by: me },
    ],
    stores,
    products,
    aliases,
    prices,
  };
}
