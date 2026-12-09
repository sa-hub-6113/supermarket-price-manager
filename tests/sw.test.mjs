// sw.js の push / notificationclick を、self をモックして実際に動かす（レビュー P3 T-2・L-1・L-10）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

/** sw.js をモックの self の上で実行し、登録されたリスナーを返す */
function loadSw({ clients = [] } = {}) {
  const listeners = {};
  const shown = [];
  const opened = [];
  const self = {
    location: { origin: 'https://app.example' },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting() {},
    registration: { showNotification: async (title, options) => { shown.push({ title, options }); } },
    clients: {
      claim: async () => {},
      matchAll: async () => clients,
      openWindow: async (url) => { opened.push(url); },
    },
  };
  new Function('self', SRC)(self); // eslint-disable-line no-new-func -- テスト専用（公開物ではない）
  return { listeners, shown, opened };
}

async function fire(listener, event) {
  const waits = [];
  listener({ ...event, waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
}

const pushEvent = (payload) => ({ data: payload === undefined ? null : { json: () => (typeof payload === 'string' ? JSON.parse(payload) : payload) } });

test('push: ペイロードを通知にし、同じ tag の置き換えでも知らせる（renotify）', async () => {
  const sw = loadSw();
  await fire(sw.listeners.push, pushEvent({ title: '今日のセール 3件', body: '牛乳 198円（A店）', url: '/#/sales', tag: 'sale-digest' }));
  assert.equal(sw.shown[0].title, '今日のセール 3件');
  assert.equal(sw.shown[0].options.body, '牛乳 198円（A店）');
  assert.equal(sw.shown[0].options.tag, 'sale-digest');
  assert.equal(sw.shown[0].options.renotify, true);
  assert.deepEqual(sw.shown[0].options.data, { url: '/#/sales' });
  assert.equal(sw.shown[0].options.icon, '/icons/icon-192.png');
});

test('push: 壊れたペイロード・データなし・title なしは汎用の文言で必ず表示（userVisibleOnly）', async () => {
  const sw = loadSw();
  await fire(sw.listeners.push, pushEvent('{not json'));
  await fire(sw.listeners.push, pushEvent());
  await fire(sw.listeners.push, pushEvent({ body: 'x' }));
  assert.equal(sw.shown.length, 3);
  assert.ok(sw.shown.every((n) => n.title === 'セール情報' && n.options.data.url === '/#/sales'));
  await fire(sw.listeners.push, pushEvent({ title: 't'.repeat(500), body: 'b', tag: '' }));
  assert.equal(sw.shown[3].title.length, 100);
  assert.equal(sw.shown[3].options.tag, 'sale-digest');
});

test('push: 外部・危険な URL はタップ先にしない（/#/sales に置き換え）', async () => {
  const sw = loadSw();
  const bad = ['//evil.example/x', 'https://evil.example/', 'javascript:alert(1)', '/#/a b', '/x/#/sales', '/#/<script>'];
  for (const url of bad) await fire(sw.listeners.push, pushEvent({ title: 't', url }));
  assert.ok(sw.shown.every((n) => n.options.data.url === '/#/sales'), JSON.stringify(sw.shown.map((n) => n.options.data.url)));
  await fire(sw.listeners.push, pushEvent({ title: 't', url: '/#/settings' }));
  assert.equal(sw.shown.at(-1).options.data.url, '/#/settings');
});

function client(url, { focusFails = false, navigateFails = false } = {}) {
  const c = { url, log: [] };
  c.focus = async () => { c.log.push('focus'); if (focusFails) throw new Error('InvalidAccessError'); };
  c.navigate = async (u) => { c.log.push(`navigate:${u}`); if (navigateFails) throw new Error('not controlled'); };
  c.postMessage = (m) => c.log.push(`post:${m.url}`);
  return c;
}
const clickEvent = (url) => {
  const e = { notification: { data: { url }, closed: false, close() { e.notification.closed = true; } } };
  return e;
};

test('notificationclick: 同じ origin のタブを focus して navigate、なければ新しいウィンドウ', async () => {
  const other = client('https://evil.example/');
  const mine = client('https://app.example/#/products');
  const sw = loadSw({ clients: [other, mine] });
  const e = clickEvent('/#/sales');
  await fire(sw.listeners.notificationclick, e);
  assert.equal(e.notification.closed, true);
  assert.deepEqual(other.log, []);
  assert.deepEqual(mine.log, ['focus', 'navigate:/#/sales']);
  assert.deepEqual(sw.opened, []);
  const sw2 = loadSw({ clients: [] });
  await fire(sw2.listeners.notificationclick, clickEvent('https://evil.example/'));
  assert.deepEqual(sw2.opened, ['/#/sales']);
});

test('notificationclick: focus が失敗したタブは飛ばして openWindow へ（L-10）、navigate できなければ postMessage', async () => {
  const broken = client('https://app.example/', { focusFails: true });
  const sw = loadSw({ clients: [broken] });
  await fire(sw.listeners.notificationclick, clickEvent('/#/sales'));
  assert.deepEqual(sw.opened, ['/#/sales']);
  const uncontrolled = client('https://app.example/', { navigateFails: true });
  const sw2 = loadSw({ clients: [uncontrolled] });
  await fire(sw2.listeners.notificationclick, clickEvent('/#/settings'));
  assert.deepEqual(uncontrolled.log, ['focus', 'navigate:/#/settings', 'post:/#/settings']);
  assert.deepEqual(sw2.opened, []);
});
