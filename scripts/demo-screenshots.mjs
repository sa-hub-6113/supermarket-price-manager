// デモ版（public/demo.html）をブラウザで開いて主要画面のスクリーンショットを撮り、コンソールエラーが無いことを確かめる。
// P3: セール一覧・チラシ取込（sample なし／sample あり／出力が途中で切れた場合／値札モードでチラシ）・通知設定の案内、
// 本番 index.html がログイン画面まで起動することも確認する。
// 依存追加なしで動かすため、Playwright はこのリポジトリの依存ではなく、環境にあるものを使う:
//   PLAYWRIGHT_MODULE=/opt/npm-tools/node_modules/playwright CHROME=/usr/bin/google-chrome node scripts/demo-screenshots.mjs [出力先]
// artifact の制約を模して、静的サーバー以外への通信はすべて遮断し、Service Worker が登録されないことも確認する。
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const outDir = process.argv[2] || '/tmp/demo-shots';
const pwPath = process.env.PLAYWRIGHT_MODULE || 'playwright';
const { chromium } = await import(pwPath.startsWith('/') ? pathToFileURL(join(pwPath, 'index.mjs')).href : pwPath);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.json': 'application/json' };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  try {
    const body = await readFile(join(root, p === '/' ? 'demo.html' : p));
    res.writeHead(200, { 'Content-Type': TYPES[extname(p)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
await mkdir(outDir, { recursive: true });

// 小さなテスト画像（PNG 1x1 を 1 枚。読み取り処理は canvas で JPEG に変換する）
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC', 'base64');

const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const results = [];

async function scenario(name, { claude = null, path = '/demo.html', ready = '.product-list .row' } = {}, steps) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
  const page = await context.newPage();
  const errors = [];
  const blocked = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await context.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(origin) || u.startsWith('blob:') || u.startsWith('data:')) return route.continue();
    blocked.push(u);
    return route.abort();
  });
  // ダイアログ（alert/confirm/prompt）は artifact で使えないので、出たらエラー扱い
  page.on('dialog', (d) => { errors.push(`native dialog: ${d.type()}`); d.dismiss(); });
  if (claude) await page.addInitScript(claude);
  const shot = async (file) => {
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(outDir, file), fullPage: true });
  };
  await page.goto(`${origin}${path}`);
  await page.waitForSelector(ready);
  try {
    await steps(page, shot);
  } catch (e) {
    await page.screenshot({ path: join(outDir, `FAILED-${name}.png`), fullPage: true });
    console.log(`FAILED ${name}: ${e.message.split('\n')[0]}`);
    console.log(errors.join('\n'));
    console.log((await page.textContent('#app')).slice(0, 500));
    throw e;
  }
  const sw = await page.evaluate(async () => (navigator.serviceWorker ? (await navigator.serviceWorker.getRegistrations()).length : 0));
  results.push({ name, errors, blocked, serviceWorkers: sw });
  await context.close();
}

async function pickImage(page) {
  if (!(await page.inputValue('#scan-store'))) await page.selectOption('#scan-store', { index: 1 });
  await page.setInputFiles('#scan-pick', { name: 'tag.png', mimeType: 'image/png', buffer: PNG });
}

// 1. 主要画面（sample なし → サンプル結果で確認画面）
await scenario('main-screens-no-sample', {}, async (page, shot) => {
  await shot('01-products.png');
  await page.click('.product-list .row >> nth=0');
  await page.waitForSelector('.store-cards, .empty');
  await shot('02-product-detail.png');
  await page.goto(`${origin}/demo.html#/compare?category=${encodeURIComponent('乳製品')}`);
  await page.waitForSelector('.rank, .empty');
  await shot('03-unit-compare.png');
  await page.click('a.tab[href="#/prices/new"]');
  await page.waitForSelector('form.form');
  await shot('04-price-form.png');
  await page.click('a.tab[href="#/scan"]');
  await page.waitForSelector('text=サンプルの読み取り結果で試す');
  await shot('05-scan-unavailable.png');
  await page.click('text=サンプルの読み取り結果で試す');
  await page.waitForSelector('.review-item');
  await shot('06-scan-review-sample.png');
  // 確認画面から登録 → 商品一覧
  await page.click('.bottom-bar .btn.primary');
  await page.waitForSelector('.product-list .row');
  await page.waitForSelector('.toast.show');
  await shot('07-after-register.png');
  await page.click('a.tab[href="#/settings"]');
  await page.waitForSelector('text=デモデータをリセット');
  await shot('08-settings.png');
  await page.click('text=デモデータをリセット');
  await page.waitForSelector('dialog[open]');
  await shot('09-reset-dialog.png');
  await page.click('dialog .btn.danger');
  await page.waitForSelector('.product-list .row');
  await page.click('a.tab[href="#/settings"]');
  await page.click('a[href="#/family"]');
  await page.waitForSelector('text=許可メール');
  await shot('10-family.png');
  await page.click('a[href="#/settings"]');
  await page.click('a[href="#/stores"]');
  await page.waitForSelector('h1');
  await shot('11-stores.png');
});

