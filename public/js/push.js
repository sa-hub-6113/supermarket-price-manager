// Service Worker の登録（P1）と Web Push の購読（P3。設計書 6.6）。本番（main.js）専用。
// デモ版（artifact）は Service Worker を使えないので読み込まない。
import { b64urlToBytes } from './lib/b64url.js';
import { subscriptionToRpcArgs, pushState, sameServerKey } from './lib/push-sub.js';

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

function browserEnv() {
  const g = globalThis;
  return {
    navigator: g.navigator,
    Notification: g.Notification,
    supported: Boolean(g.window && g.navigator && 'serviceWorker' in g.navigator && 'PushManager' in g.window && 'Notification' in g.window),
    register: registerServiceWorker,
  };
}

/**
 * S11 から使う通知の操作（ctx.push）
 * @param {{config:{VAPID_PUBLIC_KEY:string}, repo:{registerPushSubscription:Function, deletePushSubscription:Function},
 *          tester:{send:()=>Promise<object[]>}, env?:object}} deps  env はテスト用（navigator・Notification の差し替え）
 */
export function createPushClient({ config, repo, tester, env = browserEnv() }) {
  const configured = typeof config.VAPID_PUBLIC_KEY === 'string' && config.VAPID_PUBLIC_KEY.length > 80;
  const serverKey = () => b64urlToBytes(config.VAPID_PUBLIC_KEY);
  const sw = () => env.navigator.serviceWorker;

  async function currentSubscription() {
    if (!env.supported) return null;
    const reg = await sw().getRegistration('/');
    return reg ? reg.pushManager.getSubscription() : null;
  }

  async function readyRegistration() {
    const existing = (await sw().getRegistration('/')) || (await env.register());
    if (!existing) throw Object.assign(new Error('sw'), { userMessage: 'Service Worker を登録できませんでした。ページを再読み込みしてください' });
    return sw().ready;
  }

  async function register(sub) {
    const a = subscriptionToRpcArgs(sub.toJSON(), env.navigator.userAgent);
    if (!a.ok) {
      throw Object.assign(new Error(a.code), {
        userMessage: a.code === 'NOT_FCM' ? 'このブラウザの通知サービスには対応していません（Android の Chrome で開いてください）' : '通知の登録情報が不正です',
      });
    }
    await repo.registerPushSubscription(a.args);
  }

  /** 端末の購読を解除し、サーバーの行も消す（サーバーの削除は失敗しても続ける） */
  async function dropSubscription(sub, { server = true } = {}) {
    const endpoint = sub.endpoint;
    try {
      await sub.unsubscribe();
    } finally {
      if (server) {
        try {
          await repo.deletePushSubscription(endpoint);
        } catch {
          /* 次の送信で 404/410 になり daily-job が消す */
        }
      }
    }
  }

  /** 今の VAPID 公開鍵で購読する（鍵の違う古い購読は作り直す。レビュー P3 M-1） */
  async function subscribeCurrent() {
    const reg = await readyRegistration();
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameServerKey(sub.options?.applicationServerKey, serverKey())) {
      await dropSubscription(sub);
      sub = null;
    }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: serverKey() });
    await register(sub);
    return sub;
  }

  return {
    supported: env.supported,
    /** @returns {Promise<'unsupported'|'unconfigured'|'denied'|'default'|'granted'|'subscribed'>} */
    async state() {
      if (!env.supported) return 'unsupported';
      let subscribed = false;
      try {
        const sub = await currentSubscription();
        // 鍵の違う購読は届かないので「未登録」として扱う（「通知を有効にする」で作り直せる）
        subscribed = Boolean(sub) && (!configured || sameServerKey(sub.options?.applicationServerKey, serverKey()));
      } catch {
        subscribed = false;
      }
      return pushState({ supported: true, configured, permission: env.Notification.permission, subscribed });
    },
    /** 通知を有効にする（必ずボタン押下から呼ぶ。Chrome は操作起点でない許可要求を抑制する） */
    async enable() {
      if (!env.supported) return 'unsupported';
      if (!configured) return 'unconfigured';
      const perm = await env.Notification.requestPermission();
      if (perm !== 'granted') return perm === 'denied' ? 'denied' : 'default';
      await subscribeCurrent();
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
    /**
     * ログアウト時（レビュー P3 M-2）: 端末の購読を解除する。server=true ならサーバーの行も消す
     * （トークンが有効なうちに。トークン失効による強制ログアウトでは端末側だけ）。失敗しても例外を出さない
     */
    async unsubscribeOnSignOut({ server = true } = {}) {
      try {
        const sub = await currentSubscription();
        if (sub) await dropSubscription(sub, { server });
      } catch {
        /* ログアウトは続ける */
      }
    },
    /** 起動時: 許可済みで購読があれば再登録（鍵が違えば作り直す。購読の更新・別ユーザーでのログインにも対応） */
    async resync() {
      try {
        if (!env.supported || !configured || env.Notification.permission !== 'granted') return;
        const sub = await currentSubscription();
        if (!sub) return;
        if (sameServerKey(sub.options?.applicationServerKey, serverKey())) await register(sub);
        else await subscribeCurrent();
      } catch {
        /* 次回の起動で再試行 */
      }
    },
    sendTest: () => tester.send(),
  };
}
