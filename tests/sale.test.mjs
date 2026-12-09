// P3: セール判定・未読・一覧・通知文面（lib/sale.js）と停止監視（lib/heartbeat.js）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  saleStatus, isNotifiable, discountRate, isLowest, unseenCount, isUnseen, saleListRows, buildSaleDigest, DIGEST_MAX_BYTES,
} from '../public/js/lib/sale.js';
import { heartbeatStatus, heartbeatAlert, describeHeartbeat } from '../public/js/lib/heartbeat.js';

const TODAY = '2026-12-09';
const sale = (o = {}) => ({ kind: 'sale', sale_start: '2026-12-08', sale_end: '2026-12-10', price_incl_tax: 100, push_notified_at: null, ...o });

test('saleStatus: 開始日・終了日の当日は active、前は upcoming、後は ended', () => {
  assert.equal(saleStatus(sale({ sale_start: TODAY, sale_end: TODAY }), TODAY), 'active');
  assert.equal(saleStatus(sale({ sale_start: '2026-12-10' }), TODAY), 'upcoming');
  assert.equal(saleStatus(sale({ sale_end: '2026-12-08' }), TODAY), 'ended');
  assert.equal(saleStatus(sale({ sale_start: '2026-12-01', sale_end: TODAY }), TODAY), 'active');
});

test('isNotifiable: セール・未通知・開催中だけ（手入力・値札由来も対象）', () => {
  assert.equal(isNotifiable(sale({ source: 'manual' }), TODAY), true);
  assert.equal(isNotifiable(sale({ push_notified_at: '2026-12-08T22:00:00Z' }), TODAY), false);
  assert.equal(isNotifiable(sale({ sale_start: '2026-12-10' }), TODAY), false);
  assert.equal(isNotifiable(sale({ sale_end: '2026-12-08' }), TODAY), false);
  assert.equal(isNotifiable({ kind: 'regular', price_incl_tax: 100 }, TODAY), false);
});

test('discountRate / isLowest', () => {
  assert.ok(Math.abs(discountRate(sale({ price_incl_tax: 80 }), { price_incl_tax: 100 }) - 0.2) < 1e-9);
  assert.equal(discountRate(sale(), null), null);
  assert.equal(isLowest(sale({ price_incl_tax: 90 }), [{ effective: 90 }, { effective: 120 }]), true); // 同率含む
  assert.equal(isLowest(sale({ price_incl_tax: 95 }), [{ effective: 90 }]), false);
  assert.equal(isLowest(sale(), []), true);
});

test('unseenCount: 自分の登録は除外、最後に見た後の登録だけ、終了は除外、未記録なら全部', () => {
  const me = 'u-me';
  const rows = [
    sale({ created_by: 'u-other', created_at: '2026-12-09T01:00:00Z' }),
    sale({ created_by: me, created_at: '2026-12-09T01:00:00Z' }),
    sale({ created_by: 'u-other', created_at: '2026-12-07T01:00:00Z' }),
    sale({ created_by: 'u-other', created_at: '2026-12-09T02:00:00Z', sale_end: '2026-12-08' }),
    { kind: 'regular', created_by: 'u-other', created_at: '2026-12-09T03:00:00Z' },
  ];
  assert.equal(unseenCount(rows, { lastSeenAt: '2026-12-08T00:00:00Z', myUserId: me, today: TODAY }), 1);
  assert.equal(unseenCount(rows, { lastSeenAt: null, myUserId: me, today: TODAY }), 2);
  // +09:00 表記の比較も時刻として正しく
  assert.equal(isUnseen(rows[0], { lastSeenAt: '2026-12-09T10:30:00+09:00', myUserId: me, today: TODAY }), false);
});

