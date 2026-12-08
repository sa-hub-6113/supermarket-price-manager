import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUnit, toBaseQuantity, formatQuantity, sameSize, toPer100, INPUT_UNITS, BASE_UNITS } from '../public/js/lib/units.js';
import { unitPrice, formatUnitPrice, unitPriceLabel, dimLabel } from '../public/js/lib/unit-price.js';

test('BASE_UNITS は DB の CHECK 制約と一致する', () => {
  assert.deepEqual(BASE_UNITS, ['g', 'ml', '個', '枚', '本', '袋', 'パック']);
  assert.deepEqual(INPUT_UNITS, ['g', 'kg', 'ml', 'L', '個', '枚', '本', '袋', 'パック']);
});

test('normalizeUnit: 表記ゆれ', () => {
  const cases = {
    g: 'g', 'ｇ': 'g', 'グラム': 'g', G: 'g',
    kg: 'kg', Kg: 'kg', KG: 'kg', 'キロ': 'kg', 'ｋｇ': 'kg',
    ml: 'ml', mL: 'ml', 'ｍｌ': 'ml', 'ミリリットル': 'ml', ML: 'ml',
    l: 'L', L: 'L', 'ℓ': 'L', 'リットル': 'L',
    '個': '個', 'コ': '個', 'ケ': '個', '個入': '個', '入': '個', '個入り': '個',
    P: 'パック', p: 'パック', 'パック': 'パック',
    '枚切': '枚', '枚': '枚', '本': '本', '袋': '袋',
  };
  for (const [raw, want] of Object.entries(cases)) assert.equal(normalizeUnit(raw), want, raw);
  assert.equal(normalizeUnit('箱'), null);
  assert.equal(normalizeUnit(''), null);
  assert.equal(normalizeUnit(null), null);
});

test('toBaseQuantity: kg→g、L→ml、小数丸め', () => {
  assert.deepEqual(toBaseQuantity(1, 'L'), { quantity: 1000, unit: 'ml' });
  assert.deepEqual(toBaseQuantity(1.2, 'kg'), { quantity: 1200, unit: 'g' });
  assert.deepEqual(toBaseQuantity(1.5, 'L'), { quantity: 1500, unit: 'ml' });
  assert.deepEqual(toBaseQuantity(0.0015, 'kg'), { quantity: 1.5, unit: 'g' });
  assert.deepEqual(toBaseQuantity(1.23456, 'g'), { quantity: 1.235, unit: 'g' });
  assert.deepEqual(toBaseQuantity(500, 'ml'), { quantity: 500, unit: 'ml' });
  assert.deepEqual(toBaseQuantity(10, '個'), { quantity: 10, unit: '個' });
  assert.deepEqual(toBaseQuantity('1.2', 'キロ'), { quantity: 1200, unit: 'g' });
  assert.equal(toBaseQuantity(0, 'g'), null);
  assert.equal(toBaseQuantity(-1, 'g'), null);
  assert.equal(toBaseQuantity(1, '箱'), null);
  assert.equal(toBaseQuantity(NaN, 'g'), null);
});

test('formatQuantity: 1000 以上は kg / L 表記', () => {
  assert.equal(formatQuantity(1000, 'ml'), '1L');
  assert.equal(formatQuantity(1500, 'ml'), '1.5L');
  assert.equal(formatQuantity(450, 'ml'), '450ml');
  assert.equal(formatQuantity(1200, 'g'), '1.2kg');
  assert.equal(formatQuantity(999, 'g'), '999g');
  assert.equal(formatQuantity(10, '個'), '10個');
  assert.equal(formatQuantity(1000, '個'), '1000個');
  assert.equal(formatQuantity(null, null), '');
});

