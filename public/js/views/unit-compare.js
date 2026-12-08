// S13 単位価格比較（商品横断）
import { h, replace } from '../ui/dom.js';
import { badge, pageHeader, emptyState } from '../ui/components.js';
import { compareProducts, makeProductFilter, OTHER_CATEGORY } from '../lib/compare.js';
import { displayName } from '../lib/normalize.js';
import { formatPrice, formatRate } from '../lib/format.js';
import { formatUnitPrice, dimLabel } from '../lib/unit-price.js';

export function render(container, params, ctx) {
  const { state } = ctx;
  const today = ctx.today();
  const opts = { category: params.category || '', q: params.q || '', includeSale: true, dim: null };
  const fromId = params.from || null;

  const catSel = h('select', { class: 'input', 'aria-label': 'カテゴリ' });
  const qInput = h('input', { type: 'search', class: 'input', value: opts.q, placeholder: 'キーワード（例 牛乳）', 'aria-label': 'キーワード' });
  const saleToggle = h('input', { type: 'checkbox', checked: true });
  const tabs = h('div', { class: 'seg', role: 'tablist' });
  const list = h('div', null);

  function fillCategories() {
    const cats = state.categories();
    replace(catSel,
      h('option', { value: '', selected: !opts.category }, 'すべてのカテゴリ'),
      cats.map((c) => h('option', { value: c, selected: c === opts.category }, c)),
      h('option', { value: OTHER_CATEGORY, selected: opts.category === OTHER_CATEGORY }, `${OTHER_CATEGORY}（未設定）`));
  }

  function draw() {
    const res = compareProducts(state.data.products, state.pricesByProduct(), today, {
      includeSale: opts.includeSale,
      filter: makeProductFilter({ category: opts.category, q: opts.q }),
    });
    if (!res.groups.some((g) => g.dim === opts.dim)) opts.dim = res.groups[0]?.dim ?? null;
    replace(tabs, res.groups.map((g) => h('button', {
      type: 'button',
      role: 'tab',
      class: `seg-btn${g.dim === opts.dim ? ' active' : ''}`,
      'aria-selected': g.dim === opts.dim ? 'true' : 'false',
      onClick: () => {
        opts.dim = g.dim;
        draw();
      },
    }, `${dimLabel(g.dim)} ${g.rows.length}`)));
    const group = res.groups.find((g) => g.dim === opts.dim);
    replace(list,
      group
        ? h('ol', { class: 'list rank-list' }, group.rows.map((r) => h('li', null,
          h('a', { class: `row${r.product.id === fromId ? ' highlight' : ''}`, href: `#/products/${r.product.id}` },
            h('div', { class: 'rank' }, String(r.rank)),
            h('div', { class: 'row-main' },
              h('div', { class: 'row-title' }, displayName(r.product)),
              r.product.brand ? h('div', { class: 'row-sub' }, r.product.brand) : null,
              h('div', { class: 'row-sub' }, `${state.storeName(r.best.storeId)} ${formatPrice(r.best.effective, r.product)}`)),
            h('div', { class: 'row-side' },
              h('div', { class: 'price' }, `${formatUnitPrice(r.unitPrice.value)}円`),
              h('div', { class: 'unit-price' }, r.unitPrice.basisLabel),
              h('div', { class: 'badges' },
                r.cheapestUnit ? badge('最安', 'best') : h('span', { class: 'diff' }, formatRate(r.diffRate)),
                r.best.isSale ? badge('SALE', 'sale') : null))))))
        : emptyState('比較できる商品がありません'),
      res.notComparable.length
        ? h('details', { class: 'not-comparable' },
          h('summary', null, `比較できない商品 ${res.notComparable.length}件`),
          h('p', { class: 'muted' }, '内容量が未設定か、価格が未登録の商品です。タップして内容量を設定できます。'),
          h('ul', { class: 'list' }, res.notComparable.map((p) => h('li', null,
            h('a', { class: 'row', href: `#/products/${p.id}/edit` }, displayName(p))))))
        : null);
  }

  catSel.addEventListener('change', () => {
    opts.category = catSel.value;
    draw();
  });
  qInput.addEventListener('input', () => {
    opts.q = qInput.value;
    draw();
  });
  saleToggle.addEventListener('change', () => {
    opts.includeSale = saleToggle.checked;
    draw();
  });

  replace(container,
    pageHeader('単位価格で比較', { back: fromId ? `#/products/${fromId}` : '#/products' }),
    h('div', { class: 'card filters' },
      catSel,
      qInput,
      h('label', { class: 'check' }, saleToggle, ' セール込み（開催中のセールを含める）')),
    tabs,
    list);
  fillCategories();
  draw();
  return state.subscribe(() => {
    fillCategories();
    draw();
  });
}
