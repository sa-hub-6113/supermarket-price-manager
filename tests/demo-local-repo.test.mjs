// デモ版の localRepo: P1 の repo（Supabase の SQL）と同じ結果になること。localStorage はモック。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLocalRepo, DB_KEY, DB_VERSION } from '../public/js/demo/local-repo.js';
import { createSeed, DEMO_USER } from '../public/js/demo/sample-data.js';
import { createStore } from '../public/js/storage.js';
import { createState } from '../public/js/state.js';
import { compareProducts, rankStoreRows, effectiveRows, productBest } from '../public/js/lib/compare.js';
import { validateSavePricesPayload, validateProduct } from '../public/js/lib/validate.js';
import { nameKey } from '../public/js/lib/normalize.js';
import { createSampleScanner, sampleRawResult, buildSamplePrompt } from '../public/js/demo/sample-scanner.js';
import { createFakeAuth } from '../public/js/demo/fake-auth.js';
import { toReviewItems, buildSavePlan } from '../public/js/lib/scan-review.js';
import { SYSTEM_PROMPT, schemaInstruction } from '../public/js/lib/scan-prompt.js';

const NOW = new Date('2026-12-09T03:00:00.000Z');
const TODAY = '2026-12-09';

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}
let n = 0;
const seqUuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
function emptySeed() {
  return ({ now, uuid }) => ({
    version: DB_VERSION, me: DEMO_USER.id, family: { id: uuid(), name: 'デモ家族' },
    members: [{ user_id: DEMO_USER.id, email: DEMO_USER.email, display_name: 'デモ', role: 'owner', created_at: now.toISOString() }],
    allowed: [{ email: DEMO_USER.email, role: 'owner', created_at: now.toISOString() }],
    stores: [], products: [], aliases: [], prices: [],
  });
}
function makeRepo({ seed = emptySeed(), backend = memStorage(), now = () => NOW } = {}) {
  const storage = createStore('local', { prefix: 'spm-demo:', backend });
  return { repo: createLocalRepo({ storage, seed, now, uuid: seqUuid }), backend };
}
const np = (name, extra = {}) => {
  const v = validateProduct({ name, ...extra });
  assert.ok(v.ok, JSON.stringify(v.errors));
  return { name: v.value.name, name_key: v.value.name_key, quantity: v.value.quantity, unit: v.value.unit, is_per_100g: v.value.is_per_100g, brand: v.value.brand, category: v.value.category };
};
async function save(repo, storeId, items, source = 'manual') {
  const v = validateSavePricesPayload({ store_id: storeId, source, items });
  assert.ok(v.ok, JSON.stringify(v.errors));
  return repo.savePrices(v.value);
}
const item = (extra) => ({ product_id: null, new_product: null, alias_key: null, kind: 'regular', price_incl_tax: 100, observed_on: TODAY, ...extra });

test('初回はサンプルデータ（店舗 3・商品 10・量り売り精肉・セール）を投入し、接頭辞付きキーに保存', async () => {
  const backend = memStorage();
  const storage = createStore('local', { prefix: 'spm-demo:', backend });
  const repo = createLocalRepo({ storage, seed: createSeed, now: () => NOW });
  const stores = await repo.listStores();
  const products = await repo.listProducts();
  const prices = await repo.listPrices(TODAY);
  assert.equal(stores.length, 3);
  assert.equal(products.length, 10);
  assert.ok(products.some((p) => p.is_per_100g && p.category === '精肉'));
  assert.ok(prices.some((p) => p.kind === 'sale' && p.sale_start <= TODAY && p.sale_end >= TODAY));
  assert.ok(prices.some((p) => p.kind === 'sale' && p.sale_start > TODAY)); // 開催予定
  assert.ok(backend.m.has(`spm-demo:${DB_KEY}`));
  assert.deepEqual([...backend.m.keys()].filter((k) => !k.startsWith('spm-demo:')), []);
  const me = await repo.getMembership(DEMO_USER.id);
  assert.equal(me.role, 'owner');
  // 2 回目は保存済みを読む（再投入しない）
  const repo2 = createLocalRepo({ storage, seed: () => { throw new Error('seed again'); }, now: () => NOW });
  assert.equal((await repo2.listProducts()).length, 10);
  // listPrices は終了済みセールを除く
  assert.ok((await repo.listPrices('2099-01-01')).every((p) => p.kind === 'regular'));
});

