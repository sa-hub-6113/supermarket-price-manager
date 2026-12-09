// デモ版の静的検査（artifact の制約: SW なし・外部通信なし・alert/confirm/prompt なし・相対パス）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoFiles } from '../scripts/demo-files.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(root, 'public');
const read = (p) => readFileSync(join(pub, p), 'utf8');
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

test('demo.html: 相対パス・インライン script なし・manifest/SW なし・デモ表示あり', () => {
  const s = read('demo.html');
  const scripts = [...s.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1);
  assert.match(scripts[0][1], /type="module"/);
  assert.match(scripts[0][1], /src="js\/demo\/demo-main\.js"/);
  assert.equal(scripts[0][2].trim(), '');
  assert.ok(!/(src|href)="\//.test(s), 'ルート相対パスを使わない（artifact では配置先が / とは限らない）');
  assert.ok(!/(src|href)="https?:/.test(s));
  assert.ok(!s.includes('manifest'));
  assert.ok(s.includes('デモ版：データはこの端末だけに保存されます'));
  assert.ok(!/\sstyle=|<style\b|\son[a-z]+=/i.test(s));
});

test('index.html（本番）はデモを読み込まない', () => {
  const s = read('index.html');
  assert.ok(s.includes('src="/js/main.js"'));
  assert.ok(!s.includes('demo'));
  assert.ok(!code(read('js/main.js')).includes('demo'));
});

test('デモから辿れるモジュールに SW 登録・外部通信・ネイティブダイアログ・本番設定が無い', () => {
  const files = demoFiles();
  assert.ok(files.includes('js/demo/demo-main.js'));
  assert.ok(files.includes('js/views/scan-review.js'));
  for (const bad of ['js/main.js', 'js/config.js', 'js/push.js', 'js/api/rest.js', 'js/api/repo.js', 'js/api/functions.js', 'sw.js']) {
    assert.ok(!files.includes(bad), bad);
  }
  for (const f of files.filter((x) => x.endsWith('.js'))) {
    const s = code(read(f));
    assert.ok(!/serviceWorker/.test(s), `${f}: serviceWorker`);
    assert.ok(!/XMLHttpRequest|WebSocket|EventSource|sendBeacon/.test(s), `${f}: 通信 API`);
    assert.ok(!/(^|[^.\w])(alert|confirm|prompt)\s*\(/m.test(s), `${f}: alert/confirm/prompt`);
    assert.ok(!/https?:\/\//.test(s), `${f}: URL`);
    // fetch を使うのは api/auth.js（join.js が文言だけ import する。デモでは呼ばれない）のみ
    if (f !== 'js/api/auth.js') assert.ok(!/\bfetch\s*\(/.test(s), `${f}: fetch`);
  }
});

test('デモの sample 呼び出しは仕様どおり（window.claude ? await use("sample") : null、images・modelTier quick）', () => {
  const s = code(read('js/demo/sample-scanner.js'));
  assert.match(s, /claude \? await claude\.use\('sample'\) : null/);
  assert.ok(!/use\?\.\(/.test(s), 'window.claude?.use?.() は使わない');
  assert.match(s, /modelTier: 'quick'/);
  assert.match(s, /images: \[image\.blob\]/);
  assert.match(s, /\.limits\(\)/);
});

test('[P3] デモ: チラシ・セールが有効、通知は渡さない（SW を使わない）、チラシの sample は default と {text, truncated}', () => {
  const main = code(read('js/demo/demo-main.js'));
  assert.match(main, /FEATURES: \['scan', 'flyer', 'sales'\]/);
  assert.match(main, /push: null/);
  const files = demoFiles();
  for (const f of ['js/views/sales.js', 'js/lib/sale.js', 'js/lib/heartbeat.js', 'js/lib/flyer.js']) assert.ok(files.includes(f), f);
  assert.ok(!files.includes('js/push.js'));
  const sc = code(read('js/demo/sample-scanner.js'));
  assert.match(sc, /modelTier: 'default'/);
  assert.match(sc, /out\?\.truncated/);
  assert.match(code(read('js/views/settings.js')), /デモ版では通知は試せません（本番で利用可）/);
});

test('netlify.toml: 本番では /demo.html をトップへ転送する', () => {
  const t = readFileSync(join(root, 'netlify.toml'), 'utf8');
  assert.match(t, /from = "\/demo\.html"\s+to = "\/"\s+status = 302\s+force = true/);
  assert.match(t, /from = "\/js\/demo\/\*"\s+to = "\/404"\s+status = 404\s+force = true/);
});
