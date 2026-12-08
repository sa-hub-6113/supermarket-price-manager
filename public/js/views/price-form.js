// S05 価格登録・編集
import { h, replace } from '../ui/dom.js';
import { field, unitSelect, pageHeader, withBusy, showError, toast, emptyState, spinner } from '../ui/components.js';
import { validatePriceInput, validateProduct, validateSavePricesPayload, validateStore, parseIntInput } from '../lib/validate.js';
import { displayName, findCandidates, nameKey, parseQuantityFromName } from '../lib/normalize.js';
import { formatQuantity, sameSize, toPer100 } from '../lib/units.js';
import { unitPrice, unitPriceLabel } from '../lib/unit-price.js';
import { toInclTax } from '../lib/tax.js';
import { formatPrice, formatYen } from '../lib/format.js';
import { formatMd } from '../lib/date.js';

const PER100_CATEGORIES = ['精肉', '鮮魚'];
const MAX_RESULTS = 8;

export function render(container, params, ctx) {
  const editId = params.id || null;
  if (!editId) {
    build(container, params, ctx, null);
    return undefined;
  }
  let alive = true;
  const existing = ctx.state.data.prices.find((p) => p.id === editId);
  if (existing) {
    build(container, params, ctx, existing);
  } else {
    replace(container, spinner());
    ctx.repo.getPrice(editId).then((row) => {
      if (!alive) return;
      if (!row) replace(container, pageHeader('価格の編集', { back: '#/products' }), emptyState('価格が見つかりません'));
      else build(container, params, ctx, row);
    }).catch((e) => {
      if (alive) {
        showError(e);
        replace(container, pageHeader('価格の編集', { back: '#/products' }), emptyState('読み込めませんでした'));
      }
    });
  }
  return () => {
    alive = false;
  };
}

