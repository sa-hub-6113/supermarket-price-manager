import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toReviewItems, matchReviewItem, setPer100, itemNote, findSaleConflict, reviewItemToSaveItem, buildSavePlan,
  summarizeSave, itemFlags, packMemo, candidateLabel, executeSavePlan,
} from '../public/js/lib/scan-review.js';
import { parseScanResult } from '../public/js/lib/scan-parse.js';
import { nameKey, displayName } from '../public/js/lib/normalize.js';

const TODAY = '2026-12-09';
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STORE = id(900);
const P = (n, name, extra = {}) => ({ id: id(n), name, name_key: nameKey(name, extra.brand), quantity: null, unit: null, is_per_100g: false, brand: null, category: null, ...extra });
const products = [
  P(1, '明治おいしい牛乳', { quantity: 1000, unit: 'ml' }),
  P(2, '明治おいしい牛乳', { quantity: 450, unit: 'ml' }),
  P(3, '国産若鶏むね肉', { is_per_100g: true, category: '精肉' }),
  P(4, 'たまご', { quantity: 10, unit: '個' }),
  P(5, 'バナナ'),
];
const aliases = [{ id: id(800), product_id: id(4), alias_key: nameKey('新鮮卵') }];

function scan(items, mode = 'tag') {
  const r = parseScanResult(JSON.stringify({ image_kind: mode === 'flyer' ? 'flyer' : 'price_tag', items }), { mode, today: TODAY });
  assert.equal(r.ok, true);
  return toReviewItems(r.result, { mode, products, aliases });
}

test('名前＋内容量が一致する商品を自動選択、サイズ違いは自動選択せず候補に「サイズ違い」', () => {
  const [a, b] = scan([
    { name: '明治おいしい牛乳', price_incl_tax: 257, quantity: 1, unit: 'L', is_sale: false, confidence: 0.9 },
    { name: '明治おいしい牛乳', price_incl_tax: 300, quantity: 900, unit: 'ml', is_sale: false, confidence: 0.9 },
  ]);
  assert.equal(a.productId, id(1));
  assert.equal(a.sizeUnverified, false);
  assert.equal(b.productId, null); // 新しい商品として登録（900ml）
  const m = matchReviewItem(b, products, aliases);
  assert.ok(m.candidates.length >= 2);
  assert.ok(m.candidates.every((c) => c.sizeMatch === 'different'));
  assert.match(candidateLabel(m.candidates[0], displayName), /サイズ違い/);
});

test('内容量なし＋同名 1 件 → 自動選択＋size_unverified（7.3）', () => {
  const [x] = scan([{ name: 'バナナ', price_incl_tax: 158, is_sale: false, confidence: 0.9 }]);
  assert.equal(x.productId, id(5));
  assert.equal(x.sizeUnverified, true);
  const [y] = scan([{ name: 'たまご', price_incl_tax: 228, is_sale: false, confidence: 0.9 }]);
  assert.equal(y.productId, id(4));
  assert.equal(y.sizeUnverified, true);
  // 手で紐づけを変えたら size_unverified は表示しない
  assert.ok(!itemFlags({ ...y, productId: null }).includes('size_unverified'));
});

test('内容量を読めず同名の内容量あり商品が 1 件 → size_unverified 付きで自動選択', () => {
  const prods = [P(10, '食パン', { quantity: 6, unit: '枚' })];
  const r = parseScanResult(JSON.stringify({ image_kind: 'price_tag', items: [{ name: '食パン', price_incl_tax: 158, is_sale: false, confidence: 0.9 }] }), { mode: 'tag', today: TODAY });
  const [x] = toReviewItems(r.result, { products: prods, aliases: [] });
  assert.equal(x.productId, id(10));
  assert.equal(x.sizeUnverified, true);
  assert.ok(itemFlags(x).includes('size_unverified'));
});

test('別名一致＋同サイズで自動選択し、別名学習の alias_key を送る', () => {
  const [x] = scan([{ name: '新鮮卵', price_incl_tax: 248, quantity: 10, unit: '個入', is_sale: false, confidence: 0.9 }]);
  assert.equal(x.productId, id(4));
  const r = reviewItemToSaveItem(x, { products, today: TODAY });
  assert.equal(r.ok, true);
  assert.equal(r.item.product_id, id(4));
  assert.equal(r.item.alias_key, nameKey('新鮮卵'));
  assert.equal(r.item.new_product, null);
});

test('量り売り: 100g 単価を読んだ品目は量り売り商品に自動で紐づく', () => {
  const [x] = scan([{ name: '国産若鶏むね肉', price_incl_tax: 63, is_per_100g: true, is_sale: false, confidence: 0.9 }]);
  assert.equal(x.isPer100g, true);
  assert.equal(x.productId, id(3));
  const r = reviewItemToSaveItem(x, { products, today: TODAY });
  assert.equal(r.item.price_incl_tax, 63);
});

