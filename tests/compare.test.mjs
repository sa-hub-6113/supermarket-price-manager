import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  effectiveRows, rankStoreRows, productBest, compareProducts, isStale, upcomingSales,
  groupPricesByProduct, makeProductFilter,
} from '../public/js/lib/compare.js';
import { nameKey } from '../public/js/lib/normalize.js';

const TODAY = '2026-12-08';
let seq = 0;
const reg = (product_id, store_id, price, observed_on = '2026-12-01') => ({ id: `r${++seq}`, product_id, store_id, kind: 'regular', price_incl_tax: price, sale_start: null, sale_end: null, observed_on });
const sale = (product_id, store_id, price, start, end, observed_on = '2026-12-05') => ({ id: `s${++seq}`, product_id, store_id, kind: 'sale', price_incl_tax: price, sale_start: start, sale_end: end, observed_on });

const milk1L = { id: 'p1', name: '牛乳', name_key: 'ギュウニュウ', quantity: 1000, unit: 'ml', is_per_100g: false, category: '乳製品' };
const milk500 = { id: 'p2', name: '牛乳', name_key: 'ギュウニュウ', quantity: 500, unit: 'ml', is_per_100g: false, category: '乳製品' };

test('effectiveRows / rankStoreRows: 開催中セールが通常価格を上書き', () => {
  const prices = [reg('p1', 'A', 258), reg('p1', 'B', 248), sale('p1', 'A', 198, '2026-12-07', '2026-12-09')];
  const rows = rankStoreRows(effectiveRows(prices, TODAY), milk1L);
  assert.equal(rows[0].storeId, 'A');
  assert.equal(rows[0].effective, 198);
  assert.equal(rows[0].isSale, true);
  assert.equal(rows[0].regular.price_incl_tax, 258);
  assert.equal(rows[0].cheapest, true);
  assert.equal(rows[1].storeId, 'B');
  assert.equal(rows[1].cheapest, false);
  assert.ok(Math.abs(rows[1].diffRate - (248 / 198 - 1)) < 1e-12);
  assert.equal(rows[0].unitPrice.value, 19.8);
});

test('effectiveRows: 予定・終了セールは無視、開始日・終了日当日は有効', () => {
  const prices = [
    reg('p1', 'A', 258),
    sale('p1', 'A', 150, '2026-12-09', '2026-12-10'), // 予定
    sale('p1', 'A', 160, '2026-12-01', '2026-12-07'), // 終了
  ];
  const rows = effectiveRows(prices, TODAY);
  assert.equal(rows[0].effective, 258);
  assert.equal(rows[0].isSale, false);
  assert.equal(effectiveRows([reg('p1', 'A', 258), sale('p1', 'A', 200, TODAY, '2026-12-20')], TODAY)[0].effective, 200);
  assert.equal(effectiveRows([reg('p1', 'A', 258), sale('p1', 'A', 200, '2026-12-01', TODAY)], TODAY)[0].effective, 200);
});

test('effectiveRows: 通常価格より高いセールは採用しない、セールのみの店舗、複数セールの最安', () => {
  assert.equal(effectiveRows([reg('p1', 'A', 198), sale('p1', 'A', 228, '2026-12-01', '2026-12-10')], TODAY)[0].isSale, false);
  const only = effectiveRows([sale('p1', 'C', 180, '2026-12-01', '2026-12-10')], TODAY);
  assert.equal(only[0].effective, 180);
  assert.equal(only[0].isSale, true);
  assert.equal(only[0].regular, null);
  const multi = effectiveRows([sale('p1', 'C', 180, '2026-12-01', '2026-12-10'), sale('p1', 'C', 170, '2026-12-05', '2026-12-09')], TODAY);
  assert.equal(multi.length, 1);
  assert.equal(multi[0].effective, 170);
  assert.deepEqual(effectiveRows([sale('p1', 'C', 180, '2026-12-20', '2026-12-21')], TODAY), []);
});

test('rankStoreRows: 同率最安・同値は observed_on 降順', () => {
  const prices = [reg('p1', 'A', 198, '2026-11-01'), reg('p1', 'B', 198, '2026-12-01'), reg('p1', 'C', 218)];
  const rows = rankStoreRows(effectiveRows(prices, TODAY), milk1L);
  assert.deepEqual(rows.map((r) => r.storeId), ['B', 'A', 'C']);
  assert.deepEqual(rows.map((r) => r.cheapest), [true, true, false]);
  assert.deepEqual(rows.map((r) => r.rank), [1, 1, 3]);
  assert.equal(rows[0].diffRate, 0);
  assert.deepEqual(rankStoreRows([], milk1L), []);
});

