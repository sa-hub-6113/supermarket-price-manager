// S02 家族参加（表示名入力）
import { h, replace } from '../ui/dom.js';
import { field, withBusy, showError } from '../ui/components.js';
import { validateDisplayName } from '../lib/validate.js';
import { AUTH_MESSAGES } from '../api/auth.js';

export function render(container, params, ctx) {
  const session = ctx.auth.getSession();
  const initial = String(session?.user?.email ?? '').split('@')[0].slice(0, 30);
  const name = h('input', { type: 'text', class: 'input', maxlength: 30, value: initial, autocomplete: 'nickname' });
  const f = field('表示名（家族に表示されます）', name, { hint: '1〜30文字' });
  const btn = h('button', { type: 'submit', class: 'btn primary block' }, '参加する');

  async function join() {
    const v = validateDisplayName(name.value);
    f.setError(v.errors.displayName);
    if (!v.ok) return;
    await withBusy(btn, async () => {
      try {
        await ctx.repo.joinFamily(v.value);
        await ctx.refreshMembership();
        ctx.navigate('#/products');
      } catch (e) {
        if (e?.code === '42501') {
          ctx.loginError = AUTH_MESSAGES.NOT_INVITED;
          await ctx.auth.signOut();
          return;
        }
        showError(e);
      }
    });
  }

  replace(container,
    h('section', null,
      h('h1', null, '家族に参加'),
      h('p', { class: 'muted' }, `${session?.user?.email ?? ''} でログインしています。`),
      h('form', { class: 'card', onSubmit: (e) => { e.preventDefault(); join(); } }, f.el, btn),
      h('button', { type: 'button', class: 'btn link', onClick: () => ctx.auth.signOut() }, '別のメールでログインする')));
}