// 2. sample が使える場合（window.claude のモック）: 画像を選んで読み取り → 確認画面
const fakeClaude = () => {
  window.claude = {
    async use(name) {
      if (name !== 'sample') return null;
      return {
        async limits() { return { images: true }; },
        async json(input, opts) {
          if (typeof input !== 'string' || !opts?.images?.length || !(opts.images[0] instanceof Blob) || opts.modelTier !== 'quick') throw Object.assign(new Error('bad call'), { code: 'invalid' });
          window.__sampleCalls = (window.__sampleCalls || 0) + 1;
          return {
            image_kind: 'price_tag', store_name: 'Bマート',
            items: [
              { name: '絹豆腐', price_incl_tax: 54, quantity: 300, unit: 'g', is_sale: true, sale_start: null, sale_end: null, conditions: '本日限り', confidence: 0.92 },
              { name: '国産若鶏むね肉', is_per_100g: true, price_excl_tax: 78, is_sale: false, confidence: 0.88 },
            ],
          };
        },
      };
    },
  };
};
await scenario('scan-with-sample', { claude: fakeClaude }, async (page, shot) => {
  await page.click('a.tab[href="#/scan"]');
  await page.waitForSelector('#scan-pick', { state: 'attached' });
  if (await page.$('label[for="scan-camera"]')) throw new Error('デモではカメラボタンを出さない');
  await page.selectOption('#scan-store', { label: 'Bマート' });
  await pickImage(page);
  await page.waitForSelector('.preview-img');
  await shot('12-scan-selected.png');
  await page.click('button:has-text("読み取る")');
  await page.waitForSelector('.review-item');
  await shot('13-scan-review-claude.png');
  const calls = await page.evaluate(() => window.__sampleCalls);
  if (calls !== 1) throw new Error(`sample.json の呼び出し回数 ${calls}`);
});

// 2b. 1 回目は失敗（再試行できるエラー）→「もう一度」で同じ写真を再送して成功（レビュー P2 M-3）
const flakyClaude = () => {
  let n = 0;
  window.claude = {
    async use() {
      return {
        async limits() { return { images: true }; },
        async json() {
          n++;
          if (n === 1) throw Object.assign(new Error('temporary'), { code: 'internal' });
          return { image_kind: 'price_tag', items: [{ name: 'バナナ', price_incl_tax: 178, is_sale: false, confidence: 0.9 }] };
        },
      };
    },
  };
};
await scenario('scan-retry', { claude: flakyClaude }, async (page, shot) => {
  await page.click('a.tab[href="#/scan"]');
  await pickImage(page);
  await page.click('button:has-text("読み取る")');
  await page.waitForSelector('.error-box button:has-text("もう一度")');
  await shot('17-scan-retry-error.png');
  await page.click('.error-box button:has-text("もう一度")');
  await page.waitForSelector('.review-item');
  await shot('18-scan-retry-success.png');
});

// 3. sample が not_granted → 機能を隠してサンプル結果へ
const deniedClaude = () => {
  window.claude = { async use() { return { async limits() { return { images: true }; }, async json() { throw Object.assign(new Error('no'), { code: 'not_granted' }); } }; } };
};
await scenario('scan-not-granted', { claude: deniedClaude }, async (page, shot) => {
  await page.click('a.tab[href="#/scan"]');
  await pickImage(page);
  await page.click('button:has-text("読み取る")');
  await page.waitForSelector('text=サンプルの読み取り結果で試す');
  await shot('14-scan-not-granted.png');
});

