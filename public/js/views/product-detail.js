// S04 商品詳細・価格比較（店舗間比較）
import { h, replace } from '../ui/dom.js';
import { badge, emptyState, pageHeader, showError, toast } from '../ui/components.js';
import { displayName } from '../lib/normalize.js';
import { effectiveRows, rankStoreRows, upcomingSales, isStale } from '../lib/compare.js';
import { unitPriceLabel, unitPrice } from '../lib/unit-price.js';
import { formatQuantity } from '../lib/units.js';
import { formatPrice, formatRate, formatWho } from '../lib/format.js';
import { formatMd } from '../lib/date.js';

export function render(container, params, ctx) {
  const { state } = ctx;
  const today = ctx.today();

  async function removePrice(row, label) {
    const ok = await ctx.confirm({ title: '価格の削除', message: `${state.storeName(row.store_id)} の${label}（${formatPrice(row.price_incl_tax, state.product(row.product_id))}）を削除しますか？`, okLabel: '削除', danger: true });
    if (!ok) return;
    try {
      await ctx.repo.deletePrice(row.id);
      await state.reload(['prices']);
      toast('削除しました');
    } catch (e) {
      showError(e);
    }
  }

  async function removeProduct(product) {
    const ok = await ctx.confirm({ title: '商品の削除', message: [`「${displayName(product)}」を削除しますか？`, 'この商品の価格もすべて削除されます。'], okLabel: '削除', danger: true });
    if (!ok) return;
    try {
      await ctx.repo.deleteProduct(product.id);
      await state.reload(['products', 'aliases', 'prices']);
      toast('削除しました');
      ctx.navigate('#/products');
    } catch (e) {
      showError(e);
    }
  }

  function priceLine(row, label, product, { strike = false } = {}) {
    return h('div', { class: 'price-line' },
      h('span', { class: `label${strike ? ' strike' : ''}` }, `${label} ${formatPrice(row.price_incl_tax, product)}`),
      row.kind === 'sale' ? h('span', { class: 'muted' }, ` ${formatMd(row.sale_start)}〜${formatMd(row.sale_end)}`) : null,
      h('span', { class: 'who muted' }, ` ${formatWho(state.data.members, row.updated_by, row.observed_on)}`),
      isStale(row.observed_on, today) ? badge('古い?', 'stale') : null,
      h('span', { class: 'actions' },
        h('a', { class: 'btn small secondary', href: `#/prices/${row.id}/edit` }, '編集'),
        h('button', { type: 'button', class: 'btn small danger-outline', onClick: () => removePrice(row, label) }, '削除')));
  }

  function draw() {
    const product = state.product(params.id);
    if (!product) {
      replace(container, pageHeader('商品', { back: '#/products' }), emptyState('商品が見つかりません（削除された可能性があります）'));
      return;
    }
    const prices = state.pricesOf(product.id);
    const ranked = rankStoreRows(effectiveRows(prices, today), product);
    const upcoming = upcomingSales(prices, today);
    const sizeText = product.is_per_100g
      ? '量り売り（100gあたりの価格）'
      : product.quantity !== null && product.unit
        ? formatQuantity(product.quantity, product.unit)
        : null;
    const canCompare = Boolean(unitPrice(100, product));
    const compareHref = `#/compare?${new URLSearchParams({ ...(product.category ? { category: product.category } : {}), q: product.name_key, from: product.id }).toString()}`;

    replace(container,
      pageHeader(displayName(product), { back: '#/products' }),
      h('div', { class: 'card product-head' },
        h('div', null, sizeText
          ? h('span', null, sizeText)
          : h('a', { href: `#/products/${product.id}/edit`, class: 'warn-link' }, '内容量未設定（設定する）')),
        product.brand ? h('div', { class: 'muted' }, `ブランド: ${product.brand}`) : null,
        h('div', { class: 'muted' }, `カテゴリ: ${product.category || 'その他'}`),
        product.note ? h('div', { class: 'muted' }, product.note) : null,
        h('div', { class: 'actions' },
          h('a', { class: 'btn small secondary', href: `#/products/${product.id}/edit` }, '編集・統合'),
          h('button', { type: 'button', class: 'btn small danger-outline', onClick: () => removeProduct(product) }, '削除'))),
      h('h2', null, '店舗ごとの価格'),
      ranked.length === 0
        ? emptyState('まだ価格が登録されていません')
        : h('ul', { class: 'list store-cards' }, ranked.map((r) => h('li', { class: `card store-card${r.cheapest ? ' cheapest' : ''}` },
          h('div', { class: 'store-card-head' },
            h('span', { class: 'store-name' }, state.storeName(r.storeId)),
            r.cheapest ? badge('最安', 'best') : h('span', { class: 'diff' }, formatRate(r.diffRate)),
            r.isSale ? badge('SALE', 'sale') : null),
          h('div', { class: 'big-price' },
            formatPrice(r.effective, product),
            r.isSale && r.regular ? h('span', { class: 'strike muted small-text' }, ` ${formatPrice(r.regular.price_incl_tax, product)}`) : null,
            r.isSale ? h('span', { class: 'muted small-text' }, ` 〜${formatMd(r.sale.sale_end)}`) : null),
          r.unitPrice && !product.is_per_100g ? h('div', { class: 'unit-price' }, unitPriceLabel(r.unitPrice)) : null,
          r.regular ? priceLine(r.regular, '通常', product, { strike: r.isSale }) : null,
          r.sale ? priceLine(r.sale, 'セール', product) : null))),
      upcoming.length
        ? [h('h2', null, '開催予定のセール'),
          h('ul', { class: 'list' }, upcoming.map((s) => h('li', { class: 'card' },
            h('div', { class: 'store-name' }, state.storeName(s.store_id)),
            priceLine(s, 'セール', product))))]
        : null,
      h('div', { class: 'stack' },
        h('a', { class: 'btn primary block', href: `#/prices/new?productId=${product.id}` }, 'この商品の価格を追加'),
        canCompare ? h('a', { class: 'btn secondary block', href: compareHref }, '他サイズ・同カテゴリと比較') : null));
  }

  draw();
  return state.subscribe(draw);
}
