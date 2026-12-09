// Service Worker（設計書 6.6）。fetch ハンドラ・キャッシュなし（すべてのリクエストはブラウザが直接処理する）。
// P1: install / activate。P3: push（毎朝のセール情報・テスト通知）と notificationclick。
const FALLBACK = { title: 'セール情報', body: '新しいセール情報があります', url: '/#/sales', tag: 'sale-digest' };

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

/** 通知のタップ先は同じオリジンの内部 URL（/#/…）だけにする */
function safeUrl(u) {
  return typeof u === 'string' && /^\/(#\/[\w\-/?=&%.]*)?$/.test(u) ? u : '/#/sales';
}

self.addEventListener('push', (event) => {
  let d = FALLBACK;
  try {
    const j = event.data ? event.data.json() : null;
    if (j && typeof j.title === 'string') d = { ...FALLBACK, ...j };
  } catch {
    d = FALLBACK;
  }
  // userVisibleOnly: true の約束として、push を受けたら必ず通知を表示する
  event.waitUntil(self.registration.showNotification(String(d.title).slice(0, 100), {
    body: String(d.body ?? '').slice(0, 1000),
    tag: typeof d.tag === 'string' ? d.tag.slice(0, 40) : FALLBACK.tag,
    data: { url: safeUrl(d.url) },
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-72.png',
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = safeUrl(event.notification.data?.url);
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if (new URL(c.url).origin === self.location.origin && 'focus' in c) {
        await c.focus();
        if ('navigate' in c) {
          try {
            await c.navigate(url);
          } catch {
            /* 制御下にないタブは navigate できない。ハッシュの変更はアプリが行う */
            c.postMessage({ type: 'navigate', url });
          }
        }
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
