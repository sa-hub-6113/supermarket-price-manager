-- 0002_scan.sql（scan_logs）の RLS 確認（P2。SQL Editor で手動実行。最後に rollback するのでデータは残らない）
-- <…> を実際の ID に置き換えて実行する。結果は Messages の NOTICE で確認する。
begin;

-- 1. anon は読めない
set local role anon;
do $$ begin
  perform count(*) from public.scan_logs;
  raise notice '1. NG: anon が scan_logs を読めてしまった';
exception when others then
  raise notice '1. OK: % %', sqlstate, sqlerrm;
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', '<A の user id>', 'role', 'authenticated', 'email', 'a@example.com')::text, true);

-- 2. 本人として記録できる（family_id・user_id は既定値で入る）
do $$ declare v int; begin
  insert into public.scan_logs (mode, ok) values ('tag', true);
  select count(*) into v from public.scan_logs where created_at > now() - interval '1 minute';
  raise notice '2. OK: inserted, visible = %', v;
exception when others then
  raise notice '2. NG: % %', sqlstate, sqlerrm;
end $$;

-- 3. 他人（他家族）として記録できない
do $$ begin
  insert into public.scan_logs (mode, ok, user_id, family_id)
    values ('tag', true, '<B の user id>', '<B の family id>');
  raise notice '3. NG: 他家族として記録できてしまった';
exception when others then
  raise notice '3. OK: % %', sqlstate, sqlerrm;
end $$;

-- 4. 削除できない（回数リセット不可）
do $$ declare v int; begin
  delete from public.scan_logs;
  get diagnostics v = row_count;
  raise notice '4. deleted = % (0 またはエラーなら OK)', v;
exception when others then
  raise notice '4. OK: % %', sqlstate, sqlerrm;
end $$;

-- 5. 他家族の記録は見えない
select set_config('request.jwt.claims',
  json_build_object('sub', '<B の user id>', 'role', 'authenticated', 'email', 'b@example.com')::text, true);
do $$ begin
  raise notice '5. B から見える A の記録 = % (0 なら OK)',
    (select count(*) from public.scan_logs where user_id = '<A の user id>');
end $$;

rollback;
