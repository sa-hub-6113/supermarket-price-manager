-- 0002_scan.sql（scan_logs・scan_reserve・scan_finish）の確認（P2。SQL Editor で手動実行。最後に rollback するのでデータは残らない）
-- <…> を実際の ID に置き換えて実行する。結果は Messages の NOTICE で確認する。
begin;

-- 1. anon は読めない・RPC も呼べない
set local role anon;
do $$ begin
  perform count(*) from public.scan_logs;
  raise notice '1a. NG: anon が scan_logs を読めてしまった';
exception when others then
  raise notice '1a. OK: % %', sqlstate, sqlerrm;
end $$;
do $$ begin
  perform public.scan_reserve('tag', 100, now() - interval '1 hour', now() + interval '1 hour');
  raise notice '1b. NG: anon が scan_reserve を呼べてしまった';
exception when others then
  raise notice '1b. OK: % %', sqlstate, sqlerrm;
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', '<A の user id>', 'role', 'authenticated', 'email', 'a@example.com')::text, true);

-- 2. 直接の insert はできない（created_at を未来にして家族の読み取りを止める、などを防ぐ。レビュー P2 M-2）
do $$ begin
  insert into public.scan_logs (family_id, user_id, mode, ok, created_at)
    values ((select public.current_family_id()), auth.uid(), 'tag', true, '2100-01-01');
  raise notice '2a. NG: created_at を指定して insert できてしまった';
exception when others then
  raise notice '2a. OK: % % (42501 なら OK)', sqlstate, sqlerrm;
end $$;
do $$ begin
  insert into public.scan_logs (mode, ok) values ('tag', true);
  raise notice '2b. NG: 直接 insert できてしまった';
exception when others then
  raise notice '2b. OK: % %', sqlstate, sqlerrm;
end $$;

-- 3. scan_reserve: 上限まで予約でき、上限で ok=false。scan_finish で結果を記録
do $$ declare r jsonb; v_id uuid; v_ok boolean; begin
  r := public.scan_reserve('tag', 2, now() - interval '1 hour', now() + interval '1 hour');
  raise notice '3a. %（ok=true, count=1 なら OK。既に今日の記録があれば count は増える）', r;
  v_id := (r ->> 'id')::uuid;
  perform public.scan_finish(v_id, true, null);
  select ok into v_ok from public.scan_logs where id = v_id;
  raise notice '3b. ok = % (true なら OK)', v_ok;
  r := public.scan_reserve('tag', 2, now() - interval '1 hour', now() + interval '1 hour');
  r := public.scan_reserve('tag', 2, now() - interval '1 hour', now() + interval '1 hour');
  raise notice '3c. %（ok=false なら OK）', r;
  -- 結果の記録は 1 回だけ（2 回目は変わらない）
  perform public.scan_finish(v_id, false, 'X');
  select ok into v_ok from public.scan_logs where id = v_id;
  raise notice '3d. ok = % (true のままなら OK)', v_ok;
exception when others then
  raise notice '3. NG: % %', sqlstate, sqlerrm;
end $$;

-- 4. 現在時刻を含まない集計期間・不正な mode/limit は拒否
do $$ begin
  perform public.scan_reserve('tag', 100, now() + interval '1 day', now() + interval '2 days');
  raise notice '4a. NG';
exception when others then
  raise notice '4a. OK: % %', sqlstate, sqlerrm;
end $$;
do $$ begin
  perform public.scan_reserve('x', 100, now() - interval '1 hour', now() + interval '1 hour');
  raise notice '4b. NG';
exception when others then
  raise notice '4b. OK: % %', sqlstate, sqlerrm;
end $$;

-- 5. 更新・削除はできない（回数リセット不可）
do $$ declare v int; begin
  update public.scan_logs set created_at = now() - interval '40 days';
  get diagnostics v = row_count;
  raise notice '5a. updated = % (0 またはエラーなら OK)', v;
exception when others then
  raise notice '5a. OK: % %', sqlstate, sqlerrm;
end $$;
do $$ declare v int; begin
  delete from public.scan_logs;
  get diagnostics v = row_count;
  raise notice '5b. deleted = % (0 またはエラーなら OK)', v;
exception when others then
  raise notice '5b. OK: % %', sqlstate, sqlerrm;
end $$;

-- 6. 他人（B）は A の予約行に結果を書けず、A の家族の記録も見えない
select set_config('request.jwt.claims',
  json_build_object('sub', '<B の user id>', 'role', 'authenticated', 'email', 'b@example.com')::text, true);
do $$ begin
  update public.scan_logs set ok = false;  -- 権限なし
  raise notice '6a. NG';
exception when others then
  raise notice '6a. OK: % %', sqlstate, sqlerrm;
end $$;
do $$ begin
  raise notice '6b. B から見える A の記録 = % (0 なら OK)',
    (select count(*) from public.scan_logs where user_id = '<A の user id>');
end $$;

-- 7. 同時実行（手動）: 2 つの SQL Editor タブで同時に
--    begin; select public.scan_reserve('tag', <今日の件数+1>, now() - interval '1 hour', now() + interval '1 hour'); （commit せず待つ）
--    を実行すると、2 つ目は 1 つ目の commit まで待ち、commit 後に ok=false を返すこと。

rollback;
