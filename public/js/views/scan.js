// S08 画像読み取り（P2: 値札・POP。P3: チラシ＝FEATURES に 'flyer' があるときだけ）
// チラシは品目が多いので「上下半分ずつ撮って 2 回」読み、結果をマージして 1 つの確認画面（S09）にする。
import { h, replace } from '../ui/dom.js';
import { pageHeader, field, spinner, withBusy } from '../ui/components.js';
import { prepareImage } from '../image.js';
import { quotaWindow, formatResetTimeJst, currentUsage, currentFlyerUsage } from '../lib/quota.js';
import { ScanError, EXHAUSTED_CODES, SCAN_MESSAGES } from '../lib/scan-errors.js';
import { smallImageWarning } from '../lib/image-size.js';
import { MAX_FLYER_PARTS } from '../lib/flyer.js';
import { appendFlyerPart } from '../lib/scan-review.js';
import { formatMd } from '../lib/date.js';

export const REVIEW_KEY = 'scan.review';
/** チラシを使えない構成（FEATURES に 'flyer' なし）での案内（レビュー P3 L-12） */
export const FLYER_DISABLED_MESSAGE = 'チラシは品目が多いため、値札・POP の読み取りでは読み切れません。手入力で登録してください';
export const USAGE_KEY = 'scan.usage';
const LAST_STORE_KEY = 'scan.lastStore';

/** 読み取り結果を確認画面へ渡す（sessionStorage。リロードしても失われない） */
export function saveReview(ctx, { mode, storeId, result, source = 'scan' }) {
  ctx.session.set(REVIEW_KEY, {
    v: 2, mode, storeId, result: { ...result, parts: result.parts ?? 1 }, source, createdAt: new Date().toISOString(), items: null, period: null,
  });
}

/** 確認中のチラシ（続けて読み取れば、ここに追加する） */
export function flyerDraft(ctx) {
  const r = ctx.session.get(REVIEW_KEY);
  return r && r.mode === 'flyer' && r.result && Array.isArray(r.result.items) ? r : null;
}

function partsOf(draft) {
  return Number(draft?.result?.parts) || 1;
}

