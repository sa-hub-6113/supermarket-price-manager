// Service Worker の登録（P1）と Web Push の購読（P3。設計書 6.6）。本番（main.js）専用。
// デモ版（artifact）は Service Worker を使えないので読み込まない。
import { b64urlToBytes } from './lib/b64url.js';
import { subscriptionToRpcArgs, pushState } from './lib/push-sub.js';

let listening = false;

export async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  if (!listening) {
    listening = true;
    // 通知タップ時に SW が navigate できなかった場合の画面移動（sw.js の notificationclick）
    navigator.serviceWorker.addEventListener('message', (e) => {
      const url = e.data?.type === 'navigate' ? String(e.data.url ?? '') : '';
      const i = url.indexOf('#/');
      if (i >= 0) location.hash = url.slice(i);
    });
  }
  try {
    return await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch {
    return null;
  }
}

function pushSupported() {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

async function readyRegistration() {
  const existing = (await navigator.serviceWorker.getRegistration('/')) || (await registerServiceWorker());
  if (!existing) throw Object.assign(new Error('sw'), { userMessage: 'Service Worker を登録できませんでした。ページを再読み込みしてください' });
  return navigator.serviceWorker.ready;
}

/**
 * S11 から使う通知の操作（ctx.push）
 * @param {{config:{VAPID_PUBLIC_KEY:string}, repo:{registerPushSubscription:Function, deletePushSubscription:Function},
 *          tester:{send:()=>Promise<object[]>}}} deps
 */
export function createPushClient({ config, repo, tester }) {
  const configured = typeof config.VAPID_PUBLIC_KEY === 'string' && config.VAPID_PUBLIC_KEY.length > 80;

  async function currentSubscription() {
    if (!pushSupported()) return null;
    const reg = await navigator.serviceWorker.getRegistration('/');
    return reg ? reg.pushManager.getSubscription() : null;
  }

  async function register(sub) {
    const a = subscriptionToRpcArgs(sub.toJSON(), navigator.userAgent);
    if (!a.ok) {
      throw Object.assign(new Error(a.code), {
        userMessage: a.code === 'NOT_FCM' ? 'このブラウザの通知サービスには対応していません（Android の Chrome で開いてください）' : '通知の登録情報が不正です',
      });
    }
    await repo.registerPushSubscription(a.args);
  }

  return {
    supported: pushSupported(),
    /** @returns {Promise<'unsupported'|'unconfigured'|'denied'|'default'|'granted'|'subscribed'>} */
    async state() {
      if (!pushSupported()) return 'unsupported';
      let subscribed = false;
      try {
        subscribed = Boolean(await currentSubscription());
      } catch {
        subscribed = false;
      }
      return pushState({ supported: true, configured, permission: Notification.permission, subscribed });
    },
    /** 通知を有効にする（必ずボタン押下から呼ぶ。Chrome は操作起点でない許可要求を抑制する） */
    async enable() {
      if (!pushSupported()) return 'unsupported';
      if (!configured) return 'unconfigured';
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') return perm === 'denied' ? 'denied' : 'default';
      const reg = await readyRegistration();
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(config.VAPID_PUBLIC_KEY) });
      }
      await register(sub);
      return 'subscribed';
    },
    /** 通知を止める（端末の購読解除＋サーバーの購読削除） */
    async disable() {
      const sub = await currentSubscription();
      if (!sub) return;
      const endpoint = sub.endpoint;
      try {
        await sub.unsubscribe();
      } finally {
        await repo.deletePushSubscription(endpoint);
      }
    },
    /** 起動時: 許可済みで購読があれば再登録（upsert。購読の更新・別ユーザーでのログインにも対応） */
    async resync() {
      try {
        if (!pushSupported() || !configured || Notification.permission !== 'granted') return;
        const sub = await currentSubscription();
        if (sub) await register(sub);
      } catch {
        /* 次回の起動で再試行 */
      }
    },
    sendTest: () => tester.send(),
  };
}
