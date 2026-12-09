// P3: チラシ取込（切れた JSON の救済・重複統合・上下 2 枚のマージ・確認画面への追加・モード違いの案内・小さい画像）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { salvageJson, dedupeScanItems, mergeFlyerResults, itemIdentity, MAX_MERGED_ITEMS } from '../public/js/lib/flyer.js';
import { parseScanResult, FLYER_IN_TAG_WARNING } from '../public/js/lib/scan-parse.js';
import { toReviewItems, applyPeriod, appendFlyerPart, needsPeriod, buildSavePlan, nextItemIndex, FLAG_LABELS } from '../public/js/lib/scan-review.js';
import { smallImageWarning } from '../public/js/lib/image-size.js';
import { ScanError } from '../public/js/lib/scan-errors.js';
import { createScanHandler } from '../netlify/lib/scan-handler.mjs';
import { createMockFetch, createLog } from './helpers/mock-fetch.mjs';

const TODAY = '2026-12-09';
const flyer = (text, o = {}) => parseScanResult(text, { mode: 'flyer', today: TODAY, ...o });
const it = (name, price, extra = {}) => ({ name, price_incl_tax: price, is_sale: true, confidence: 0.9, ...extra });

test('salvageJson: 書きかけの最後の品目を捨て、閉じた品目と前のキーを取り出す', () => {
  const s = salvageJson('{"image_kind":"flyer","store_name":"A店","period_start":"12/10","items":[{"name":"白菜","price_incl_tax":198},{"name":"大根","conditions":"1本 \\"特価\\" {}"},{"name":"長ね');
  assert.equal(s.complete, false);
  assert.equal(s.droppedPartial, true);
  assert.deepEqual(s.root, { image_kind: 'flyer', store_name: 'A店', period_start: '12/10', items: [{ name: '白菜', price_incl_tax: 198 }, { name: '大根', conditions: '1本 "特価" {}' }] });
  // 数値の途中・キーの途中・コードフェンスの途中
  assert.deepEqual(salvageJson('```json\n{"items":[{"name":"a","price_incl_tax":1}],"period_end":"12/1').root, { items: [{ name: 'a', price_incl_tax: 1 }] });
  assert.deepEqual(salvageJson('{"items":[{"name":"a","price_incl_tax":12').root.items, []);
  assert.equal(salvageJson('{"items":[{"name":"a"}]}').complete, true);
  assert.equal(salvageJson('not json').root, null);
  assert.deepEqual(salvageJson('{"image_kind":"fl').root, {});
});

