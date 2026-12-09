// S10 セール一覧（P3。設計書 2.4 S10・6.3）
// 開催中 / 開催予定のタブ、店舗フィルタ。表示したら rpc/mark_sales_seen で未読を既読にする（タブのバッジが消える）。
// NEW バッジは、この画面を開いた時点の「最後に見た日時」で判定し、表示中は消さない。
import { h, replace } from '../ui/dom.js';
import { badge, emptyState, pageHeader } from '../ui/components.js';
import { displayName } from '../lib/normalize.js';
import { saleListRows, salesSeenAt } from '../lib/sale.js';
import { unitPriceLabel } from '../lib/unit-price.js';
import { formatPrice, formatRate } from '../lib/format.js';
import { formatMd } from '../lib/date.js';

// 画面を離れてもタブ・店舗フィルタを保持する
const view = { tab: 'active', storeId: '' };

export function render(container, params, ctx) {
  const { state } = ctx;
  const today = ctx.today();
  const seen = ctx.salesSeen(); // 開いた時点の既読基準（NEW 表示用）

  const tabs = h('div', { class: 'seg', role: 'group', 'aria-label': '表示するセール' });
  const storeSel = h('select', { class: 'input', 'aria-label': '店舗で絞り込み' });
  const list = h('ul', { class: 'list sale-list' });
  const summary = h('p', { class: 'muted' });

  function counts() {
    const base = { prices: state.data.prices, products: state.data.products, stores: state.data.stores, today, storeId: view.storeId, ...seen };
    return {
      active: saleListRows({ ...base, tab: 'active' }).length,
      upcoming: saleListRows({ ...base, tab: 'upcoming' }).length,
    };
  }

  function renderTabs() {
    const c = counts();
    replace(tabs, [['active', `開催中（${c.active}）`], ['upcoming', `開催予定（${c.upcoming}）`]].map(([t, label]) => h('button', {
      type: 'button', class: `seg-btn${view.tab === t ? ' active' : ''}`, 'aria-pressed': view.tab === t ? 'true' : 'false',
      onClick: () => {
        view.tab = t;
        draw();
      },
    }, label)));
  }

  function renderStores() {
    if (view.storeId && !state.store(view.storeId)) view.storeId = '';
    replace(storeSel,
      h('option', { value: '' }, 'すべての店舗'),
      state.data.stores.map((s) => h('option', { value: s.id, selected: s.id === view.storeId }, s.name)));
  }

  function row(r) {
    const { sale, product } = r;
    return h('li', null,
      h('a', { class: `row sale-row${r.unseen ? ' unseen' : ''}`, href: `#/products/${product.id}` },
        h('div', { class: 'row-main' },
          h('div', { class: 'row-title' }, r.unseen ? badge('NEW', 'new') : null, r.unseen ? ' ' : null, displayName(product)),
          h('div', { class: 'row-sub' },
            r.storeName, '・', `${formatMd(sale.sale_start)}〜${formatMd(sale.sale_end)}`),
          sale.note ? h('div', { class: 'row-sub sale-note' }, sale.note) : null),
        h('div', { class: 'row-side' },
          h('div', { class: 'price sale-price' }, formatPrice(sale.price_incl_tax, product)),
          r.unitPrice ? h('div', { class: 'unit-price' }, unitPriceLabel(r.unitPrice)) : null,
          h('div', { class: 'badges' },
            Number.isFinite(r.discount) && r.discount > 0 ? badge(`通常比 ${formatRate(-r.discount)}`, 'sale') : null,
            r.lowest ? badge('最安', 'best') : null))));
  }

  function draw() {
    renderTabs();
    const rows = saleListRows({
      prices: state.data.prices, products: state.data.products, stores: state.data.stores,
      today, tab: view.tab, storeId: view.storeId, ...seen,
    });
    const nNew = rows.filter((r) => r.unseen).length;
    replace(summary, view.tab === 'active'
      ? `今日開催中のセール ${rows.length}件${nNew ? `（新着 ${nNew}件）` : ''}`
      : `これから始まるセール ${rows.length}件`);
    if (!rows.length) {
      replace(list, h('li', null, emptyState(view.tab === 'active'
        ? 'いま開催中のセールはありません。チラシや値札の読み取り、＋登録でセール価格を登録できます'
        : '開催予定のセールはありません')));
      return;
    }
    replace(list, rows.map(row));
  }

  storeSel.addEventListener('change', () => {
    view.storeId = storeSel.value;
    draw();
  });

  replace(container,
    pageHeader('セール'),
    tabs,
    h('div', { class: 'toolbar' }, storeSel),
    summary,
    list,
    ctx.features.has('flyer') && ctx.scanner
      ? h('a', { class: 'btn secondary block', href: '#/scan?mode=flyer' }, 'チラシを読み取ってセールを登録')
      : null);
  renderStores();
  draw();

  const unsub = state.subscribe((names) => {
    if (names.includes('stores')) renderStores();
    if (names.some((n) => ['prices', 'products', 'stores'].includes(n))) draw();
  });

  // 既読にする（一覧に読み込んだ時点まで。それ以降に家族が登録したセールは未読のまま。失敗しても表示は続ける）
  if (ctx.unseenSales() > 0) {
    const seenAt = salesSeenAt(state.data.prices, state.pricesLoadedAt);
    Promise.resolve()
      .then(() => ctx.repo.markSalesSeen(seenAt))
      .then(() => state.reload(['members']))
      .catch(() => {});
  }
  return unsub;
}
