-- 0002_scan.sql : 画像読み取りの利用記録と日次上限（P2）
-- 0001_init.sql の実行後、P2 を Netlify にデプロイする前に SQL Editor で 1 回だけ実行する。
-- 家族合計の日次上限（SCAN_DAILY_LIMIT）の確認と予約を scan_reserve() で 1 トランザクションにまとめる
-- （同時リクエストで上限を超えないよう、家族ごとの advisory lock で直列化する。レビュー P2 M-1）。
-- 利用者は scan_logs に直接書き込めない（created_at 等を偽装できない。レビュー P2 M-2）。
-- 30 日より古い行は daily-job（service role）が削除する。
begin;

create table public.scan_logs (
  id         uuid primary key default gen_random_uuid(),
  family_id  uuid not null references public.families(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  mode       text not null check (mode in ('tag', 'flyer')),
  ok         boolean,  -- null = 読み取り中（予約済み）。終了時に scan_finish() で true/false にする
  error_code text check (char_length(error_code) <= 40),
  created_at timestamptz not null default now()
);
create index scan_logs_family_created_idx on public.scan_logs (family_id, created_at);

alter table public.scan_logs enable row level security;
-- 家族で閲覧のみ。追加・更新は下の RPC（security definer）だけが行う。削除不可＝回数リセット不可
create policy scan_logs_select on public.scan_logs for select to authenticated
  using (family_id = (select public.current_family_id()));

revoke all on public.scan_logs from anon, authenticated;
grant select on public.scan_logs to authenticated;

-- 日次上限の確認と予約（/api/scan が Gemini を呼ぶ前に呼ぶ）
--   p_since / p_until: 集計期間（太平洋時間の 1 日。Function が quotaWindow() で求める）
--   戻り値: {"ok": true, "id": <予約した行>, "count": <今回分を含む件数>} または {"ok": false, "count": <件数>}
create or replace function public.scan_reserve(
  p_mode text, p_limit integer, p_since timestamptz, p_until timestamptz)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid    uuid := auth.uid();
  v_family uuid := public.current_family_id();
  v_count  integer;
  v_id     uuid;
begin
  if v_uid is null or v_family is null then
    raise exception 'not a family member' using errcode = '42501';
  end if;
  if p_mode is null or p_mode not in ('tag', 'flyer') then
    raise exception 'invalid mode' using errcode = '22023';
  end if;
  if p_limit is null or p_limit not between 1 and 10000 then
    raise exception 'invalid limit' using errcode = '22023';
  end if;
  -- 集計期間は 1 日（夏時間の切替日は 23/25 時間）で、現在時刻を含むこと
  if p_since is null or p_until is null or p_until <= p_since
     or p_until - p_since > interval '26 hours'
     or now() < p_since - interval '5 minutes' or now() >= p_until + interval '5 minutes' then
    raise exception 'invalid window' using errcode = '22023';
  end if;

  -- 同じ家族の予約を直列化（トランザクション終了で自動解放）
  perform pg_advisory_xact_lock(hashtextextended('scan_logs:' || v_family::text, 0));

  select count(*) into v_count from public.scan_logs
   where family_id = v_family and created_at >= p_since and created_at < p_until;
  if v_count >= p_limit then
    return jsonb_build_object('ok', false, 'count', v_count);
  end if;
  insert into public.scan_logs (family_id, user_id, mode, ok)
  values (v_family, v_uid, p_mode, null)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id, 'count', v_count + 1);
end
$$;

-- 読み取りの結果を記録（本人の予約行で、まだ結果のないものだけ）
create or replace function public.scan_finish(p_id uuid, p_ok boolean, p_error_code text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_ok is null then
    raise exception 'p_ok is required' using errcode = '22023';
  end if;
  update public.scan_logs
     set ok = p_ok, error_code = left(p_error_code, 40)
   where id = p_id and user_id = auth.uid() and ok is null;
end
$$;

revoke all on function public.scan_reserve(text, integer, timestamptz, timestamptz) from anon, public;
revoke all on function public.scan_finish(uuid, boolean, text) from anon, public;
grant execute on function public.scan_reserve(text, integer, timestamptz, timestamptz) to authenticated;
grant execute on function public.scan_finish(uuid, boolean, text) to authenticated;

commit;
