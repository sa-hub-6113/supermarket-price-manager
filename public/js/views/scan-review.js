// S09 読み取り結果確認・修正（P2。P3: チラシは複数枚の結果をまとめて表示し、店舗とチラシ期間を一括で指定・修正できる）
import { h, replace } from '../ui/dom.js';
import { pageHeader, unitSelect, emptyState, withBusy, showError, toast } from '../ui/components.js';
import { displayName } from '../lib/normalize.js';
import { formatQuantity } from '../lib/units.js';
import { unitPrice, unitPriceLabel } from '../lib/unit-price.js';
import { formatPrice, formatYen } from '../lib/format.js';
import { parseIntInput } from '../lib/validate.js';
import {
  toReviewItems, matchReviewItem, applyAutoLink, setPer100, itemFlags, findSaleConflict,
  buildSavePlan, executeSavePlan, summarizeSave, candidateLabel, packMemo, FLAG_LABELS, applyPeriod, needsPeriod,
} from '../lib/scan-review.js';
import { MAX_FLYER_PARTS } from '../lib/flyer.js';
import { REVIEW_KEY, FLYER_DISABLED_MESSAGE } from './scan.js';
import { FLYER_IN_TAG_WARNING } from '../lib/scan-parse.js';
import { diffDays } from '../lib/date.js';

const NEW = '__new__';