test('sameSize', () => {
  assert.equal(sameSize({ quantity: 1000, unit: 'ml' }, { quantity: 1000, unit: 'ml' }), true);
  assert.equal(sameSize({ quantity: 1000, unit: 'ml' }, { quantity: 1000.0004, unit: 'ml' }), true);
  assert.equal(sameSize({ quantity: 1000, unit: 'ml' }, { quantity: 1000.001, unit: 'ml' }), false);
  assert.equal(sameSize({ quantity: 1000, unit: 'ml' }, { quantity: 500, unit: 'ml' }), false);
  assert.equal(sameSize({ quantity: 100, unit: 'g' }, { quantity: 100, unit: 'ml' }), false);
  assert.equal(sameSize({ quantity: null, unit: null }, { quantity: null, unit: null }), true);
  assert.equal(sameSize({ quantity: null, unit: null }, { quantity: 1, unit: '個' }), false);
  // 量り売りフラグ違いは別サイズ
  assert.equal(sameSize({ is_per_100g: true }, { quantity: null, unit: null, is_per_100g: false }), false);
  assert.equal(sameSize({ isPer100g: true }, { is_per_100g: true }), true);
  // DB から文字列で来ても比較できる
  assert.equal(sameSize({ quantity: '1000.000', unit: 'ml' }, { quantity: 1000, unit: 'ml' }), true);
});

test('toPer100: 312g 468円 → 150、範囲外は null、1 未満は 1', () => {
  assert.equal(toPer100(468, 312), 150);
  assert.equal(toPer100(1000, 1000), 100);
  assert.equal(toPer100(1, 10000), 1);
  assert.equal(toPer100(198, 1), 19800);
  assert.equal(toPer100(468, 0), null);
  assert.equal(toPer100(468, 10001), null);
  assert.equal(toPer100(0, 312), null);
  assert.equal(toPer100(1000000, 312), null);
  assert.equal(toPer100(468.5, 312), null);
  assert.equal(toPer100(468, NaN), null);
});

test('unitPrice: 100g / 100ml / 1個 基準と丸め', () => {
  assert.deepEqual(unitPrice(198, { quantity: 500, unit: 'g' }), { dim: 'mass', basisLabel: '100gあたり', value: 39.6 });
  assert.deepEqual(unitPrice(258, { quantity: 1000, unit: 'ml' }), { dim: 'volume', basisLabel: '100mlあたり', value: 25.8 });
  assert.deepEqual(unitPrice(238, { quantity: 10, unit: '個' }), { dim: 'count:個', basisLabel: '1個あたり', value: 23.8 });
  assert.deepEqual(unitPrice(100, { quantity: 3, unit: '個' }), { dim: 'count:個', basisLabel: '1個あたり', value: 33.33 });
  assert.deepEqual(unitPrice(158, { quantity: 6, unit: '枚' }), { dim: 'count:枚', basisLabel: '1枚あたり', value: 26.33 });
  assert.equal(unitPrice(138, { quantity: 450, unit: 'ml' }).value, 30.67);
});

test('unitPrice: 量り売り商品は価格そのもの（mass）', () => {
  assert.deepEqual(unitPrice(63, { is_per_100g: true, quantity: null, unit: null }), { dim: 'mass', basisLabel: '100gあたり', value: 63 });
});

test('unitPrice: 内容量なしは null、g と ml は別次元', () => {
  assert.equal(unitPrice(100, { quantity: null, unit: null }), null);
  assert.equal(unitPrice(100, {}), null);
  assert.equal(unitPrice(0, { quantity: 100, unit: 'g' }), null);
  assert.notEqual(unitPrice(100, { quantity: 100, unit: 'g' }).dim, unitPrice(100, { quantity: 100, unit: 'ml' }).dim);
});

test('formatUnitPrice / unitPriceLabel / dimLabel', () => {
  assert.equal(formatUnitPrice(39.6), '39.6');
  assert.equal(formatUnitPrice(25.8), '25.8');
  assert.equal(formatUnitPrice(5), '5.0');
  assert.equal(formatUnitPrice(99.96), '100.0');
  assert.equal(formatUnitPrice(123.4), '123');
  assert.equal(formatUnitPrice(1234.5), '1,235');
  assert.equal(unitPriceLabel({ basisLabel: '100gあたり', value: 39.6 }), '100gあたり 39.6円');
  assert.equal(unitPriceLabel(null), '');
  assert.equal(dimLabel('mass'), '重さ（100gあたり）');
  assert.equal(dimLabel('count:個'), '個数（1個あたり）');
});
