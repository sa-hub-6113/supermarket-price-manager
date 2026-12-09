// アプリ本体の起動（本番 main.js とデモ demo/demo-main.js の共通部分）。
// データアクセス（auth・repo・scanner）は引数で受け取り、差し替え可能にする（アダプタ方式）。
// 起動: 認証リダイレクト処理 → セッション確認 → 所属確認 → SW 登録 → 初期データ読込 → ルーター開始
import { createState } from './state.js';
import { createRouter } from './router.js';
import { createStore } from './storage.js';
import { renderTabBar, toast, confirmDialog, choiceDialog, spinner } from './ui/components.js';
import { replace } from './ui/dom.js';
import { todayJst } from './lib/date.js';
import { unseenCount } from './lib/sale.js';

const RELOAD_AFTER_MS = 5 * 60 * 1000;

/**
 * @param {{config:object, auth:object, repo:object, scanner?:object|null, push?:object|null,
 *          onMember?:()=>void, demo?:object|null, storagePrefix?:string}} o
 *   push: 通知の操作（本番は push.js の createPushClient。デモは null＝「デモ版では通知は試せません」）
 */
export function startApp({ config, auth, repo, scanner = null, push = null, onMember = null, demo = null, storagePrefix = 'spa.' }) {
  const features = new Set(config.FEATURES || []);
  const state = createState(repo, { heartbeat: features.has('sales') });

  const ctx = {
    config,
    auth,
    repo,
    state,
    scanner,
    push,
    demo,
    storage: createStore('local', { prefix: storagePrefix }),
    session: createStore('session', { prefix: storagePrefix }),
    membership: null,
    loginError: null,
    features,
    today: () => todayJst(new Date()),
    toast,
    confirm: confirmDialog,
    choose: choiceDialog,
    navigate(hash) {
      if (location.hash === hash) router.refresh();
      else location.hash = hash;
    },
    /** 未読判定の基準（自分の last_seen_sales_at と user id。P3） */
    salesSeen() {
      const me = auth.getSession()?.user?.id ?? null;
      const m = state.data.members.find((x) => x.user_id === me);
      return { lastSeenAt: m?.last_seen_sales_at ?? null, myUserId: me };
    },
    /** 未読のセール件数（タブのバッジ・S03 のバナー。P3） */
    unseenSales() {
      if (!features.has('sales')) return 0;
      return unseenCount(state.data.prices, { ...ctx.salesSeen(), today: ctx.today() });
    },
    /** ログアウト（P3: 先にこの端末の通知の購読を解除し、サーバーの行も消す。レビュー P3 M-2） */
    async signOut() {
      await push?.unsubscribeOnSignOut?.({ server: true });
      await auth.signOut();
    },
    /** 所属情報を取り直す（join 後など） */
    async refreshMembership() {
      const s = auth.getSession();
      ctx.membership = s ? await repo.getMembership(s.user.id) : null;
      return ctx.membership;
    },
  };

  // タブ: 商品 / セール（P3。未読バッジ）/ ＋登録 / 読取（P2）/ 設定
  const TABS = [
    { href: '#/products', label: '商品', icon: '☰', match: (p) => p === '/products' || p.startsWith('/products/') || p === '/compare' },
    features.has('sales') ? { href: '#/sales', label: 'セール', icon: '%', match: (p) => p === '/sales', badge: () => ctx.unseenSales() } : null,
    { href: '#/prices/new', label: '＋登録', icon: '＋', match: (p) => p.startsWith('/prices') },
    features.has('scan') ? { href: '#/scan', label: '読取', icon: '◎', match: (p) => p === '/scan' || p.startsWith('/scan/') } : null,
    { href: '#/settings', label: '設定', icon: '⚙', match: (p) => ['/settings', '/stores', '/family'].includes(p) },
  ].filter(Boolean);

  const routes = [
    { pattern: '/login', auth: 'none', view: () => import('./views/login.js') },
    { pattern: '/join', auth: 'session', view: () => import('./views/join.js') },
    { pattern: '/products', auth: 'member', view: () => import('./views/products.js') },
    { pattern: '/products/:id', auth: 'member', view: () => import('./views/product-detail.js') },
    { pattern: '/products/:id/edit', auth: 'member', view: () => import('./views/product-form.js') },
    { pattern: '/prices/new', auth: 'member', view: () => import('./views/price-form.js') },
    { pattern: '/prices/:id/edit', auth: 'member', view: () => import('./views/price-form.js') },
    { pattern: '/stores', auth: 'member', view: () => import('./views/stores.js') },
    { pattern: '/settings', auth: 'member', view: () => import('./views/settings.js') },
    { pattern: '/family', auth: 'member', view: () => import('./views/family.js') },
    { pattern: '/compare', auth: 'member', view: () => import('./views/unit-compare.js') },
    ...(features.has('sales') ? [{ pattern: '/sales', auth: 'member', view: () => import('./views/sales.js') }] : []),
    ...(features.has('scan') && scanner ? [
      // 入力中の状態（選んだ写真・読み取り中・確認中の編集）を持つ画面は、画面復帰時の再読込で描き直さない（レビュー P2 M-4）
      { pattern: '/scan', auth: 'member', keepOnRefresh: true, view: () => import('./views/scan.js') },
      { pattern: '/scan/review', auth: 'member', keepOnRefresh: true, view: () => import('./views/scan-review.js') },
    ] : []),
    { pattern: '/', auth: 'member', view: async () => ({ render: () => location.replace('#/products') }) },
  ];

  const app = document.getElementById('app');
  const tabbar = document.getElementById('tabbar');
  let memberStarted = false;

  async function guard(route) {
    const session = auth.getSession();
    if (route.auth === 'none') {
      if (session && ctx.membership) return '#/products';
      return null;
    }
    if (!session) return '#/login';
    if (!ctx.membership) {
      replace(app, spinner());
      try {
        await ctx.refreshMembership();
      } catch (e) {
        if (!auth.getSession()) return '#/login';
        toast(e?.userMessage || '読み込みに失敗しました', 'error');
        return null;
      }
    }
    if (!ctx.membership) return route.auth === 'session' ? null : '#/join';
    if (route.auth === 'session') return '#/products';
    if (!memberStarted) {
      memberStarted = true;
      onMember?.();
    }
    if (!state.loadedAt) {
      replace(app, spinner());
      try {
        await state.reload();
      } catch (e) {
        toast(e?.userMessage || '読み込みに失敗しました', 'error');
      }
    }
    return null;
  }

  let tabPath = null;
  function drawTabs() {
    if (tabPath === null) return;
    renderTabBar(tabbar, TABS.map((t) => ({ ...t, badge: typeof t.badge === 'function' ? t.badge() : t.badge })), tabPath);
  }

  function onRoute(loc, route) {
    const showTabs = route.auth === 'member';
    document.body.classList.toggle('no-tabs', !showTabs);
    tabPath = showTabs ? loc.path : null;
    if (showTabs) drawTabs();
    else replace(tabbar);
  }
  // データが変わったらタブのバッジ（未読セール）を描き直す
  state.subscribe(() => drawTabs());

  const router = createRouter({ routes, container: app, guard, onRoute, ctx });

  auth.onSignedOut(() => {
    // トークン失効などでログアウトした場合も、家族のセール通知が端末に届き続けないよう端末の購読を解除する
    // （サーバーの行はトークンが無いので消せない。次の送信で 404/410 になり daily-job が消す）
    push?.unsubscribeOnSignOut?.({ server: false });
    ctx.membership = null;
    state.clear();
    if (!location.hash.startsWith('#/login')) location.replace('#/login');
  });

  // 画面復帰時、5 分以上経っていれば再読込（keepOnRefresh の画面はデータだけ読み直し、描き直さない）
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || !ctx.membership || !state.loadedAt) return;
    if (Date.now() - state.loadedAt < RELOAD_AFTER_MS) return;
    try {
      await state.reload();
      if (!router.current()?.keepOnRefresh) router.refresh();
    } catch {
      /* 次回に再試行 */
    }
  });

  // 認証リダイレクト（#access_token= / #error=）はルーターより前に処理する
  const redirect = auth.consumeRedirect();
  ctx.loginError = redirect.error;
  router.start();
  return ctx;
}
