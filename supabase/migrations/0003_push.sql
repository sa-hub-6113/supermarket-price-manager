-- =====================================================================
-- 0003_push.sql : Web Push 購読・停止監視（P3）
-- 0001_init.sql・0002_scan.sql の実行後、P3 を Netlify にデプロイする前に SQL Editor で 1 回だけ実行する。
--   - push_subscriptions: 本人だけが閲覧・削除できる。登録は rpc/register_push_subscription だけ（insert/update 権限なし）
--   - 招待メールの削除で、その人の購読も消す（0001 のトリガ関数を置き換え）
--   - system_heartbeat: 家族全員が閲覧のみ（S03 の停止警告・S11 の稼働状況。中身は件数と時刻だけ）
--   - チラシの読み取りの別枠の日次上限（scan_reserve の 5 引数版。0002 の 4 引数版はそのまま）
--   - mark_sales_seen(p_seen_at): 一覧を読み込んだ時点までを既読にする（0001 の引数なし版も残す）
--   - push_test_reserve(): テスト通知のサーバー側の間隔制限（30 秒）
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

-- 購読の登録（起動時の再登録も兼ねる upsert）。同じ端末を別ユーザーが使った場合は endpoint 単位で付け替えるが、
-- 他人の行の付け替えは p256dh・auth の両方が一致する（＝同じ端末の同じ購読を持っている）ときだけ（レビュー P3 L-2）。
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
  if exists (select 1 from public.push_subscriptions ps
              where ps.endpoint = p_endpoint and ps.user_id <> v_uid
                and (ps.p256dh <> p_p256dh or ps.auth <> p_auth)) then
    raise exception 'subscription belongs to another user' using errcode = '42501';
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

-- 一覧を読み込んだ時点（p_seen_at）までを既読にする。未来の値は now() に切り詰め、既読の時刻は戻さない（レビュー P3 L-7）
create or replace function public.mark_sales_seen(p_seen_at timestamptz)
returns void
language sql security definer set search_path = ''
as $$
  update public.family_members
     set last_seen_sales_at = greatest(last_seen_sales_at, least(now(), coalesce(p_seen_at, now())))
   where user_id = auth.uid()
$$;

-- チラシの読み取りの別枠の上限（レビュー P3 M-4）。家族合計の上限（p_limit）に加え、チラシは p_flyer_limit 回まで。
-- 戻り値: {"ok":true,"id","count","flyer_count"} / {"ok":false,"reason":"total"|"flyer","count","flyer_count"}
create or replace function public.scan_reserve(
  p_mode text, p_limit integer, p_since timestamptz, p_until timestamptz, p_flyer_limit integer)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_family uuid := public.current_family_id();
  v_count  integer;
  v_flyer  integer;
  v_id     uuid;
begin
  if v_uid is null or v_family is null then
    raise exception 'not a family member' using errcode = '42501';
  end if;
  if p_mode is null or p_mode not in ('tag', 'flyer') then
    raise exception 'invalid mode' using errcode = '22023';
  end if;
  if p_limit is null or p_limit not between 1 and 10000
     or p_flyer_limit is null or p_flyer_limit not between 1 and 10000 then
    raise exception 'invalid limit' using errcode = '22023';
  end if;
  if p_since is null or p_until is null or p_until <= p_since
     or p_until - p_since > interval '26 hours'
     or now() < p_since - interval '5 minutes' or now() >= p_until + interval '5 minutes' then
    raise exception 'invalid window' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('scan_logs:' || v_family::text, 0));
  select count(*), count(*) filter (where mode = 'flyer') into v_count, v_flyer from public.scan_logs
   where family_id = v_family and created_at >= p_since and created_at < p_until;
  if v_count >= p_limit then
    return jsonb_build_object('ok', false, 'reason', 'total', 'count', v_count, 'flyer_count', v_flyer);
  end if;
  if p_mode = 'flyer' and v_flyer >= p_flyer_limit then
    return jsonb_build_object('ok', false, 'reason', 'flyer', 'count', v_count, 'flyer_count', v_flyer);
  end if;
  insert into public.scan_logs (family_id, user_id, mode, ok)
  values (v_family, v_uid, p_mode, null)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id, 'count', v_count + 1,
                            'flyer_count', v_flyer + case when p_mode = 'flyer' then 1 else 0 end);
end
$$;

-- テスト通知の間隔制限（30 秒に 1 回。レビュー P3 L-8）。true なら送ってよい
alter table public.family_members add column last_push_test_at timestamptz;
create or replace function public.push_test_reserve()
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  update public.family_members
     set last_push_test_at = now()
   where user_id = auth.uid()
     and (last_push_test_at is null or last_push_test_at < now() - interval '30 seconds');
  get diagnostics n = row_count;
  return n > 0;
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
revoke all on function public.mark_sales_seen(timestamptz) from anon, public;
grant execute on function public.mark_sales_seen(timestamptz) to authenticated;
revoke all on function public.scan_reserve(text, integer, timestamptz, timestamptz, integer) from anon, public;
grant execute on function public.scan_reserve(text, integer, timestamptz, timestamptz, integer) to authenticated;
revoke all on function public.push_test_reserve() from anon, public;
grant execute on function public.push_test_reserve() to authenticated;

commit;
