import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseScanResult, parseScanDate, parsePrice, stripFences, MAX_ITEMS } from '../public/js/lib/scan-parse.js';

const TODAY = '2026-12-09';
const tag = (obj) => parseScanResult(JSON.stringify(obj), { mode: 'tag', today: TODAY });
const one = (item, extra = {}) => {
  const r = tag({ image_kind: 'price_tag', items: [{ is_sale: false, confidence: 0.9, ...item }], ...extra });
  assert.equal(r.ok, true);
  return r.result.items[0];
};

test('コードフェンス付きの JSON を読める', () => {
  const text = '```json\n{"image_kind":"price_tag","items":[{"name":"牛乳","price_incl_tax":238,"is_sale":false,"confidence":0.9}]}\n```';
  const r = parseScanResult(text, { mode: 'tag', today: TODAY });
  assert.equal(r.ok, true);
  assert.equal(r.result.items[0].priceInclTax, 238);
  assert.equal(stripFences('  {"a":1}  '), '{"a":1}');
  assert.equal(stripFences('```\n{"a":1}\n```'), '{"a":1}');
});

test('壊れた JSON・items 欠落・ルートが配列 → PARSE_ERROR', () => {
  assert.deepEqual(parseScanResult('{"items": [', { mode: 'tag', today: TODAY }), { ok: false, code: 'PARSE_ERROR' });
  assert.deepEqual(parseScanResult('{"image_kind":"price_tag"}', { mode: 'tag', today: TODAY }), { ok: false, code: 'PARSE_ERROR' });
  assert.deepEqual(parseScanResult('[]', { mode: 'tag', today: TODAY }), { ok: false, code: 'PARSE_ERROR' });
  assert.deepEqual(parseScanResult('', { mode: 'tag', today: TODAY }), { ok: false, code: 'PARSE_ERROR' });
  assert.deepEqual(parseScanResult('{"items":"x"}', { mode: 'tag', today: TODAY }), { ok: false, code: 'PARSE_ERROR' });
});

test('image_kind=other かつ 0 件 → IMAGE_UNREADABLE（品目があれば読み取り結果として返す）', () => {
  assert.deepEqual(tag({ image_kind: 'other', items: [] }), { ok: false, code: 'IMAGE_UNREADABLE' });
  const r = tag({ image_kind: 'other', items: [{ name: 'りんご', price_incl_tax: 100, is_sale: false }] });
  assert.equal(r.ok, true);
  assert.equal(r.result.items.length, 1);
});

test('税込なし（本体価格のみ）→ 8% で計算して tax_assumed。税率表示があればその税率', () => {
  const a = one({ name: 'バター', price_excl_tax: 398 });
  assert.equal(a.priceInclTax, 429);
  assert.ok(a.flags.includes('tax_assumed'));
  const b = one({ name: '洗剤', price_excl_tax: 398, tax_rate: 10 });
  assert.equal(b.priceInclTax, 437);
  assert.equal(b.taxRate, 10);
  const c = one({ name: '牛乳', price_incl_tax: 257, price_excl_tax: 238, tax_rate: 8 });
  assert.equal(c.priceInclTax, 257);
  assert.deepEqual(c.flags, []);
});

test('価格なし → price_missing。パック重さ・価格があれば付かない', () => {
  const a = one({ name: 'よりどり', conditions: 'よりどり3点1000円' });
  assert.equal(a.priceInclTax, null);
  assert.ok(a.flags.includes('price_missing'));
  const b = one({ name: '国産豚こま', pack_weight_g: 312, pack_price_incl_tax: 468 });
  assert.equal(b.priceInclTax, null);
  assert.equal(b.packWeightG, 312);
  assert.equal(b.packPriceInclTax, 468);
  assert.ok(!b.flags.includes('price_missing'));
  // パック値札で本体価格のみ → パック価格（税込）を補う
  const c = one({ name: '国産豚こま', pack_weight_g: 312, price_excl_tax: 433 });
  assert.equal(c.packPriceInclTax, 467);
  assert.equal(c.priceInclTax, null);
  assert.ok(c.flags.includes('tax_assumed'));
  assert.ok(!c.flags.includes('price_missing'));
  // 範囲外の重さは無視
  const d = one({ name: 'x', pack_weight_g: 20000, pack_price_incl_tax: 468 });
  assert.equal(d.packWeightG, null);
  assert.equal(d.packPriceInclTax, null);
  assert.ok(d.flags.includes('price_missing'));
});