test('サンプルの商品 ID・店舗 ID は UUID（validateSavePricesPayload を通る）', async () => {
  const { repo } = makeRepo({ seed: createSeed });
  const [s] = await repo.listStores();
  const [p] = await repo.listProducts();
  assert.equal(validateSavePricesPayload({ store_id: s.id, items: [item({ product_id: p.id })] }).ok, true);
});

test('CRUD: 店舗の作成・同名エラー・更新・削除（価格も削除）', async () => {
  const { repo } = makeRepo();
  const a = await repo.createStore({ name: 'Aスーパー', sort_order: 1 });
  const b = await repo.createStore({ name: 'Bマート', sort_order: 0 });
  assert.deepEqual((await repo.listStores()).map((s) => s.name), ['Bマート', 'Aスーパー']);
  await assert.rejects(repo.createStore({ name: 'Aスーパー' }), (e) => e.code === '23505' && e.userMessage === '同じ名前の店舗が既にあります');
  await repo.updateStore(a.id, { name: 'Aスーパー駅前' });
  assert.equal((await repo.listStores())[1].name, 'Aスーパー駅前');
  await save(repo, a.id, [item({ new_product: np('牛乳', { quantity: 1, unit: 'L' }), price_incl_tax: 258 })]);
  await repo.deleteStore(a.id);
  assert.equal((await repo.listPrices(TODAY)).length, 0);
  assert.equal((await repo.listStores()).length, 1);
  assert.equal(b.created_by, DEMO_USER.id);
});

test('save_prices: 同名・内容量違いは別商品、同一リクエスト内の同名同サイズは 1 件（rls_check 4 と同じ）', async () => {
  const { repo } = makeRepo();
  const s = await repo.createStore({ name: 'A' });
  const r = await save(repo, s.id, [
    item({ new_product: np('テスト牛乳', { quantity: 1000, unit: 'ml' }), price_incl_tax: 258 }),
    item({ new_product: np('テスト牛乳', { quantity: 500, unit: 'ml' }), price_incl_tax: 138 }),
    item({ new_product: { ...np('テスト牛乳', { quantity: 1000, unit: 'ml' }) }, kind: 'sale', price_incl_tax: 228, sale_start: '2026-12-10', sale_end: '2026-12-12' }),
    item({ new_product: np('テスト鶏むね', { isPer100g: true }), price_incl_tax: 63 }),
  ]);
  assert.deepEqual(r, { saved: 4, products_created: 3, skipped_duplicates: 0 });
  // 通常価格は upsert、同一セールは重複スキップ
  const [p1000] = (await repo.listProducts()).filter((p) => p.quantity === 1000);
  const r2 = await save(repo, s.id, [
    item({ product_id: p1000.id, price_incl_tax: 248 }),
    item({ product_id: p1000.id, kind: 'sale', price_incl_tax: 228, sale_start: '2026-12-10', sale_end: '2026-12-12' }),
  ], 'tag');
  assert.deepEqual(r2, { saved: 1, products_created: 0, skipped_duplicates: 1 });
  const regs = (await repo.listPrices(TODAY)).filter((p) => p.product_id === p1000.id && p.kind === 'regular');
  assert.equal(regs.length, 1);
  assert.equal(regs[0].price_incl_tax, 248);
  assert.equal(regs[0].source, 'tag');
});

test('save_prices: 失敗したら全件ロールバック（1 トランザクション）・存在しない店舗は P0002', async () => {
  const { repo } = makeRepo();
  const s = await repo.createStore({ name: 'A' });
  await assert.rejects(repo.savePrices({ store_id: seqUuid(), source: 'manual', items: [item({ new_product: np('x') })] }), (e) => e.code === 'P0002');
  await assert.rejects(repo.savePrices({ store_id: s.id, source: 'manual', items: [
    item({ new_product: np('ok') }),
    item({ new_product: np('bad'), kind: 'sale', sale_start: '2026-12-10', sale_end: '2026-12-01' }),
  ] }), (e) => e.code === '23514');
  assert.equal((await repo.listProducts()).length, 0);
  assert.equal((await repo.listPrices(TODAY)).length, 0);
});

