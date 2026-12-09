// Service Worker（設計書 6.6）。fetch ハンドラ・キャッシュなし（すべてのリクエストはブラウザが直接処理する）。
// P1: install / activate。P3: push（毎朝のセール情報・テスト通知）と notificationclick。
// 処理は関数に分け、tests/sw.test.mjs で self をモックして動かして確かめる。
const FALLBACK = { title: 'セール情報', body: '新しいセール情報があります', url: '/#/sales', tag: 'sale-digest' };

/** 通知のタップ先は同じオリジンの内部 URL（/ か /#/…）だけにする */
function safeUrl(u) {
  return typeof u === 'string' && /^\/(#\/[\w\-/?=&%.]*)?$/.test(u) ? u : '/#/sales';
}

/** push のペイロード → showNotification の引数（壊れていれば汎用の文言） */
function notificationFromPush(data) {
  let d = FALLBACK;
  try {
    const j = data ? data.json() : null;
    if (j && typeof j.title === 'string') d = { ...FALLBACK, ...j };
  } catch {
    d = FALLBACK;
  }
  const tag = typeof d.tag === 'string' && d.tag ? d.tag.slice(0, 40) : FALLBACK.tag;
  return {
    title: String(d.title).slice(0, 100),
    options: {
      body: String(d.body ?? '').slice(0, 1000),
      tag,
      // 同じ tag で前日の通知を置き換えるときも、音・振動で知らせる（レビュー P3 L-1）
      renotify: true,
      data: { url: safeUrl(d.url) },
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-72.png',
    },
  };
}

function onPush(event) {
  const n = notificationFromPush(event.data);
  // userVisibleOnly: true の約束として、push を受けたら必ず通知を表示する
  event.waitUntil(self.registration.showNotification(n.title, n.options));
}

async function openFromNotification(url) {
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const c of list) {
    let sameOrigin = false;
    try {
      sameOrigin = new URL(c.url).origin === self.location.origin;
    } catch {
      sameOrigin = false;
    }
    if (!sameOrigin || !('focus' in c)) continue;
    try {
      await c.focus();
    } catch {
      continue; // focus できないタブは飛ばす（レビュー P3 L-10）
    }
    if ('navigate' in c) {
      try {
        await c.navigate(url);
      } catch {
        /* 制御下にないタブは navigate できない。ハッシュの変更はアプリが行う */
        c.postMessage({ type: 'navigate', url });
      }
    } else {
      c.postMessage({ type: 'navigate', url });
    }
    return;
  }
  await self.clients.openWindow(url);
}

function onNotificationClick(event) {
  event.notification.close();
  event.waitUntil(openFromNotification(safeUrl(event.notification.data?.url)));
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', onPush);
self.addEventListener('notificationclick', onNotificationClick);
