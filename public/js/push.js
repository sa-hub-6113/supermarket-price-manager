// P1: Service Worker の登録のみ（PWA としてインストール可能にするため）。
// P3 で通知の許可・購読・解除・起動時再登録を追加する。

export async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch {
    return null;
  }
}