test('別名学習（alias_key）と別名の削除', async () => {
  const { repo } = makeRepo();
  const s = await repo.createStore({ name: 'A' });
  await save(repo, s.id, [item({ new_product: np('たまご', { quantity: 10, unit: '個' }) })]);
  const [egg] = await repo.listProducts();
  await save(repo, s.id, [item({ product_id: egg.id, alias_key: nameKey('新鮮たまご') }), item({ product_id: egg.id, alias_key: nameKey('新鮮たまご') })]);
  const aliases = await repo.listAliases();
  assert.equal(aliases.length, 1);
  assert.equal(aliases[0].alias_key, nameKey('新鮮たまご'));
  await repo.deleteAlias(aliases[0].id);
  assert.equal((await repo.listAliases()).length, 0);
});

test('商品の更新（同一性の一意制約）・削除（価格・別名も削除）・件数', async () => {
  const { repo } = makeRepo();
  const s = await repo.createStore({ name: 'A' });
  await save(repo, s.id, [
    item({ new_product: np('牛乳', { quantity: 1000, unit: 'ml' }) }),
    item({ new_product: np('牛乳', { quantity: 500, unit: 'ml' }) }),
  ]);
  const [p500, p1000] = await repo.listProducts(); // name_key → quantity 順
  assert.equal(p500.quantity, 500);
  await assert.rejects(repo.updateProduct(p500.id, { quantity: 1000 }), (e) => e.userMessage === '同じ名前・内容量の商品が既にあります');
  await repo.updateProduct(p500.id, { quantity: 900, category: '乳製品' });
  assert.equal((await repo.listProducts()).find((p) => p.id === p500.id).category, '乳製品');
  assert.equal(await repo.countPricesForProduct(p1000.id), 1);
  await repo.deleteProduct(p1000.id);
  assert.equal(await repo.countPricesForProduct(p1000.id), 0);
  assert.equal((await repo.listProducts()).length, 1);
});

test('mergeProducts: 価格・別名の付け替え、通常価格の衝突は新しい方、統合元の name_key は別名に', async () => {
  let t = NOW.getTime();
  const { repo } = makeRepo({ now: () => new Date((t += 1000)) });
  const a = await repo.createStore({ name: 'A' });
  const b = await repo.createStore({ name: 'B' });
  await save(repo, a.id, [item({ new_product: np('ぎゅうにゅう', { quantity: 1000, unit: 'ml' }), price_incl_tax: 250 })]);
  await save(repo, a.id, [item({ new_product: np('牛乳', { quantity: 1000, unit: 'ml' }), price_incl_tax: 240 })]); // 新しい
  const prods = await repo.listProducts();
  const src = prods.find((p) => p.name === 'ぎゅうにゅう');
  const tgt = prods.find((p) => p.name === '牛乳');
  await save(repo, b.id, [item({ product_id: src.id, price_incl_tax: 230 })]);
  await repo.mergeProducts(src.id, tgt.id);
  const prices = await repo.listPrices(TODAY);
  assert.deepEqual(prices.map((p) => [p.store_id, p.product_id, p.price_incl_tax]).sort(), [[a.id, tgt.id, 240], [b.id, tgt.id, 230]].sort());
  assert.deepEqual((await repo.listAliases()).map((x) => [x.product_id, x.alias_key]), [[tgt.id, src.name_key]]);
  await assert.rejects(repo.mergeProducts(tgt.id, tgt.id), (e) => e.code === '22023');
});