function build(container, params, ctx, editing) {
  const { state } = ctx;
  const today = ctx.today();
  const isEdit = Boolean(editing);

  // ---------- 状態 ----------
  let productId = editing?.product_id ?? (state.product(params.productId) ? params.productId : null);
  let newMode = false;
  let per100Touched = false;

  // ---------- 商品選択 ----------
  const productSearch = h('input', { type: 'search', class: 'input', placeholder: '商品名で検索', autocomplete: 'off', 'aria-label': '商品を検索' });
  const productResults = h('ul', { class: 'list pick-list' });
  const productSelected = h('div', { class: 'selected-product' });
  const productError = h('div', { class: 'field-error', role: 'alert' });

  const npName = h('input', { type: 'text', class: 'input', maxlength: 80 });
  const npPer100 = h('input', { type: 'checkbox' });
  const npQty = h('input', { type: 'text', class: 'input qty', inputmode: 'decimal', placeholder: '例 1000' });
  const npUnit = unitSelect('');
  const npBrand = h('input', { type: 'text', class: 'input', maxlength: 40 });
  const npCategory = h('input', { type: 'text', class: 'input', maxlength: 20, list: 'category-list' });
  const categoryList = h('datalist', { id: 'category-list' }, state.categories().map((c) => h('option', { value: c })));
  const fName = field('商品名', npName);
  const qtyRow = h('div', { class: 'inline' }, npQty, npUnit);
  const fQty = field('内容量（任意）', qtyRow, { hint: 'kg・L は g・ml に換算して保存します' });
  fQty.input = npQty;
  const fBrand = field('ブランド（任意）', npBrand);
  const fCategory = field('カテゴリ（任意）', npCategory);
  const dupBox = h('div', { class: 'dup-box' });
  const newBox = h('div', { class: 'card new-product', hidden: true },
    h('h3', null, '新しい商品'),
    fName.el,
    h('label', { class: 'check' }, npPer100, ' 量り売り（100gあたりの価格で登録）'),
    fQty.el,
    fBrand.el,
    fCategory.el,
    categoryList,
    dupBox);

  // ---------- 店舗 ----------
  const storeSel = h('select', { class: 'input' });
  const fStore = field('店舗', storeSel);
  const newStoreName = h('input', { type: 'text', class: 'input', maxlength: 40, placeholder: '新しい店舗名' });
  const newStoreBtn = h('button', { type: 'button', class: 'btn secondary' }, '追加');
  const newStoreBox = h('div', { class: 'inline', hidden: true }, newStoreName, newStoreBtn);

  function fillStores(selected) {
    replace(storeSel,
      h('option', { value: '' }, '選んでください'),
      state.data.stores.map((s) => h('option', { value: s.id, selected: s.id === selected }, s.name)),
      h('option', { value: '__new__' }, '＋ 新しい店舗'));
  }
  fillStores(editing?.store_id ?? params.storeId ?? (state.data.stores.length === 1 ? state.data.stores[0].id : ''));

  // ---------- 種別・価格 ----------
  const kindRegular = h('input', { type: 'radio', name: 'kind', value: 'regular', checked: (editing?.kind ?? 'regular') === 'regular', disabled: isEdit });
  const kindSale = h('input', { type: 'radio', name: 'kind', value: 'sale', checked: editing?.kind === 'sale', disabled: isEdit });
  const kindBox = h('div', { class: 'radio-row', role: 'radiogroup', 'aria-label': '種別' },
    h('label', { class: 'check' }, kindRegular, ' 通常価格'),
    h('label', { class: 'check' }, kindSale, ' セール価格'));
  const price = h('input', { type: 'text', class: 'input price-input', inputmode: 'numeric', value: editing?.price_incl_tax ?? '', autocomplete: 'off' });
  const fPrice = field('税込価格（円）', price);
  const priceLabel = fPrice.el.querySelector('label');

  const packGrams = h('input', { type: 'text', class: 'input', inputmode: 'decimal', placeholder: '重さ g' });
  const packPrice = h('input', { type: 'text', class: 'input', inputmode: 'numeric', placeholder: '税込価格' });
  const packBtn = h('button', { type: 'button', class: 'btn secondary' }, '換算');
  const packBox = h('details', { class: 'pack-helper', hidden: true },
    h('summary', null, 'パック表示から換算'),
    h('div', { class: 'inline' }, packGrams, h('span', null, 'g'), packPrice, h('span', null, '円'), packBtn));

  const taxToggle = h('input', { type: 'checkbox', checked: Boolean(editing?.price_excl_tax) });
  const exclInput = h('input', { type: 'text', class: 'input', inputmode: 'numeric', value: editing?.price_excl_tax ?? '', placeholder: '税抜価格' });
  const rateSel = h('select', { class: 'input', 'aria-label': '税率' },
    h('option', { value: '8', selected: (editing?.tax_rate ?? 8) === 8 }, '8%'),
    h('option', { value: '10', selected: editing?.tax_rate === 10 }, '10%'));
  const exclBox = h('div', { class: 'inline', hidden: !editing?.price_excl_tax }, exclInput, rateSel);
  const fExcl = field('', exclBox);
  replace(fExcl.el.querySelector('label'));

  const saleStart = h('input', { type: 'date', class: 'input', value: editing?.sale_start ?? today });
  const saleEnd = h('input', { type: 'date', class: 'input', value: editing?.sale_end ?? today });
  const fSaleStart = field('セール開始日', saleStart);
  const fSaleEnd = field('セール終了日', saleEnd, { hint: '期間は最大62日' });
  const saleBox = h('div', { class: 'sale-box', hidden: (editing?.kind ?? 'regular') !== 'sale' }, fSaleStart.el, fSaleEnd.el);

  const observed = h('input', { type: 'date', class: 'input', value: editing?.observed_on ?? today });
  const fObserved = field('確認日', observed);
  const note = h('textarea', { class: 'input', rows: 2, maxlength: 200 });
  note.value = editing?.note ?? '';
  const fNote = field('メモ（任意）', note);

  const info = h('div', { class: 'info-box', 'aria-live': 'polite' });
  const saleChoice = { value: 'update' };
  const saveBtn = h('button', { type: 'submit', class: 'btn primary block' }, isEdit ? '更新する' : '保存する');

  // ---------- 計算 ----------
  function kind() {
    return kindSale.checked ? 'sale' : 'regular';
  }

  function newProductValue() {
    return validateProduct({
      name: npName.value, isPer100g: npPer100.checked, quantity: npQty.value, unit: npUnit.value,
      brand: npBrand.value, category: npCategory.value,
    });
  }

  /** 選択中または入力中の商品のサイズ情報 */
  function currentSize() {
    if (productId) return state.product(productId);
    if (newMode) {
      const v = newProductValue();
      if (npPer100.checked) return { is_per_100g: true };
      if (v.ok) return { quantity: v.value.quantity, unit: v.value.unit, is_per_100g: false };
    }
    return null;
  }

  function isPer100() {
    return Boolean(currentSize()?.is_per_100g);
  }

  function sameSaleRows() {
    if (!productId || kind() !== 'sale') return [];
    return state.data.prices.filter((p) => p.product_id === productId && p.store_id === storeSel.value && p.kind === 'sale'
      && p.sale_start === saleStart.value && p.sale_end === saleEnd.value && p.id !== editing?.id);
  }

  function updateInfo() {
    const per = isPer100();
    replace(priceLabel, per ? '100gあたりの税込価格（円）' : '税込価格（円）');
    packBox.hidden = !per;
    saleBox.hidden = kind() !== 'sale';
    const items = [];
    const size = currentSize();
    const p = parseIntInput(price.value);
    if (size && Number.isInteger(p) && p > 0) {
      const up = unitPrice(p, size);
      if (up && !per) items.push(h('p', null, `単位価格: ${unitPriceLabel(up)}`));
    }
    if (size && !size.is_per_100g && (size.quantity === null || size.quantity === undefined)) {
      items.push(h('p', { class: 'muted' }, 'この商品は内容量が未設定のため単位価格を計算できません'));
    }
    if (!isEdit && productId && storeSel.value && kind() === 'regular') {
      const reg = state.data.prices.find((x) => x.product_id === productId && x.store_id === storeSel.value && x.kind === 'regular');
      if (reg) {
        const prod = state.product(productId);
        items.push(h('p', { class: 'notice-text' }, Number.isInteger(p) && p > 0
          ? `既存の通常価格 ${formatPrice(reg.price_incl_tax, prod)} を ${formatPrice(p, prod)} に更新します`
          : `既存の通常価格 ${formatPrice(reg.price_incl_tax, prod)} があります（保存すると更新されます）`));
      }
    }
    if (!isEdit) {
      const same = sameSaleRows();
      const prod = state.product(productId);
      if (same.some((x) => x.price_incl_tax === p)) {
        items.push(h('p', { class: 'notice-text' }, '同じ期間・同じ価格のセールが登録済みです（保存しても重複は追加されません）'));
      } else if (same.length) {
        const ex = same[0];
        const upd = h('input', { type: 'radio', name: 'sale-choice', value: 'update', checked: saleChoice.value === 'update', onChange: () => { saleChoice.value = 'update'; } });
        const add = h('input', { type: 'radio', name: 'sale-choice', value: 'add', checked: saleChoice.value === 'add', onChange: () => { saleChoice.value = 'add'; } });
        items.push(h('div', { class: 'notice-text' },
          h('p', null, `同じ期間のセール（${formatPrice(ex.price_incl_tax, prod)}）が登録済みです。`),
          h('label', { class: 'check' }, upd, ' 既存を更新'),
          h('label', { class: 'check' }, add, ' 別に追加')));
      }
    }
    replace(info, items);
  }

  function renderSelectedProduct() {
    productError.textContent = '';
    if (productId) {
      const p = state.product(productId);
      replace(productSelected,
        h('div', { class: 'card selected' },
          h('span', { class: 'strong' }, p ? displayName(p) : '（不明な商品）'),
          p?.brand ? h('span', { class: 'muted' }, ` ${p.brand}`) : null,
          isEdit ? null : h('button', { type: 'button', class: 'btn small link', onClick: () => { productId = null; renderSelectedProduct(); productSearch.focus(); } }, '変更')));
      productSearch.hidden = true;
      productResults.hidden = true;
      newBox.hidden = true;
      newMode = false;
    } else {
      replace(productSelected);
      productSearch.hidden = newMode;
      productResults.hidden = newMode;
      newBox.hidden = !newMode;
      renderResults();
    }
    updateInfo();
  }

  function renderResults() {
    const q = productSearch.value.trim();
    const key = q ? nameKey(q) : '';
    const matches = key
      ? state.data.products.filter((p) => p.name_key.includes(key) || p.name.toLowerCase().includes(q.toLowerCase())).slice(0, MAX_RESULTS)
      : [];
    replace(productResults,
      matches.map((p) => h('li', null, h('button', { type: 'button', class: 'pick', onClick: () => { productId = p.id; renderSelectedProduct(); } },
        displayName(p), p.brand ? h('span', { class: 'muted' }, ` ${p.brand}`) : null))),
      h('li', null, h('button', { type: 'button', class: 'pick new', onClick: startNew }, q ? `「${q}」を新しい商品として登録` : '新しい商品として登録')));
  }

  function startNew() {
    newMode = true;
    npName.value = productSearch.value.trim();
    autofillQuantity();
    renderSelectedProduct();
    npName.focus();
    renderDuplicates();
  }

  function autofillQuantity() {
    if (npPer100.checked || npQty.value.trim()) return;
    const q = parseQuantityFromName(npName.value);
    if (q) {
      const shown = formatQuantity(q.quantity, q.unit);
      const m = /^([\d.]+)(kg|L)$/.exec(shown);
      if (m) {
        npQty.value = m[1];
        npUnit.value = m[2];
      } else {
        npQty.value = String(q.quantity);
        npUnit.value = q.unit;
      }
    }
  }

  function renderDuplicates() {
    if (!newMode || !npName.value.trim()) {
      replace(dupBox);
      return;
    }
    const v = newProductValue();
    const input = { name: npName.value, brand: npBrand.value, isPer100g: npPer100.checked };
    if (v.ok && v.value.quantity !== null) Object.assign(input, { quantity: v.value.quantity, unit: v.value.unit });
    if (v.ok) input.key = v.value.name_key;
    const cands = findCandidates(input, state.data.products, state.data.aliases);
    if (!cands.length) {
      replace(dupBox);
      return;
    }
    replace(dupBox,
      h('p', { class: 'muted' }, '似た商品があります。同じ商品なら選んでください（サイズ違いは新しい商品として登録できます）'),
      h('ul', { class: 'list pick-list' }, cands.map((c) => h('li', null,
        h('button', { type: 'button', class: 'pick', onClick: () => { productId = c.product.id; renderSelectedProduct(); } },
          displayName(c.product),
          c.nameMatch === 'exact' && c.sizeMatch === 'same' ? h('span', { class: 'badge warn' }, '既に登録されています')
            : c.sizeMatch === 'different' ? h('span', { class: 'badge' }, 'サイズ違い') : null)))));
  }

  // ---------- イベント ----------
  productSearch.addEventListener('input', renderResults);
  npName.addEventListener('input', () => { renderDuplicates(); updateInfo(); });
  npName.addEventListener('change', () => { autofillQuantity(); renderDuplicates(); updateInfo(); });
  npPer100.addEventListener('change', () => {
    per100Touched = true;
    fQty.el.hidden = npPer100.checked;
    renderDuplicates();
    updateInfo();
  });
  for (const el of [npQty, npUnit, npBrand]) el.addEventListener('input', () => { renderDuplicates(); updateInfo(); });
  npUnit.addEventListener('change', () => { renderDuplicates(); updateInfo(); });
  npCategory.addEventListener('input', () => {
    if (!per100Touched) {
      npPer100.checked = PER100_CATEGORIES.includes(npCategory.value.trim());
      fQty.el.hidden = npPer100.checked;
    }
    renderDuplicates();
    updateInfo();
  });
  storeSel.addEventListener('change', () => {
    newStoreBox.hidden = storeSel.value !== '__new__';
    if (storeSel.value === '__new__') newStoreName.focus();
    updateInfo();
  });
  newStoreBtn.addEventListener('click', () => withBusy(newStoreBtn, async () => {
    const v = validateStore({ name: newStoreName.value });
    fStore.setError(v.errors.name);
    if (!v.ok) return;
    try {
      const s = await ctx.repo.createStore({ ...v.value, sort_order: state.data.stores.length });
      await state.reload(['stores']);
      fillStores(s.id);
      newStoreBox.hidden = true;
      newStoreName.value = '';
      toast('店舗を追加しました');
      updateInfo();
    } catch (e) {
      showError(e);
    }
  }));
  for (const el of [kindRegular, kindSale]) el.addEventListener('change', updateInfo);
  price.addEventListener('input', updateInfo);
  for (const el of [saleStart, saleEnd]) el.addEventListener('change', updateInfo);
  taxToggle.addEventListener('change', () => {
    exclBox.hidden = !taxToggle.checked;
    if (taxToggle.checked) exclInput.focus();
  });
  const recalc = () => {
    const ex = parseIntInput(exclInput.value);
    const v = Number.isInteger(ex) ? toInclTax(ex, Number(rateSel.value), 'floor') : null;
    if (v !== null && v > 0) price.value = String(v);
    updateInfo();
  };
  exclInput.addEventListener('input', recalc);
  rateSel.addEventListener('change', recalc);
  packBtn.addEventListener('click', () => {
    const g = Number(String(packGrams.value).normalize('NFKC').trim());
    const pp = parseIntInput(packPrice.value);
    const v = Number.isInteger(pp) ? toPer100(pp, g) : null;
    if (v === null) {
      toast('重さ（1〜10000g）と税込価格を正しく入力してください', 'error');
      return;
    }
    price.value = String(v);
    const memo = `${g}g ${formatYen(pp)}`;
    if (!note.value.includes(memo)) note.value = note.value ? `${note.value} ${memo}` : memo;
    taxToggle.checked = false;
    exclBox.hidden = true;
    exclInput.value = '';
    updateInfo();
  });

  // ---------- 保存 ----------
  function clearErrors() {
    for (const f of [fName, fQty, fBrand, fCategory, fStore, fPrice, fExcl, fSaleStart, fSaleEnd, fObserved, fNote]) f.setError('');
    productError.textContent = '';
  }

  function priceInput() {
    return validatePriceInput({
      kind: kind(),
      priceInclTax: price.value,
      priceExclTax: taxToggle.checked ? exclInput.value : '',
      taxRate: taxToggle.checked ? rateSel.value : '',
      saleStart: saleStart.value,
      saleEnd: saleEnd.value,
      observedOn: observed.value,
      note: note.value,
    }, { today });
  }

  function showPriceErrors(errs) {
    fPrice.setError(errs.priceInclTax);
    fExcl.setError(errs.priceExclTax || errs.taxRate);
    fSaleStart.setError(errs.saleStart);
    fSaleEnd.setError(errs.saleEnd);
    fObserved.setError(errs.observedOn);
    fNote.setError(errs.note);
  }

  async function save() {
    clearErrors();
    const vp = priceInput();
    if (isEdit) {
      if (!vp.ok) return showPriceErrors(vp.errors);
      try {
        await ctx.repo.updatePrice(editing.id, vp.value);
        await state.reload(['prices']);
        toast('更新しました');
        ctx.navigate(`#/products/${editing.product_id}`);
      } catch (e) {
        showError(e);
      }
      return undefined;
    }

    let newProduct = null;
    let ok = true;
    if (!productId && !newMode) {
      productError.textContent = '商品を選ぶか、新しい商品として登録してください';
      ok = false;
    }
    if (newMode) {
      const v = newProductValue();
      if (!v.ok) {
        fName.setError(v.errors.name);
        fQty.setError(v.errors.quantity || v.errors.unit);
        fBrand.setError(v.errors.brand);
        fCategory.setError(v.errors.category);
        ok = false;
      } else {
        const dup = state.data.products.find((p) => p.name_key === v.value.name_key && sameSize(p, v.value));
        if (dup) {
          fName.setError('同じ名前・内容量の商品が既に登録されています。候補から選んでください');
          ok = false;
        }
        newProduct = v.value;
      }
    }
    if (!storeSel.value || storeSel.value === '__new__') {
      fStore.setError('店舗を選んでください');
      ok = false;
    }
    if (!vp.ok) {
      showPriceErrors(vp.errors);
      ok = false;
    }
    if (!ok) return undefined;

    try {
      // 同じ期間のセール（価格違い）が既にあり「既存を更新」を選んだ場合は PATCH
      const same = sameSaleRows();
      if (productId && same.length && !same.some((x) => x.price_incl_tax === vp.value.price_incl_tax) && saleChoice.value === 'update') {
        await ctx.repo.updatePrice(same[0].id, vp.value);
        await state.reload(['prices']);
        toast('既存のセールを更新しました');
        ctx.navigate(`#/products/${productId}`);
        return undefined;
      }
      const item = {
        product_id: productId,
        new_product: productId ? null : {
          name: newProduct.name, name_key: newProduct.name_key, quantity: newProduct.quantity, unit: newProduct.unit,
          is_per_100g: newProduct.is_per_100g, brand: newProduct.brand, category: newProduct.category,
        },
        alias_key: null,
        ...vp.value,
      };
      const payload = validateSavePricesPayload({ store_id: storeSel.value, source: 'manual', items: [item] });
      if (!payload.ok) {
        toast('入力内容を確認してください', 'error');
        return undefined;
      }
      const r = await ctx.repo.savePrices(payload.value);
      await state.reload(productId ? ['prices'] : ['products', 'prices']);
      if (r && r.skipped_duplicates > 0) toast('同じセールが登録済みのため追加しませんでした');
      else toast('保存しました');
      const pid = productId ?? state.data.products.find((p) => p.name_key === newProduct.name_key && sameSize(p, newProduct))?.id;
      ctx.navigate(pid ? `#/products/${pid}` : '#/products');
    } catch (e) {
      showError(e);
    }
    return undefined;
  }

  const product = editing ? state.product(editing.product_id) : null;
  replace(container,
    pageHeader(isEdit ? '価格の編集' : '価格の登録', { back: productId ? `#/products/${productId}` : '#/products' }),
    h('form', { class: 'form', onSubmit: (e) => { e.preventDefault(); withBusy(saveBtn, save); } },
      h('div', { class: 'field' },
        h('label', null, '商品'),
        productSearch, productResults, productSelected, newBox, productError),
      isEdit
        ? h('div', { class: 'field' }, h('label', null, '店舗'), h('div', { class: 'card' }, state.storeName(editing.store_id)))
        : [fStore.el, newStoreBox],
      h('div', { class: 'field' }, h('label', null, '種別'), kindBox),
      fPrice.el,
      packBox,
      h('label', { class: 'check' }, taxToggle, ' 税抜から計算'),
      fExcl.el,
      saleBox,
      fObserved.el,
      fNote.el,
      info,
      isEdit && editing.kind === 'sale' ? h('p', { class: 'muted' }, `現在の期間: ${formatMd(editing.sale_start)}〜${formatMd(editing.sale_end)}`) : null,
      isEdit && product ? h('p', { class: 'muted' }, `更新前: ${formatPrice(editing.price_incl_tax, product)}`) : null,
      saveBtn));
  renderSelectedProduct();
  if (!productId && !isEdit) productSearch.focus();
}
