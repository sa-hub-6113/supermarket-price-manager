-- =====================================================================
-- 0003_push.sql : Web Push 購読・停止監視（P3）
-- 0001_init.sql・0002_scan.sql の実行後、P3 を Netlify にデプロイする前に SQL Editor で 1 回だけ実行する。
--   - push_subscriptions: 本人だけが閲覧・削除できる。登録は rpc/register_push_subscription だけ（insert/update 権限なし）
--   - 招待メールの削除で、その人の購読も消す（0001 のトリガ関数を置き換え）
--   - system_heartbeat: 家族全員が閲覧のみ（S03 の停止警告・S11 の稼働状況。中身は件数と時刻だけ）
-- 送信（daily-job の sale_notify）は service role で行う。prices.push_notified_at は 0001 のトリガで利用者から変更できない。
-- =====================================================================
begin;

create table public.push_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  family_id  uuid not null references public.families(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  -- 対象は Android Chrome のみ（FCM）。任意 URL への送信（SSRF）を防ぐためホストを限定（レビュー L-5）
  endpoint   text not null unique
             check (endpoint ~ '^https://fcm\.googleapis\.com/' and char_length(endpoint) <= 1000),
  p256dh     text not null check (char_length(p256dh) between 80 and 100 and p256dh ~ '^[A-Za-z0-9_-]+=*$'),
  auth       text not null check (char_length(auth) between 16 and 32 and auth ~ '^[A-Za-z0-9_-]+=*$'),
  user_agent text check (char_length(user_agent) <= 200),
  created_at timestamptz not null default now()
);
create index push_subscriptions_family_idx on public.push_subscriptions (family_id);
create index push_subscriptions_user_idx   on public.push_subscriptions (user_id, created_at);

alter table public.push_subscriptions enable row level security;
create policy push_subscriptions_select on public.push_subscriptions for select to authenticated
  using (user_id = (select auth.uid()));
create policy push_subscriptions_delete on public.push_subscriptions for delete to authenticated
  using (user_id = (select auth.uid()));

-- 購読の登録（起動時の再登録も兼ねる upsert）。同じ端末を別ユーザーが使った場合も endpoint 単位で付け替える。
-- 1 人あたり最大 10 端末（古い購読から消す。購読を作り直し続けても行が増え続けないように）。
create or replace function public.register_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_family uuid := public.current_family_id();
begin
  if v_uid is null or v_family is null then
    raise exception 'not a family member' using errcode = '42501';
  end if;
  if p_endpoint is null or p_endpoint !~ '^https://fcm\.googleapis\.com/' then
    raise exception 'endpoint must be FCM' using errcode = '22023';
  end if;
  insert into public.push_subscriptions (endpoint, p256dh, auth, user_id, family_id, user_agent)
  values (p_endpoint, p_p256dh, p_auth, v_uid, v_family, left(p_user_agent, 200))
  on conflict (endpoint) do update
    set p256dh = excluded.p256dh, auth = excluded.auth,
        user_id = excluded.user_id, family_id = excluded.family_id,
        user_agent = excluded.user_agent, created_at = now();
  delete from public.push_subscriptions ps
   where ps.user_id = v_uid
     and ps.id not in (select x.id from public.push_subscriptions x
                        where x.user_id = v_uid order by x.created_at desc, x.id limit 10);
end
$$;

-- 招待メール削除時に購読も削除する（0001 の関数を置き換え。トリガはそのまま）
create or replace function public.tg_allowed_emails_after_delete()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.push_subscriptions ps
   using public.family_members fm
   where ps.user_id = fm.user_id and fm.family_id = old.family_id and fm.email = old.email;
  delete from public.family_members fm
   where fm.family_id = old.family_id and fm.email = old.email;
  return old;
end
$$;

-- 停止監視: 稼働状況を全メンバーが閲覧できる（中身は件数と時刻のみ。レビュー M-8）
create policy system_heartbeat_select on public.system_heartbeat for select to authenticated
  using (true);

-- 権限（anon には何も許可しない。authenticated は閲覧・本人の購読の削除だけ）
revoke all on public.push_subscriptions, public.system_heartbeat from anon, authenticated;
grant select, delete on public.push_subscriptions to authenticated;
grant select         on public.system_heartbeat   to authenticated;
revoke all on function public.register_push_subscription(text, text, text, text) from anon, public;
grant execute on function public.register_push_subscription(text, text, text, text) to authenticated;

commit;