test('価格の取得・更新（セールの重複は 23505）・削除', async () => {
  const { repo } = makeRepo();
  const s = await repo.createStore({ name: 'A' });
  await save(repo, s.id, [
    item({ new_product: np('x'), kind: 'sale', price_incl_tax: 100, sale_start: TODAY, sale_end: TODAY }),
    item({ new_product: np('x'), kind: 'sale', price_incl_tax: 90, sale_start: TODAY, sale_end: TODAY }),
  ]);
  const [p1, p2] = await repo.listPrices(TODAY);
  await assert.rejects(repo.updatePrice(p2.id, { price_incl_tax: p1.price_incl_tax }), (e) => e.code === '23505');
  await repo.updatePrice(p2.id, { price_incl_tax: 80 });
  assert.equal((await repo.getPrice(p2.id)).price_incl_tax, 80);
  await repo.deletePrice(p1.id);
  assert.equal(await repo.getPrice(p1.id), null);
  assert.equal((await repo.listPricesForProducts([p2.product_id])).length, 1);
});

test('比較: localRepo 経由のデータで P1 の compare と同じ結果（牛乳 1L/500ml の 100ml 単価、量り売りと 2kg パック、セール上書き）', async () => {
  const { repo } = makeRepo();
  const a = await repo.createStore({ name: 'A' });
  const b = await repo.createStore({ name: 'B' });
  await save(repo, a.id, [
    item({ new_product: np('牛乳', { quantity: 1, unit: 'L', category: '乳製品' }), price_incl_tax: 258 }),
    item({ new_product: np('牛乳', { quantity: 500, unit: 'ml', category: '乳製品' }), price_incl_tax: 138 }),
    item({ new_product: np('鶏むね肉', { isPer100g: true, category: '精肉' }), price_incl_tax: 63 }),
    item({ new_product: np('鶏むね肉 2kg', { quantity: 2, unit: 'kg', category: '精肉' }), price_incl_tax: 1180 }),
  ]);
  const prods = await repo.listProducts();
  const milk1 = prods.find((p) => p.quantity === 1000);
  await save(repo, b.id, [
    item({ product_id: milk1.id, price_incl_tax: 268 }),
    item({ product_id: milk1.id, kind: 'sale', price_incl_tax: 228, sale_start: '2026-12-08', sale_end: '2026-12-10' }),
  ]);
  const state = createState(repo, { now: () => NOW });
  await state.reload();
  const ranked = rankStoreRows(effectiveRows(state.pricesOf(milk1.id), TODAY), milk1);
  assert.deepEqual(ranked.map((r) => [r.storeId, r.effective, r.isSale, r.cheapest]), [[b.id, 228, true, true], [a.id, 258, false, false]]);
  assert.equal(productBest(milk1, state.pricesOf(milk1.id), TODAY).unitPrice.value, 22.8);
  const cmp = compareProducts(state.data.products, state.pricesByProduct(), TODAY);
  const vol = cmp.groups.find((g) => g.dim === 'volume');
  assert.deepEqual(vol.rows.map((r) => [r.product.quantity, r.unitPrice.value]), [[1000, 22.8], [500, 27.6]]);
  const mass = cmp.groups.find((g) => g.dim === 'mass');
  assert.deepEqual(mass.rows.map((r) => [r.product.is_per_100g, r.unitPrice.value]), [[false, 59], [true, 63]]);
  const noSale = compareProducts(state.data.products, state.pricesByProduct(), TODAY, { includeSale: false });
  assert.equal(noSale.groups.find((g) => g.dim === 'volume').rows[0].unitPrice.value, 25.8);
});

test('家族管理: 表示名変更、許可メールの追加（重複は 23505）・削除で所属も消える、owner は削除不可', async () => {
  const { repo } = makeRepo({ seed: createSeed });
  await repo.updateDisplayName('  たろう ');
  assert.equal((await repo.getMembership(DEMO_USER.id)).display_name, 'たろう');
  await assert.rejects(repo.updateDisplayName(''), (e) => e.code === '22023');
  await repo.addAllowedEmail('New@Example.com');
  await assert.rejects(repo.addAllowedEmail('new@example.com'), (e) => e.userMessage === 'このメールアドレスは既に登録されています');
  assert.ok((await repo.listAllowedEmails()).some((a) => a.email === 'new@example.com'));
  await repo.deleteAllowedEmail('hanako@example.com');
  assert.ok(!(await repo.listMembers()).some((m) => m.email === 'hanako@example.com'));
  await repo.deleteAllowedEmail(DEMO_USER.email);
  assert.ok((await repo.listAllowedEmails()).some((a) => a.email === DEMO_USER.email));
});