test('is_per_100g → quantity/unit は null、価格は 100g あたり', () => {
  const a = one({ name: '国産若鶏むね肉', price_incl_tax: 63, is_per_100g: true, quantity: 300, unit: 'g', pack_weight_g: 300, pack_price_incl_tax: 189 });
  assert.equal(a.isPer100g, true);
  assert.equal(a.quantity, null);
  assert.equal(a.unit, null);
  assert.equal(a.priceInclTax, 63);
  assert.equal(a.packWeightG, null); // 100g 単価があれば量り売りを優先
});

test('単位ゆれと基準単位への換算', () => {
  assert.deepEqual([one({ name: '牛乳', price_incl_tax: 238, quantity: 1, unit: 'L' })].map((x) => [x.quantity, x.unit])[0], [1000, 'ml']);
  const cases = [
    [{ quantity: 1.5, unit: 'ℓ' }, [1500, 'ml']],
    [{ quantity: 500, unit: 'ｍｌ' }, [500, 'ml']],
    [{ quantity: 2, unit: 'Kg' }, [2000, 'g']],
    [{ quantity: '300', unit: 'グラム' }, [300, 'g']],
    [{ quantity: 10, unit: '個入' }, [10, '個']],
    [{ quantity: 6, unit: '枚切' }, [6, '枚']],
    [{ quantity: 3, unit: 'P' }, [3, 'パック']],
  ];
  for (const [raw, [q, u]] of cases) {
    const x = one({ name: 'x', price_incl_tax: 100, ...raw });
    assert.equal(x.quantity, q, JSON.stringify(raw));
    assert.equal(x.unit, u, JSON.stringify(raw));
  }
  const bad = one({ name: 'x', price_incl_tax: 100, quantity: 3, unit: '束' });
  assert.equal(bad.quantity, null);
  assert.equal(bad.unit, null);
  assert.ok(bad.flags.includes('unit_unknown'));
  const half = one({ name: 'x', price_incl_tax: 100, quantity: 3, unit: null });
  assert.equal(half.quantity, null);
  assert.deepEqual(half.flags, []);
});

test('価格の文字列・小数・範囲', () => {
  assert.equal(parsePrice('1,280円'), 1280);
  assert.equal(parsePrice('１２８０-'), 1280);
  assert.equal(parsePrice(213.84), 213);
  assert.equal(parsePrice(0), null);
  assert.equal(parsePrice(1000000), null);
  assert.equal(parsePrice('abc'), null);
  assert.equal(parsePrice(null), null);
  assert.equal(one({ name: 'x', price_incl_tax: '298円' }).priceInclTax, 298);
});

test('年なし日付の補完・±200 日・不正日付', () => {
  assert.equal(parseScanDate('12/12', TODAY), '2026-12-12');
  assert.equal(parseScanDate('1/5', TODAY), '2027-01-05');
  assert.equal(parseScanDate('12月10日', TODAY), '2026-12-10');
  assert.equal(parseScanDate('2026-12-10', TODAY), '2026-12-10');
  assert.equal(parseScanDate('2026/12/10', TODAY), '2026-12-10');
  assert.equal(parseScanDate('2026-02-30', TODAY), null);
  assert.equal(parseScanDate('2025-01-01', TODAY), null); // 200 日超
  assert.equal(parseScanDate('今日', TODAY), null);
  assert.equal(parseScanDate(null, TODAY), null);
});

test('値札のセールで日付なし → 今日〜今日＋dates_assumed。通常価格は期間なし', () => {
  const a = one({ name: 'たまご', price_incl_tax: 198, is_sale: true });
  assert.equal(a.isSale, true);
  assert.equal(a.saleStart, TODAY);
  assert.equal(a.saleEnd, TODAY);
  assert.ok(a.flags.includes('dates_assumed'));
  const b = one({ name: 'たまご', price_incl_tax: 198, is_sale: true, sale_start: '12/9', sale_end: '12/11' });
  assert.equal(b.saleStart, '2026-12-09');
  assert.equal(b.saleEnd, '2026-12-11');
  assert.ok(!b.flags.includes('dates_assumed'));
  const c = one({ name: 'たまご', price_incl_tax: 198, is_sale: true, sale_end: '12/12' });
  assert.equal(c.saleStart, TODAY);
  assert.equal(c.saleEnd, '2026-12-12');
  assert.ok(c.flags.includes('dates_assumed'));
  const d = one({ name: 'たまご', price_incl_tax: 198, is_sale: false, sale_start: '12/9' });
  assert.equal(d.saleStart, null);
  // start > end は両方捨てる（値札なので今日を仮定）
  const e = one({ name: 'たまご', price_incl_tax: 198, is_sale: true, sale_start: '12/12', sale_end: '12/10' });
  assert.equal(e.saleStart, TODAY);
  assert.equal(e.saleEnd, TODAY);
});