test('saleListRows: タブ・店舗フィルタ・通常比・最安・NEW・並び順', () => {
  const products = [
    { id: 'p1', name: '牛乳', quantity: 1000, unit: 'ml', is_per_100g: false },
    { id: 'p2', name: '鶏むね肉', is_per_100g: true },
  ];
  const stores = [{ id: 'A', name: 'A店' }, { id: 'B', name: 'B店' }];
  const prices = [
    { id: 'r1', kind: 'regular', product_id: 'p1', store_id: 'A', price_incl_tax: 250 },
    { id: 'r2', kind: 'regular', product_id: 'p1', store_id: 'B', price_incl_tax: 210 },
    sale({ id: 's1', product_id: 'p1', store_id: 'A', price_incl_tax: 200, sale_end: '2026-12-12', created_by: 'x', created_at: '2026-12-09T00:00:00Z' }),
    sale({ id: 's2', product_id: 'p2', store_id: 'B', price_incl_tax: 68, sale_end: '2026-12-09', created_by: 'me', created_at: '2026-12-09T00:00:00Z' }),
    sale({ id: 's3', product_id: 'p1', store_id: 'B', price_incl_tax: 180, sale_start: '2026-12-11', sale_end: '2026-12-11' }),
    sale({ id: 's4', product_id: 'zz', store_id: 'B' }), // 商品なしは出さない
  ];
  const base = { prices, products, stores, today: TODAY, lastSeenAt: '2026-12-08T00:00:00Z', myUserId: 'me' };
  const active = saleListRows(base);
  assert.deepEqual(active.map((r) => r.sale.id), ['s1', 's2']); // NEW が先
  assert.equal(active[0].unseen, true);
  assert.ok(Math.abs(active[0].discount - 0.2) < 1e-9);
  assert.equal(active[0].lowest, true); // 200 < B の 210
  assert.equal(active[0].unitPrice.value, 20);
  assert.equal(active[1].unseen, false);
  assert.equal(active[1].unitPrice, null); // 量り売りは価格自体が 100g 単価
  assert.equal(active[1].discount, null);
  const up = saleListRows({ ...base, tab: 'upcoming' });
  assert.deepEqual(up.map((r) => r.sale.id), ['s3']);
  assert.equal(up[0].lowest, true); // 開始日時点で 180 が最安
  assert.deepEqual(saleListRows({ ...base, storeId: 'B' }).map((r) => r.sale.id), ['s2']);
  assert.equal(active[0].storeName, 'A店');
});

const prod = (name, extra = {}) => ({ id: name, name, quantity: null, unit: null, is_per_100g: false, ...extra });

test('buildSaleDigest: 割引率降順（null は最後）→ 名前順、量り売りは円/100g、ほか n件', () => {
  const d = buildSaleDigest([
    { product: prod('食パン', { quantity: 6, unit: '枚' }), storeName: 'A', price: 128, discountRate: null },
    { product: prod('たまご', { quantity: 10, unit: '個' }), storeName: 'C', price: 198, discountRate: 0.1 },
    { product: prod('鶏むね肉', { is_per_100g: true }), storeName: 'B', price: 58, discountRate: 0.3 },
    { product: prod('あんぱん'), storeName: 'A', price: 98, discountRate: null },
  ]);
  assert.equal(d.title, '今日のセール 4件');
  assert.deepEqual(d.body.split('\n'), ['鶏むね肉（100g） 58円/100g（B）', 'たまご 10個 198円（C）', 'あんぱん 98円（A）', 'ほか1件']);
  assert.equal(d.url, '/#/sales');
  assert.equal(d.tag, 'sale-digest');
});

test('buildSaleDigest: 0 件は null、名前は 20 文字で切り詰め、3000 バイト以内に収める', () => {
  assert.equal(buildSaleDigest([]), null);
  const long = buildSaleDigest([{ product: prod('あ'.repeat(40)), storeName: 'A', price: 1, discountRate: null }]);
  assert.equal(long.body, `${'あ'.repeat(19)}… 1円（A）`);
  const many = Array.from({ length: 50 }, (_, i) => ({ product: prod(`${'商品'.repeat(10)}${i}`), storeName: '店'.repeat(30), price: 100 + i, discountRate: null }));
  const d = buildSaleDigest(many, { maxLines: 50 });
  assert.ok(new TextEncoder().encode(JSON.stringify(d)).length <= DIGEST_MAX_BYTES);
  assert.ok(d.body.endsWith('件'));
  assert.ok(d.body.split('\n').length < 50); // 行数を減らした
  const tiny = buildSaleDigest(many, { maxBytes: 150 });
  assert.equal(tiny.body, '50件のセールがあります');
});

test('heartbeatStatus: 48 時間境界・ok=false・行なし', () => {
  const now = new Date('2026-12-10T22:00:00.000Z');
  const at = (h) => new Date(now.getTime() - h * 3600e3).toISOString();
  assert.equal(heartbeatStatus(null, now), 'unknown');
  assert.equal(heartbeatStatus({ last_run_at: null }, now), 'unknown');
  assert.equal(heartbeatStatus({ last_run_at: at(24), last_result: { ok: true } }, now), 'ok');
  assert.equal(heartbeatStatus({ last_run_at: at(47.99), last_result: { ok: true } }, now), 'ok');
  assert.equal(heartbeatStatus({ last_run_at: at(48), last_result: { ok: true } }, now), 'stale');
  assert.equal(heartbeatStatus({ last_run_at: at(1), last_result: { ok: false, error: 'x' } }, now), 'failed');
  assert.equal(heartbeatStatus({ last_run_at: at(72), last_result: { ok: false } }, now), 'stale'); // 止まっている方を優先
  assert.equal(heartbeatAlert({ last_run_at: at(49) }, now), true);
  assert.equal(heartbeatAlert({ last_run_at: at(1), last_result: null }, now), false);
});

