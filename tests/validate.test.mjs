import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateStore, validateProduct, validatePriceInput, validateEmail, validateDisplayName,
  validateSavePricesPayload, isUuid, hasAtMost3Decimals, parseIntInput,
} from '../public/js/lib/validate.js';

const STORE = '11111111-2222-4333-8444-555555555555';
const PROD = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

test('helpers', () => {
  assert.equal(isUuid(STORE), true);
  assert.equal(isUuid('x'), false);
  assert.equal(hasAtMost3Decimals(1.234), true);
  assert.equal(hasAtMost3Decimals(1.2345), false);
  assert.equal(hasAtMost3Decimals(1000.0001), false);
  assert.equal(parseIntInput('１，２８０'), 1280);
  assert.equal(parseIntInput(''), null);
  assert.ok(Number.isNaN(parseIntInput('12.5')));
  assert.ok(Number.isNaN(parseIntInput(12.5)));
});

test('validateStore', () => {
  assert.deepEqual(validateStore({ name: ' Aスーパー ' }), { ok: true, errors: {}, value: { name: 'Aスーパー', note: null, sort_order: 0 } });
  assert.equal(validateStore({ name: '' }).ok, false);
  assert.equal(validateStore({ name: 'あ'.repeat(40) }).ok, true);
  assert.equal(validateStore({ name: 'あ'.repeat(41) }).errors.name !== undefined, true);
  assert.equal(validateStore({ name: 'A', note: 'x'.repeat(201) }).errors.note !== undefined, true);
  assert.equal(validateStore({ name: 'A', sort_order: '3' }).value.sort_order, 3);
  assert.ok(validateStore({ name: 'A', sort_order: 'x' }).errors.sort_order);
});

test('validateProduct: 必須・桁数', () => {
  assert.ok(validateProduct({ name: '' }).errors.name);
  assert.ok(validateProduct({ name: 'あ'.repeat(81) }).errors.name);
  assert.equal(validateProduct({ name: 'あ'.repeat(80) }).ok, true);
  assert.ok(validateProduct({ name: 'a', brand: 'b'.repeat(41) }).errors.brand);
  assert.ok(validateProduct({ name: 'a', category: 'c'.repeat(21) }).errors.category);
  assert.ok(validateProduct({ name: 'a', note: 'n'.repeat(201) }).errors.note);
  const v = validateProduct({ name: ' おいしい牛乳 ', brand: '明治', category: '乳製品' });
  assert.deepEqual(v.value, { name: 'おいしい牛乳', name_key: '明治オイシイ牛乳', quantity: null, unit: null, is_per_100g: false, brand: '明治', category: '乳製品', note: null });
});

test('validateProduct: quantity/unit の片方入力はエラー、kg/L 換算', () => {
  assert.ok(validateProduct({ name: 'a', quantity: '1' }).errors.unit);
  assert.ok(validateProduct({ name: 'a', unit: 'g' }).errors.quantity);
  assert.deepEqual(validateProduct({ name: 'a', quantity: '1', unit: 'L' }).value.quantity, 1000);
  assert.deepEqual(validateProduct({ name: 'a', quantity: '1', unit: 'L' }).value.unit, 'ml');
  assert.deepEqual(validateProduct({ name: 'a', quantity: '1.2', unit: 'kg' }).value.quantity, 1200);
  assert.deepEqual(validateProduct({ name: 'a', quantity: '１０', unit: '個' }).value.quantity, 10);
  assert.ok(validateProduct({ name: 'a', quantity: '0', unit: 'g' }).errors.quantity);
  assert.ok(validateProduct({ name: 'a', quantity: '-1', unit: 'g' }).errors.quantity);
  assert.ok(validateProduct({ name: 'a', quantity: 'abc', unit: 'g' }).errors.quantity);
  assert.ok(validateProduct({ name: 'a', quantity: '1.2345', unit: 'g' }).errors.quantity);
  assert.equal(validateProduct({ name: 'a', quantity: '1.234', unit: 'g' }).ok, true);
  assert.ok(validateProduct({ name: 'a', quantity: '101', unit: 'kg' }).errors.quantity); // 101000g > 100000
  assert.ok(validateProduct({ name: 'a', quantity: '1', unit: '箱' }).errors.unit);
});

test('validateProduct: 量り売りと内容量の排他', () => {
  assert.ok(validateProduct({ name: '鶏むね肉', isPer100g: true, quantity: '100', unit: 'g' }).errors.quantity);
  const v = validateProduct({ name: '鶏むね肉', isPer100g: true });
  assert.equal(v.ok, true);
  assert.equal(v.value.is_per_100g, true);
  assert.equal(v.value.quantity, null);
});

