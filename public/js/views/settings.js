// S11 設定（P1: 表示名・インストール案内・店舗/家族管理へのリンク・ログアウト・バージョン）
import { h, replace } from '../ui/dom.js';
import { field, pageHeader, withBusy, showError, toast } from '../ui/components.js';
import { validateDisplayName } from '../lib/validate.js';

export function render(container, params, ctx) {
  const me = ctx.membership;
  const session = ctx.auth.getSession();
  const name = h('input', { type: 'text', class: 'input', maxlength: 30, value: me?.display_name ?? '' });
  const fName = field('表示名', name);
  const saveBtn = h('button', { type: 'submit', class: 'btn primary small' }, '変更');

  async function saveName() {
    const v = validateDisplayName(name.value);
    fName.setError(v.errors.displayName);
    if (!v.ok) return;
    try {
      await ctx.repo.updateDisplayName(v.value);
      await ctx.refreshMembership();
      await ctx.state.reload(['members']);
      toast('表示名を変更しました');
    } catch (e) {
      showError(e);
    }
  }

  const standalone = typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches;

  // デモ版（demo.html）: ログアウトの代わりにデモデータのリセット
  async function resetDemo() {
    const ok = await ctx.confirm({
      title: 'デモデータをリセット',
      message: ['登録・変更した内容をすべて消して、最初のサンプルデータに戻しますか？'],
      okLabel: 'リセット',
      danger: true,
    });
    if (!ok) return;
    try {
      ctx.demo.reset();
      ctx.session.remove('scan.review');
      ctx.storage.remove('scan.usage');
      await ctx.refreshMembership();
      await ctx.state.reload();
      toast('デモデータをリセットしました');
      ctx.navigate('#/products');
    } catch (e) {
      showError(e);
    }
  }
  const demoBox = ctx.demo
    ? h('div', { class: 'card notice' },
      h('p', { class: 'strong' }, 'デモ版について'),
      h('p', null, `ログインなしで試せるデモです（家族「${ctx.demo.familyName ?? 'デモ家族'}」の管理者としてログイン中の扱い）。データはこの端末（ブラウザ）だけに保存され、家族とは共有されません。`),
      ctx.demo.persistent ? null : h('p', { class: 'error-text' }, 'この環境ではデータを保存できないため、再読み込みすると最初の状態に戻ります。'),
      h('button', { type: 'button', class: 'btn danger-outline block', onClick: (e) => withBusy(e.currentTarget, resetDemo) }, 'デモデータをリセット'))
    : null;

  replace(container,
    pageHeader('設定'),
    h('form', { class: 'card', onSubmit: (e) => { e.preventDefault(); withBusy(saveBtn, saveName); } },
      fName.el, saveBtn,
      h('p', { class: 'muted' }, `ログイン中: ${session?.user?.email ?? ''}（${me?.role === 'owner' ? '管理者' : 'メンバー'}）`)),
    demoBox,
    standalone || ctx.demo ? null : h('div', { class: 'card notice' },
      h('p', null, 'Chrome のメニュー（︙）→「ホーム画面に追加」（アプリをインストール）で、アプリとして使えます。')),
    h('ul', { class: 'list menu' },
      h('li', null, h('a', { class: 'row', href: '#/stores' }, h('span', { class: 'row-title' }, '店舗管理'), h('span', { class: 'chev' }, '›'))),
      h('li', null, h('a', { class: 'row', href: '#/family' }, h('span', { class: 'row-title' }, '家族管理'), h('span', { class: 'chev' }, '›')))),
    ctx.demo ? null : h('button', { type: 'button', class: 'btn secondary block', onClick: (e) => withBusy(e.currentTarget, () => ctx.auth.signOut()) }, 'ログアウト'),
    h('p', { class: 'muted center' }, `バージョン ${ctx.config.APP_VERSION}`));
}