test('productBest と stale', () => {
  const prices = [reg('p1', 'A', 258, '2026-08-01'), reg('p1', 'B', 268, '2026-12-01')];
  const best = productBest(milk1L, prices, TODAY);
  assert.equal(best.storeId, 'A');
  assert.equal(best.stale, true);
  assert.equal(productBest(milk1L, [], TODAY), null);
  // 他商品の価格が混ざっていても除外
  assert.equal(productBest(milk1L, [reg('p2', 'A', 10)], TODAY), null);
});

test('isStale: 90 日超', () => {
  assert.equal(isStale('2026-09-09', TODAY), false); // 90 日
  assert.equal(isStale('2026-09-08', TODAY), true); // 91 日
  assert.equal(isStale(null, TODAY), false);
});

test('upcomingSales', () => {
  const prices = [reg('p1', 'A', 258), sale('p1', 'A', 150, '2026-12-12', '2026-12-13'), sale('p1', 'B', 160, '2026-12-09', '2026-12-10'), sale('p1', 'A', 100, '2026-12-01', '2026-12-09')];
  assert.deepEqual(upcomingSales(prices, TODAY).map((s) => s.price_incl_tax), [160, 150]);
});

test('compareProducts: 牛乳 1L 258円 と 500ml 138円 の 100ml 単価順位', () => {
  const prices = [reg('p1', 'A', 258), reg('p2', 'A', 138)];
  const res = compareProducts([milk1L, milk500], groupPricesByProduct(prices), TODAY);
  assert.equal(res.groups.length, 1);
  const g = res.groups[0];
  assert.equal(g.dim, 'volume');
  assert.equal(g.basisLabel, '100mlあたり');
  assert.deepEqual(g.rows.map((r) => r.product.id), ['p1', 'p2']);
  assert.equal(g.rows[0].unitPrice.value, 25.8);
  assert.equal(g.rows[1].unitPrice.value, 27.6);
  assert.equal(g.rows[0].cheapestUnit, true);
  assert.equal(g.rows[1].cheapestUnit, false);
  assert.equal(g.rows[1].rank, 2);
  assert.ok(Math.abs(g.rows[1].diffRate - (27.6 / 25.8 - 1)) < 1e-12);
});

test('compareProducts: 量り売り（63円/100g）と 2kg パック商品が同じ mass グループ', () => {
  const chickenPer100 = { id: 'c1', name: '国産鶏むね肉', name_key: 'コクサントリムネニク', quantity: null, unit: null, is_per_100g: true, category: '精肉' };
  const chicken2kg = { id: 'c2', name: '鶏むね肉 2kg', name_key: 'トリムネニク', quantity: 2000, unit: 'g', is_per_100g: false, category: '精肉' };
  const prices = [reg('c1', 'A', 63), reg('c1', 'B', 58), reg('c2', 'C', 1180)];
  const res = compareProducts([chickenPer100, chicken2kg], groupPricesByProduct(prices), TODAY);
  assert.equal(res.groups.length, 1);
  assert.equal(res.groups[0].dim, 'mass');
  assert.deepEqual(res.groups[0].rows.map((r) => [r.product.id, r.unitPrice.value]), [['c2', 59], ['c1', 58]].reverse());
  assert.equal(res.groups[0].rows[0].best.storeId, 'B');
});