// 4. rate_limited → 再試行ボタンを出さない
const limitedClaude = () => {
  window.claude = { async use() { return { async limits() { return { images: true }; }, async json() { throw Object.assign(new Error('no'), { code: 'rate_limited' }); } }; } };
};
await scenario('scan-rate-limited', { claude: limitedClaude }, async (page, shot) => {
  await page.click('a.tab[href="#/scan"]');
  await pickImage(page);
  await page.click('button:has-text("読み取る")');
  await page.waitForSelector('.error-box');
  if (await page.$('.error-box button:has-text("もう一度")')) throw new Error('rate_limited で再試行ボタンが出ている');
  await shot('15-scan-rate-limited.png');
});

// 5. localStorage が使えない環境（例外）でもメモリで動く
const noStorage = () => {
  Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } });
  Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('denied', 'SecurityError'); } });
};
await scenario('no-storage', { claude: noStorage }, async (page, shot) => {
  await page.click('a.tab[href="#/settings"]');
  await page.waitForSelector('text=再読み込みすると最初の状態に戻ります');
  await shot('16-no-storage-settings.png');
});

// ---------------- P3 ----------------
async function expectText(page, sel, text) {
  const t = await page.textContent(sel);
  if (!t || !t.includes(text)) throw new Error(`${sel} に「${text}」がない: ${String(t).slice(0, 200)}`);
}

// 6. セール一覧: 起動直後に新着バッジ → 一覧で NEW 表示 → 既読になりバッジが消える
await scenario('sales-list', {}, async (page, shot) => {
  await page.waitForSelector('a.tab[href="#/sales"] .tab-badge');
  await page.waitForSelector('.banner.sale');
  await page.click('a.tab[href="#/sales"]');
  await page.waitForSelector('.sale-row');
  if (!(await page.$('.sale-row .badge.new'))) throw new Error('NEW バッジがない');
  if (!(await page.$('.sale-row .badge.best'))) throw new Error('最安バッジがない');
  await shot('20-sales-active.png');
  await page.waitForSelector('a.tab[href="#/sales"] .tab-badge', { state: 'detached' });
  await page.click('.seg-btn:has-text("開催予定")');
  await page.waitForSelector('.sale-row');
  await shot('21-sales-upcoming.png');
  await page.click('a.tab[href="#/products"]');
  await page.waitForSelector('.product-list .row');
  if (await page.$('.banner.sale')) throw new Error('既読後も新着バナーが出ている');
});

// 7. チラシ取込（sample なし）: サンプルの上半分 → 下半分を追加 → まとめて確認 → 登録 → セール一覧に反映
await scenario('flyer-no-sample', {}, async (page, shot) => {
  await page.click('a.tab[href="#/scan"]');
  await page.click('.seg-btn:has-text("チラシ")');
  await page.click('text=サンプルのチラシ（上半分）で試す');
  await page.waitForSelector('text=サンプルのチラシ（下半分）を追加');
  await shot('22-flyer-sample-part1.png');
  await page.click('text=サンプルのチラシ（下半分）を追加');
  await page.waitForSelector('.review-item');
  await page.waitForSelector('#review-period-start');
  const n = await page.$$eval('.review-item', (els) => els.length);
  if (n !== 13) throw new Error(`品目数 ${n}（8 + 7 − 重なり 2 = 13 のはず）`);
  await expectText(page, '#app', '重なっていた 2件をまとめました');
  await expectText(page, '#app', '別の価格でも読み取られています');
  if (!(await page.inputValue('#review-period-start'))) throw new Error('チラシ期間が入っていない');
  await shot('23-flyer-review.png');
  await page.click('.bottom-bar .btn.primary');
  await page.waitForSelector('.product-list .row');
  await page.waitForSelector('.toast.show');
  await page.click('a.tab[href="#/sales"]');
  await page.waitForSelector('.sale-row');
  await expectText(page, '.sale-list', 'サラダ油');
  await expectText(page, '.sale-list', '冷凍うどん');
  await shot('24-flyer-registered-sales.png');
});

