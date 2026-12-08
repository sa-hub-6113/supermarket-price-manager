import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  nameKey, parseQuantityFromName, similarity, findCandidates, pickAutoMatch, displayName, resolveInputSize,
} from '../public/js/lib/normalize.js';

test('nameKey: NFKC・小文字化・ひらがな→カタカナ・記号除去・長音保持', () => {
  assert.equal(nameKey('ＡＢＣ　ぎゅうにゅう'), 'abcギュウニュウ');
  assert.equal(nameKey('ｷﾞｭｳﾆｭｳ'), 'ギュウニュウ'); // 半角カナ→全角
  assert.equal(nameKey('コーヒー・牛乳（濃厚）'), 'コーヒー牛乳濃厚');
  assert.equal(nameKey('「特選」バター!'), '特選バター');
  assert.equal(nameKey('ヨーグルト'), 'ヨーグルト');
  assert.equal(nameKey('Pasta-Sauce & Cheese'), 'pastasaucecheese');
  assert.equal(nameKey('明治おいしい牛乳'), '明治オイシイ牛乳');
});

test('nameKey: 内容量表現を除去', () => {
  assert.equal(nameKey('明治おいしい牛乳 1000ml'), '明治オイシイ牛乳');
  assert.equal(nameKey('明治おいしい牛乳1L'), '明治オイシイ牛乳');
  assert.equal(nameKey('鶏むね肉 2kg'), '鶏ムネ肉');
  assert.equal(nameKey('卵 10個入り'), '卵');
  assert.equal(nameKey('卵 10個入'), '卵');
  assert.equal(nameKey('食パン 6枚'), '食パン');
  assert.equal(nameKey('バナナ 5本'), 'バナナ');
  assert.equal(nameKey('お茶 500ml×24'), 'オ茶');
  assert.equal(nameKey('ヨーグルト 400g x 2'), 'ヨーグルト');
  assert.equal(nameKey('もやし 1袋'), 'モヤシ');
  assert.equal(nameKey('りんご 3こ'), 'リンゴ');
  assert.equal(nameKey('ティッシュ 5p'), 'ティッシュ');
});

test('nameKey: 「1ケース」が「ース」にならない・「3個パック」が丸ごと除去・「100gあたり」除去（L-18）', () => {
  assert.equal(nameKey('ビール 1ケース'), 'ビール1ケース');
  assert.equal(nameKey('納豆 3個パック'), '納豆');
  assert.equal(nameKey('国産鶏むね肉 100gあたり'), '国産鶏ムネ肉');
  assert.equal(nameKey('国産鶏むね肉（100g当たり）'), '国産鶏ムネ肉');
  assert.equal(nameKey('豚こま 100g当り'), '豚コマ');
  assert.equal(nameKey('1ケ'), '1ケ'); // 内容量だけの名前は空にせず元の文字列
  // サイズ違いは同じ name_key
  assert.equal(nameKey('牛乳 1L'), nameKey('牛乳 500ml'));
});

test('nameKey: ブランド前置・空になった場合', () => {
  assert.equal(nameKey('おいしい牛乳', '明治'), '明治オイシイ牛乳');
  assert.equal(nameKey('明治おいしい牛乳', '明治'), '明治オイシイ牛乳'); // 既に含む
  assert.equal(nameKey('1000ml'), '1000ml');
  assert.equal(nameKey('  '), '');
  assert.equal(Array.from(nameKey('あ'.repeat(100))).length, 80);
});