test('精肉のパック値札（312g 468円）→ 量り売りに換算（150円/100g）し、元の表示をメモに残す', () => {
  const [x] = scan([{ name: '国産若鶏むね肉', pack_weight_g: 312, pack_price_incl_tax: 468, is_sale: false, conditions: '国産', confidence: 0.9 }]);
  assert.equal(x.include, true); // price_missing ではない
  assert.equal(x.isPer100g, true);
  assert.equal(x.priceInclTax, 150);
  assert.equal(x.productId, id(3));
  assert.equal(packMemo(x), '312g 468円');
  assert.equal(itemNote(x), '国産 312g 468円');
  const r = reviewItemToSaveItem(x, { products, today: TODAY });
  assert.equal(r.ok, true);
  assert.equal(r.item.price_incl_tax, 150);
  assert.equal(r.item.note, '国産 312g 468円');
  assert.equal(r.item.price_excl_tax, null);

  // 量り売りをオフ → パック価格（468円）・内容量 312g の新しい商品として登録
  const off = { ...setPer100(x, false), productId: null };
  assert.equal(off.priceInclTax, 468);
  assert.equal(off.quantity, 312);
  assert.equal(off.unit, 'g');
  assert.equal(itemNote(off), '国産');
  const r2 = reviewItemToSaveItem(off, { products, today: TODAY });
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.item.new_product, { name: '国産若鶏むね肉', name_key: nameKey('国産若鶏むね肉'), quantity: 312, unit: 'g', is_per_100g: false, brand: null, category: null });
  // 再びオン → 換算し直す
  const on = setPer100(off, true);
  assert.equal(on.priceInclTax, 150);
  assert.equal(on.quantity, null);
});

test('量り売りの紐づけ先と量り売り設定が違えばエラー', () => {
  const [x] = scan([{ name: '国産若鶏むね肉', price_incl_tax: 63, is_per_100g: true, is_sale: false, confidence: 0.9 }]);
  const bad = { ...x, isPer100g: false };
  const r = reviewItemToSaveItem(bad, { products, today: TODAY });
  assert.equal(r.ok, false);
  assert.match(r.errors.product, /量り売り/);
});

test('価格なしの品目は既定で登録しない（include=false）。選んでも価格エラー', () => {
  const [x] = scan([{ name: 'よりどり', conditions: 'よりどり3点1000円', is_sale: false, confidence: 0.9 }]);
  assert.equal(x.include, false);
  const r = reviewItemToSaveItem({ ...x, include: true }, { products, today: TODAY });
  assert.equal(r.ok, false);
  assert.ok(r.errors.priceInclTax);
});

test('セール POP: 種別 sale・期間付きで save_prices の item になる', () => {
  const [x] = scan([{ name: 'たまご', price_incl_tax: 198, quantity: 10, unit: '個', is_sale: true, sale_start: '12/9', sale_end: '12/10', conditions: 'お一人様1点限り', confidence: 0.9 }]);
  assert.equal(x.kind, 'sale');
  const r = reviewItemToSaveItem(x, { products, today: TODAY });
  assert.equal(r.item.kind, 'sale');
  assert.equal(r.item.sale_start, '2026-12-09');
  assert.equal(r.item.sale_end, '2026-12-10');
  assert.equal(r.item.note, 'お一人様1点限り');
  assert.equal(r.item.observed_on, TODAY);
});

test('同じ商品×店舗×期間で価格違いの既存セール → 既定は更新（PATCH）、「別に追加」なら save_prices', () => {
  const [x] = scan([{ name: 'たまご', price_incl_tax: 198, quantity: 10, unit: '個', is_sale: true, sale_start: '12/9', sale_end: '12/10', confidence: 0.9 }]);
  const prices = [{ id: id(700), product_id: id(4), store_id: STORE, kind: 'sale', price_incl_tax: 208, sale_start: '2026-12-09', sale_end: '2026-12-10' }];
  assert.equal(findSaleConflict(x, STORE, prices).id, id(700));
  assert.equal(findSaleConflict(x, id(901), prices), null);
  assert.equal(findSaleConflict({ ...x, priceInclTax: 208 }, STORE, prices), null); // 同額は重複スキップに任せる
  let plan = buildSavePlan([x], { storeId: STORE, products, prices, today: TODAY });
  assert.equal(plan.ok, true);
  assert.equal(plan.payload, null);
  assert.deepEqual(plan.updates.map((u) => [u.id, u.value.price_incl_tax]), [[id(700), 198]]);
  plan = buildSavePlan([{ ...x, saleAction: 'add' }], { storeId: STORE, products, prices, today: TODAY });
  assert.equal(plan.updates.length, 0);
  assert.equal(plan.payload.items.length, 1);
});