// 8. チラシ取込（sample あり）: sample(...) を default で呼び、{text, truncated} を使う。2 枚読んで確認画面へ
const flyerClaude = () => {
  const part = (i) => (i === 1
    ? { image_kind: 'flyer', store_name: 'Cストア', period_start: null, period_end: null, items: [
      { name: 'りんご', price_incl_tax: 98, quantity: 1, unit: '個', is_sale: true, confidence: 0.9 },
      { name: 'みかん', price_incl_tax: 398, quantity: 1, unit: '袋', is_sale: true, confidence: 0.9 },
    ] }
    : { image_kind: 'flyer', items: [
      { name: 'みかん', price_incl_tax: 398, quantity: 1, unit: '袋', is_sale: true, confidence: 0.8 },
      { name: 'ぶどう', price_incl_tax: 498, is_sale: true, confidence: 0.9 },
    ] });
  const fn = async (input, opts) => {
    if (typeof input !== 'string' || !(opts?.images?.[0] instanceof Blob) || opts.modelTier !== 'default') throw Object.assign(new Error('bad call'), { code: 'invalid' });
    window.__flyerCalls = (window.__flyerCalls || 0) + 1;
    return { text: JSON.stringify(part(window.__flyerCalls)), truncated: false };
  };
  fn.limits = async () => ({ images: true });
  fn.json = async () => { throw Object.assign(new Error('json は使わない'), { code: 'invalid' }); };
  window.claude = { async use(name) { return name === 'sample' ? fn : null; } };
};
await scenario('flyer-with-sample', { claude: flyerClaude }, async (page, shot) => {
  await page.goto(`${origin}/demo.html#/scan?mode=flyer`);
  await page.waitForSelector('.seg-btn.active:has-text("チラシ")');
  await page.selectOption('#scan-store', { label: 'Cストア' });
  await pickImage(page);
  await page.waitForSelector('.size-warning'); // 8x8 の画像 → 小さすぎる警告
  await page.click('button:has-text("読み取る")');
  await page.waitForSelector('.flyer-draft');
  await page.waitForSelector('button:has-text("2枚目を読み取る")');
  if (!(await page.isDisabled('#scan-store'))) throw new Error('2 枚目は 1 枚目と同じ店舗に固定されるはず');
  await shot('25-flyer-claude-part1.png');
  await pickImage(page);
  await page.click('button:has-text("2枚目を読み取る")');
  await page.waitForSelector('.review-item');
  const n = await page.$$eval('.review-item', (els) => els.length);
  if (n !== 3) throw new Error(`品目数 ${n}（2 + 2 − 重なり 1 = 3 のはず）`);
  // チラシ期間が読めなかった → 空。登録しようとすると入力を求める → 入力して登録
  await page.click('.bottom-bar .btn.primary');
  await page.waitForSelector('text=チラシ期間を入力してください');
  await shot('26-flyer-claude-review-period-required.png');
  const today = await page.evaluate(() => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10));
  await page.fill('#review-period-start', today);
  await page.fill('#review-period-end', today);
  await page.dispatchEvent('#review-period-end', 'change');
  await page.click('.bottom-bar .btn.primary');
  await page.waitForSelector('.product-list .row');
  const calls = await page.evaluate(() => window.__flyerCalls);
  if (calls !== 2) throw new Error(`sample(...) の呼び出し回数 ${calls}`);
  await page.click('a.tab[href="#/sales"]');
  await expectText(page, '.sale-list', 'ぶどう');
});

// 8b. チラシの上限（4 枚）: 確認画面から写真を追加 → 4 枚で追加できなくなり、読み取り済みが上書きされない（レビュー P3 L-9・T-8）
await scenario('flyer-parts-limit', {}, async (page, shot) => {
  await page.goto(`${origin}/demo.html#/scan?mode=flyer`);
  await page.click('text=サンプルのチラシ（上半分）で試す');
  await page.click('text=サンプルのチラシ（下半分）を追加');
  await page.waitForSelector('.review-item');
  // 期間の誤入力はその場で止める（L-6）
  await page.fill('#review-period-end', '2020-01-01');
  await page.dispatchEvent('#review-period-end', 'change');
  await page.waitForSelector('text=終了日は開始日以降にしてください');
  for (const n of [3, 4]) {
    await page.click('a:has-text("写真を追加で読み取る")');
    await page.waitForSelector('text=サンプルのチラシ（下半分）を追加');
    await page.click('text=サンプルのチラシ（下半分）を追加');
    await page.waitForSelector(`text=${n}枚の写真から読み取りました`);
  }
  if (await page.$('a:has-text("写真を追加で読み取る")')) throw new Error('4 枚で追加のリンクが消えていない');
  await page.goto(`${origin}/demo.html#/scan?mode=flyer`);
  await page.waitForSelector('button:has-text("写真は 4 枚までです")');
  if (!(await page.isDisabled('button:has-text("写真は 4 枚までです")'))) throw new Error('4 枚でサンプルのボタンが押せる');
  await expectText(page, '#app', '読み取り済み: 4枚');
  await shot('31-flyer-parts-limit.png');
});

