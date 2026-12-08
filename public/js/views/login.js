// S01 ログイン（マジックリンクのみ）
import { h, replace } from '../ui/dom.js';
import { field, withBusy } from '../ui/components.js';
import { validateEmail } from '../lib/validate.js';

const COOLDOWN_SEC = 60;

export function render(container, params, ctx) {
  let timer = null;
  const email = h('input', { type: 'email', class: 'input', autocomplete: 'email', maxlength: 254, required: true, placeholder: 'you@example.com', enterkeyhint: 'send' });
  const f = field('メールアドレス', email);
  const sendBtn = h('button', { type: 'submit', class: 'btn primary block' }, 'ログインメールを送信');
  const notice = h('div', { class: 'notice', role: 'status' });
  const form = h('form', { class: 'card', onSubmit: (e) => { e.preventDefault(); send(); } }, f.el, sendBtn);

  if (ctx.loginError) {
    replace(notice, h('p', { class: 'error-text' }, ctx.loginError));
    ctx.loginError = null;
  }

  function startCooldown(btn) {
    let left = COOLDOWN_SEC;
    btn.disabled = true;
    const tick = () => {
      if (left <= 0) {
        clearInterval(timer);
        timer = null;
        btn.disabled = false;
        replace(btn, '再送信');
        return;
      }
      replace(btn, `再送信（${left}秒後）`);
      left -= 1;
    };
    tick();
    timer = setInterval(tick, 1000);
  }

  async function send(btn = sendBtn) {
    const v = validateEmail(email.value);
    f.setError(v.errors.email);
    if (!v.ok) return;
    await withBusy(btn, async () => {
      const r = await ctx.auth.sendLoginEmail(v.value, `${location.origin}/`);
      if (!r.ok) {
        replace(notice, h('p', { class: 'error-text' }, r.message));
        return;
      }
      const resend = h('button', { type: 'button', class: 'btn secondary block', onClick: () => send(resend) }, '再送信');
      replace(notice,
        h('div', { class: 'card sent' },
          h('p', { class: 'strong' }, `${v.value} にログインメールを送信しました。`),
          h('p', null, 'メールに届いたリンクを、このスマホの Chrome で開いてください。'),
          h('p', { class: 'muted' }, 'うまくいかない場合は、メール内のリンクを長押しして「Chrome で開く」を選んでください。'),
          resend));
      form.hidden = true;
      startCooldown(resend);
    });
  }

  replace(container,
    h('section', { class: 'login' },
      h('h1', { class: 'app-title' }, 'スーパー価格メモ'),
      h('p', { class: 'muted' }, '招待されたメールアドレスでログインします。'),
      form,
      notice));
  email.focus();
  return () => clearInterval(timer);
}