test('buildSavePlan: 選択した品目だけを検証して payload（source=tag）を作る。エラーは品目ごと', () => {
  const items = scan([
    { name: '明治おいしい牛乳', price_incl_tax: 257, quantity: 1, unit: 'L', is_sale: false, confidence: 0.9 },
    { name: '新商品プリン', price_incl_tax: 128, quantity: 3, unit: '個', is_sale: false, confidence: 0.9 },
    { name: 'よりどり', is_sale: false, confidence: 0.9 },
  ]);
  const plan = buildSavePlan(items, { storeId: STORE, products, prices: [], today: TODAY });
  assert.equal(plan.ok, true);
  assert.equal(plan.selected, 2);
  assert.equal(plan.payload.source, 'tag');
  assert.equal(plan.payload.store_id, STORE);
  assert.equal(plan.payload.items[0].product_id, id(1));
  assert.equal(plan.payload.items[0].alias_key, null); // 同じ name_key なので学習不要
  assert.equal(plan.payload.items[1].new_product.name, '新商品プリン');
  assert.equal(plan.payload.items[1].new_product.quantity, 3);

  const bad = buildSavePlan([{ ...items[0], priceInclTax: 'abc' }, { ...items[1], name: '' }], { storeId: '', products, prices: [], today: TODAY });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors._store);
  assert.ok(bad.errors[items[0].key].priceInclTax);
  assert.ok(bad.errors[items[1].key].name);
  assert.equal(buildSavePlan(items.map((i) => ({ ...i, include: false })), { storeId: STORE, products, today: TODAY }).errors._items.items, '登録する品目を選んでください');
});

test('buildSavePlan: チラシは source=flyer', () => {
  const items = scan([{ name: 'たまご', price_incl_tax: 198, quantity: 10, unit: '個', sale_start: '12/9', sale_end: '12/12', is_sale: true, confidence: 1 }], 'flyer');
  const plan = buildSavePlan(items, { storeId: STORE, mode: 'flyer', products, prices: [], today: TODAY });
  assert.equal(plan.payload.source, 'flyer');
});

test('summarizeSave', () => {
  assert.equal(summarizeSave({ saved: 3, products_created: 1, skipped_duplicates: 2 }, 1), '登録 4件 / 新規商品 1件 / 重複スキップ 2件');
  assert.equal(summarizeSave(null, 2), '登録 2件 / 新規商品 0件 / 重複スキップ 0件');
});

test('itemNote は 200 文字で切り詰め', () => {
  assert.equal(itemNote({ conditions: 'あ'.repeat(250) }).length, 200);
  assert.equal(itemNote({ conditions: null }), null);
});

test('executeSavePlan: save_prices を先に行い、成功後に既存セールを更新（L-4）', async () => {
  const order = [];
  const repo = {
    savePrices: async () => { order.push('save'); return { saved: 1, products_created: 0, skipped_duplicates: 0 }; },
    updatePrice: async (id) => { order.push(`patch:${id}`); },
  };
  const plan = { payload: { items: [{}] }, updates: [{ id: 'a', value: {}, key: 'i0' }, { id: 'b', value: {}, key: 'i1' }] };
  const r = await executeSavePlan(plan, repo);
  assert.deepEqual(order, ['save', 'patch:a', 'patch:b']);
  assert.deepEqual([r.ok, r.updated, r.failed.length], [true, 2, 0]);
  assert.equal(summarizeSave(r.result, r.updated), '登録 3件 / 新規商品 0件 / 重複スキップ 0件');

  // save_prices が失敗したら PATCH しない（何も変更されない）
  const order2 = [];
  const r2 = await executeSavePlan(plan, {
    savePrices: async () => { throw Object.assign(new Error('x'), { userMessage: '入力内容を確認してください' }); },
    updatePrice: async (id) => { order2.push(id); },
  });
  assert.equal(r2.ok, false);
  assert.equal(r2.result, null);
  assert.deepEqual(order2, []);

  // PATCH の一部だけ失敗 → どれが失敗したかを返す
  const r3 = await executeSavePlan(plan, {
    savePrices: async () => ({ saved: 1 }),
    updatePrice: async (id) => { if (id === 'b') throw new Error('net'); },
  });
  assert.deepEqual([r3.ok, r3.updated, r3.failed.map((f) => f.key)], [false, 1, ['i1']]);
  // payload なし（更新だけ）
  const r4 = await executeSavePlan({ payload: null, updates: [{ id: 'a', value: {}, key: 'i0' }] }, { updatePrice: async () => {} });
  assert.deepEqual([r4.ok, r4.result, r4.updated], [true, null, 1]);
});