test('parseScanResult: 出力が切れた（truncated）→ 読めた品目だけ返し、警告と truncated: true', () => {
  const text = JSON.stringify({ image_kind: 'flyer', store_name: 'A店', period_start: '12/10', period_end: '12/12', items: [it('白菜', 198), it('大根', 128), it('長ねぎ', 98)] });
  const cut = text.slice(0, text.indexOf('長ねぎ') + 2);
  const r = flyer(cut, { truncated: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.result.items.map((x) => x.name), ['白菜', '大根']);
  assert.equal(r.result.truncated, true);
  assert.deepEqual(r.result.period, { start: '2026-12-10', end: '2026-12-12' }); // 期間は items より先に出させている
  assert.equal(r.result.items[0].saleStart, '2026-12-10');
  assert.match(r.result.warnings[0], /途中で切れたため、読み取れた 2件だけ/);
  // truncated の合図がなくても、壊れた JSON から読めれば救済（デモの sample.json の失敗時など）
  assert.equal(flyer(cut).result.truncated, true);
  // 完全な JSON で truncated が付いていても警告
  assert.equal(flyer(text, { truncated: true }).result.items.length, 3);
  assert.equal(flyer(text, { truncated: true }).result.truncated, true);
  assert.equal(flyer(text).result.truncated, false);
});

test('parseScanResult: 救済しても 0 件なら GEMINI_TRUNCATED（truncated）/ PARSE_ERROR', () => {
  assert.deepEqual(flyer('{"image_kind":"flyer","items":[{"name":"白', { truncated: true }), { ok: false, code: 'GEMINI_TRUNCATED' });
  assert.deepEqual(flyer('{"image_kind":"flyer","items":[{"name":"白'), { ok: false, code: 'PARSE_ERROR' });
  assert.deepEqual(flyer('{"image_kind":"flyer","items":[]}', { truncated: true }), { ok: false, code: 'GEMINI_TRUNCATED' });
});

test('値札モードにチラシ: 品目があれば案内の警告付きで返す、0 件（切れた）なら FLYER_IN_TAG_MODE', () => {
  const tag = (t, o = {}) => parseScanResult(t, { mode: 'tag', today: TODAY, ...o });
  const r = tag(JSON.stringify({ image_kind: 'flyer', items: [it('白菜', 198)] }));
  assert.equal(r.ok, true);
  assert.equal(r.result.imageKind, 'flyer');
  assert.ok(r.result.warnings.includes(FLYER_IN_TAG_WARNING));
  assert.deepEqual(tag('{"image_kind":"flyer","items":[{"name":"白', { truncated: true }), { ok: false, code: 'FLYER_IN_TAG_MODE' });
  assert.deepEqual(tag('{"image_kind":"flyer","items":[]}'), { ok: false, code: 'FLYER_IN_TAG_MODE' });
  const e = new ScanError('FLYER_IN_TAG_MODE');
  assert.match(e.userMessage, /「チラシ」を選んで/);
  assert.equal(e.retryable, false); // 同じモードで「もう一度」は出さず、チラシで読み直す案内
  // 値札の画像なら案内しない
  assert.ok(!tag(JSON.stringify({ image_kind: 'price_tag', items: [it('白菜', 198)] })).result.warnings.includes(FLYER_IN_TAG_WARNING));
});

test('チラシの読み取り結果の中の重複（モデルの繰り返し）をまとめる', () => {
  const r = flyer(JSON.stringify({ image_kind: 'flyer', items: [it('白菜', 198), it('白菜', 198, { confidence: 0.4, conditions: '1/2カット' }), it('白 菜', 198), it('白菜', 98)] }));
  assert.equal(r.result.items.length, 2);
  assert.equal(r.result.items[0].conditions, '1/2カット'); // 足りない項目を補う
  assert.equal(r.result.items[0].confidence, 0.9);
  assert.ok(r.result.items[1].flags.includes('duplicate_suspect')); // 同じ名前で価格違い
  assert.match(r.result.warnings.join(), /重複していたため 2件をまとめました/);
  assert.ok(FLAG_LABELS.duplicate_suspect);
});

test('itemIdentity / dedupeScanItems: 名前の正規化＋内容量で判定（サイズ違いは別物）', () => {
  const a = { name: '明治おいしい牛乳', brand: null, quantity: 1000, unit: 'ml', priceInclTax: 198 };
  assert.equal(itemIdentity(a), itemIdentity({ ...a, name: '明治 おいしい牛乳' }));
  assert.notEqual(itemIdentity(a), itemIdentity({ ...a, quantity: 450 }));
  assert.notEqual(itemIdentity({ name: '鶏むね', isPer100g: true }), itemIdentity({ name: '鶏むね' }));
  const d = dedupeScanItems([{ ...a, quantity: 450, priceInclTax: 138 }, a], [a]);
  assert.equal(d.merged, 1);
  assert.equal(d.items.length, 1);
  assert.equal(d.items[0].quantity, 450);
  assert.equal(d.suspects, 0);
});

function part(items, period = [null, null], extra = {}) {
  return flyer(JSON.stringify({ image_kind: 'flyer', period_start: period[0], period_end: period[1], items, ...extra })).result;
}

test('mergeFlyerResults: 上下 2 枚をまとめる（重なりの統合・期間の継承・期間の食い違いの警告・枚数）', () => {
  const top = { ...part([it('白菜', 198), it('大根', 128), it('豆腐', 48, { sale_start: '12/9', sale_end: '12/9' })], ['12/10', '12/12'], { store_name: 'A店' }), parts: 1 };
  const bottom = part([it('大根', 128), it('長ねぎ', 98), it('白菜', 168)]);
  const m = mergeFlyerResults(top, bottom);
  assert.equal(m.result.parts, 2);
  assert.equal(m.merged, 1);
  assert.equal(m.suspects, 1);
  assert.deepEqual(m.result.items.map((x) => [x.name, x.priceInclTax]), [['白菜', 198], ['大根', 128], ['豆腐', 48], ['長ねぎ', 98], ['白菜', 168]]);
  assert.deepEqual(m.added.map((x) => x.name), ['長ねぎ', '白菜']);
  // 2 枚目は期間が読めなかった → 1 枚目のチラシ期間を継承
  assert.equal(m.result.items[3].saleStart, '2026-12-10');
  assert.equal(m.result.items[3].saleEnd, '2026-12-12');
  assert.equal(m.result.items[2].saleStart, '2026-12-09'); // 品目別の期間はそのまま
  assert.equal(m.result.storeNameHint, 'A店');
  assert.match(m.result.warnings.join('\n'), /2枚目: 1 枚目と重なっていた 1件をまとめました/);
  // 1 枚目の期間が不明で 2 枚目で分かった → 1 枚目の品目にも反映
  const m2 = mergeFlyerResults(part([it('a', 1)]), part([it('b', 2)], ['12/10', '12/11']));
  assert.deepEqual(m2.result.period, { start: '2026-12-10', end: '2026-12-11' });
  assert.equal(m2.result.items[0].saleStart, '2026-12-10');
  // 期間の食い違い
  const m3 = mergeFlyerResults(part([it('a', 1)], ['12/10', '12/11']), part([it('b', 2)], ['12/12', '12/13']));
  assert.deepEqual(m3.result.period, { start: '2026-12-10', end: '2026-12-11' });
  assert.match(m3.result.warnings.join(), /2枚目のチラシ期間（2026-12-12〜2026-12-13）が 1 枚目/);
  assert.equal(m3.result.items[1].saleStart, '2026-12-12'); // 2 枚目の品目は 2 枚目の期間のまま（確認画面で直せる）
  // truncated は引き継ぐ、3 枚目
  const m4 = mergeFlyerResults(m.result, { ...part([it('c', 3)]), truncated: true });
  assert.equal(m4.result.parts, 3);
  assert.equal(m4.result.truncated, true);
});

test('mergeFlyerResults: 合計 200 件を超える分は捨てて警告', () => {
  const big = (n, p) => ({ imageKind: 'flyer', period: { start: null, end: null }, items: Array.from({ length: n }, (_, i) => ({ name: `${p}${i}`, priceInclTax: 100, flags: [] })), warnings: [] });
  const m = mergeFlyerResults(big(150, 'あ'), big(80, 'い'));
  assert.equal(m.result.items.length, MAX_MERGED_ITEMS);
  assert.equal(m.dropped, 30);
  assert.match(m.result.warnings.join(), /30件を読み込めませんでした/);
});

test('確認画面: チラシ期間に連動する品目・一括変更・全品目に適用・未入力の検出', () => {
  const result = part([it('白菜', 198), it('豆腐', 48, { sale_start: '12/9', sale_end: '12/9' })], ['12/10', '12/12']);
  const items = toReviewItems(result, { mode: 'flyer' });
  assert.deepEqual(items.map((x) => x.periodLinked), [true, false]);
  const p = applyPeriod(items, { start: '2026-12-11', end: '2026-12-13' });
  assert.deepEqual(p.map((x) => [x.saleStart, x.saleEnd]), [['2026-12-11', '2026-12-13'], ['2026-12-09', '2026-12-09']]);
  const all = applyPeriod(items, { start: '2026-12-11', end: '2026-12-13' }, { force: true });
  assert.ok(all.every((x) => x.saleStart === '2026-12-11' && x.periodLinked));
  // 値札は連動しない
  assert.ok(toReviewItems(result, { mode: 'tag' }).every((x) => !x.periodLinked));
  // 期間が読めなかった → 未入力の検出
  const noPeriod = toReviewItems(part([it('白菜', 198)]), { mode: 'flyer' });
  assert.equal(noPeriod[0].periodLinked, true);
  assert.equal(needsPeriod(noPeriod, { start: null, end: null }), true);
  assert.equal(needsPeriod(applyPeriod(noPeriod, { start: TODAY, end: TODAY }), { start: TODAY, end: TODAY }), false);
  assert.equal(needsPeriod(noPeriod.map((x) => ({ ...x, include: false })), { start: null, end: null }), false);
});

test('appendFlyerPart: 確認画面で編集中の品目は残し、増えた品目だけを末尾に足す（キーは重ならない）', () => {
  const top = { ...part([it('白菜', 198), it('大根', 128)], ['12/10', '12/12']), parts: 1 };
  // まだ確認画面を開いていない
  const a = appendFlyerPart({ mode: 'flyer', result: top, items: null, period: null }, part([it('大根', 128), it('長ねぎ', 98)]));
  assert.equal(a.parts, 2);
  assert.equal(a.added, 1);
  assert.equal(a.review.items, null);
  assert.equal(a.review.result.items.length, 3);
  // 確認画面で編集済み（白菜の名前を変え、期間を 12/11〜12/13 にした）
  const period = { start: '2026-12-11', end: '2026-12-13' };
  const items = applyPeriod(toReviewItems(top, { mode: 'flyer' }), period).map((x) => (x.name === '白菜' ? { ...x, name: '白菜 1/2' } : x));
  const b = appendFlyerPart({ mode: 'flyer', result: top, items, period }, part([it('長ねぎ', 98), it('大根', 128)]));
  assert.deepEqual(b.review.items.map((x) => x.name), ['白菜 1/2', '大根', '長ねぎ']);
  assert.deepEqual(b.review.items.map((x) => x.key), ['i0', 'i1', 'i2']);
  assert.equal(b.review.items[2].saleStart, '2026-12-11'); // 編集後のチラシ期間に合わせる
  assert.equal(nextItemIndex(b.review.items), 3);
  // 確認画面で期間が空だった → 2 枚目で分かった期間で埋める
  const blank = toReviewItems(part([it('白菜', 198)]), { mode: 'flyer' });
  const c = appendFlyerPart({ mode: 'flyer', result: { ...part([it('白菜', 198)]), parts: 1 }, items: blank, period: { start: null, end: null } }, part([it('大根', 128)], ['12/10', '12/12']));
  assert.deepEqual(c.review.period, { start: '2026-12-10', end: '2026-12-12' });
  assert.ok(c.review.items.every((x) => x.saleStart === '2026-12-10'));
  // そのまま登録できる（source=flyer・全品目セール）
  const plan = buildSavePlan(c.review.items, { storeId: '00000000-0000-4000-8000-000000000001', mode: 'flyer', today: TODAY });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  assert.equal(plan.payload.source, 'flyer');
  assert.ok(plan.payload.items.every((x) => x.kind === 'sale' && x.sale_start === '2026-12-10'));
});

test('smallImageWarning: 短辺がチラシ 800px・値札 400px 未満なら警告', () => {
  assert.equal(smallImageWarning(1200, 800, 'flyer'), null);
  assert.match(smallImageWarning(1200, 799, 'flyer'), /文字が読めない可能性があります/);
  assert.match(smallImageWarning(600, 1600, 'flyer'), /600×1600/);
  assert.equal(smallImageWarning(640, 480, 'tag'), null);
  assert.match(smallImageWarning(300, 400, 'tag'), /値札に近づいて/);
  assert.equal(smallImageWarning(0, 0, 'flyer'), null);
});

// /api/scan: Gemini が出力上限（MAX_TOKENS）で止まっても、読めた品目を 200 で返す
test('/api/scan: MAX_TOKENS でも読めた品目を返し、scan_logs は成功として記録', async () => {
  const text = '{"image_kind":"flyer","store_name":"A店","period_start":"12/10","period_end":"12/12","items":[{"name":"白菜","price_incl_tax":198,"is_sale":true,"confidence":0.9},{"name":"大';
  const finished = [];
  const f = createMockFetch([
    { method: 'GET', url: 'https://p.supabase.co/auth/v1/user', respond: () => ({ status: 200, body: { id: 'u1' } }) },
    { method: 'GET', url: /family_members/, respond: () => ({ status: 200, body: [{ family_id: 'f1', role: 'member' }] }) },
    { method: 'POST', url: /rpc\/scan_reserve$/, respond: () => ({ status: 200, body: { ok: true, id: 'r1', count: 5, flyer_count: 3 } }) },
    { method: 'POST', url: /rpc\/scan_finish$/, respond: (c) => { finished.push(c.json); return { status: 204 }; } },
    { method: 'POST', url: /generativelanguage/, respond: () => ({ status: 200, body: { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text }] } }] } }) },
  ]);
  const log = createLog();
  const h = createScanHandler({ env: { SUPABASE_URL: 'https://p.supabase.co', SUPABASE_ANON_KEY: 'k', GEMINI_API_KEY: 'g' }, fetch: f, now: () => new Date('2026-12-09T03:00:00Z'), sleep: async () => {}, log });
  const res = await h(new Request('https://x/api/scan', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ mode: 'flyer', image: { mimeType: 'image/jpeg', data: 'QUJD' } }) }));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.result.truncated, true);
  assert.deepEqual(body.usage.flyer, { count: 3, limit: 20, remaining: 17 }); // チラシの別枠（M-4）
  assert.deepEqual(body.result.items.map((x) => x.name), ['白菜']);
  assert.deepEqual(finished[0], { p_id: 'r1', p_ok: true, p_error_code: null });
  assert.ok(log.lines.some(([, l]) => l.includes('truncated')));
  // 値札モードで 0 件しか読めずチラシと分かった → 422 FLYER_IN_TAG_MODE
  const f2 = createMockFetch([
    ...['auth', 'fm', 'reserve', 'finish'].map((k) => ({
      auth: { method: 'GET', url: 'https://p.supabase.co/auth/v1/user', respond: () => ({ status: 200, body: { id: 'u1' } }) },
      fm: { method: 'GET', url: /family_members/, respond: () => ({ status: 200, body: [{ family_id: 'f1', role: 'member' }] }) },
      reserve: { method: 'POST', url: /rpc\/scan_reserve$/, respond: () => ({ status: 200, body: { ok: true, id: 'r2', count: 6 } }) },
      finish: { method: 'POST', url: /rpc\/scan_finish$/, respond: (c) => { finished.push(c.json); return { status: 204 }; } },
    }[k])),
    { method: 'POST', url: /generativelanguage/, respond: () => ({ status: 200, body: { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"image_kind":"flyer","items":[{"name":"白' }] } }] } }) },
  ]);
  const h2 = createScanHandler({ env: { SUPABASE_URL: 'https://p.supabase.co', SUPABASE_ANON_KEY: 'k', GEMINI_API_KEY: 'g' }, fetch: f2, now: () => new Date('2026-12-09T03:00:00Z'), sleep: async () => {}, log });
  const res2 = await h2(new Request('https://x/api/scan', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ mode: 'tag', image: { mimeType: 'image/jpeg', data: 'QUJD' } }) }));
  assert.equal(res2.status, 422);
  assert.equal((await res2.json()).error.code, 'FLYER_IN_TAG_MODE');
  assert.deepEqual(finished[1], { p_id: 'r2', p_ok: false, p_error_code: 'FLYER_IN_TAG_MODE' });
});

// ---------------- レビュー P3: L-3・L-4・L-5・T-1・T-7 ----------------
import { TAG_IN_FLYER_WARNING } from '../public/js/lib/scan-parse.js';

test('[L-3/T-1] JSON の後ろ・前の説明文で parse に失敗しただけなら「切れた」扱いにしない', () => {
  const body = JSON.stringify({ image_kind: 'flyer', items: [it('白菜', 198)] });
  for (const text of [`${body}\n以上です。`, `読み取り結果です:\n${body}`, `\`\`\`json\n${body}\n\`\`\`\n補足: 1件`]) {
    const r = flyer(text);
    assert.equal(r.ok, true, text);
    assert.equal(r.result.truncated, false, text);
    assert.ok(!r.result.warnings.some((w) => w.includes('途中で切れた')), text);
  }
  // 本当に切れていれば truncated
  assert.equal(flyer(body.slice(0, -3)).result?.truncated ?? true, true);
  // トップレベルが配列・空・文字列中の括弧
  assert.deepEqual(flyer('[{"name":"a"}]'), { ok: false, code: 'PARSE_ERROR' });
  assert.equal(salvageJson('{"items":[{"name":"a]}{","price_incl_tax":1},{"name":"b\\\\"}],"x":').root.items.length, 2);
});

test('[L-4] チラシモードで値札・POP が読まれたら案内の警告', () => {
  const r = flyer(JSON.stringify({ image_kind: 'price_tag', items: [it('白菜', 198)] }));
  assert.ok(r.result.warnings.includes(TAG_IN_FLYER_WARNING));
  assert.ok(!flyer(JSON.stringify({ image_kind: 'flyer', items: [it('白菜', 198)] })).result.warnings.includes(TAG_IN_FLYER_WARNING));
});

test('[L-5/T-7] ブランドの有無だけが違う重なりは duplicate_suspect。2 枚目にだけ期間があれば 1 枚目へ引き継ぐ', () => {
  const top = { ...part([it('明治おいしい牛乳', 198, { brand: '明治', quantity: 1, unit: 'L' })]), parts: 1 };
  const bottom = part([it('おいしい牛乳', 198, { quantity: 1, unit: 'L' })], ['12/10', '12/12']);
  const m = mergeFlyerResults(top, bottom);
  assert.equal(m.result.items.length, 2);
  assert.ok(m.result.items[1].flags.includes('duplicate_suspect'));
  assert.equal(m.result.items[0].saleStart, '2026-12-10'); // 1 枚目の品目にも 2 枚目の期間
  assert.equal(m.result.items[1].saleStart, '2026-12-10');
  // サイズが違えば疑いにしない
  const m2 = mergeFlyerResults(top, part([it('おいしい牛乳', 118, { quantity: 450, unit: 'ml' })]));
  assert.ok(!m2.result.items[1].flags.includes('duplicate_suspect'));
});