function numOrNull(v) {
  const s = String(v ?? '').normalize('NFKC').replace(/[,\s]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

export function render(container, params, ctx) {
  const { state } = ctx;
  const today = ctx.today();
  const review = ctx.session.get(REVIEW_KEY);

  if (!review || !review.result) {
    replace(container,
      pageHeader('読み取り結果の確認', { back: '#/scan' }),
      emptyState('確認中の読み取り結果はありません'),
      h('a', { class: 'btn primary block', href: '#/scan' }, '画像読み取りへ'));
    return undefined;
  }

  const mode = review.mode === 'flyer' ? 'flyer' : 'tag';
  if (mode === 'flyer' && !review.period) review.period = { start: review.result.period?.start ?? null, end: review.result.period?.end ?? null };
  if (!Array.isArray(review.items)) {
    review.items = toReviewItems(review.result, { mode, products: state.data.products, aliases: state.data.aliases, period: review.period ?? undefined });
  }
  let items = review.items;
  const errorsByKey = new Map();

  function persist() {
    review.items = items;
    ctx.session.set(REVIEW_KEY, review);
  }
  persist();

  // ---------- ヘッダ ----------
  const storeSel = h('select', { class: 'input', id: 'review-store' },
    h('option', { value: '' }, '選んでください'),
    state.data.stores.map((s) => h('option', { value: s.id, selected: s.id === review.storeId }, s.name)));
  storeSel.addEventListener('change', () => {
    review.storeId = storeSel.value;
    persist();
    for (const it of items) refreshCard(it.key);
  });
  const storeError = h('div', { class: 'field-error', role: 'alert' });
  const hint = review.result.storeNameHint;
  // チラシを使えない構成では、存在しない「チラシ」モードを案内しない（レビュー P3 L-12）
  const warnings = (review.result.warnings || []).map((w) => (w === FLYER_IN_TAG_WARNING && !ctx.features.has('flyer') ? FLYER_DISABLED_MESSAGE : w));

  // [P3] チラシ: チラシ期間（全品目の既定）を一括で指定・修正する
  let periodBox = null;
  const periodError = h('div', { class: 'field-error', role: 'alert' });
  if (mode === 'flyer') {
    const pStart = h('input', { type: 'date', class: 'input', id: 'review-period-start', value: review.period.start ?? '', 'aria-label': 'チラシ期間の開始日' });
    const pEnd = h('input', { type: 'date', class: 'input', id: 'review-period-end', value: review.period.end ?? '', 'aria-label': 'チラシ期間の終了日' });
    const onPeriod = () => {
      const next = { start: pStart.value || null, end: pEnd.value || null };
      // 誤った期間を全品目に広げない（その場で検証。レビュー P3 L-6）
      if (next.start && next.end && next.start > next.end) {
        replace(periodError, '終了日は開始日以降にしてください');
        return;
      }
      if (next.start && next.end && diffDays(next.start, next.end) > 62) {
        replace(periodError, 'セール期間は最大 62 日です');
        return;
      }
      review.period = next;
      items = applyPeriod(items, review.period);
      replace(periodError);
      persist();
      for (const it of items) refreshCard(it.key);
    };
    pStart.addEventListener('change', onPeriod);
    pEnd.addEventListener('change', onPeriod);
    const applyAll = h('button', {
      type: 'button', class: 'btn secondary small',
      onClick: () => {
        items = applyPeriod(items, review.period, { force: true });
        persist();
        for (const it of items) refreshCard(it.key);
        toast('全品目の期間をチラシ期間にしました');
      },
    }, '全品目に適用');
    const parts = Number(review.result.parts) || 1;
    periodBox = h('div', { class: 'flyer-period' },
      h('div', { class: 'field' },
        h('label', { for: 'review-period-start' }, 'チラシ期間（全品目の既定）'),
        h('div', { class: 'inline' }, pStart, h('span', null, '〜'), pEnd),
        h('div', { class: 'field-hint' }, '変更すると、期間を個別に変えていない品目にまとめて反映します。'),
        periodError),
      h('div', { class: 'actions' }, applyAll),
      h('p', { class: 'muted' }, `${parts}枚の写真から読み取りました。`),
      parts < MAX_FLYER_PARTS
        ? h('a', { class: 'btn secondary small', href: '#/scan?mode=flyer' }, '写真を追加で読み取る（残り半分など）')
        : null);
  }

  const head = h('div', { class: 'card' },
    h('div', { class: 'field' }, h('label', { for: 'review-store' }, mode === 'flyer' ? '店舗（全品目）' : '店舗'), storeSel, storeError),
    hint ? h('p', { class: 'muted' }, `画像の店名: ${hint}`) : null,
    periodBox,
    review.source === 'sample' ? h('p', { class: 'flag' }, 'サンプルの読み取り結果です（画像は読み取っていません）') : null,
    warnings.map((w) => h('p', { class: 'flag' }, w)),
    h('p', { class: 'muted' }, `${items.length}件を読み取りました。内容を確認・修正してから登録してください。`),
    items.length > 1
      ? h('div', { class: 'actions select-all' },
        h('button', { type: 'button', class: 'btn small secondary', onClick: () => setAll(true) }, 'すべて登録する'),
        h('button', { type: 'button', class: 'btn small secondary', onClick: () => setAll(false) }, 'すべて外す'))
      : null);

  function setAll(on) {
    items = items.map((it) => ({ ...it, include: on }));
    persist();
    for (const it of items) refreshCard(it.key);
  }

  // ---------- 品目カード ----------
  const cards = new Map();
  const list = h('div', { class: 'review-list' });

  function update(key, patch, { relink = false } = {}) {
    items = items.map((it) => {
      if (it.key !== key) return it;
      let next = typeof patch === 'function' ? patch(it) : { ...it, ...patch };
      if (relink) next = applyAutoLink(next, state.data.products, state.data.aliases);
      return next;
    });
    errorsByKey.delete(key);
    persist();
  }

  function refreshCard(key) {
    const it = items.find((x) => x.key === key);
    const old = cards.get(key);
    if (!it || !old) return;
    const el = buildCard(it);
    old.replaceWith(el);
    cards.set(key, el);
    updateFooter();
  }

  function buildCard(it) {
    const key = it.key;
    const product = it.productId ? state.product(it.productId) : null;
    const { candidates } = matchReviewItem(it, state.data.products, state.data.aliases);

    const include = h('input', { type: 'checkbox', checked: it.include });
    include.addEventListener('change', () => {
      update(key, { include: include.checked });
      refreshCard(key);
    });

    const name = h('input', { type: 'text', class: 'input', maxlength: 80, value: it.name, 'aria-label': '商品名' });
    name.addEventListener('change', () => {
      update(key, { name: name.value }, { relink: true });
      refreshCard(key);
    });

    const per100 = h('input', { type: 'checkbox', checked: it.isPer100g });
    per100.addEventListener('change', () => {
      update(key, (x) => setPer100(x, per100.checked), { relink: !it.linkManual });
      refreshCard(key);
    });

    const qty = h('input', { type: 'text', class: 'input qty', inputmode: 'decimal', value: it.quantity ?? '', placeholder: '内容量', 'aria-label': '内容量' });
    const unit = unitSelect(it.unit ?? '');
    const onSize = () => {
      const q = numOrNull(qty.value);
      update(key, { quantity: Number.isNaN(q) ? qty.value : q, unit: unit.value || null }, { relink: true });
      refreshCard(key);
    };
    qty.addEventListener('change', onSize);
    unit.addEventListener('change', onSize);
    const sizeRow = h('div', { class: 'inline', hidden: it.isPer100g }, qty, unit);

    // 紐づけ
    const link = h('select', { class: 'input', 'aria-label': '紐づける商品' },
      candidates.map((c) => h('option', { value: c.product.id, selected: c.product.id === it.productId }, candidateLabel(c, displayName))),
      product && !candidates.some((c) => c.product.id === product.id)
        ? h('option', { value: product.id, selected: true }, `既存: ${displayName(product)}`)
        : null,
      h('option', { value: NEW, selected: !it.productId }, newLabel(it)));
    link.addEventListener('change', () => {
      update(key, { productId: link.value === NEW ? null : link.value, linkManual: true, sizeUnverified: false });
      refreshCard(key);
    });

    // 価格
    const price = h('input', { type: 'text', class: 'input price-input', inputmode: 'numeric', value: it.priceInclTax ?? '', 'aria-label': '税込価格' });
    price.addEventListener('input', () => {
      const p = parseIntInput(price.value);
      update(key, { priceInclTax: Number.isInteger(p) ? p : price.value, packConverted: false });
      replace(upBox, unitPriceText(items.find((x) => x.key === key)));
    });
    const upBox = h('div', { class: 'unit-price' }, unitPriceText(it));

    // 種別・期間
    const kindRow = mode === 'flyer' ? null : h('div', { class: 'radio-row', role: 'radiogroup', 'aria-label': '種別' },
      kindRadio(it, 'regular', '通常価格'), kindRadio(it, 'sale', 'セール価格'));
    const start = h('input', { type: 'date', class: 'input', value: it.saleStart ?? '', 'aria-label': 'セール開始日' });
    const end = h('input', { type: 'date', class: 'input', value: it.saleEnd ?? '', 'aria-label': 'セール終了日' });
    const onDates = () => {
      update(key, { saleStart: start.value || null, saleEnd: end.value || null, periodLinked: false });
      refreshCard(key);
    };
    start.addEventListener('change', onDates);
    end.addEventListener('change', onDates);
    const saleRow = h('div', { class: 'sale-dates', hidden: it.kind !== 'sale' },
      mode === 'flyer' ? h('div', { class: 'muted small-text' }, it.periodLinked ? '期間: チラシ期間と同じ' : '期間: この品目だけの期間') : null,
      h('div', { class: 'inline' }, start, h('span', null, '〜'), end));

    const cond = h('input', { type: 'text', class: 'input', maxlength: 100, value: it.conditions ?? '', placeholder: '条件（例: お一人様2点限り）', 'aria-label': '条件' });
    cond.addEventListener('change', () => update(key, { conditions: cond.value.trim() || null }));

    // 既存セールとの重複（L-8）
    const conflict = findSaleConflict(it, storeSel.value, state.data.prices);
    let conflictBox = null;
    if (conflict) {
      const upd = h('input', { type: 'radio', name: `sa-${key}`, checked: it.saleAction !== 'add' });
      const add = h('input', { type: 'radio', name: `sa-${key}`, checked: it.saleAction === 'add' });
      upd.addEventListener('change', () => update(key, { saleAction: 'update' }));
      add.addEventListener('change', () => update(key, { saleAction: 'add' }));
      conflictBox = h('div', { class: 'notice-text' },
        h('p', null, `登録済みのセール（${formatPrice(conflict.price_incl_tax, product)}）を更新しますか？`),
        h('label', { class: 'check' }, upd, ' 既存を更新'),
        h('label', { class: 'check' }, add, ' 別に追加'));
    }

    const errs = errorsByKey.get(key);
    const flags = itemFlags(it);
    return h('div', { class: `card review-item${it.include ? '' : ' excluded'}`, 'data-key': key },
      h('label', { class: 'check strong' }, include, ' 登録する'),
      flags.map((f) => h('p', { class: 'flag' }, flagText(f, it))),
      h('div', { class: 'field' }, h('label', null, '商品名'), name,
        it.brand ? h('div', { class: 'muted' }, `ブランド: ${it.brand}`) : null),
      h('label', { class: 'check' }, per100, ' 量り売り（100gあたりの価格）'),
      sizeRow,
      h('div', { class: 'field' }, h('label', null, '紐づけ'), link),
      h('div', { class: 'field' },
        h('label', null, it.isPer100g ? '100gあたりの税込価格（円）' : '税込価格（円）'),
        price,
        it.packWeightG ? h('div', { class: 'muted' }, `パック表示: ${packMemo(it) || `${it.packWeightG}g`}`) : null,
        it.priceExclTax ? h('div', { class: 'muted' }, `税抜 ${formatYen(it.priceExclTax)}${it.taxRate ? `・${it.taxRate}%` : ''}`) : null,
        upBox),
      kindRow,
      saleRow,
      h('div', { class: 'field' }, h('label', null, '条件・メモ'), cond),
      conflictBox,
      errs ? h('div', { class: 'field-error', role: 'alert' }, Object.values(errs).join(' / ')) : null);
  }

  function kindRadio(it, value, label) {
    const r = h('input', { type: 'radio', name: `kind-${it.key}`, checked: it.kind === value });
    r.addEventListener('change', () => {
      update(it.key, (x) => {
        const next = { ...x, kind: value };
        if (value === 'sale' && (!next.saleStart || !next.saleEnd)) {
          next.saleStart = next.saleStart || today;
          next.saleEnd = next.saleEnd || today;
        }
        return next;
      });
      refreshCard(it.key);
    });
    return h('label', { class: 'check' }, r, ` ${label}`);
  }

  function newLabel(it) {
    if (it.isPer100g) return '新しい商品として登録（量り売り）';
    const q = Number(it.quantity);
    if (it.unit && Number.isFinite(q) && q > 0) return `新しい商品として登録（${formatQuantity(q, it.unit)}）`;
    return '新しい商品として登録（内容量なし）';
  }

  function flagText(f, it) {
    if (f === 'tax_assumed' && it.taxRate) return `税込表示がないため ${it.taxRate}% で計算しました`;
    if (f === 'tax_assumed') return '税込表示がないため 8% で計算しました';
    return FLAG_LABELS[f] || f;
  }

  function unitPriceText(it) {
    const p = Number(it.priceInclTax);
    if (!Number.isInteger(p) || p < 1 || it.isPer100g) return '';
    const product = it.productId ? state.product(it.productId) : { quantity: it.quantity, unit: it.unit };
    const up = product ? unitPrice(p, product) : null;
    return up ? `単位価格: ${unitPriceLabel(up)}` : '';
  }

  // ---------- 下部 ----------
  const saveBtn = h('button', { type: 'button', class: 'btn primary' }, '登録');
  const discardBtn = h('button', { type: 'button', class: 'btn secondary' }, '破棄');
  const footer = h('div', { class: 'bottom-bar' }, discardBtn, saveBtn);

  function updateFooter() {
    const n = items.filter((x) => x.include).length;
    replace(saveBtn, `${n}件を登録`);
    saveBtn.disabled = n === 0;
  }

  discardBtn.addEventListener('click', async () => {
    const ok = await ctx.confirm({ title: '読み取り結果の破棄', message: '読み取り結果を破棄して、画像読み取りに戻りますか？', okLabel: '破棄', danger: true });
    if (!ok) return;
    ctx.session.remove(REVIEW_KEY);
    ctx.navigate('#/scan');
  });

  saveBtn.addEventListener('click', () => withBusy(saveBtn, async () => {
    replace(storeError);
    replace(periodError);
    if (mode === 'flyer' && needsPeriod(items, review.period)) {
      replace(periodError, 'チラシ期間を入力してください（読み取れなかったため空になっています）');
      toast('チラシ期間を入力してください', 'error');
      periodError.scrollIntoView?.({ block: 'center' });
      return;
    }
    const plan = buildSavePlan(items, {
      storeId: storeSel.value, mode, products: state.data.products, prices: state.data.prices, today,
    });
    errorsByKey.clear();
    if (!plan.ok) {
      if (plan.errors._store) replace(storeError, plan.errors._store.store);
      for (const it of items) {
        if (plan.errors[it.key]) errorsByKey.set(it.key, plan.errors[it.key]);
        refreshCard(it.key);
      }
      toast('入力内容を確認してください', 'error');
      const first = items.find((it) => errorsByKey.has(it.key));
      if (first) cards.get(first.key)?.scrollIntoView?.({ block: 'center' });
      return;
    }
    const done = await executeSavePlan(plan, ctx.repo);
    if (!done.result && !done.updated && done.failed.length === 0 && done.error) {
      showError(done.error); // save_prices が失敗（何も変更されていない）
      return;
    }
    try {
      await state.reload(['products', 'aliases', 'prices']);
    } catch {
      /* 一覧の再読込に失敗しても登録は済んでいる */
    }
    if (!done.ok) {
      // 一部の「既存セールの更新」だけが失敗: 済んだ品目は外し、失敗した品目を残す
      const failedKeys = new Set(done.failed.map((f) => f.key));
      items = items.map((it) => (it.include && !failedKeys.has(it.key) ? { ...it, include: false } : it));
      for (const f of done.failed) errorsByKey.set(f.key, { save: `更新できませんでした: ${f.error?.userMessage || 'エラーが発生しました'}` });
      persist();
      for (const it of items) refreshCard(it.key);
      toast(`${summarizeSave(done.result, done.updated)}。${done.failed.length}件の更新に失敗しました（残りの品目を確認してください）`, 'error');
      return;
    }
    ctx.session.remove(REVIEW_KEY);
    toast(summarizeSave(done.result, done.updated));
    ctx.navigate('#/products');
  }));

  for (const it of items) {
    const el = buildCard(it);
    cards.set(it.key, el);
    list.appendChild(el);
  }
  container.classList.add('has-bottom-bar');
  replace(container,
    pageHeader('読み取り結果の確認', { back: '#/scan' }),
    head,
    list,
    footer);
  updateFooter();
  return () => {
    container.classList.remove('has-bottom-bar');
  };
}
