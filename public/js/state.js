// メモリキャッシュ（stores, products, aliases, members, prices）と変更通知
import { todayJst } from './lib/date.js';
import { groupPricesByProduct } from './lib/compare.js';

export const COLLECTIONS = ['stores', 'products', 'aliases', 'members', 'prices'];

export function createState(repo, { now = () => new Date() } = {}) {
  const data = { stores: [], products: [], aliases: [], members: [], prices: [] };
  const listeners = new Set();
  let loadedAt = 0;
  let pricesIndex = null;

  const loaders = {
    stores: () => repo.listStores(),
    products: () => repo.listProducts(),
    aliases: () => repo.listAliases(),
    members: () => repo.listMembers(),
    prices: () => repo.listPrices(todayJst(now())),
  };

  async function reload(names = COLLECTIONS) {
    const results = await Promise.all(names.map((n) => loaders[n]()));
    names.forEach((n, i) => {
      data[n] = results[i];
    });
    if (names.includes('prices')) pricesIndex = null;
    if (names.length === COLLECTIONS.length) loadedAt = Date.now();
    for (const fn of listeners) fn(names);
  }

  function clear() {
    for (const n of COLLECTIONS) data[n] = [];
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
