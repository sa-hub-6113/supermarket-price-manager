// S11 設定（P1: 表示名・インストール案内・店舗/家族管理へのリンク・ログアウト・バージョン。P3: 通知・稼働状況）
import { h, replace } from '../ui/dom.js';
import { field, pageHeader, withBusy, showError, toast, spinner } from '../ui/components.js';
import { validateDisplayName } from '../lib/validate.js';
import { describeHeartbeat } from '../lib/heartbeat.js';

/** 通知の状態（push-sub.js の pushState）の表示文言 */
export const PUSH_STATE_LABELS = {
  unsupported: 'この端末・ブラウザは通知に対応していません（Android の Chrome で開いてください）',
  unconfigured: '通知の設定（VAPID 公開鍵）がまだありません。管理者に連絡してください',
  denied: '通知が拒否されています。Chrome の サイトの設定 > 通知 で「許可」にしてから、もう一度お試しください',
  default: '未設定（通知は届きません）',
  granted: '許可済み・この端末は未登録（通知は届きません）',
  subscribed: '許可済み・この端末に毎朝 7:00 のセール情報が届きます',
};

/** テスト通知のクールダウン（画面を離れても保持。設計書 2.4 S11・レビュー L-14） */
export const TEST_COOLDOWN_MS = 30_000;
let lastTestAt = 0;

/** S11 の通知欄（P3）。デモ版（ctx.push なし）は案内だけ */
function notifyCard(ctx) {
  const box = h('div', { class: 'card notify-card' }, h('h2', null, '通知（毎朝 7:00 のセール情報）'));
  if (ctx.demo || !ctx.push) {
    box.appendChild(h('p', { class: 'muted demo-push-note' },
      ctx.demo ? 'デモ版では通知は試せません（本番で利用可）。本番では、その日に開催中のセールを毎朝 7:00 に 1 通にまとめて家族全員に届けます。'
        : 'この環境では通知を使えません。'));
    return { el: box, cleanup: () => {} };
  }
  const status = h('p', { class: 'push-status', 'aria-live': 'polite' }, '確認中…');
  const actions = h('div', { class: 'actions push-actions' });
  const result = h('div', { 'aria-live': 'polite' });
  box.append(status, actions, result);
  let alive = true;
  let timer = null;

  async function refresh() {
    let st;
    try {
      st = await ctx.push.state();
    } catch {
      st = 'unsupported';
    }
    if (!alive) return;
    replace(status, PUSH_STATE_LABELS[st] ?? st);
    status.classList.toggle('error-text', st === 'denied');
    const btns = [];
    if (st === 'default' || st === 'granted') {
      btns.push(h('button', { type: 'button', class: 'btn primary', onClick: (e) => withBusy(e.currentTarget, enable) }, '通知を有効にする'));
    }
    if (st === 'subscribed') {
      const wait = Math.max(0, TEST_COOLDOWN_MS - (Date.now() - lastTestAt));
      const testBtn = h('button', { type: 'button', class: 'btn secondary', disabled: wait > 0, onClick: (e) => withBusy(e.currentTarget, sendTest) },
        wait > 0 ? `テスト通知を送る（${Math.ceil(wait / 1000)}秒後）` : 'テスト通知を送る');
      btns.push(testBtn,
        h('button', { type: 'button', class: 'btn danger-outline', onClick: (e) => withBusy(e.currentTarget, disable) }, '通知を止める'));
      clearTimeout(timer);
      if (wait > 0) timer = setTimeout(() => alive && refresh(), Math.min(wait, 1000));
    }
    replace(actions, btns);
  }

  async function enable() {
    replace(result);
    try {
      const st = await ctx.push.enable();
      if (st === 'subscribed') toast('この端末で通知を有効にしました');
      else if (st === 'denied') toast('通知が拒否されました', 'error');
    } catch (e) {
      showError(e);
    }
    await refresh();
  }

  async function disable() {
    replace(result);
    try {
      await ctx.push.disable();
      toast('この端末の通知を止めました');
    } catch (e) {
      showError(e);
    }
    await refresh();
  }

  async function sendTest() {
    lastTestAt = Date.now();
    replace(result, spinner('送信中…'));
    try {
      const results = await ctx.push.sendTest();
      if (!results.length) {
        replace(result, h('p', { class: 'error-text' }, 'この端末は通知未登録です。「通知を止める」→「通知を有効にする」でやり直してください'));
      } else {
        const ok = results.filter((r) => r.ok).length;
        const removed = results.filter((r) => r.removed).length;
        const rejected = results.filter((r) => r.rejected).length;
        replace(result,
          h('p', { class: ok ? 'muted' : 'error-text' },
            `${results.length}台に送信: 成功 ${ok}台${removed ? `・無効になった登録を ${removed}件削除` : ''}。届かない場合は、端末の通知設定（Chrome の通知）を確認してください`),
          rejected ? h('p', { class: 'error-text' }, `${rejected}台は通知サービスに拒否されました（VAPID の鍵が合っていません）。管理者は鍵の設定を確認してください。各端末では「通知を止める」→「通知を有効にする」で登録し直せます`) : null);
      }
    } catch (e) {
      replace(result, h('p', { class: 'error-text' }, e?.userMessage || 'テスト通知を送れませんでした'));
    }
    await refresh();
  }

  refresh();
  return {
    el: box,
    cleanup: () => {
      alive = false;
      clearTimeout(timer);
    },
  };
}

/** S11 の稼働状況（P3。停止監視） */
function heartbeatCard(ctx) {
  const d = describeHeartbeat(ctx.state.data.heartbeat, new Date());
  return h('div', { class: `card heartbeat-card${d.alert ? ' alert' : ''}` },
    h('h2', null, '稼働状況'),
    h('p', { class: d.alert ? 'error-text strong' : '' }, d.text),
    d.detail ? h('p', { class: d.alert ? 'error-text' : 'muted' }, d.detail) : null,
    ctx.demo ? h('p', { class: 'muted' }, '（デモ版の表示例です）') : null);
}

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

  const sales = ctx.features.has('sales');
  const notify = sales ? notifyCard(ctx) : null;

  replace(container,
    pageHeader('設定'),
    h('form', { class: 'card', onSubmit: (e) => { e.preventDefault(); withBusy(saveBtn, saveName); } },
      fName.el, saveBtn,
      h('p', { class: 'muted' }, `ログイン中: ${session?.user?.email ?? ''}（${me?.role === 'owner' ? '管理者' : 'メンバー'}）`)),
    demoBox,
    notify ? notify.el : null,
    sales ? heartbeatCard(ctx) : null,
    standalone || ctx.demo ? null : h('div', { class: 'card notice' },
      h('p', null, 'Chrome のメニュー（︙）→「ホーム画面に追加」（アプリをインストール）で、アプリとして使えます。')),
    h('ul', { class: 'list menu' },
      h('li', null, h('a', { class: 'row', href: '#/stores' }, h('span', { class: 'row-title' }, '店舗管理'), h('span', { class: 'chev' }, '›'))),
      h('li', null, h('a', { class: 'row', href: '#/family' }, h('span', { class: 'row-title' }, '家族管理'), h('span', { class: 'chev' }, '›')))),
    ctx.demo ? null : h('button', { type: 'button', class: 'btn secondary block', onClick: (e) => withBusy(e.currentTarget, () => ctx.signOut()) }, 'ログアウト'),
    h('p', { class: 'muted center' }, `バージョン ${ctx.config.APP_VERSION}`));
  return () => notify?.cleanup();
}
