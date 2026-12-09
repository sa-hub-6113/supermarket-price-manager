// 安全な DOM 生成ヘルパ。文字列は常に TextNode（innerHTML は使用禁止）。

const SAFE_ATTRS = new Set([
  'class', 'id', 'type', 'name', 'placeholder', 'required', 'disabled', 'checked', 'selected',
  'min', 'max', 'step', 'inputmode', 'autocomplete', 'maxlength', 'minlength', 'for', 'list',
  'role', 'title', 'open', 'enterkeyhint', 'rows', 'tabindex', 'hidden', 'readonly', 'pattern',
  'lang', 'datetime', 'accept', 'capture', 'alt',
]);
const BOOL_PROPS = new Set(['required', 'disabled', 'checked', 'selected', 'open', 'hidden', 'readonly']);

function appendChildren(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false || c === true) continue;
    if (Array.isArray(c)) appendChildren(el, c);
    else if (typeof c === 'string' || typeof c === 'number') el.appendChild(document.createTextNode(String(c)));
    else el.appendChild(c);
  }
}

/**
 * h('button', { class: 'btn', onClick: fn }, 'ラベル')
 * 許可する props: 上の SAFE_ATTRS、value、href（'#/' 始まりのみ）、aria-*、data-*、on<Event>（関数のみ）
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (/^on[A-Z]/.test(k)) {
      if (typeof v !== 'function') throw new TypeError(`${k} must be a function`);
      el.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k === 'value') {
      el.value = String(v);
    } else if (k === 'href') {
      const s = String(v);
      if (!s.startsWith('#/')) throw new TypeError('href must start with #/');
      el.setAttribute('href', s);
    } else if (k.startsWith('aria-') || k.startsWith('data-')) {
      el.setAttribute(k, String(v));
    } else if (SAFE_ATTRS.has(k)) {
      if (BOOL_PROPS.has(k)) {
        el[k] = Boolean(v);
        if (v) el.setAttribute(k, '');
      } else {
        el.setAttribute(k, String(v));
      }
    } else {
      throw new TypeError(`attribute not allowed: ${k}`);
    }
  }
  appendChildren(el, children);
  return el;
}

/** 子要素をすべて削除して差し替える */
export function replace(el, ...children) {
  while (el.firstChild) el.removeChild(el.firstChild);
  appendChildren(el, children);
  return el;
}

/** クラスの付け外し */
export function toggleClass(el, cls, on) {
  el.classList.toggle(cls, Boolean(on));
}
