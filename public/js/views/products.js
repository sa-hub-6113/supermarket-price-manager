// S03 商品一覧（ホーム）
import { h, replace } from '../ui/dom.js';
import { badge, emptyState } from '../ui/components.js';
import { nameKey, displayName } from '../lib/normalize.js';
import { productBest, OTHER_CATEGORY } from '../lib/compare.js';
import { unitPriceLabel } from '../lib/unit-price.js';
import { formatPrice } from '../lib/format.js';
import { heartbeatAlert } from '../lib/heartbeat.js';

// 画面を離れても検索条件を保持する
const view = { q: '', category: '', sort: 'name' };

function lastUpdated(product, prices) {
  let t = product.updated_at || '';
  for (const p of prices) if ((p.updated_at || '') > t) t = p.updated_at;
  return t;
}

export function render(container, params, ctx) {
  const { state } = ctx;
  const today = ctx.today();

  const search = h('input', { type: 'search', class: 'input', placeholder: '商品名で検索', value: view.q, 'aria-label': '商品名で検索', enterkeyhint: 'search' });
  const sortSel = h('select', { class: 'input', 'aria-label': '並び順' },
    h('option', { value: 'name', selected: view.sort === 'name' }, '名前順'),
    h('option', { value: 'recent', selected: view.sort === 'recent' }, '最近更新順'),
    h('option', { value: 'unit', selected: view.sort === 'unit' }, '単位価格が安い順'));
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'カテゴリ' });
  const compareBox = h('div', { class: 'compare-link' });
  const list = h('ul', { class: 'list product-list' });
  const banners = h('div', { class: 'banners' });

  // [P3] 新着セールのバナーと、毎日のジョブの停止警告（6.3・M-8）
  function renderBanners() {
    if (!ctx.features.has('sales')) return;
    const n = ctx.unseenSales();
    replace(banners,
      heartbeatAlert(state.data.heartbeat, new Date())
        ? h('a', { class: 'banner danger', href: '#/settings', role: 'alert' },
          '毎日の自動処理が止まっています。設定 > 稼働状況 を確認してください')
        : null,
      n > 0
        ? h('a', { class: 'banner sale', href: '#/sales' }, h('span', null, `新しいセール ${n}件`), h('span', { class: 'chev' }, '›'))
        : null);
  }

  function renderChips() {
    const cats = state.categories();
    const hasOther = state.data.products.some((p) => !p.category);
    const all = [''].concat(cats, hasOther ? [OTHER_CATEGORY] : []);
    if (view.category && !all.includes(view.category)) view.category = '';
    replace(chips, all.map((c) => h('button', {
      type: 'button',
      class: `chip${view.category === c ? ' active' : ''}`,
      'aria-pressed': view.category === c ? 'true' : 'false',
      onClick: () => {
        view.category = c;
        renderChips();
        renderList();
      },
    }, c || 'すべて')));
    replace(compareBox, view.category
      ? h('a', { class: 'btn secondary small', href: `#/compare?category=${encodeURIComponent(view.category)}` }, 'このカテゴリを単位価格で比較')
      : null);
  }

  function renderList() {
    const key = view.q.trim() ? nameKey(view.q) : '';
    const raw = view.q.trim().toLowerCase();
    const aliasByProduct = new Map();
    for (const a of state.data.aliases) {
      if (!aliasByProduct.has(a.product_id)) aliasByProduct.set(a.product_id, []);
      aliasByProduct.get(a.product_id).push(a.alias_key);
    }
    let rows = state.data.products.filter((p) => {
      if (view.category) {
        if (view.category === OTHER_CATEGORY ? Boolean(p.category) && p.category !== OTHER_CATEGORY : p.category !== view.category) return false;
      }
      if (!key) return true;
      return p.name_key.includes(key)
        || (aliasByProduct.get(p.id) || []).some((k) => k.includes(key))
        || String(p.name).toLowerCase().includes(raw);
    }).map((p) => {
      const prices = state.pricesOf(p.id);
      return { p, best: productBest(p, prices, today), hasSale: prices.some((x) => x.kind === 'sale' && x.sale_start <= today && x.sale_end >= today), updated: lastUpdated(p, prices) };
    });
    if (view.sort === 'recent') {
      rows.sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0));
    } else if (view.sort === 'unit') {
      rows.sort((a, b) => {
        const av = a.best?.unitPrice?.value;
        const bv = b.best?.unitPrice?.value;
        if (av === undefined && bv === undefined) return 0;
        if (av === undefined) return 1;
        if (bv === undefined) return -1;
        return av - bv;
      });
    }
    // 'name' は DB の並び（name_key → 内容量）のまま。同じ名前のサイズ違いが隣り合う
    if (rows.length === 0) {
      replace(list, h('li', null, emptyState(state.data.products.length ? '該当する商品がありません' : 'まだ商品がありません。下の「＋登録」から価格を登録してください')));
      return;
    }
    replace(list, rows.map(({ p, best, hasSale }) => h('li', null,
      h('a', { class: 'row', href: `#/products/${p.id}` },
        h('div', { class: 'row-main' },
          h('div', { class: 'row-title' }, displayName(p)),
          p.brand ? h('div', { class: 'row-sub' }, p.brand) : null),
        h('div', { class: 'row-side' },
          best
            ? [
              h('div', { class: 'price' }, formatPrice(best.effective, p), ' ', h('span', { class: 'store' }, state.storeName(best.storeId))),
              best.unitPrice && !p.is_per_100g ? h('div', { class: 'unit-price' }, unitPriceLabel(best.unitPrice)) : null,
              h('div', { class: 'badges' }, hasSale ? badge('SALE', 'sale') : null, best.stale ? badge('古い?', 'stale') : null),
            ]
            : h('div', { class: 'muted' }, '価格なし'))))));
  }

  search.addEventListener('input', () => {
    view.q = search.value;
    renderList();
  });
  sortSel.addEventListener('change', () => {
    view.sort = sortSel.value;
    renderList();
  });

  replace(container,
    h('section', null,
      banners,
      h('div', { class: 'toolbar' }, search, sortSel),
      chips,
      compareBox,
      list));
  renderBanners();
  renderChips();
  renderList();
  const unsub = state.subscribe(() => {
    renderBanners();
    renderChips();
    renderList();
  });
  return unsub;
}