test('parseQuantityFromName', () => {
  assert.deepEqual(parseQuantityFromName('牛乳1000ml'), { quantity: 1000, unit: 'ml' });
  assert.deepEqual(parseQuantityFromName('おいしい牛乳 1.5L'), { quantity: 1500, unit: 'ml' });
  assert.deepEqual(parseQuantityFromName('鶏むね肉 2kg'), { quantity: 2000, unit: 'g' });
  assert.deepEqual(parseQuantityFromName('卵 10個入り'), { quantity: 10, unit: '個' });
  assert.deepEqual(parseQuantityFromName('食パン 6枚切'), { quantity: 6, unit: '枚' });
  assert.deepEqual(parseQuantityFromName('ｺｰﾗ ５００ｍｌ'), { quantity: 500, unit: 'ml' });
  assert.deepEqual(parseQuantityFromName('お茶 2L 500ml'), { quantity: 500, unit: 'ml' }); // 最後の表現
  assert.equal(parseQuantityFromName('鶏むね肉 100gあたり'), null);
  assert.equal(parseQuantityFromName('ビール 1ケース'), null);
  assert.equal(parseQuantityFromName('牛乳'), null);
  assert.equal(parseQuantityFromName(null), null);
});

test('similarity', () => {
  assert.equal(similarity('ギュウニュウ', 'ギュウニュウ'), 1);
  assert.equal(similarity('', 'a'), 0);
  assert.equal(similarity('ab', 'cd'), 0);
  assert.equal(similarity('a', 'a'), 1);
  assert.equal(similarity('a', 'b'), 0);
  // bigram: night/nacht = 2*1/(4+4) = 0.25
  assert.equal(similarity('night', 'nacht'), 0.25);
  // 多重集合: aaaa vs aa → bigrams [aa,aa,aa] vs [aa] → 2*1/4
  assert.equal(similarity('aaaa', 'aa'), 0.5);
  const s = similarity(nameKey('明治おいしい牛乳'), nameKey('明治おいしい低脂肪牛乳'));
  assert.ok(s > 0.6 && s < 1, String(s));
});

const P = (id, name, opts = {}) => ({ id, name, name_key: nameKey(name, opts.brand), quantity: null, unit: null, is_per_100g: false, ...opts });
const milk1L = P('m1', '明治おいしい牛乳', { quantity: 1000, unit: 'ml' });
const milk450 = P('m2', '明治おいしい牛乳', { quantity: 450, unit: 'ml' });
const lowfat = P('m3', '明治おいしい低脂肪牛乳', { quantity: 1000, unit: 'ml' });
const chicken = P('c1', '国産鶏むね肉', { is_per_100g: true });
const chickenPack = P('c2', '国産鶏むね肉', { quantity: 2000, unit: 'g' });
const bread = P('b1', '食パン');
const products = [milk1L, milk450, lowfat, chicken, chickenPack, bread];

test('findCandidates: 名前一致＋サイズ same / different', () => {
  const c = findCandidates({ name: '明治おいしい牛乳', quantity: 1, unit: 'L' }, products, []);
  assert.equal(c[0].product.id, 'm1');
  assert.equal(c[0].score, 1);
  assert.equal(c[0].nameMatch, 'exact');
  assert.equal(c[0].sizeMatch, 'same');
  const m2 = c.find((x) => x.product.id === 'm2');
  assert.equal(m2.sizeMatch, 'different');
  assert.equal(m2.score, 0.6);
  const m3 = c.find((x) => x.product.id === 'm3');
  assert.equal(m3.nameMatch, 'similar');
  assert.ok(m3.score >= 0.5 && m3.score <= 0.8);
  assert.ok(c.length <= 5);
});

test('findCandidates: 名前中の内容量で補完、内容量なしは unknown（×0.9）', () => {
  const c = findCandidates({ name: '明治おいしい牛乳 450ml' }, products, []);
  assert.equal(c[0].product.id, 'm2');
  assert.equal(c[0].sizeMatch, 'same');
  const u = findCandidates({ name: '明治おいしい牛乳' }, products, []);
  assert.equal(u[0].sizeMatch, 'unknown');
  assert.equal(u[0].score, 0.9);
  assert.deepEqual(resolveInputSize({ name: 'x', quantity: 1.5, unit: 'kg' }), { isPer100g: false, quantity: 1500, unit: 'g' });
});

test('findCandidates: 別名一致は名前 1.0', () => {
  const aliases = [{ product_id: 'm1', alias_key: nameKey('メイジ牛乳') }];
  const c = findCandidates({ name: 'メイジ牛乳', quantity: 1000, unit: 'ml' }, products, aliases);
  assert.equal(c[0].product.id, 'm1');
  assert.equal(c[0].nameMatch, 'exact');
  assert.equal(c[0].score, 1);
});

