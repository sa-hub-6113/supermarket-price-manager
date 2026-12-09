// S08 画像読み取り（P2: 値札・POP。チラシモードは FEATURES に 'flyer' があるときだけ）
import { h, replace } from '../ui/dom.js';
import { pageHeader, field, spinner, withBusy } from '../ui/components.js';
import { prepareImage } from '../image.js';
import { quotaWindow, formatResetTimeJst, currentUsage } from '../lib/quota.js';
import { ScanError, EXHAUSTED_CODES, SCAN_MESSAGES } from '../lib/scan-errors.js';

export const REVIEW_KEY = 'scan.review';
export const USAGE_KEY = 'scan.usage';
const LAST_STORE_KEY = 'scan.lastStore';

/** 読み取り結果を確認画面へ渡す（sessionStorage。リロードしても失われない） */
export function saveReview(ctx, { mode, storeId, result, source = 'scan' }) {
  ctx.session.set(REVIEW_KEY, { v: 1, mode, storeId, result, source, createdAt: new Date().toISOString(), items: null });
}

export function render(container, params, ctx) {
  const { state, scanner } = ctx;
  const flyerEnabled = ctx.features.has('flyer');
  const allowCamera = scanner?.camera !== false;
  let mode = flyerEnabled && params.mode === 'flyer' ? 'flyer' : 'tag';
  let file = null;
  let previewUrl = null;
  let alive = true;
  let available = true;

  // ---------- 部品 ----------
  const segBox = h('div', { class: 'seg', role: 'group', 'aria-label': '読み取り対象' });
  const storeSel = h('select', { class: 'input', id: 'scan-store' });
  const fStore = field('店舗', storeSel, { hint: '読み取った価格を登録する店舗です' });
  const lastStore = ctx.storage.get(LAST_STORE_KEY);
  const defaultStore = params.storeId || (state.store(lastStore) ? lastStore : (state.data.stores.length === 1 ? state.data.stores[0].id : ''));
  replace(storeSel,
    h('option', { value: '' }, '選んでください'),
    state.data.stores.map((s) => h('option', { value: s.id, selected: s.id === defaultStore }, s.name)));

  const usageBox = h('p', { class: 'muted usage', 'aria-live': 'polite' });
  const guide = h('div', { class: 'card notice scan-guide' });
  const camInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', id: 'scan-camera', class: 'file-input', hidden: true });
  const pickInput = h('input', { type: 'file', accept: 'image/*', id: 'scan-pick', class: 'file-input', hidden: true });
  const pickRow = h('div', { class: 'inline pick-row' },
    allowCamera ? h('label', { class: 'btn secondary', for: 'scan-camera' }, 'カメラで撮る') : null,
    h('label', { class: 'btn secondary', for: 'scan-pick' }, '写真を選ぶ'),
    camInput, pickInput);
  const preview = h('div', { class: 'scan-preview' });
  const scanBtn = h('button', { type: 'button', class: 'btn primary block', disabled: true }, '読み取る');
  const status = h('div', { class: 'scan-status', 'aria-live': 'polite' });
  const unavailableBox = h('div', { class: 'card notice', hidden: true });
  const mainBox = h('div', null, fStore.el, usageBox, guide, pickRow, preview, scanBtn, status);

  // ---------- 表示 ----------
  function renderSeg() {
    if (!flyerEnabled) {
      segBox.hidden = true;
      return;
    }
    replace(segBox, [['tag', '値札・POP'], ['flyer', 'チラシ']].map(([m, label]) => h('button', {
      type: 'button', class: `seg-btn${mode === m ? ' active' : ''}`, 'aria-pressed': mode === m ? 'true' : 'false',
      onClick: () => {
        mode = m;
        renderSeg();
        renderGuide();
      },
    }, label)));
  }

  function renderGuide() {
    replace(guide,
      mode === 'flyer'
        ? h('p', null, 'チラシは文字が読める大きさで、半分ずつ撮ると精度が上がります。')
        : h('p', null, '値札・POP を 1 枚ずつ、文字が読める大きさで撮ってください。'),
      h('p', { class: 'muted' }, '画像は読み取りのためだけに送信し、保存しません。人や個人情報が写らないようにしてください。'),
      ctx.demo ? null : h('p', { class: 'muted' }, '読み取りは家族全員で 1 日の回数に上限があります（目安を下に表示します）。'));
  }

  function usageNow() {
    return currentUsage(ctx.storage.get(USAGE_KEY), new Date());
  }

  function renderUsage() {
    const u = usageNow();
    if (!u) {
      replace(usageBox);
      usageBox.hidden = true;
      return;
    }
    usageBox.hidden = false;
    replace(usageBox, `今日の残り（目安）: ${u.remaining} 回 / ${u.limit} 回（${formatResetTimeJst(u.resetsAt)} 頃リセット）`);
  }

  function exhausted() {
    const u = usageNow();
    return Boolean(u && u.exhausted);
  }

  function updateButton() {
    scanBtn.disabled = !available || !file || exhausted();
    if (exhausted()) showExhausted();
  }

  function manualButton() {
    const storeId = storeSel.value;
    return h('a', { class: 'btn secondary', href: storeId ? `#/prices/new?storeId=${encodeURIComponent(storeId)}` : '#/prices/new' }, '手入力する');
  }

  function showExhausted() {
    const u = usageNow();
    const when = u ? formatResetTimeJst(u.resetsAt) : '';
    replace(status, h('div', { class: 'card error-box' },
      h('p', null, `${SCAN_MESSAGES.DAILY_LIMIT}${when ? `（${when} 頃から再び使えます）` : ''}`),
      h('div', { class: 'actions' }, manualButton())));
  }

  function showError(e) {
    const err = e instanceof ScanError ? e : new ScanError('INTERNAL');
    if (EXHAUSTED_CODES.has(err.code)) {
      showExhausted();
      return;
    }
    replace(status, h('div', { class: 'card error-box', role: 'alert' },
      h('p', null, err.userMessage),
      h('div', { class: 'actions' },
        err.retryable ? h('button', { type: 'button', class: 'btn primary', onClick: () => scanBtn.click() }, 'もう一度') : null,
        manualButton())));
  }

  function setPreview(f) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    file = f || null;
    if (!file) {
      replace(preview);
      updateButton();
      return;
    }
    previewUrl = URL.createObjectURL(file);
    const img = h('img', { alt: '選んだ画像のプレビュー', class: 'preview-img' });
    img.src = previewUrl;
    replace(preview, img);
    replace(status);
    updateButton();
  }

  function storeUsage(usage) {
    if (usage && Number.isInteger(usage.limit) && Number.isInteger(usage.remaining) && usage.resetsAt) {
      ctx.storage.set(USAGE_KEY, { remaining: usage.remaining, limit: usage.limit, resetsAt: usage.resetsAt });
    }
  }

  function goReview(result, source) {
    saveReview(ctx, { mode, storeId: storeSel.value, result, source });
    ctx.navigate('#/scan/review');
  }

  async function doScan() {
    fStore.setError('');
    if (!storeSel.value) {
      fStore.setError('店舗を選んでください');
      storeSel.focus();
      return;
    }
    if (!file || exhausted()) return;
    ctx.storage.set(LAST_STORE_KEY, storeSel.value);
    replace(status, spinner('読み取り中…（最大 60 秒ほどかかります）'));
    try {
      const image = await prepareImage(file, mode);
      // 送信したらプレビューの参照も破棄する（画像はどこにも保存しない）
      setPreview(null);
      const r = await scanner.scan({ mode, image, today: ctx.today() });
      if (!alive) return;
      storeUsage(r.usage);
      renderUsage();
      if (!r.result?.items?.length) {
        showError(new ScanError('IMAGE_UNREADABLE', { message: '商品を読み取れませんでした。撮り直すか、手入力してください' }));
        return;
      }
      goReview(r.result, 'scan');
    } catch (e) {
      if (!alive) return;
      if (e instanceof ScanError) {
        if (e.usage) storeUsage(e.usage);
        if (EXHAUSTED_CODES.has(e.code)) {
          const u = e.usage;
          ctx.storage.set(USAGE_KEY, {
            remaining: 0,
            limit: Number.isInteger(u?.limit) ? u.limit : (usageNow()?.limit ?? 0),
            resetsAt: u?.resetsAt ?? quotaWindow(new Date()).resetsAt.toISOString(),
          });
        }
        if (e.code === 'SAMPLE_NOT_GRANTED' || e.code === 'SAMPLE_NO_IMAGES' || e.code === 'SAMPLE_UNAVAILABLE') {
          setUnavailable(e.userMessage);
          return;
        }
      }
      renderUsage();
      showError(e);
      updateButton();
    }
  }

  function setUnavailable(message) {
    available = false;
    mainBox.hidden = true;
    unavailableBox.hidden = false;
    replace(unavailableBox,
      h('p', { class: 'strong' }, message || SCAN_MESSAGES.SAMPLE_UNAVAILABLE),
      scanner?.sampleResult
        ? [
          h('p', null, 'サンプルの読み取り結果で、確認・修正画面を試せます。'),
          h('div', { class: 'field' }, h('label', { for: 'scan-store-sample' }, '店舗'), sampleStoreSelect()),
          h('button', {
            type: 'button', class: 'btn primary block',
            onClick: () => {
              if (!storeSel.value) {
                const first = state.data.stores[0];
                if (first) storeSel.value = first.id;
              }
              if (!storeSel.value) {
                ctx.toast('先に店舗を登録してください', 'error');
                return;
              }
              goReview(scanner.sampleResult(mode, ctx.today()), 'sample');
            },
          }, 'サンプルの読み取り結果で試す'),
        ]
        : null,
      h('div', { class: 'actions' }, manualButton()));
  }

  function sampleStoreSelect() {
    const sel = h('select', { class: 'input', id: 'scan-store-sample' },
      state.data.stores.map((s) => h('option', { value: s.id, selected: s.id === (storeSel.value || state.data.stores[0]?.id) }, s.name)));
    sel.addEventListener('change', () => { storeSel.value = sel.value; });
    if (!storeSel.value && state.data.stores[0]) storeSel.value = state.data.stores[0].id;
    return sel;
  }

  // ---------- イベント ----------
  for (const input of [camInput, pickInput]) {
    input.addEventListener('change', () => {
      setPreview(input.files && input.files[0]);
      input.value = '';
    });
  }
  scanBtn.addEventListener('click', () => withBusy(scanBtn, doScan).finally(updateButton));
  storeSel.addEventListener('change', () => fStore.setError(''));

  if (!state.data.stores.length) {
    replace(container,
      pageHeader('画像読み取り'),
      h('div', { class: 'card notice' },
        h('p', null, '先に店舗を登録してください。'),
        h('a', { class: 'btn primary', href: '#/stores' }, '店舗管理へ')));
    return undefined;
  }

  replace(container, pageHeader('画像読み取り'), segBox, unavailableBox, mainBox);
  renderSeg();
  renderGuide();
  renderUsage();
  updateButton();
  if (ctx.session.get(REVIEW_KEY)) {
    status.appendChild(h('div', { class: 'card' },
      h('p', null, '確認中の読み取り結果があります。'),
      h('a', { class: 'btn secondary', href: '#/scan/review' }, '確認画面に戻る')));
  }

  // 利用可否（デモで Claude の読み取りが使えない場合など）
  Promise.resolve(scanner?.status?.()).then((s) => {
    if (!alive || !s || s.available) return;
    setUnavailable(s.message);
  }).catch(() => {});

  return () => {
    alive = false;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  };
}
