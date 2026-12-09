-- 0002_scan.sql : 画像読み取りの利用記録（P2）
-- 0001_init.sql の実行後、P2 を Netlify にデプロイする前に SQL Editor で 1 回だけ実行する。
-- 家族合計の日次上限（SCAN_DAILY_LIMIT）の集計に使う。30 日より古い行は daily-job が削除する。
begin;

create table public.scan_logs (
  id         uuid primary key default gen_random_uuid(),
  family_id  uuid not null default public.current_family_id()
             references public.families(id) on delete cascade,
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  mode       text not null check (mode in ('tag', 'flyer')),
  ok         boolean not null,
  error_code text check (char_length(error_code) <= 40),
  created_at timestamptz not null default now()
);
create index scan_logs_family_created_idx on public.scan_logs (family_id, created_at);

alter table public.scan_logs enable row level security;
-- 家族で閲覧、本人として追加のみ。削除不可＝回数リセット不可
create policy scan_logs_select on public.scan_logs for select to authenticated
  using (family_id = (select public.current_family_id()));
create policy scan_logs_insert on public.scan_logs for insert to authenticated
  with check (user_id = (select auth.uid())
              and family_id = (select public.current_family_id()));

revoke all on public.scan_logs from anon, authenticated;
grant select, insert on public.scan_logs to authenticated;

commit;
