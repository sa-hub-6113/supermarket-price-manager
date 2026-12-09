// 静的検査（XSS 対策・秘密値・CSP 前提の確認）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
function walk(dir, re, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, re, out);
    else if (re.test(name)) out.push(p);
  }
  return out;
}
const read = (p) => readFileSync(p, 'utf8');
const rel = (p) => relative(root, p);
// コメントを除いたコード（静的検査の誤検出を防ぐ）
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

const publicJs = walk(join(root, 'public'), /\.js$/);
const libJs = walk(join(root, 'public', 'js', 'lib'), /\.js$/);

test('public/**/*.js に innerHTML / outerHTML / insertAdjacentHTML / eval( / new Function が無い', () => {
  assert.ok(publicJs.length > 20);
  for (const f of publicJs) {
    const s = code(f);
    for (const bad of [/\binnerHTML\b/, /\bouterHTML\b/, /\binsertAdjacentHTML\b/, /\beval\s*\(/, /\bnew\s+Function\b/, /document\.write/]) {
      assert.ok(!bad.test(s), `${rel(f)}: ${bad}`);
    }
  }
});

test('config.js に秘密値（GEMINI / service_role / sb_secret）が無い', () => {
  const s = read(join(root, 'public', 'js', 'config.js'));
  assert.ok(!/GEMINI/i.test(s));
  assert.ok(!/service_role/i.test(s));
  assert.ok(!/sb_secret/i.test(s));
  assert.ok(!/VAPID_PRIVATE/i.test(s));
});

test('index.html にインライン <script>（src なし）・インライン style・on* 属性が無い', () => {
  const s = read(join(root, 'public', 'index.html'));
  const scripts = [...s.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length >= 1);
  for (const [, attrs, body] of scripts) {
    assert.ok(/\bsrc=/.test(attrs), 'script には src が必要');
    assert.equal(body.trim(), '');
  }
  assert.ok(!/<style\b/i.test(s));
  assert.ok(!/\sstyle=/i.test(s));
  assert.ok(!/\son[a-z]+=/i.test(s));
  assert.ok(s.includes('rel="manifest"'));
  assert.ok(s.includes('name="theme-color"'));
});

test('lib/ が document / window / Buffer / process / fetch / localStorage を参照しない', () => {
  for (const f of libJs) {
    const s = code(f);
    for (const bad of [/\bdocument\b/, /\bwindow\b/, /\bBuffer\b/, /\bprocess\b/, /\bfetch\s*\(/, /\blocalStorage\b/]) {
      assert.ok(!bad.test(s), `${rel(f)}: ${bad}`);
    }
  }
});

test('netlify/functions/*.mjs の config に method が無い（L-9）', () => {
  const fns = walk(join(root, 'netlify', 'functions'), /\.mjs$/);
  assert.ok(fns.length >= 1);
  for (const f of fns) {
    const s = code(f);
    const m = /export\s+const\s+config\s*=\s*\{([\s\S]*?)\}/.exec(s);
    assert.ok(m, `${rel(f)}: config がない`);
    assert.ok(!/\bmethod\b/.test(m[1]), `${rel(f)}: config に method`);
  }
  assert.match(read(join(root, 'netlify', 'functions', 'daily-job.mjs')), /schedule:\s*'0 22 \* \* \*'/);
});

test('style 属性を HTML/JS で使わない（CSP style-src self）', () => {
  for (const f of publicJs) {
    const s = code(f);
    assert.ok(!/\.style\.\w+\s*=/.test(s), `${rel(f)}: element.style`);
    assert.ok(!/['"]style['"]\s*:/.test(s), `${rel(f)}: style prop`);
    assert.ok(!/setAttribute\(\s*['"]style/.test(s), `${rel(f)}: setAttribute style`);
  }
});

test('外部 URL からスクリプト・スタイルを読み込まない', () => {
  const html = read(join(root, 'public', 'index.html'));
  assert.ok(!/(src|href)="https?:/i.test(html));
  for (const f of publicJs) assert.ok(!/import\s[^;]*from\s+['"]https?:/.test(read(f)), rel(f));
});

test('P1 の公開物・設定ファイルがそろっている', () => {
  for (const p of [
    'public/manifest.webmanifest', 'public/sw.js', 'public/css/app.css',
    'public/icons/icon-192.png', 'public/icons/icon-512.png', 'public/icons/icon-maskable-512.png',
    'netlify.toml', 'supabase/migrations/0001_init.sql', 'supabase/seed_family.sql', 'supabase/checks/rls_check.sql',
  ]) assert.ok(existsSync(join(root, p)), p);
  const m = JSON.parse(read(join(root, 'public', 'manifest.webmanifest')));
  assert.equal(m.name, 'スーパー価格メモ');
  assert.equal(m.short_name, '価格メモ');
  assert.equal(m.start_url, '/');
  assert.equal(m.display, 'standalone');
  assert.ok(m.icons.some((i) => i.purpose === 'maskable' && i.sizes === '512x512'));
  const toml = read(join(root, 'netlify.toml'));
  assert.ok(toml.includes("script-src 'self'"));
  assert.ok(toml.includes('connect-src \'self\' https://*.supabase.co'));
  // P1 の SW は fetch ハンドラを持たない
  assert.ok(!/addEventListener\(\s*['"]fetch/.test(read(join(root, 'public', 'sw.js'))));
});

test('P2 の公開物・Functions・SQL がそろっている', () => {
  for (const p of [
    'supabase/migrations/0002_scan.sql', 'netlify/functions/scan.mjs', 'netlify/lib/gemini.mjs', 'netlify/lib/scan-handler.mjs',
    'public/js/lib/scan-parse.js', 'public/js/lib/quota.js', 'public/js/lib/image-size.js', 'public/js/image.js',
    'public/js/api/functions.js', 'public/js/views/scan.js', 'public/js/views/scan-review.js',
  ]) assert.ok(existsSync(join(root, p)), p);
  assert.match(read(join(root, 'netlify', 'functions', 'scan.mjs')), /config\s*=\s*\{\s*path:\s*'\/api\/scan'\s*\}/);
  const cfg = read(join(root, 'public', 'js', 'config.js'));
  assert.match(cfg, /FEATURES:\s*\[[^\]]*'scan'/);
  // Gemini の API キーはクライアントに置かない（Functions の環境変数のみ）
  for (const f of publicJs) assert.ok(!/x-goog-api-key|generativelanguage/.test(code(f)), rel(f));
  const sql = read(join(root, 'supabase', 'migrations', '0002_scan.sql'));
  assert.ok(sql.includes('enable row level security'));
  assert.ok(!/create policy[^;]*for (delete|update)/i.test(sql), 'scan_logs は削除・更新不可');
  // 利用者は scan_logs に直接書けない（RPC scan_reserve / scan_finish 経由のみ。レビュー P2 M-1・M-2）
  assert.ok(!/grant[^;]*insert[^;]*scan_logs/i.test(sql), 'scan_logs への insert 権限を与えない');
  assert.match(sql, /grant select on public\.scan_logs to authenticated/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /created_at >= p_since and created_at < p_until/);
});

test('package.json に依存がない', () => {
  const pkg = JSON.parse(read(join(root, 'package.json')));
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
});

test('ビューの href は #/ 始まりの内部リンクのみ', () => {
  for (const f of walk(join(root, 'public', 'js', 'views'), /\.js$/)) {
    for (const m of code(f).matchAll(/href:\s*(['"`])([^'"`]*)/g)) {
      assert.ok(m[2].startsWith('#/'), `${rel(f)}: ${m[2]}`);
    }
  }
});

test('P3 の公開物・Functions・SQL・スクリプトがそろっている', () => {
  for (const p of [
    'supabase/migrations/0003_push.sql', 'supabase/checks/push_check.sql', 'netlify/functions/push-test.mjs',
    'netlify/lib/webpush.mjs', 'netlify/lib/b64url.mjs', 'netlify/lib/push-test-handler.mjs', 'netlify/lib/sale-notify.mjs',
    'public/js/lib/sale.js', 'public/js/lib/heartbeat.js', 'public/js/lib/flyer.js', 'public/js/lib/push-sub.js', 'public/js/lib/b64url.js',
    'public/js/views/sales.js', 'scripts/gen-vapid.mjs', 'public/icons/badge-72.png',
  ]) assert.ok(existsSync(join(root, p)), p);
  assert.match(read(join(root, 'netlify', 'functions', 'push-test.mjs')), /config\s*=\s*\{\s*path:\s*'\/api\/push-test'\s*\}/);
  const cfg = read(join(root, 'public', 'js', 'config.js'));
  assert.match(cfg, /FEATURES:\s*\['scan',\s*'flyer',\s*'sales'\]/);
  assert.match(cfg, /APP_VERSION:\s*'1\.2\.0-p3'/);
  // VAPID の秘密鍵・サーバーの Push 実装をクライアントに置かない
  for (const f of publicJs) assert.ok(!/VAPID_PRIVATE|vapid t=/.test(code(f)), rel(f));
});

test('0003_push.sql: RLS・最小権限（購読は select/delete のみ、登録は RPC）・FCM 限定・heartbeat は閲覧のみ', () => {
  const sql = read(join(root, 'supabase', 'migrations', '0003_push.sql'));
  assert.match(sql, /alter table public\.push_subscriptions enable row level security/);
  assert.match(sql, /check \(endpoint ~ '\^https:\/\/fcm\\\.googleapis\\\.com\/'/);
  assert.match(sql, /grant select, delete on public\.push_subscriptions to authenticated/);
  assert.ok(!/grant[^;]*(insert|update)[^;]*push_subscriptions/i.test(sql), '購読への insert/update 権限を与えない');
  assert.ok(!/grant[^;]*(insert|update|delete)[^;]*system_heartbeat/i.test(sql), 'heartbeat は閲覧のみ');
  assert.match(sql, /grant select\s+on public\.system_heartbeat\s+to authenticated/);
  assert.match(sql, /create policy push_subscriptions_select[^;]*using \(user_id = \(select auth\.uid\(\)\)\)/);
  assert.match(sql, /create policy push_subscriptions_delete[^;]*using \(user_id = \(select auth\.uid\(\)\)\)/);
  assert.match(sql, /revoke all on function public\.register_push_subscription\(text, text, text, text\) from anon, public/);
  assert.match(sql, /security definer set search_path = ''/);
  assert.match(sql, /delete from public\.push_subscriptions ps\s+using public\.family_members fm/); // 招待削除で購読も削除
  for (const g of sql.match(/^\s*grant [^;]*;/gim) || []) assert.ok(!/\banon\b|\bpublic\s*;/.test(g), `anon に権限を与えない: ${g}`);
});

test('sw.js: push / notificationclick を持ち、fetch ハンドラ・キャッシュは持たない', () => {
  const sw = read(join(root, 'public', 'sw.js'));
  assert.match(sw, /addEventListener\('push', onPush\)/);
  assert.match(sw, /addEventListener\('notificationclick', onNotificationClick\)/);
  assert.match(sw, /event\.waitUntil\(self\.registration\.showNotification/);
  assert.ok(!/addEventListener\(\s*['"]fetch/.test(sw));
  assert.ok(!/caches\./.test(sw));
});

test('daily-job: sale_notify は heartbeat の後・掃除の前に実行する', async () => {
  const { IMPLEMENTED_FEATURES } = await import('../netlify/lib/daily-job-handler.mjs');
  assert.deepEqual(IMPLEMENTED_FEATURES, ['heartbeat', 'sale_notify', 'scan_cleanup']);
});
