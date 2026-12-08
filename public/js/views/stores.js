// S07 店舗管理
import { h, replace } from '../ui/dom.js';
import { field, pageHeader, withBusy, showError, toast, emptyState } from '../ui/components.js';
import { validateStore } from '../lib/validate.js';

export function render(container, params, ctx) {
  const { state } = ctx;
  const list = h('ul', { class: 'list' });
  let editingId = null;

  const name = h('input', { type: 'text', class: 'input', maxlength: 40, placeholder: '例 Aスーパー 駅前店' });
  const fName = field('店舗名', name);
  const addBtn = h('button', { type: 'submit', class: 'btn primary' }, '追加');

  async function add() {
    const v = validateStore({ name: name.value, sort_order: state.data.stores.length });
    fName.setError(v.errors.name);
    if (!v.ok) return;
    try {
      await ctx.repo.createStore(v.value);
      await state.reload(['stores']);
      name.value = '';
      toast('追加しました');
    } catch (e) {
      showError(e);
    }
  }

  function editForm(s) {
    const n = h('input', { type: 'text', class: 'input', maxlength: 40, value: s.name });
    const memo = h('input', { type: 'text', class: 'input', maxlength: 200, value: s.note ?? '', placeholder: 'メモ（任意）' });
    const order = h('input', { type: 'text', class: 'input qty', inputmode: 'numeric', value: s.sort_order ?? 0 });
    const fN = field('店舗名', n);
    const fM = field('メモ', memo);
    const fO = field('並び順（小さい順）', order);
    const saveBtn = h('button', { type: 'submit', class: 'btn primary small' }, '保存');
    return h('form', { class: 'card', onSubmit: (e) => {
      e.preventDefault();
      withBusy(saveBtn, async () => {
        const v = validateStore({ name: n.value, note: memo.value, sort_order: order.value });
        fN.setError(v.errors.name);
        fM.setError(v.errors.note);
        fO.setError(v.errors.sort_order);
        if (!v.ok) return;
        try {
          await ctx.repo.updateStore(s.id, v.value);
          editingId = null;
          await state.reload(['stores']);
          toast('保存しました');
        } catch (e2) {
          showError(e2);
        }
      });
    } },
    fN.el, fM.el, fO.el,
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn secondary small', onClick: () => { editingId = null; draw(); } }, 'キャンセル'),
      saveBtn));
  }

  async function remove(s) {
    const n = state.data.prices.filter((p) => p.store_id === s.id).length;
    const ok = await ctx.confirm({ title: '店舗の削除', message: [`「${s.name}」を削除しますか？`, `この店舗の価格（${n}件以上）も削除されます。`], okLabel: '削除', danger: true });
    if (!ok) return;
    try {
      await ctx.repo.deleteStore(s.id);
      await state.reload(['stores', 'prices']);
      toast('削除しました');
    } catch (e) {
      showError(e);
    }
  }

  function draw() {
    const stores = state.data.stores;
    replace(list, stores.length === 0
      ? h('li', null, emptyState('店舗がありません'))
      : stores.map((s) => h('li', null, editingId === s.id
        ? editForm(s)
        : h('div', { class: 'card row-inline' },
          h('div', { class: 'row-main' },
            h('div', { class: 'row-title' }, s.name),
            s.note ? h('div', { class: 'row-sub' }, s.note) : null),
          h('div', { class: 'actions' },
            h('button', { type: 'button', class: 'btn small secondary', onClick: () => { editingId = s.id; draw(); } }, '編集'),
            h('button', { type: 'button', class: 'btn small danger-outline', onClick: () => remove(s) }, '削除'))))));
  }

  replace(container,
    pageHeader('店舗管理', { back: '#/settings' }),
    h('form', { class: 'card', onSubmit: (e) => { e.preventDefault(); withBusy(addBtn, add); } }, fName.el, addBtn),
    list);
  draw();
  return state.subscribe(draw);
}