test('チラシ: isSale を強制し、品目の日付がなければチラシ期間を継承', () => {
  const r = parseScanResult(JSON.stringify({
    image_kind: 'flyer', store_name: '  ○○ストア  駅前店 ', period_start: '12/10', period_end: '12/12',
    items: [
      { name: '牛乳', price_incl_tax: 198, is_sale: false },
      { name: 'たまご', price_incl_tax: 158, is_sale: true, sale_start: '12/11', sale_end: '12/11' },
    ],
  }), { mode: 'flyer', today: TODAY });
  assert.equal(r.ok, true);
  assert.equal(r.result.storeNameHint, '○○ストア 駅前店');
  assert.deepEqual(r.result.period, { start: '2026-12-10', end: '2026-12-12' });
  assert.equal(r.result.items[0].isSale, true);
  assert.equal(r.result.items[0].saleStart, '2026-12-10');
  assert.equal(r.result.items[0].saleEnd, '2026-12-12');
  assert.ok(!r.result.items[0].flags.includes('dates_assumed'));
  assert.equal(r.result.items[1].saleStart, '2026-12-11');
  // チラシで期間不明なら仮定しない（S09 で入力）
  const r2 = parseScanResult(JSON.stringify({ image_kind: 'flyer', items: [{ name: 'x', price_incl_tax: 1, is_sale: true, confidence: 1 }] }), { mode: 'flyer', today: TODAY });
  assert.equal(r2.result.items[0].saleStart, null);
  assert.ok(!r2.result.items[0].flags.includes('dates_assumed'));
});

test('200 件超は切り捨てて warning', () => {
  const items = Array.from({ length: MAX_ITEMS + 5 }, (_, i) => ({ name: `商品${i}`, price_incl_tax: 100, is_sale: true, confidence: 1 }));
  const r = parseScanResult(JSON.stringify({ image_kind: 'flyer', items }), { mode: 'flyer', today: TODAY });
  assert.equal(r.result.items.length, MAX_ITEMS);
  assert.equal(r.result.warnings.length, 1);
});

test('名前の正規化・空の名前は捨てる・confidence のクランプと low_confidence', () => {
  const r = tag({
    image_kind: 'price_tag',
    items: [
      { name: '  明治  おいしい\n牛乳 ', price_incl_tax: 238, is_sale: false, confidence: 1.5 },
      { name: '   ', price_incl_tax: 100, is_sale: false },
      { name: null, price_incl_tax: 100, is_sale: false },
      { name: 'x'.repeat(100), price_incl_tax: 100, is_sale: false, confidence: 0.3 },
      { name: '欠落', price_incl_tax: 100, is_sale: false },
      'garbage',
    ],
  });
  assert.equal(r.result.items.length, 3);
  assert.equal(r.result.items[0].name, '明治 おいしい 牛乳');
  assert.equal(r.result.items[0].confidence, 1);
  assert.equal(r.result.items[1].name.length, 80);
  assert.ok(r.result.items[1].flags.includes('low_confidence'));
  // 自己申告が無い品目は既定値（0.7）で、低信頼の旗は立てない（全品目が「自信なし」になる問題の修正）
  assert.equal(r.result.items[2].confidence, 0.7);
  assert.ok(!r.result.items[2].flags.includes('low_confidence'));
});

test('conditions は 100 文字、brand は 40 文字で切り詰め', () => {
  const x = one({ name: 'x', price_incl_tax: 1, conditions: 'あ'.repeat(150), brand: 'ブ'.repeat(50) });
  assert.equal(x.conditions.length, 100);
  assert.equal(x.brand.length, 40);
});

test('戻り値の result は camelCase（4.4 の形式）', () => {
  const r = tag({ image_kind: 'price_tag', items: [{ name: 'x', price_incl_tax: 100, is_sale: false, confidence: 0.9 }] });
  assert.deepEqual(Object.keys(r.result).sort(), ['imageKind', 'items', 'period', 'storeNameHint', 'truncated', 'warnings']); // truncated は P3
  assert.equal(r.result.truncated, false);
  assert.deepEqual(Object.keys(r.result.items[0]).sort(), [
    'brand', 'conditions', 'confidence', 'flags', 'isPer100g', 'isSale', 'name', 'packPriceInclTax', 'packWeightG',
    'priceExclTax', 'priceInclTax', 'quantity', 'saleEnd', 'saleStart', 'taxRate', 'unit',
  ]);
});