test('reset でサンプルデータに戻る', async () => {
  const { repo } = makeRepo({ seed: createSeed });
  const [p] = await repo.listProducts();
  await repo.deleteProduct(p.id);
  assert.equal((await repo.listProducts()).length, 9);
  repo.reset();
  assert.equal((await repo.listProducts()).length, 10);
});

test('localStorage が例外を投げてもメモリで動く', async () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() {} };
  const storage = createStore('local', { prefix: 'spm-demo:', backend: broken });
  const repo = createLocalRepo({ storage, seed: createSeed, now: () => NOW });
  const s = await repo.createStore({ name: '新しい店' });
  assert.ok((await repo.listStores()).some((x) => x.id === s.id));
});

test('fakeAuth: 常にログイン済み・通信しない', async () => {
  const a = createFakeAuth({ user: DEMO_USER });
  assert.equal(a.getSession().user.id, DEMO_USER.id);
  assert.equal(await a.getAccessToken(), 'demo');
  assert.deepEqual(a.consumeRedirect(), { handled: false, error: null });
  assert.equal((await a.sendLoginEmail('x@example.com')).ok, false);
});

test('sample scanner: window.claude が無ければ利用不可、サンプル結果は本番と同じ parse を通り確認画面→登録できる', async () => {
  const s = createSampleScanner({ getClaude: () => null });
  const st = await s.status();
  assert.equal(st.available, false);
  assert.equal(st.code, 'SAMPLE_UNAVAILABLE');
  await assert.rejects(s.scan({ mode: 'tag', image: { blob: {} }, today: TODAY }), (e) => e.code === 'SAMPLE_UNAVAILABLE' && !e.retryable);
  const result = s.sampleResult('tag', TODAY);
  assert.equal(result.items.length, sampleRawResult(TODAY).items.length);
  const pack = result.items.find((i) => i.packWeightG === 312);
  assert.equal(pack.packPriceInclTax, 468);

  const { repo } = makeRepo({ seed: createSeed });
  const state = createState(repo, { now: () => NOW });
  await state.reload();
  const items = toReviewItems(result, { products: state.data.products, aliases: state.data.aliases });
  const chicken = items.find((i) => i.name === '国産若鶏むね肉');
  assert.equal(chicken.priceInclTax, 150);
  assert.ok(chicken.productId); // 量り売りの精肉に自動で紐づく
  assert.ok(items.find((i) => i.name === '新鮮たまご').productId); // 別名一致
  const plan = buildSavePlan(items, { storeId: state.data.stores[0].id, products: state.data.products, prices: state.data.prices, today: TODAY });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  const r = await repo.savePrices(plan.payload);
  assert.equal(r.saved + r.skipped_duplicates, plan.payload.items.length);
});

test('sample scanner: sample.json を本番と同じプロンプト・画像・quick で呼び、同じ検証を通す', async () => {
  const calls = [];
  const claude = {
    async use(name) {
      assert.equal(name, 'sample');
      return {
        async limits() { return { images: true }; },
        async json(input, opts) {
          calls.push({ input, opts });
          return { image_kind: 'price_tag', items: [{ name: '牛乳', price_incl_tax: 238, quantity: 1, unit: 'L', is_sale: false, confidence: 0.9 }] };
        },
      };
    },
  };
  const s = createSampleScanner({ getClaude: () => claude });
  assert.deepEqual(await s.status(), { available: true });
  assert.equal(s.camera, false);
  const blob = { size: 1 };
  const r = await s.scan({ mode: 'tag', image: { blob }, today: TODAY });
  assert.equal(r.result.items[0].quantity, 1000);
  assert.equal(r.usage, null);
  assert.equal(calls[0].opts.images[0], blob);
  assert.equal(calls[0].opts.modelTier, 'quick');
  assert.equal(calls[0].input, buildSamplePrompt('tag', TODAY));
  assert.ok(calls[0].input.startsWith(SYSTEM_PROMPT));
  assert.ok(calls[0].input.endsWith(schemaInstruction()));
  // 文字列で返っても同じ
  const s2 = createSampleScanner({ getClaude: () => ({ use: async () => ({ limits: async () => ({ images: true }), json: async () => '```json\n{"image_kind":"other","items":[]}\n```' }) }) });
  await assert.rejects(s2.scan({ mode: 'tag', image: { blob }, today: TODAY }), (e) => e.code === 'IMAGE_UNREADABLE');
});

