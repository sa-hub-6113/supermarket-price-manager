// S12 家族管理（閲覧は全員、許可メールの追加・削除は owner）
import { h, replace } from '../ui/dom.js';
import { field, pageHeader, withBusy, showError, toast, spinner, badge } from '../ui/components.js';
import { validateEmail } from '../lib/validate.js';
import { formatMdJst } from '../lib/format.js';

export function render(container, params, ctx) {
  const { state } = ctx;
  const isOwner = ctx.membership?.role === 'owner';
  let allowed = null;
  let alive = true;
  const body = h('div', null, spinner());

  async function load() {
    try {
      const [rows] = await Promise.all([ctx.repo.listAllowedEmails(), state.reload(['members'])]);
      if (!alive) return;
      allowed = rows;
      draw();
    } catch (e) {
      showError(e);
    }
  }

  const email = h('input', { type: 'email', class: 'input', maxlength: 254, placeholder: 'family@example.com', autocomplete: 'off' });
  const fEmail = field('招待するメールアドレス', email);
  const addBtn = h('button', { type: 'submit', class: 'btn primary' }, '追加');

  async function add() {
    const v = validateEmail(email.value);
    fEmail.setError(v.errors.email);
    if (!v.ok) return;
    try {
      await ctx.repo.addAllowedEmail(v.value);
      email.value = '';
      toast('追加しました。ログインメールの送信を案内してください');
      await load();
    } catch (e) {
      showError(e);
    }
  }

  async function remove(row) {
    const ok = await ctx.confirm({
      title: '許可メールの削除',
      message: [`${row.email} を削除しますか？`, 'このメールで参加しているメンバーは、すぐにデータへアクセスできなくなります。'],
      okLabel: '削除',
      danger: true,
    });
    if (!ok) return;
    try {
      await ctx.repo.deleteAllowedEmail(row.email);
      toast('削除しました');
      await load();
    } catch (e) {
      showError(e);
    }
  }

  function draw() {
    const members = state.data.members;
    const joined = new Set(members.map((m) => m.email));
    replace(body,
      h('h2', null, 'メンバー'),
      h('ul', { class: 'list' }, members.map((m) => h('li', { class: 'card' },
        h('div', { class: 'row-title' }, m.display_name, m.role === 'owner' ? badge('管理者', 'best') : null),
        h('div', { class: 'row-sub' }, m.email),
        h('div', { class: 'muted' }, `参加日 ${formatMdJst(m.created_at)}`)))),
      h('h2', null, '許可メール'),
      h('ul', { class: 'list' }, (allowed || []).map((a) => h('li', { class: 'card row-inline' },
        h('div', { class: 'row-main' },
          h('div', { class: 'row-title' }, a.email),
          h('div', { class: 'row-sub' }, a.role === 'owner' ? '管理者' : 'メンバー', ' ・ ', joined.has(a.email) ? '参加済み' : '未参加')),
        isOwner && a.role === 'member'
          ? h('button', { type: 'button', class: 'btn small danger-outline', onClick: () => remove(a) }, '削除')
          : null))),
      isOwner
        ? h('form', { class: 'card', onSubmit: (e) => { e.preventDefault(); withBusy(addBtn, add); } }, fEmail.el, addBtn,
          h('p', { class: 'muted' }, '追加した人は、ログイン画面から自分のメールアドレスでログインできます。'))
        : h('p', { class: 'muted' }, '許可メールの追加・削除は管理者のみできます。'));
  }

  replace(container, pageHeader('家族管理', { back: '#/settings' }), body);
  load();
  return () => {
    alive = false;
  };
}