export function render(container, params, ctx) {
  const { state, scanner } = ctx;
  const flyerEnabled = ctx.features.has('flyer');
  const allowCamera = scanner?.camera !== false;
  let mode = flyerEnabled && params.mode === 'flyer' ? 'flyer' : 'tag';
  let file = null;
  let previewUrl = null;
  let previewSize = null; // 元画像の寸法（小さすぎる画像の警告用）
  let alive = true;
  let available = true;
  let unavailableMessage = null;
  let statusKnown = !scanner?.status; // 利用可否の確認が終わるまで [読み取る] は「確認中…」
  // 縮小済みの画像。読み取りが成功するか画面を離れるまで持ち、「もう一度」で再送する（レビュー P2 M-3）
  let prepared = null;
  let preparedFrom = null;
  let preparedMode = null;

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
  const draftBox = h('div', { class: 'flyer-draft-box' });
  const camInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', id: 'scan-camera', class: 'file-input', hidden: true });
  const pickInput = h('input', { type: 'file', accept: 'image/*', id: 'scan-pick', class: 'file-input', hidden: true });
  const pickRow = h('div', { class: 'inline pick-row' },
    allowCamera ? h('label', { class: 'btn secondary', for: 'scan-camera' }, 'カメラで撮る') : null,
    h('label', { class: 'btn secondary', for: 'scan-pick' }, '写真を選ぶ'),
    camInput, pickInput);
  const preview = h('div', { class: 'scan-preview' });
  const sizeWarn = h('p', { class: 'flag size-warning', hidden: true, role: 'status' });
  const scanBtn = h('button', { type: 'button', class: 'btn primary block', disabled: true }, '読み取る');
  const status = h('div', { class: 'scan-status', 'aria-live': 'polite' });
  const unavailableBox = h('div', { class: 'card notice', hidden: true });
  const mainBox = h('div', null, fStore.el, usageBox, guide, draftBox, pickRow, preview, sizeWarn, scanBtn, status);

  // ---------- 表示 ----------
  function setMode(m) {
    mode = m;
    renderSeg();
    renderGuide();
    renderDraft();
    renderSizeWarning();
    renderUsage();
    if (!available) renderUnavailable();
    updateButton();
  }

  function renderSeg() {
    if (!flyerEnabled) {
      segBox.hidden = true;
      return;
    }
    replace(segBox, [['tag', '値札・POP'], ['flyer', 'チラシ']].map(([m, label]) => h('button', {
      type: 'button', class: `seg-btn${mode === m ? ' active' : ''}`, 'aria-pressed': mode === m ? 'true' : 'false',
      onClick: () => {
        replace(status);
        setMode(m);
      },
    }, label)));
  }

  function renderGuide() {
    replace(guide,
      mode === 'flyer'
        ? [
          h('p', null, 'チラシは品目が多いので、上半分・下半分のように 2 回に分けて、文字が読める大きさで撮ってください。'),
          h('p', null, '2 枚の結果は 1 つの確認画面にまとめます（重なった品目は 1 つにします）。'),
        ]
        : h('p', null, '値札・POP を 1 枚ずつ、文字が読める大きさで撮ってください。'),
      h('p', { class: 'muted' }, '画像は読み取りのためだけに送信し、保存しません。人や個人情報が写らないようにしてください。'),
      ctx.demo ? null : h('p', { class: 'muted' }, '読み取りは家族全員で 1 日の回数に上限があります（目安を下に表示します）。'));
  }

  /** チラシの読み取り途中（1 枚目まで読んだ）の表示。店舗は 1 枚目と同じにする */
  function renderDraft() {
    const d = mode === 'flyer' ? flyerDraft(ctx) : null;
    storeSel.disabled = Boolean(d);
    if (d && state.store(d.storeId)) storeSel.value = d.storeId;
    if (!d) {
      replace(draftBox);
      return;
    }
    const parts = partsOf(d);
    const p = d.result.period || {};
    replace(draftBox, h('div', { class: 'card flyer-draft' },
      h('p', { class: 'strong' }, `読み取り済み: ${parts}枚・${d.result.items.length}件`),
      p.start || p.end ? h('p', { class: 'muted' }, `チラシ期間: ${p.start ? formatMd(p.start) : '?'}〜${p.end ? formatMd(p.end) : '?'}`) : null,
      parts < MAX_FLYER_PARTS
        ? h('p', null, `続けて残り（下半分など）を撮って「${parts + 1}枚目を読み取る」を押すと、結果をまとめて確認できます。1 枚で足りる場合は「確認へ進む」。`)
        : h('p', null, `写真は ${MAX_FLYER_PARTS} 枚までです。確認へ進んでください。`),
      h('p', { class: 'muted' }, '店舗は 1 枚目と同じになります。'),
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'btn danger-outline small', onClick: discardDraft }, '破棄して最初から'),
        h('a', { class: 'btn primary', href: '#/scan/review' }, '確認へ進む'))));
  }

  async function discardDraft() {
    const ok = await ctx.confirm({ title: '読み取り結果の破棄', message: '読み取り済みのチラシの結果を破棄して、最初から読み取りますか？', okLabel: '破棄', danger: true });
    if (!ok || !alive) return;
    ctx.session.remove(REVIEW_KEY);
    renderDraft();
    if (!available) renderUnavailable();
    updateButton();
  }

  function usageNow() {
    return currentUsage(ctx.storage.get(USAGE_KEY), new Date());
  }

  /** チラシの別枠の残り（家族合計の内数。レビュー P3 M-4） */
  function flyerUsageNow() {
    return currentFlyerUsage(ctx.storage.get(USAGE_KEY), new Date());
  }

  function renderUsage() {
    const u = usageNow();
    if (!u) {
      replace(usageBox);
      usageBox.hidden = true;
      return;
    }
    usageBox.hidden = false;
    const f = mode === 'flyer' ? flyerUsageNow() : null;
    replace(usageBox,
      `今日の残り（目安）: ${u.remaining} 回 / ${u.limit} 回（${formatResetTimeJst(u.resetsAt)} 頃リセット）`,
      f ? h('br') : null,
      f ? `うちチラシの残り: ${f.remaining} 回 / ${f.limit} 回（上下 2 回撮影でチラシ約 ${Math.floor(f.remaining / 2)} 枚分）` : null);
  }

  /** 使い切ったか（チラシモードではチラシの別枠も見る） */
  function exhaustedCode() {
    const u = usageNow();
    if (u && u.exhausted) return 'DAILY_LIMIT';
    const f = mode === 'flyer' ? flyerUsageNow() : null;
    if (f && f.exhausted) return 'FLYER_DAILY_LIMIT';
    return null;
  }

  function exhausted() {
    return Boolean(exhaustedCode());
  }

  function updateButton() {
    const d = mode === 'flyer' ? flyerDraft(ctx) : null;
    const full = d && partsOf(d) >= MAX_FLYER_PARTS;
    replace(scanBtn, !statusKnown ? '確認中…' : d ? `${partsOf(d) + 1}枚目を読み取る` : '読み取る');
    scanBtn.disabled = !statusKnown || !available || !file || exhausted() || Boolean(full);
    if (exhausted()) showExhausted();
    else if (status.querySelector?.('.exhausted-box')) replace(status);
  }

  function manualButton() {
    const storeId = storeSel.value;
    return h('a', { class: 'btn secondary', href: storeId ? `#/prices/new?storeId=${encodeURIComponent(storeId)}` : '#/prices/new' }, '手入力する');
  }

  function showExhausted() {
    const u = usageNow() ?? flyerUsageNow();
    const when = u ? formatResetTimeJst(u.resetsAt) : '';
    const code = exhaustedCode() ?? 'DAILY_LIMIT';
    replace(status, h('div', { class: 'card error-box exhausted-box' },
      h('p', null, `${SCAN_MESSAGES[code]}${when ? `（${when} 頃から再び使えます）` : ''}`),
      h('p', { class: 'muted' }, '回数は目安です。管理者が上限を変えた場合などは「それでも試す」で確認できます。'),
      h('div', { class: 'actions' },
        // 端末に保存した「残り 0 回」を消して 1 回送る（サーバーの usage で上書きされる。レビュー P2 L-7）
        h('button', {
          type: 'button', class: 'btn secondary',
          onClick: () => {
            ctx.storage.remove(USAGE_KEY);
            renderUsage();
            replace(status);
            updateButton();
          },
        }, 'それでも試す'),
        manualButton())));
  }

  /** 値札モードでチラシを読んだ → チラシモードへ切り替え（写真はそのまま） */
  function switchToFlyerButton() {
    return h('button', {
      type: 'button', class: 'btn primary',
      onClick: () => {
        prepared = null;
        preparedFrom = null;
        setMode('flyer');
        replace(status, h('p', { class: 'muted' }, '「チラシ」に切り替えました。同じ写真のまま「読み取る」を押すと、チラシとして読み直します（1 回分を使います）。品目が多い場合は上下半分ずつ撮り直すと確実です。'));
      },
    }, 'チラシで読み直す');
  }

  function showError(e) {
    const err = e instanceof ScanError ? e : new ScanError('INTERNAL');
    if (EXHAUSTED_CODES.has(err.code)) {
      showExhausted();
      return;
    }
    replace(status, h('div', { class: 'card error-box', role: 'alert' },
      h('p', null, err.code === 'FLYER_IN_TAG_MODE' && !flyerEnabled ? FLYER_DISABLED_MESSAGE : err.userMessage),
      err.code === 'GEMINI_TRUNCATED' && mode === 'tag' && flyerEnabled ? h('p', { class: 'muted' }, 'チラシの場合は「チラシ」を選び、上下半分ずつ撮ってください。') : null,
      h('div', { class: 'actions' },
        err.retryable ? h('button', { type: 'button', class: 'btn primary', onClick: runScan }, 'もう一度') : null,
        err.code === 'FLYER_IN_TAG_MODE' && flyerEnabled ? switchToFlyerButton() : null,
        manualButton())));
  }

  function renderSizeWarning() {
    const w = previewSize ? smallImageWarning(previewSize.width, previewSize.height, mode) : null;
    sizeWarn.hidden = !w;
    replace(sizeWarn, w || '');
  }

  function setPreview(f) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    previewSize = null;
    file = f || null;
    if (file !== preparedFrom) {
      prepared = null;
      preparedFrom = null;
    }
    renderSizeWarning();
    if (!file) {
      replace(preview);
      updateButton();
      return;
    }
    previewUrl = URL.createObjectURL(file);
    const img = h('img', { alt: '選んだ画像のプレビュー', class: 'preview-img' });
    img.addEventListener('load', () => {
      if (!alive || file !== f) return;
      previewSize = { width: img.naturalWidth, height: img.naturalHeight };
      renderSizeWarning();
    });
    img.src = previewUrl;
    replace(preview, img);
    replace(status);
    updateButton();
  }

  function storeUsage(usage) {
    if (usage && Number.isInteger(usage.limit) && Number.isInteger(usage.remaining) && usage.resetsAt) {
      const prev = ctx.storage.get(USAGE_KEY);
      // チラシの別枠は、チラシの応答にだけ入る。値札の応答では直前のチラシの値を（同じ集計期間なら）引き継ぐ
      const flyer = usage.flyer && Number.isInteger(usage.flyer.limit) && Number.isInteger(usage.flyer.remaining)
        ? { remaining: usage.flyer.remaining, limit: usage.flyer.limit }
        : (prev?.resetsAt === usage.resetsAt ? prev?.flyer ?? null : null);
      ctx.storage.set(USAGE_KEY, { remaining: usage.remaining, limit: usage.limit, resetsAt: usage.resetsAt, ...(flyer ? { flyer } : {}) });
    }
  }

  /** 小さすぎる画像だったことを確認画面にも出す */
  function withImageWarning(result, img, scanMode) {
    const w = img ? smallImageWarning(img.sourceWidth, img.sourceHeight, scanMode) : null;
    return w ? { ...result, warnings: [...(result.warnings || []), w] } : result;
  }

  /**
   * チラシの読み取り結果: 1 枚目は保存してこの画面で 2 枚目を待つ。2 枚目以降は確認中の結果に足して確認画面へ
   * @returns {number} 何枚目か
   */
  function acceptFlyer(result, source, storeId) {
    const d = flyerDraft(ctx);
    if (d && partsOf(d) >= MAX_FLYER_PARTS) {
      // 上限に達したドラフトを 1 枚目で上書きしない（レビュー P3 L-9）
      ctx.toast(`写真は ${MAX_FLYER_PARTS} 枚までです。確認画面へ進んでください`, 'error');
      return partsOf(d);
    }
    if (d) {
      const r = appendFlyerPart(d, result, { products: state.data.products, aliases: state.data.aliases });
      if (source === 'sample') r.review.source = 'sample';
      ctx.session.set(REVIEW_KEY, r.review);
      ctx.toast(`${r.parts}枚目: ${r.added}件を追加しました${r.merged ? `（重なっていた ${r.merged}件は 1 つにまとめました）` : ''}`);
      return r.parts;
    }
    saveReview(ctx, { mode: 'flyer', storeId, result, source });
    ctx.toast(`1枚目: ${result.items.length}件を読み取りました`);
    return 1;
  }

  function afterFlyer(parts) {
    if (!alive) return;
    if (parts >= 2) {
      ctx.navigate('#/scan/review');
      return;
    }
    renderDraft();
    if (!available) renderUnavailable();
    replace(status, h('p', { class: 'muted' }, '続けて残り半分の写真を選んでください。'));
    updateButton();
  }

  /** 値札モードでチラシらしい画像を読んだ: このまま確認するか、チラシで読み直すかを選ばせる */
  function offerFlyerMode(result, storeId) {
    replace(status, h('div', { class: 'card notice', role: 'alert' },
      h('p', { class: 'strong' }, `チラシの画像のようです（${result.items.length}件を読み取りました）`),
      h('p', null, '値札・POP として読んだため、品目が途中までだったり、チラシの期間が入っていなかったりします。チラシは「チラシ」を選んで上下半分ずつ読み取ると確実です。'),
      h('div', { class: 'actions' },
        switchToFlyerButton(),
        h('button', {
          type: 'button', class: 'btn secondary',
          onClick: () => {
            saveReview(ctx, { mode: 'tag', storeId, result, source: 'scan' });
            ctx.navigate('#/scan/review');
          },
        }, 'このまま確認する'))));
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
    replace(status, spinner(mode === 'flyer' ? 'チラシを読み取り中…（品目が多いと 1 分ほどかかります）' : '読み取り中…（最大 60 秒ほどかかります）'));
    const storeId = storeSel.value;
    const scanMode = mode;
    try {
      if (!prepared || preparedFrom !== file || preparedMode !== scanMode) {
        prepared = await prepareImage(file, scanMode);
        preparedFrom = file;
        preparedMode = scanMode;
      }
      const r = await scanner.scan({ mode: scanMode, image: prepared, today: ctx.today() });
      // 画面を離れていても結果は捨てない（回数は消費済み。レビュー P2 M-4）
      storeUsage(r.usage);
      const result = r.result?.items?.length ? withImageWarning(r.result, prepared, scanMode) : null;
      if (result) {
        // 成功したら画像の参照を破棄する（画像はどこにも保存しない）
        const img = prepared;
        prepared = null;
        preparedFrom = null;
        if (scanMode === 'flyer') {
          const parts = acceptFlyer(result, 'scan', storeId);
          if (alive) setPreview(null);
          afterFlyer(parts);
          return;
        }
        if (flyerEnabled && result.imageKind === 'flyer' && alive) {
          // 写真は残す（チラシで読み直せるように）
          prepared = img;
          preparedFrom = file;
          renderUsage();
          offerFlyerMode(result, storeId);
          return;
        }
        saveReview(ctx, { mode: scanMode, storeId, result, source: 'scan' });
        if (alive) {
          setPreview(null);
          ctx.navigate('#/scan/review');
        }
        return;
      }
      if (!alive) return;
      renderUsage();
      showError(new ScanError('IMAGE_UNREADABLE', { message: '商品を読み取れませんでした。撮り直すか、手入力してください' }));
    } catch (e) {
      if (!alive) return;
      if (e instanceof ScanError) {
        if (e.usage) storeUsage(e.usage);
        if (e.code === 'FLYER_DAILY_LIMIT') {
          // チラシの別枠だけを 0 にする（値札・POP は引き続き使える）
          const cur = ctx.storage.get(USAGE_KEY) ?? {};
          const u = e.usage;
          ctx.storage.set(USAGE_KEY, {
            remaining: Number.isInteger(u?.remaining) ? u.remaining : (cur.remaining ?? 1),
            limit: Number.isInteger(u?.limit) ? u.limit : (cur.limit ?? 0),
            resetsAt: u?.resetsAt ?? cur.resetsAt ?? quotaWindow(new Date()).resetsAt.toISOString(),
            flyer: { remaining: 0, limit: Number.isInteger(u?.flyer?.limit) ? u.flyer.limit : (cur.flyer?.limit ?? 0) },
          });
        } else if (EXHAUSTED_CODES.has(e.code)) {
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
    unavailableMessage = message || SCAN_MESSAGES.SAMPLE_UNAVAILABLE;
    mainBox.hidden = true;
    unavailableBox.hidden = false;
    renderUnavailable();
  }

  /** 読み取りを使えないとき（デモで Claude の読み取りが使えない等）: サンプルの読み取り結果で試せる */
  function renderUnavailable() {
    const d = mode === 'flyer' ? flyerDraft(ctx) : null;
    const parts = d ? partsOf(d) : 0;
    let sample = null;
    if (scanner?.sampleResult) {
      const useSample = () => {
        if (d && state.store(d.storeId)) storeSel.value = d.storeId;
        if (!storeSel.value) {
          const first = state.data.stores[0];
          if (first) storeSel.value = first.id;
        }
        if (!storeSel.value) {
          ctx.toast('先に店舗を登録してください', 'error');
          return;
        }
        const result = scanner.sampleResult(mode, ctx.today(), parts + 1);
        if (mode === 'flyer') {
          afterFlyer(acceptFlyer(result, 'sample', storeSel.value));
          return;
        }
        saveReview(ctx, { mode, storeId: storeSel.value, result, source: 'sample' });
        ctx.navigate('#/scan/review');
      };
      sample = [
        h('p', null, mode === 'flyer'
          ? 'サンプルのチラシの読み取り結果（上半分・下半分の 2 枚）で、まとめて確認・登録する流れを試せます。'
          : 'サンプルの読み取り結果で、確認・修正画面を試せます。'),
        d ? null : h('div', { class: 'field' }, h('label', { for: 'scan-store-sample' }, '店舗'), sampleStoreSelect()),
        d ? h('p', { class: 'muted' }, `読み取り済み: ${parts}枚・${d.result.items.length}件（店舗: ${state.storeName(d.storeId)}）`) : null,
        h('button', { type: 'button', class: 'btn primary block', onClick: useSample, disabled: mode === 'flyer' && parts >= MAX_FLYER_PARTS },
          mode === 'flyer'
            ? (parts === 0 ? 'サンプルのチラシ（上半分）で試す' : parts >= MAX_FLYER_PARTS ? `写真は ${MAX_FLYER_PARTS} 枚までです` : 'サンプルのチラシ（下半分）を追加')
            : 'サンプルの読み取り結果で試す'),
        d ? h('a', { class: 'btn secondary block', href: '#/scan/review' }, '確認へ進む') : null,
      ];
    }
    replace(unavailableBox,
      h('p', { class: 'strong' }, unavailableMessage),
      sample,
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
  /** 読み取り（[読み取る] と「もう一度」で共通。実行中は [読み取る] を無効にして二重送信を防ぐ） */
  function runScan() {
    return withBusy(scanBtn, doScan).finally(() => {
      if (alive) updateButton();
    });
  }
  scanBtn.addEventListener('click', runScan);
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
  renderDraft();
  renderUsage();
  updateButton();
  const pending = ctx.session.get(REVIEW_KEY);
  if (pending && !(mode === 'flyer' && flyerDraft(ctx))) {
    status.appendChild(h('div', { class: 'card' },
      h('p', null, '確認中の読み取り結果があります。'),
      h('a', { class: 'btn secondary', href: '#/scan/review' }, '確認画面に戻る')));
  }

  // 利用可否（デモで Claude の読み取りが使えない場合など）
  Promise.resolve(scanner?.status?.()).then((s) => {
    if (!alive) return;
    statusKnown = true;
    if (s && !s.available) setUnavailable(s.message);
    else updateButton();
  }).catch(() => {
    if (!alive) return;
    statusKnown = true;
    updateButton();
  });

  return () => {
    alive = false;
    prepared = null;
    preparedFrom = null;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  };
}