test('sample scanner: images 不可・not_granted は機能を隠す、rate_limited は再試行させない', async () => {
  const noImg = createSampleScanner({ getClaude: () => ({ use: async () => ({ limits: async () => ({ images: false }) }) }) });
  assert.equal((await noImg.status()).code, 'SAMPLE_NO_IMAGES');
  const useDenied = createSampleScanner({ getClaude: () => ({ use: async () => { throw Object.assign(new Error('x'), { code: 'not_granted' }); } }) });
  assert.equal((await useDenied.status()).code, 'SAMPLE_NOT_GRANTED');
  const limitsFail = createSampleScanner({ getClaude: () => ({ use: async () => ({ limits: async () => { throw new Error('x'); } }) }) });
  assert.equal((await limitsFail.status()).code, 'SAMPLE_UNAVAILABLE');
  const nullSample = createSampleScanner({ getClaude: () => ({ use: async () => null }) });
  assert.equal((await nullSample.status()).code, 'SAMPLE_UNAVAILABLE');

  const denied = createSampleScanner({ getClaude: () => ({ use: async () => ({ limits: async () => ({ images: true }), json: async () => { throw Object.assign(new Error('x'), { code: 'not_granted' }); } }) }) });
  await assert.rejects(denied.scan({ mode: 'tag', image: { blob: {} }, today: TODAY }), (e) => e.code === 'SAMPLE_NOT_GRANTED');
  assert.equal((await denied.status()).available, false); // 以後は隠す
  let n429 = 0;
  const limited = createSampleScanner({ getClaude: () => ({ use: async () => ({ limits: async () => ({ images: true }), json: async () => { n429++; throw Object.assign(new Error('x'), { code: 'rate_limited' }); } }) }) });
  await assert.rejects(limited.scan({ mode: 'tag', image: { blob: {} }, today: TODAY }), (e) => e.code === 'SAMPLE_RATE_LIMITED' && e.retryable === false);
  assert.equal(n429, 1);
  const other = createSampleScanner({ getClaude: () => ({ use: async () => ({ limits: async () => ({ images: true }), json: async () => { throw Object.assign(new Error('x'), { code: 'internal' }); } }) }) });
  await assert.rejects(other.scan({ mode: 'tag', image: { blob: {} }, today: TODAY }), (e) => e.code === 'SAMPLE_FAILED' && e.retryable);
});

// ---------------- P3: セール・稼働状況・チラシ ----------------
import { unseenCount, saleListRows } from '../public/js/lib/sale.js';
import { heartbeatStatus } from '../public/js/lib/heartbeat.js';
import { sampleFlyerRawResult } from '../public/js/demo/sample-scanner.js';
import { mergeFlyerResults } from '../public/js/lib/flyer.js';

