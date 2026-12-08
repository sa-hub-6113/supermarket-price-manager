// S06 商品編集・統合
import { h, replace } from '../ui/dom.js';
import { field, unitSelect, pageHeader, withBusy, showError, toast, emptyState } from '../ui/components.js';
import { validateProduct } from '../lib/validate.js';
import { displayName, nameKey } from '../lib/normalize.js';
import { formatQuantity, sameSize } from '../lib/units.js';

function splitQuantity(product) {
  if (product.quantity === null || product.quantity === undefined || !product.unit) return { q: '', u: '' };
  const shown = formatQuantity(product.quantity, product.unit);
  const m = /^([\d.]+)(kg|L)$/.exec(shown);
  if (m) return { q: m[1], u: m[2] };
  return { q: String(Number(product.quantity)), u: product.unit };
}

function sizeText(p) {
  if (p.is_per_100g) return '量り売り';
  if (p.quantity === null || p.quantity === undefined) return '内容量なし';
  return formatQuantity(p.quantity, p.unit);
}

export function render(container, params, ctx) {
  const { state } = ctx;
  const product = state.product(params.id);
  if (!product) {
    replace(container, pageHeader('商品の編集', { back: '#/products' }), emptyState('商品が見つかりません'));
    return undefined;
  }
  let priceCount = null;
  let alive = true;

  const { q, u } = splitQuantity(product);
  const name = h('input', { type: 'text', class: 'input', maxlength: 80, value: product.name });
  const per100 = h('input', { type: 'checkbox', checked: product.is_per_100g });
  const per100Note = h('div', { class: 'field-hint' });
  const qty = h('input', { type: 'text', class: 'input qty', inputmode: 'decimal', value: q });
  const unit = unitSelect(u);
  const brand = h('input', { type: 'text', class: 'input', maxlength: 40, value: product.brand ?? '' });
  const category = h('input', { type: 'text', class: 'input', maxlength: 20, list: 'category-list', value: product.category ?? '' });
  const note = h('textarea', { class: 'input', rows: 2, maxlength: 200 });
  note.value = product.note ?? '';
  const fName = field('商品名', name);
  const fQty = field('内容量', h('div', { class: 'inline' }, qty, unit), { hint: 'サイズが変わった場合は、内容量を変更せず新しい商品を作ってください' });
  const fBrand = field('ブランド（任意）', brand);
  const fCategory = field('カテゴリ（任意）', category);
  const fNote = field('メモ（任意）', note);
  const qtyWarn = h('p', { class: 'notice-text', hidden: true }, '内容量を変更すると、この商品のすべての価格の単位価格が変わります。');
  const formError = h('div', { class: 'field-error', role: 'alert' });
  const saveBtn = h('button', { type: 'submit', class: 'btn primary block' }, '保存する');

  function syncPer100() {
    fQty.el.hidden = per100.checked;
    per100.disabled = priceCount === null || priceCount > 0;
    replace(per100Note, priceCount > 0 ? '価格が登録されているため量り売りの設定は変更できません。新しい商品として登録し直してください' : '');
  }
  function checkQtyChange() {
    const v = validateProduct({ name: name.value, quantity: qty.value, unit: unit.value, isPer100g: per100.checked });
    qtyWarn.hidden = !(v.ok && !sameSize(v.value, product));
  }
  qty.addEventListener('input', checkQtyChange);
  unit.addEventListener('change', checkQtyChange);
  per100.addEventListener('change', () => { syncPer100(); checkQtyChange(); });

  async function save() {
    for (const f of [fName, fQty, fBrand, fCategory, fNote]) f.setError('');
    replace(formError);
    const v = validateProduct({ name: name.value, quantity: qty.value, unit: unit.value, isPer100g: per100.checked, brand: brand.value, category: category.value, note: note.value });
    if (!v.ok) {
      fName.setError(v.errors.name);
      fQty.setError(v.errors.quantity || v.errors.unit);
      fBrand.setError(v.errors.brand);
      fCategory.setError(v.errors.category);
      fNote.setError(v.errors.note);
      return;
    }
    if (!sameSize(v.value, product)) {
      const ok = await ctx.confirm({ title: '内容量の変更', message: ['内容量を変更すると、この商品のすべての価格の単位価格が変わります。', 'サイズが変わった商品は、新しい商品として登録することをおすすめします。変更しますか？'], okLabel: '変更する' });
      if (!ok) return;
    }
    try {
      await ctx.repo.updateProduct(product.id, v.value);
      await state.reload(['products']);
      toast('保存しました');
      ctx.navigate(`#/products/${product.id}`);
    } catch (e) {
      if (e?.code === '23505') {
        replace(formError, '同じ名前・内容量の商品が既にあります。統合しますか？（下の「他の商品と統合」から選べます）');
        mergeSearch.value = v.value.name;
        renderMergeResults();
        return;
      }
      showError(e);
    }
  }

  // ---------- 別名 ----------
  const aliasList = h('ul', { class: 'list' });
  function renderAliases() {
    const aliases = state.data.aliases.filter((a) => a.product_id === product.id);
    replace(aliasList, aliases.length === 0
      ? h('li', { class: 'muted' }, '別名はありません')
      : aliases.map((a) => h('li', { class: 'row-inline' }, h('span', null, a.alias_key),
        h('button', { type: 'button', class: 'btn small danger-outline', onClick: async () => {
          try {
            await ctx.repo.deleteAlias(a.id);
            await state.reload(['aliases']);
            renderAliases();
          } catch (e) {
            showError(e);
          }
        } }, '削除'))));
  }

  // ---------- 統合 ----------
  const mergeSearch = h('input', { type: 'search', class: 'input', placeholder: '統合先の商品を検索', 'aria-label': '統合先の商品を検索' });
  const mergeResults = h('ul', { class: 'list pick-list' });
  function renderMergeResults() {
    const key = mergeSearch.value.trim() ? nameKey(mergeSearch.value) : '';
    const list = key ? state.data.products.filter((p) => p.id !== product.id && p.name_key.includes(key)).slice(0, 10) : [];
    replace(mergeResults, list.map((t) => h('li', null, h('button', { type: 'button', class: 'pick', onClick: () => merge(t) },
      displayName(t), t.brand ? h('span', { class: 'muted' }, ` ${t.brand}`) : null))));
  }
  mergeSearch.addEventListener('input', renderMergeResults);

  async function merge(target) {
    let n = priceCount;
    try {
      n = await ctx.repo.countPricesForProduct(product.id);
    } catch {
      /* 件数は参考表示 */
    }
    const ok = await ctx.confirm({
      title: '商品の統合',
      message: [
        `この商品の価格 ${n ?? '?'}件を「${displayName(target)}」へ移し、この商品を削除します。`,
        '同じ店舗の通常価格が両方にある場合は新しい方を残し、古い方は履歴に「削除」として記録されます。',
      ],
      okLabel: '統合する',
      danger: true,
    });
    if (!ok) return;
    if (!sameSize(product, target)) {
      const ok2 = await ctx.confirm({
        title: '内容量が異なります',
        message: [`内容量が異なります（${sizeText(product)} → ${sizeText(target)}）。`, '誤登録の修正以外では統合しないでください。本当に統合しますか？'],
        okLabel: '統合する',
        danger: true,
      });
      if (!ok2) return;
    }
    try {
      await ctx.repo.mergeProducts(product.id, target.id);
      await state.reload(['products', 'aliases', 'prices']);
      toast('統合しました');
      ctx.navigate(`#/products/${target.id}`);
    } catch (e) {
      showError(e);
    }
  }

  async function remove() {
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

  replace(container,
    pageHeader('商品の編集', { back: `#/products/${product.id}` }),
    h('form', { class: 'form', onSubmit: (e) => { e.preventDefault(); withBusy(saveBtn, save); } },
      fName.el,
      h('label', { class: 'check' }, per100, ' 量り売り（100gあたりの価格）'),
      per100Note,
      fQty.el,
      qtyWarn,
      fBrand.el,
      fCategory.el,
      h('datalist', { id: 'category-list' }, state.categories().map((c) => h('option', { value: c }))),
      fNote.el,
      formError,
      saveBtn),
    h('h2', null, '別名（画像読み取りで学習した表記）'),
    aliasList,
    h('h2', null, '他の商品と統合'),
    h('p', { class: 'muted' }, '同じ商品が重複して登録されたときに使います。'),
    mergeSearch,
    mergeResults,
    h('h2', null, '削除'),
    h('button', { type: 'button', class: 'btn danger block', onClick: remove }, 'この商品を削除'));
  syncPer100();
  renderAliases();

  ctx.repo.countPricesForProduct(product.id).then((n) => {
    if (!alive) return;
    priceCount = n;
    syncPer100();
  }).catch(() => {
    /* 不明な場合は変更不可のまま */
  });
  return () => {
    alive = false;
  };
}