test('findCandidates: 量り売り入力と量り売り商品は same、packWeightG 付き入力も量り売り商品と same', () => {
  const a = findCandidates({ name: '国産鶏むね肉', isPer100g: true }, products, []);
  assert.equal(a[0].product.id, 'c1');
  assert.equal(a[0].sizeMatch, 'same');
  assert.equal(a.find((x) => x.product.id === 'c2').sizeMatch, 'different');
  const b = findCandidates({ name: '国産鶏むね肉', packWeightG: 312 }, products, []);
  assert.equal(b.find((x) => x.product.id === 'c1').sizeMatch, 'same');
  assert.equal(b.find((x) => x.product.id === 'c2').sizeMatch, 'unknown');
});

test('findCandidates: 部分文字列は 0.8 以上、閾値 0.5 未満は除外、最大 5 件', () => {
  const c = findCandidates({ name: '食パン超熟' }, products, []);
  const b = c.find((x) => x.product.id === 'b1');
  assert.equal(b.score, 0.72); // 0.8 × 0.9（unknown）
  assert.deepEqual(findCandidates({ name: 'ぜんぜん違う' }, products, []), []);
  const many = Array.from({ length: 10 }, (_, i) => P(`x${i}`, `牛乳${'ア'.repeat(i)}`));
  assert.equal(findCandidates({ name: '牛乳' }, many, []).length, 5);
  assert.deepEqual(findCandidates({ name: '' }, products, []), []);
});

test('pickAutoMatch: 名前一致＋同サイズ 1 件のみ自動', () => {
  const c = findCandidates({ name: '明治おいしい牛乳', quantity: 1000, unit: 'ml' }, products, []);
  assert.deepEqual(pickAutoMatch(c), { product: milk1L, flag: null });
});

test('pickAutoMatch: サイズ違いは自動選択しない', () => {
  const c = findCandidates({ name: '明治おいしい牛乳', quantity: 200, unit: 'ml' }, products, []);
  assert.equal(pickAutoMatch(c), null);
});

test('pickAutoMatch: 内容量なし＋同名 1 件は size_unverified、同名複数は選ばない', () => {
  const c = findCandidates({ name: '食パン' }, products, []);
  assert.deepEqual(pickAutoMatch(c), { product: bread, flag: 'size_unverified' });
  const c2 = findCandidates({ name: '明治おいしい牛乳' }, products, []);
  assert.equal(pickAutoMatch(c2), null); // 1L と 450ml の 2 件
});

test('pickAutoMatch: 類似のみは自動選択しない', () => {
  const c = findCandidates({ name: '明治おいしい低脂肪', quantity: 1000, unit: 'ml' }, products, []);
  assert.ok(c.length > 0);
  assert.equal(pickAutoMatch(c), null);
  assert.equal(pickAutoMatch([]), null);
});

test('displayName', () => {
  assert.equal(displayName(milk1L), '明治おいしい牛乳 1L');
  assert.equal(displayName(milk450), '明治おいしい牛乳 450ml');
  assert.equal(displayName(chicken), '国産鶏むね肉（100g）');
  assert.equal(displayName({ ...chicken, name: '国産鶏むね肉（100g）' }), '国産鶏むね肉（100g）');
  assert.equal(displayName(bread), '食パン');
  assert.equal(displayName({ name: '牛乳1000ml', quantity: 1000, unit: 'ml' }), '牛乳1000ml');
  assert.equal(displayName({ name: '牛乳 1L', quantity: 1000, unit: 'ml' }), '牛乳 1L');
  assert.equal(displayName({ name: '牛乳 1L', quantity: 500, unit: 'ml' }), '牛乳 1L 500ml');
  assert.equal(displayName({ name: '鶏むね肉', quantity: 1200, unit: 'g' }), '鶏むね肉 1.2kg');
  assert.equal(displayName({ name: '卵', quantity: 10, unit: '個' }), '卵 10個');
});