// 9. チラシの出力が途中で切れた（truncated: true）→ 読めた分だけ確認画面に出し、警告を表示
const truncatedClaude = () => {
  const fn = async () => ({
    text: '{"image_kind":"flyer","store_name":"Aスーパー","period_start":null,"period_end":null,"items":[{"name":"白菜","price_incl_tax":198,"is_sale":true,"confidence":0.9},{"name":"大根","price_incl_tax":128,"is_sale":true,"confidence":0.9},{"name":"長ね',
    truncated: true,
  });
  fn.limits = async () => ({ images: true });
  fn.json = async () => { throw Object.assign(new Error('truncated json'), { code: 'invalid_response' }); };
  window.claude = { async use() { return fn; } };
};
await scenario('flyer-truncated', { claude: truncatedClaude }, async (page, shot) => {
  await page.goto(`${origin}/demo.html#/scan?mode=flyer`);
  await page.waitForSelector('.seg-btn.active:has-text("チラシ")');
  await pickImage(page);
  await page.click('button:has-text("読み取る")');
  await page.waitForSelector('.flyer-draft');
  await page.click('.flyer-draft a:has-text("確認へ進む")');
  await page.waitForSelector('.review-item');
  const n = await page.$$eval('.review-item', (els) => els.length);
  if (n !== 2) throw new Error(`品目数 ${n}（切れた 3 件目を捨てて 2 件のはず）`);
  await expectText(page, '#app', '途中で切れたため、読み取れた 2件だけを表示しています');
  await shot('27-flyer-truncated-review.png');
});

// 10. 値札モードにチラシの画像 → 「チラシで読み直す」の案内
const flyerInTagClaude = () => {
  window.claude = { async use() { return { async limits() { return { images: true }; }, async json() {
    return { image_kind: 'flyer', items: [{ name: '白菜', price_incl_tax: 198, is_sale: true, confidence: 0.9 }] };
  } }; } };
};
await scenario('tag-mode-flyer-image', { claude: flyerInTagClaude }, async (page, shot) => {
  await page.click('a.tab[href="#/scan"]');
  await pickImage(page);
  await page.click('button:has-text("読み取る")');
  await page.waitForSelector('text=チラシの画像のようです');
  await shot('28-tag-mode-flyer-image.png');
  await page.click('button:has-text("チラシで読み直す")');
  await page.waitForSelector('.seg-btn.active:has-text("チラシ")');
  await page.waitForSelector('button:has-text("読み取る"):not([disabled])');
});

// 11. 通知設定: デモでは案内だけ（エラーを出さない）。稼働状況はデモ用の値
await scenario('settings-notify', {}, async (page, shot) => {
  await page.click('a.tab[href="#/settings"]');
  await page.waitForSelector('.demo-push-note');
  await expectText(page, '.demo-push-note', 'デモ版では通知は試せません（本番で利用可）');
  await expectText(page, '.heartbeat-card', '毎日の自動処理: 最終実行');
  await expectText(page, '.heartbeat-card', '成功');
  if (await page.$('.notify-card button')) throw new Error('デモで通知のボタンが出ている');
  await page.locator('.notify-card').scrollIntoViewIfNeeded();
  await shot('29-settings-notify-demo.png');
});

// 12. 本番 index.html: ログイン画面まで起動（外部通信なし・SW 登録なし・エラーなし）
await scenario('index-login', { path: '/index.html', ready: 'input[type="email"]' }, async (page, shot) => {
  await shot('30-index-login.png');
});

await browser.close();
server.close();

let ok = true;
for (const r of results) {
  const bad = r.errors.length || r.blocked.length || r.serviceWorkers;
  if (bad) ok = false;
  console.log(`${bad ? 'NG' : 'OK'} ${r.name}: consoleErrors=${r.errors.length} blockedRequests=${r.blocked.length} serviceWorkers=${r.serviceWorkers}`);
  for (const e of r.errors) console.log(`   error: ${e}`);
  for (const b of r.blocked) console.log(`   blocked: ${b}`);
}
console.log(`screenshots: ${outDir}`);
process.exit(ok ? 0 : 1);