test('[P3] サンプルデータ: 起動直後に開催中セールと新着（ハナコの登録）があり、自分の登録は新着にしない', async () => {
  const { repo } = makeRepo({ seed: createSeed });
  const state = createState(repo, { now: () => NOW, heartbeat: true });
  await state.reload();
  const me = state.data.members.find((m) => m.user_id === DEMO_USER.id);
  const opts = { lastSeenAt: me.last_seen_sales_at, myUserId: DEMO_USER.id, today: TODAY };
  const n = unseenCount(state.data.prices, opts);
  assert.ok(n >= 3, `新着 ${n}`);
  const active = saleListRows({ prices: state.data.prices, products: state.data.products, stores: state.data.stores, today: TODAY, ...opts });
  assert.ok(active.length >= 5);
  assert.ok(active.some((r) => r.unseen) && active.some((r) => !r.unseen));
  assert.ok(active.some((r) => r.lowest));
  assert.ok(active.some((r) => r.discount > 0));
  assert.ok(saleListRows({ prices: state.data.prices, products: state.data.products, stores: state.data.stores, today: TODAY, tab: 'upcoming', ...opts }).length >= 2);
  // 稼働状況（デモ用の値）は直近の 07:00 JST で成功
  assert.equal(heartbeatStatus(state.data.heartbeat, NOW), 'ok');
  assert.equal(state.data.heartbeat.last_run_at, '2026-12-08T22:00:00.000Z'); // 12/9 12:00 JST の直近の 07:00
});

test('[P3] markSalesSeen で新着が 0 になる（rpc/mark_sales_seen と同じ）', async () => {
  let t = NOW.getTime();
  const { repo } = makeRepo({ seed: createSeed, now: () => new Date(t) });
  const state = createState(repo, { now: () => NOW });
  await state.reload();
  const count = () => {
    const me = state.data.members.find((m) => m.user_id === DEMO_USER.id);
    return unseenCount(state.data.prices, { lastSeenAt: me.last_seen_sales_at, myUserId: DEMO_USER.id, today: TODAY });
  };
  assert.ok(count() > 0);
  t += 1000;
  await repo.markSalesSeen();
  await state.reload(['members']);
  assert.equal(count(), 0);
});

test('[P3] 古い版（v1）の保存データは作り直す（新しいサンプルのセールを入れる）', async () => {
  const backend = memStorage();
  backend.setItem(`spm-demo:${DB_KEY}`, JSON.stringify({ version: 1, me: DEMO_USER.id, stores: [], products: [], prices: [], members: [], allowed: [], aliases: [] }));
  const storage = createStore('local', { prefix: 'spm-demo:', backend });
  const repo = createLocalRepo({ storage, seed: createSeed, now: () => NOW });
  assert.equal((await repo.listStores()).length, 3);
});

test('[P3] サンプルのチラシ（上半分＋下半分）: マージ → 確認 → 登録 → 開催中のセール一覧に出る', async () => {
  const { repo } = makeRepo({ seed: createSeed });
  const state = createState(repo, { now: () => NOW });
  await state.reload();
  const s = createSampleScanner({ getClaude: () => null });
  const top = { ...s.sampleResult('flyer', TODAY, 1), parts: 1 };
  const bottom = s.sampleResult('flyer', TODAY, 2);
  assert.equal(top.items.length, sampleFlyerRawResult(TODAY, 1).items.length);
  const m = mergeFlyerResults(top, bottom);
  assert.equal(m.merged, 2);
  assert.equal(m.suspects, 1);
  const items = toReviewItems(m.result, { mode: 'flyer', products: state.data.products, aliases: state.data.aliases });
  assert.ok(items.every((x) => x.kind === 'sale' && x.saleStart === TODAY));
  assert.ok(items.find((x) => x.name === 'たまご').productId); // 既存商品へ自動で紐づく
  const storeB = state.data.stores.find((x) => x.name === 'Bマート').id;
  const plan = buildSavePlan(items, { storeId: storeB, mode: 'flyer', products: state.data.products, prices: state.data.prices, today: TODAY });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  const r = await repo.savePrices(plan.payload);
  assert.equal(r.saved + r.skipped_duplicates + plan.updates.length, items.length);
  assert.equal(r.skipped_duplicates, 1); // 絹豆腐 48円（本日限り）は登録済みのセールと同じ
  await state.reload(['products', 'prices']);
  const rows = saleListRows({ prices: state.data.prices, products: state.data.products, stores: state.data.stores, today: TODAY, myUserId: DEMO_USER.id });
  assert.ok(rows.some((x) => x.product.name === 'サラダ油' && x.storeName === 'Bマート'));
  assert.ok(state.data.prices.filter((p) => p.source === 'flyer').length >= r.saved);
});