test('validatePriceInput: 価格', () => {
  const base = { kind: 'regular', observedOn: '2026-12-08' };
  assert.ok(validatePriceInput({ ...base, priceInclTax: '' }).errors.priceInclTax);
  assert.ok(validatePriceInput({ ...base, priceInclTax: '0' }).errors.priceInclTax);
  assert.ok(validatePriceInput({ ...base, priceInclTax: '1000000' }).errors.priceInclTax);
  assert.ok(validatePriceInput({ ...base, priceInclTax: '198.5' }).errors.priceInclTax);
  assert.equal(validatePriceInput({ ...base, priceInclTax: '999,999' }).value.price_incl_tax, 999999);
  assert.ok(validatePriceInput({ kind: 'x', priceInclTax: '1', observedOn: '2026-12-08' }).errors.kind);
  const v = validatePriceInput({ ...base, priceInclTax: '198', priceExclTax: '184', taxRate: '8', note: ' メモ ' });
  assert.deepEqual(v.value, { kind: 'regular', price_incl_tax: 198, price_excl_tax: 184, tax_rate: 8, sale_start: null, sale_end: null, observed_on: '2026-12-08', note: 'メモ' });
  assert.ok(validatePriceInput({ ...base, priceInclTax: '198', priceExclTax: '184', taxRate: '5' }).errors.taxRate);
  // 税抜なしなら税率は保存しない
  assert.equal(validatePriceInput({ ...base, priceInclTax: '198', taxRate: '8' }).value.tax_rate, null);
});

test('validatePriceInput: セール期間（start>end、62 日超）と確認日', () => {
  const s = (a, b) => validatePriceInput({ kind: 'sale', priceInclTax: '100', saleStart: a, saleEnd: b }, { today: '2026-12-08' });
  assert.equal(s('2026-12-08', '2026-12-08').ok, true);
  assert.ok(s('2026-12-10', '2026-12-09').errors.saleEnd);
  assert.equal(s('2026-12-10', '2027-02-10').ok, true); // 62 日
  assert.ok(s('2026-12-10', '2027-02-11').errors.saleEnd); // 63 日
  assert.ok(s('', '2026-12-09').errors.saleStart);
  assert.ok(s('2026-12-08', 'x').errors.saleEnd);
  assert.equal(s('2026-12-08', '2026-12-09').value.observed_on, '2026-12-08'); // 既定は今日
  assert.ok(validatePriceInput({ kind: 'regular', priceInclTax: '1', observedOn: '2026-02-30' }).errors.observedOn);
  assert.ok(validatePriceInput({ kind: 'regular', priceInclTax: '1' }).errors.observedOn);
  // 通常価格ではセール期間を無視
  const r = validatePriceInput({ kind: 'regular', priceInclTax: '1', saleStart: '2026-12-10', saleEnd: '2026-12-01' }, { today: '2026-12-08' });
  assert.equal(r.ok, true);
  assert.equal(r.value.sale_start, null);
});

test('validateEmail / validateDisplayName', () => {
  assert.deepEqual(validateEmail(' Foo@Example.COM '), { ok: true, errors: {}, value: 'foo@example.com' });
  for (const bad of ['', 'foo', 'foo@bar', '@bar.com', 'a b@c.d', 'a@b@c.d']) assert.equal(validateEmail(bad).ok, false, bad);
  assert.equal(validateEmail(`${'a'.repeat(250)}@b.cd`).ok, false);
  assert.equal(validateDisplayName(' たろう ').value, 'たろう');
  assert.equal(validateDisplayName('').ok, false);
  assert.equal(validateDisplayName('あ'.repeat(30)).ok, true);
  assert.equal(validateDisplayName('あ'.repeat(31)).ok, false);
});

const item = (o = {}) => ({ product_id: PROD, kind: 'regular', price_incl_tax: 198, ...o });

