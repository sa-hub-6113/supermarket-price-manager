// 共通 UI 部品（トースト、ダイアログ、タブバー、フォーム部品）
import { h, replace } from './dom.js';
import { INPUT_UNITS } from '../lib/units.js';

let toastTimer = null;

/** 画面下部のトースト */
export function toast(message, kind = 'info') {
  const el = document.getElementById('toast');
  if (!el) return;
  replace(el, message);
  el.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.className = 'toast';
  }, kind === 'error' ? 5000 : 2500);
}

/**
 * 選択ダイアログ。buttons: [{ label, value, kind }]。閉じたら value（キャンセルは null）を返す。
 */
export function choiceDialog({ title, message, buttons }) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'dialog' });
    let result = null;
    const close = (v) => {
      result = v;
      dlg.close();
    };
    const lines = Array.isArray(message) ? message : [message];
    dlg.appendChild(h('div', { class: 'dialog-body' },
      title ? h('h2', { class: 'dialog-title' }, title) : null,
      lines.filter(Boolean).map((m) => h('p', null, m)),
      h('div', { class: 'dialog-actions' },
        buttons.map((b) => h('button', { type: 'button', class: `btn ${b.kind || ''}`, onClick: () => close(b.value) }, b.label)))));
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(result);
    });
    document.body.appendChild(dlg);
    dlg.showModal();
  });
}

/** 確認ダイアログ（OK で true） */
export async function confirmDialog({ title, message, okLabel = 'OK', cancelLabel = 'キャンセル', danger = false }) {
  const v = await choiceDialog({
    title,
    message,
    buttons: [
      { label: cancelLabel, value: false, kind: 'secondary' },
      { label: okLabel, value: true, kind: danger ? 'danger' : 'primary' },
    ],
  });
  return v === true;
}

/** 下部タブバー */
export function renderTabBar(el, tabs, activePath) {
  replace(el, tabs.map((t) => {
    const active = t.match(activePath);
    return h('a', { href: t.href, class: `tab${active ? ' active' : ''}`, 'aria-current': active ? 'page' : null },
      h('span', { class: 'tab-icon', 'aria-hidden': 'true' }, t.icon),
      h('span', { class: 'tab-label' }, t.label),
      t.badge ? h('span', { class: 'tab-badge', 'aria-label': `新着 ${t.badge}件` }, t.badge > 99 ? '99+' : String(t.badge)) : null);
  }));
}

/**
 * ラベル・入力・エラー表示をまとめたフォーム項目
 * @returns {{el:HTMLElement, input:HTMLElement, setError:(msg?:string)=>void}}
 */
export function field(label, input, { hint, id } = {}) {
  const fid = id || `f-${Math.random().toString(36).slice(2, 9)}`;
  if (!input.id) input.id = fid;
  const err = h('div', { class: 'field-error', role: 'alert' });
  const el = h('div', { class: 'field' },
    h('label', { for: input.id }, label),
    input,
    hint ? h('div', { class: 'field-hint' }, hint) : null,
    err);
  return {
    el,
    input,
    setError(msg) {
      replace(err, msg || '');
      input.classList.toggle('invalid', Boolean(msg));
    },
  };
}

/** 単位セレクト */
export function unitSelect(value) {
  return h('select', { class: 'input unit-select', 'aria-label': '単位' },
    h('option', { value: '' }, '単位'),
    INPUT_UNITS.map((u) => h('option', { value: u, selected: u === value }, u)));
}

export function badge(text, kind = '') {
  return h('span', { class: `badge ${kind}` }, text);
}

export function spinner(text = '読み込み中…') {
  return h('div', { class: 'loading', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), text);
}

export function emptyState(text) {
  return h('p', { class: 'empty' }, text);
}

/** 画面ヘッダ（戻るリンク付き） */
export function pageHeader(title, { back } = {}) {
  return h('div', { class: 'page-header' },
    back ? h('a', { href: back, class: 'back', 'aria-label': '戻る' }, '‹') : null,
    h('h1', null, title));
}

/** ボタンを処理中にして非同期処理を実行（二重送信防止） */
export async function withBusy(button, fn) {
  if (button.disabled) return undefined;
  button.disabled = true;
  button.classList.add('busy');
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.classList.remove('busy');
  }
}

/** エラーを利用者向け文言でトースト表示 */
export function showError(e) {
  const msg = e?.userMessage || e?.message || 'エラーが発生しました';
  toast(msg, 'error');
}
