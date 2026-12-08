// Service Worker（P1: 最小構成。fetch ハンドラ・キャッシュなし）
// P3 で push / notificationclick を追加する（設計書 6.6）。
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