test('describeHeartbeat: S11 の文言（JST・成功/失敗・止まっている日数）', () => {
  const now = new Date('2026-12-09T03:00:00.000Z');
  const ok = describeHeartbeat({ last_run_at: '2026-12-08T22:00:05.000Z', last_result: { ok: true, sent: 3, failed: 0, gone: 1 } }, now);
  assert.equal(ok.text, '毎日の自動処理: 最終実行 12/9 07:00（成功）');
  assert.equal(ok.alert, false);
  assert.match(ok.detail, /3件送信・無効な購読を 1件削除/);
  const failed = describeHeartbeat({ last_run_at: '2026-12-08T22:00:00.000Z', last_result: { ok: false, error: 'sale_notify:SERVER_MISCONFIG' } }, now);
  assert.equal(failed.text, '毎日の自動処理: 最終実行 12/9 07:00（失敗: sale_notify:SERVER_MISCONFIG）');
  assert.equal(failed.alert, true);
  const stale = describeHeartbeat({ last_run_at: '2026-12-05T22:00:00.000Z', last_result: { ok: true } }, now);
  assert.equal(stale.status, 'stale');
  assert.match(stale.detail, /^3日以上動いていません/);
  assert.equal(describeHeartbeat(null, now).status, 'unknown');
});

// ---------------- レビュー P3: L-7・T-9 ----------------
import { salesSeenAt } from '../public/js/lib/sale.js';
import { todayJst } from '../public/js/lib/date.js';

test('[L-7] salesSeenAt: 読み込み時刻と、読み込んだセールの created_at の新しい方（端末の時計の遅れを補う）', () => {
  const prices = [
    { kind: 'sale', created_at: '2026-12-09T01:00:00.000Z' },
    { kind: 'regular', created_at: '2026-12-09T09:00:00.000Z' },
    { kind: 'sale', created_at: '2026-12-09T02:00:00+00:00' },
  ];
  assert.equal(salesSeenAt(prices, '2026-12-09T03:00:00.000Z'), '2026-12-09T03:00:00.000Z');
  assert.equal(salesSeenAt(prices, '2026-12-09T01:30:00.000Z'), '2026-12-09T02:00:00.000Z');
  assert.equal(salesSeenAt([], null), undefined);
  assert.equal(salesSeenAt(prices, null), '2026-12-09T02:00:00.000Z');
});

test('[T-9] JST の日付境界（14:59Z / 15:00Z）で一覧・未読が切り替わる', () => {
  const products = [{ id: 'p1', name: '牛乳', quantity: 1000, unit: 'ml' }];
  const stores = [{ id: 'A', name: 'A店' }];
  const prices = [
    { id: 'e', kind: 'sale', product_id: 'p1', store_id: 'A', price_incl_tax: 180, sale_start: '2026-12-09', sale_end: '2026-12-09', created_by: 'x', created_at: '2026-12-08T10:00:00Z' },
    { id: 'n', kind: 'sale', product_id: 'p1', store_id: 'A', price_incl_tax: 170, sale_start: '2026-12-10', sale_end: '2026-12-10', created_by: 'x', created_at: '2026-12-08T10:00:00Z' },
  ];
  const at = (iso) => {
    const today = todayJst(new Date(iso));
    const opts = { lastSeenAt: '2026-12-01T00:00:00Z', myUserId: 'me', today };
    return {
      active: saleListRows({ prices, products, stores, ...opts }).map((r) => r.sale.id),
      upcoming: saleListRows({ prices, products, stores, ...opts, tab: 'upcoming' }).map((r) => r.sale.id),
      unseen: unseenCount(prices, opts),
    };
  };
  assert.deepEqual(at('2026-12-09T14:59:59.999Z'), { active: ['e'], upcoming: ['n'], unseen: 2 }); // 12/9 23:59 JST
  assert.deepEqual(at('2026-12-09T15:00:00.000Z'), { active: ['n'], upcoming: [], unseen: 1 }); // 12/10 0:00 JST（e は終了）
});
