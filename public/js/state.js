// メモリキャッシュ（stores, products, aliases, members, prices。P3: heartbeat）と変更通知
import { todayJst } from './lib/date.js';
import { groupPricesByProduct } from './lib/compare.js';

export const COLLECTIONS = ['stores', 'products', 'aliases', 'members', 'prices'];

/**
 * @param {object} repo
 * @param {{now?:()=>Date, heartbeat?:boolean}} [o] heartbeat: 全件の読み込み時に system_heartbeat も読む（P3。停止監視）
 */
export function createState(repo, { now = () => new Date(), heartbeat = false } = {}) {
  const data = { stores: [], products: [], aliases: [], members: [], prices: [], heartbeat: null };
  const listeners = new Set();
  let loadedAt = 0;
  let pricesLoadedAt = null; // prices を読み込んだ時刻（ISO。セールの既読化に使う）
  let pricesIndex = null;

  const loaders = {
    stores: () => repo.listStores(),
    products: () => repo.listProducts(),
    aliases: () => repo.listAliases(),
    members: () => repo.listMembers(),
    prices: () => repo.listPrices(todayJst(now())),
  };

  async function reload(names = COLLECTIONS) {
    const full = names.length === COLLECTIONS.length;
    // 稼働状況は表示用なので、読めなくても（0003 未実行・通信エラー）他の読み込みを失敗させない
    const hb = heartbeat && repo.getHeartbeat && (full || names.includes('heartbeat'))
      ? Promise.resolve().then(() => repo.getHeartbeat()).catch(() => null)
      : null;
    const cols = names.filter((n) => loaders[n]);
    const startedIso = now().toISOString();
    const results = await Promise.all(cols.map((n) => loaders[n]()));
    cols.forEach((n, i) => {
      data[n] = results[i];
    });
    if (hb) data.heartbeat = await hb;
    if (names.includes('prices')) {
      pricesIndex = null;
      pricesLoadedAt = startedIso;
    }
    if (full) loadedAt = Date.now();
    for (const fn of listeners) fn(names);
  }

  function clear() {
    for (const n of COLLECTIONS) data[n] = [];
    data.heartbeat = null;
    pricesLoadedAt = null;
    pricesIndex = null;
    loadedAt = 0;
  }

  return {
    data,
    reload,
    clear,
    get loadedAt() {
      return loadedAt;
    },
    get pricesLoadedAt() {
      return pricesLoadedAt;
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    product(id) {
      return data.products.find((p) => p.id === id) || null;
    },
    store(id) {
      return data.stores.find((s) => s.id === id) || null;
    },
    storeName(id) {
      return data.stores.find((s) => s.id === id)?.name ?? '（削除された店舗）';
    },
    pricesByProduct() {
      if (!pricesIndex) pricesIndex = groupPricesByProduct(data.prices);
      return pricesIndex;
    },
    pricesOf(productId) {
      return this.pricesByProduct().get(productId) || [];
    },
    categories() {
      const set = new Set();
      for (const p of data.products) if (p.category) set.add(p.category);
      return [...set].sort((a, b) => a.localeCompare(b, 'ja'));
    },
  };
}
