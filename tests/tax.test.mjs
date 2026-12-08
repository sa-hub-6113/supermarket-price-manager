import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toInclTax, parseYen } from '../public/js/lib/tax.js';

test('toInclTax: 8%/10% の切り捨て', () => {
  assert.equal(toInclTax(184, 8), 198);
  assert.equal(toInclTax(1000, 8), 1080);
  assert.equal(toInclTax(99, 8), 106);
  assert.equal(toInclTax(1000, 10), 1100);
  assert.equal(toInclTax(98, 10), 107);
  assert.equal(toInclTax(0, 8), 0);
});

test('toInclTax: 浮動小数誤差がない（全件を整数演算と照合）', () => {
  for (let e = 1; e <= 20000; e++) {
    assert.equal(toInclTax(e, 8), Math.floor((e * 108) / 100));
    assert.equal(toInclTax(e, 10), Math.floor((e * 110) / 100));
  }
  // 浮動小数で計算すると誤る典型例: 1.08 * 25 = 27.000000000000004
  assert.equal(toInclTax(25, 8), 27);
  assert.equal(toInclTax(50, 8), 54);
});

test('toInclTax: 端数処理と不正値', () => {
  assert.equal(toInclTax(99, 8, 'ceil'), 107);
  assert.equal(toInclTax(99, 8, 'round'), 107); // 106.92
  assert.equal(toInclTax(1000, 8, 'ceil'), 1080);
  assert.equal(toInclTax(100, 5), null);
  assert.equal(toInclTax(1.5, 8), null);
  assert.equal(toInclTax(-1, 8), null);
  assert.equal(toInclTax('100', 8), null);
  assert.equal(toInclTax(100, 8, 'weird'), null);
});

test('parseYen', () => {
  assert.equal(parseYen('１，２８０円'), 1280);
  assert.equal(parseYen('1280-'), 1280);
  assert.equal(parseYen('1,280円'), 1280);
  assert.equal(parseYen('¥1,280'), 1280);
  assert.equal(parseYen('213.84円'), 213);
  assert.equal(parseYen(' 98 '), 98);
  assert.equal(parseYen(198), 198);
  assert.equal(parseYen(213.84), 213);
  assert.equal(parseYen('abc'), null);
  assert.equal(parseYen(''), null);
  assert.equal(parseYen('12a'), null);
  assert.equal(parseYen(null), null);
  assert.equal(parseYen(-5), null);
  assert.equal(parseYen(NaN), null);
});