test('compareProducts: 次元ごとのグループ分け・g と ml の混在・notComparable', () => {
  const products = [
    milk1L, milk500,
    { id: 'y1', name: 'ヨーグルト', name_key: 'ヨーグルト', quantity: 400, unit: 'g', is_per_100g: false },
    { id: 'e1', name: '卵', name_key: 'タマゴ', quantity: 10, unit: '個', is_per_100g: false },
    { id: 'b1', name: '食パン', name_key: 'ショクパン', quantity: 6, unit: '枚', is_per_100g: false },
    { id: 'n1', name: '内容量なし', name_key: 'ナイヨウリョウナシ', quantity: null, unit: null, is_per_100g: false },
    { id: 'n2', name: '価格なし', name_key: 'カカクナシ', quantity: 100, unit: 'g', is_per_100g: false },
  ];
  const prices = [reg('p1', 'A', 258), reg('p2', 'A', 138), reg('y1', 'A', 158), reg('e1', 'A', 238), reg('b1', 'A', 158), reg('n1', 'A', 100)];
  const res = compareProducts(products, groupPricesByProduct(prices), TODAY);
  const dims = res.groups.map((g) => g.dim);
  assert.deepEqual(dims, ['volume', 'mass', 'count:個', 'count:枚']);
  assert.deepEqual(res.notComparable.map((p) => p.id).sort(), ['n1', 'n2']);
  // pricesByProduct はオブジェクトでも可
  const res2 = compareProducts(products, Object.fromEntries(groupPricesByProduct(prices)), TODAY);
  assert.deepEqual(res2.groups.map((g) => g.dim), dims);
});

test('compareProducts: includeSale の切替', () => {
  const prices = [reg('p1', 'A', 258), reg('p2', 'A', 138), sale('p2', 'A', 98, '2026-12-01', '2026-12-10')];
  const withSale = compareProducts([milk1L, milk500], groupPricesByProduct(prices), TODAY);
  assert.equal(withSale.groups[0].rows[0].product.id, 'p2');
  assert.equal(withSale.groups[0].rows[0].best.isSale, true);
  const noSale = compareProducts([milk1L, milk500], groupPricesByProduct(prices), TODAY, { includeSale: false });
  assert.equal(noSale.groups[0].rows[0].product.id, 'p1');
  // セールしかない商品は includeSale=false で notComparable
  const onlySale = compareProducts([milk500], groupPricesByProduct([sale('p2', 'A', 98, '2026-12-01', '2026-12-10')]), TODAY, { includeSale: false });
  assert.equal(onlySale.notComparable.length, 1);
});

test('compareProducts: 同値は有効価格昇順 → 商品名', () => {
  const a = { id: 'a', name: 'B商品', name_key: 'B', quantity: 200, unit: 'g' };
  const b = { id: 'b', name: 'A商品', name_key: 'A', quantity: 100, unit: 'g' };
  const c = { id: 'c', name: 'A商品', name_key: 'A2', quantity: 100, unit: 'g' };
  const res = compareProducts([a, b, c], groupPricesByProduct([reg('a', 'S', 200), reg('b', 'S', 100), reg('c', 'S', 100)]), TODAY);
  assert.deepEqual(res.groups[0].rows.map((r) => r.product.id), ['b', 'c', 'a']);
  assert.deepEqual(res.groups[0].rows.map((r) => r.cheapestUnit), [true, true, true]);
  assert.deepEqual(res.groups[0].rows.map((r) => r.rank), [1, 1, 1]);
});

test('makeProductFilter: カテゴリ・その他・name_key 部分一致', () => {
  const ps = [
    { id: '1', name_key: nameKey('明治おいしい牛乳'), category: '乳製品' },
    { id: '2', name_key: nameKey('低脂肪牛乳'), category: '乳製品' },
    { id: '3', name_key: nameKey('食パン'), category: null },
    { id: '4', name_key: nameKey('バター'), category: '乳製品' },
  ];
  const ids = (f) => ps.filter(f).map((p) => p.id);
  assert.deepEqual(ids(makeProductFilter({})), ['1', '2', '3', '4']);
  assert.deepEqual(ids(makeProductFilter({ category: '乳製品' })), ['1', '2', '4']);
  assert.deepEqual(ids(makeProductFilter({ category: 'その他' })), ['3']);
  assert.deepEqual(ids(makeProductFilter({ q: '牛乳' })), ['1', '2']);
  assert.deepEqual(ids(makeProductFilter({ category: '乳製品', q: 'バター' })), ['4']);
  // S04 から来た場合（q = name_key）
  assert.deepEqual(ids(makeProductFilter({ category: '乳製品', q: ps[0].name_key })), ['1']);
  // compareProducts の filter として使う
  const res = compareProducts([milk1L, { ...milk500, category: '他' }], groupPricesByProduct([reg('p1', 'A', 258), reg('p2', 'A', 138)]), TODAY, { filter: makeProductFilter({ category: '乳製品' }) });
  assert.equal(res.groups[0].rows.length, 1);
});
