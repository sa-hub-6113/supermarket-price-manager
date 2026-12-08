// 起動: 認証リダイレクト処理 → セッション確認 → 所属確認 → SW 登録 → 初期データ読込 → ルーター開始
import { CONFIG } from './config.js';
import { createAuthClient } from './api/auth.js';
import { createRestClient } from './api/rest.js';
import { createRepo } from './api/repo.js';
import { createState } from './state.js';
import { createRouter } from './router.js';
import { registerServiceWorker } from './push.js';
import { renderTabBar, toast, confirmDialog, choiceDialog, spinner } from './ui/components.js';
import { replace } from './ui/dom.js';
import { todayJst } from './lib/date.js';

const RELOAD_AFTER_MS = 5 * 60 * 1000;

const auth = createAuthClient({ config: CONFIG });
const rest = createRestClient({
  baseUrl: CONFIG.SUPABASE_URL,
  apiKey: CONFIG.SUPABASE_ANON_KEY,
  getAccessToken: (o) => auth.getAccessToken(o),
});
const repo = createRepo(rest);
const state = createState(repo);

const ctx = {
  config: CONFIG,
  auth,
  repo,
  state,
  membership: null,
  loginError: null,
  features: new Set(CONFIG.FEATURES || []),
  today: () => todayJst(new Date()),
  toast,
  confirm: confirmDialog,
  choose: choiceDialog,
  navigate(hash) {
    if (location.hash === hash) router.refresh();
    else location.hash = hash;
  },
  /** 所属情報を取り直す（join 後など） */
  async refreshMembership() {
    const s = auth.getSession();
    ctx.membership = s ? await repo.getMembership(s.user.id) : null;
    return ctx.membership;
  },
};

// P1 のタブ: 商品 / ＋登録 / 設定（セール・読取は FEATURES で追加）
const TABS = [
  { href: '#/products', label: '商品', icon: '☰', match: (p) => p === '/products' || p.startsWith('/products/') || p === '/compare' },
  { href: '#/prices/new', label: '＋登録', icon: '＋', match: (p) => p.startsWith('/prices') },
  { href: '#/settings', label: '設定', icon: '⚙', match: (p) => ['/settings', '/stores', '/family'].includes(p) },
];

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
  { pattern: '/', auth: 'member', view: async () => ({ render: () => location.replace('#/products') }) },
];

const app = document.getElementById('app');
const tabbar = document.getElementById('tabbar');
let swRegistered = false;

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
  if (!swRegistered) {
    swRegistered = true;
    registerServiceWorker();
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

function onRoute(loc, route) {
  const showTabs = route.auth === 'member';
  document.body.classList.toggle('no-tabs', !showTabs);
  if (showTabs) renderTabBar(tabbar, TABS, loc.path);
  else replace(tabbar);
}

const router = createRouter({ routes, container: app, guard, onRoute, ctx });

auth.onSignedOut(() => {
  ctx.membership = null;
  state.clear();
  if (!location.hash.startsWith('#/login')) location.replace('#/login');
});

// 画面復帰時、5 分以上経っていれば再読込
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !ctx.membership || !state.loadedAt) return;
  if (Date.now() - state.loadedAt < RELOAD_AFTER_MS) return;
  try {
    await state.reload();
    router.refresh();
  } catch {
    /* 次回に再試行 */
  }
});

// 認証リダイレクト（#access_token= / #error=）はルーターより前に処理する
const redirect = auth.consumeRedirect();
ctx.loginError = redirect.error;
router.start();