test('validateSavePricesPayload: 198.0 → 198 に正規化、198.5 はエラー', () => {
  const v = validateSavePricesPayload({ store_id: STORE, source: 'manual', items: [item({ price_incl_tax: 198.0, price_excl_tax: '184', tax_rate: 8.0 })] });
  assert.equal(v.ok, true);
  assert.equal(v.value.items[0].price_incl_tax, 198);
  assert.ok(Number.isInteger(v.value.items[0].price_incl_tax));
  assert.equal(v.value.items[0].price_excl_tax, 184);
  assert.equal(v.value.items[0].tax_rate, 8);
  assert.equal(JSON.stringify(v.value.items[0].price_incl_tax), '198');
  const bad = validateSavePricesPayload({ store_id: STORE, items: [item({ price_incl_tax: 198.5 })] });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors['items.0.price_incl_tax']);
  assert.ok(validateSavePricesPayload({ store_id: STORE, items: [item({ tax_rate: 5 })] }).errors['items.0.tax_rate']);
  assert.ok(validateSavePricesPayload({ store_id: STORE, items: [item({ price_incl_tax: '198.5' })] }).errors['items.0.price_incl_tax']);
});

test('validateSavePricesPayload: quantity の小数 4 桁はエラー、新商品の検証', () => {
  const np = (o) => ({ product_id: null, new_product: { name: '牛乳', quantity: 1000, unit: 'ml', ...o }, kind: 'regular', price_incl_tax: 258 });
  const ok = validateSavePricesPayload({ store_id: STORE, items: [np({})] });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.items[0].new_product.name_key, '牛乳');
  assert.equal(ok.value.items[0].new_product.is_per_100g, false);
  assert.ok(validateSavePricesPayload({ store_id: STORE, items: [np({ quantity: 1000.0001 })] }).errors['items.0.new_product.quantity']);
  assert.equal(validateSavePricesPayload({ store_id: STORE, items: [np({ quantity: 1000.001 })] }).ok, true);
  assert.ok(validateSavePricesPayload({ store_id: STORE, items: [np({ unit: 'L' })] }).errors['items.0.new_product.unit']); // 換算済みで送る
  assert.ok(validateSavePricesPayload({ store_id: STORE, items: [np({ unit: null })] }).errors['items.0.new_product.quantity']);
  assert.ok(validateSavePricesPayload({ store_id: STORE, items: [np({ is_per_100g: true })] }).errors['items.0.new_product.quantity']);
  const per = validateSavePricesPayload({ store_id: STORE, items: [np({ is_per_100g: true, quantity: null, unit: null })] });
  assert.equal(per.ok, true);
  assert.equal(per.value.items[0].new_product.is_per_100g, true);
  assert.ok(validateSavePricesPayload({ store_id: STORE, items: [{ product_id: null, kind: 'regular', price_incl_tax: 1 }] }).errors['items.0.new_product']);
  assert.ok(validateSavePricesPayload({ store_id: STORE, items: [np({ name: '' })] }).errors['items.0.new_product.name']);
});

test('validateSavePricesPayload: store・source・items 件数・セール期間', () => {
  assert.ok(validateSavePricesPayload({ store_id: 'x', items: [item()] }).errors.store_id);
  assert.ok(validateSavePricesPayload({ store_id: STORE, source: 'web', items: [item()] }).errors.source);
  assert.ok(validateSavePricesPayload({ store_id: STORE, items: [] }).errors.items);
  assert.ok(validateSavePricesPayload({ store_id: STORE, items: Array.from({ length: 201 }, () => item()) }).errors.items);
  assert.equal(validateSavePricesPayload({ store_id: STORE, items: Array.from({ length: 200 }, () => item()) }).ok, true);
  assert.equal(validateSavePricesPayload(null).ok, false);
  const s = (a, b) => validateSavePricesPayload({ store_id: STORE, items: [item({ kind: 'sale', sale_start: a, sale_end: b })] });
  assert.equal(s('2026-12-10', '2026-12-12').ok, true);
  assert.equal(s('2026-12-12', '2026-12-10').ok, false);
  assert.equal(s('2026-12-10', '2027-02-11').ok, false);
  assert.equal(s(null, '2026-12-10').ok, false);
  const r = validateSavePricesPayload({ store_id: STORE, items: [item({ sale_start: '2026-12-10', sale_end: '2026-12-12' })] });
  assert.equal(r.value.items[0].sale_start, null); // regular は期間を送らない
  assert.equal(r.value.source, 'manual');
  assert.ok(validateSavePricesPayload({ store_id: STORE, items: [item({ observed_on: '2026/12/08' })] }).errors['items.0.observed_on']);
  assert.ok(validateSavePricesPayload({ store_id: STORE, items: [item({ note: 'x'.repeat(201) })] }).errors['items.0.note']);
  assert.ok(validateSavePricesPayload({ store_id: STORE, items: [item({ product_id: 'bad' })] }).errors['items.0.product_id']);
  assert.ok(validateSavePricesPayload({ store_id: STORE, items: [item({ kind: 'x' })] }).errors['items.0.kind']);
});