test('[P3] sample scanner（チラシ）: sample(...) を default で呼び {text, truncated} を使う。切れていても読めた分を返す', async () => {
  const calls = [];
  const full = JSON.stringify({ image_kind: 'flyer', period_start: TODAY, period_end: TODAY, items: [{ name: '白菜', price_incl_tax: 198, is_sale: true, confidence: 0.9 }, { name: '大根', price_incl_tax: 128, is_sale: true, confidence: 0.9 }] });
  let reply = { text: full, truncated: false };
  const fn = async (input, opts) => { calls.push({ input, opts }); return reply; };
  fn.limits = async () => ({ images: true });
  fn.json = async () => { throw new Error('json は使わない'); };
  const s = createSampleScanner({ getClaude: () => ({ use: async () => fn }) });
  const blob = { size: 1 };
  const r = await s.scan({ mode: 'flyer', image: { blob }, today: TODAY });
  assert.equal(r.result.items.length, 2);
  assert.equal(r.result.truncated, false);
  assert.equal(calls[0].opts.modelTier, 'default');
  assert.equal(calls[0].opts.images[0], blob);
  assert.equal(calls[0].input, buildSamplePrompt('flyer', TODAY));
  reply = { text: full.slice(0, full.indexOf('大根') + 1), truncated: true };
  const r2 = await s.scan({ mode: 'flyer', image: { blob }, today: TODAY });
  assert.deepEqual(r2.result.items.map((x) => x.name), ['白菜']);
  assert.equal(r2.result.truncated, true);
  reply = { text: '{"image_kind":"flyer","items":[{"na', truncated: true };
  await assert.rejects(s.scan({ mode: 'flyer', image: { blob }, today: TODAY }), (e) => e.code === 'GEMINI_TRUNCATED');
  // 値札は従来どおり sample.json（quick）
  const tagCalls = [];
  const fn2 = async () => { throw new Error('使わない'); };
  fn2.limits = async () => ({ images: true });
  fn2.json = async (input, opts) => { tagCalls.push(opts); return { image_kind: 'price_tag', items: [{ name: '牛乳', price_incl_tax: 198, is_sale: false, confidence: 0.9 }] }; };
  const s2 = createSampleScanner({ getClaude: () => ({ use: async () => fn2 }) });
  await s2.scan({ mode: 'tag', image: { blob }, today: TODAY });
  assert.equal(tagCalls[0].modelTier, 'quick');
  // sample が関数でない（json だけ）環境ではチラシも sample.json（default）
  const jsonOnly = { limits: async () => ({ images: true }), json: async (i, o) => { tagCalls.push(o); return JSON.parse(full); } };
  const s3 = createSampleScanner({ getClaude: () => ({ use: async () => jsonOnly }) });
  assert.equal((await s3.scan({ mode: 'flyer', image: { blob }, today: TODAY })).result.items.length, 2);
  assert.equal(tagCalls[1].modelTier, 'default');
});

test('[L-7] markSalesSeen(seenAt): 読み込んだ時点まで既読。それ以降に登録されたセールは未読のまま。時刻は戻さず、未来は今に切り詰め', async () => {
  let t = NOW.getTime();
  const { repo } = makeRepo({ seed: createSeed, now: () => new Date(t) });
  const me = async () => (await repo.listMembers()).find((m) => m.user_id === DEMO_USER.id).last_seen_sales_at;
  await repo.markSalesSeen('2026-12-09T02:00:00.000Z');
  assert.equal(await me(), '2026-12-09T02:00:00.000Z');
  await repo.markSalesSeen('2026-12-01T00:00:00.000Z');
  assert.equal(await me(), '2026-12-09T02:00:00.000Z');
  await repo.markSalesSeen('2030-01-01T00:00:00.000Z');
  assert.equal(await me(), NOW.toISOString());
  t += 60_000;
  await repo.markSalesSeen();
  assert.equal(await me(), new Date(t).toISOString());
});
