-- 0003_push.sql（push_subscriptions・register_push_subscription・system_heartbeat の閲覧）の確認
-- （P3。SQL Editor で手動実行。最後に rollback するのでデータは残らない）
-- <…> を実際の ID・メールに置き換えて実行する。A と B は同じ家族のメンバー。結果は Messages の NOTICE で確認する。
begin;

-- 1. anon は何もできない
set local role anon;
do $$ begin
  perform count(*) from public.push_subscriptions;
  raise notice '1a. NG: anon が push_subscriptions を読めてしまった';
exception when others then
  raise notice '1a. OK: % %', sqlstate, sqlerrm;
end $$;
do $$ begin
  perform count(*) from public.system_heartbeat;
  raise notice '1b. NG: anon が system_heartbeat を読めてしまった';
exception when others then
  raise notice '1b. OK: % %', sqlstate, sqlerrm;
end $$;
reset role;

-- 2. A として登録
set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', '<A の user id>', 'role', 'authenticated', 'email', '<A のメール>')::text, true);

do $$ begin
  perform public.register_push_subscription(
    'https://fcm.googleapis.com/fcm/send/check-a', repeat('B', 87), repeat('a', 22), 'check');
  raise notice '2a. OK: FCM の endpoint を登録できた';
exception when others then
  raise notice '2a. NG: % %', sqlstate, sqlerrm;
end $$;
do $$ begin
  perform public.register_push_subscription('https://evil.example.com/push', repeat('B', 87), repeat('a', 22), null);
  raise notice '2b. NG: FCM 以外の endpoint を登録できてしまった';
exception when others then
  raise notice '2b. OK: % % (22023 なら OK)', sqlstate, sqlerrm;
end $$;
do $$ begin
  insert into public.push_subscriptions (family_id, user_id, endpoint, p256dh, auth)
    values (public.current_family_id(), auth.uid(), 'https://fcm.googleapis.com/fcm/send/direct', repeat('B', 87), repeat('a', 22));
  raise notice '2c. NG: 直接 insert できてしまった';
exception when others then
  raise notice '2c. OK: % % (42501 なら OK)', sqlstate, sqlerrm;
end $$;
do $$ declare n int; begin
  -- 11 件登録しても本人の購読は 10 件まで
  for i in 1..11 loop
    perform public.register_push_subscription('https://fcm.googleapis.com/fcm/send/many-' || i, repeat('B', 87), repeat('a', 22), null);
  end loop;
  select count(*) into n from public.push_subscriptions where user_id = auth.uid();
  raise notice '2d. 本人の購読 % 件（10 なら OK）', n;
end $$;
do $$ declare n int; begin
  select count(*) into n from public.system_heartbeat;
  raise notice '2e. OK: system_heartbeat を読める（% 行）', n;
exception when others then
  raise notice '2e. NG: % %', sqlstate, sqlerrm;
end $$;
do $$ declare n int; begin
  update public.system_heartbeat set last_run_at = now() where id = 1;
  get diagnostics n = row_count;
  raise notice '2f. NG: system_heartbeat を更新できてしまった（% 行）', n;
exception when others then
  raise notice '2f. OK: % %', sqlstate, sqlerrm;
end $$;
do $$ declare n int; begin
  update public.prices set push_notified_at = now() where kind = 'sale';
  select count(*) into n from public.prices where push_notified_at is not null and updated_by = auth.uid() and updated_at > now() - interval '1 minute';
  raise notice '2g. 利用者が push_notified_at を付けた行 % 件（0 なら OK。トリガ tg_prices_guard）', n;
exception when others then
  raise notice '2g. OK（更新自体が拒否）: % %', sqlstate, sqlerrm;
end $$;

-- 2h. 11 件目の登録で、いちばん古い購読（check-a）が消える
do $$ declare n int; begin
  select count(*) into n from public.push_subscriptions where endpoint = 'https://fcm.googleapis.com/fcm/send/check-a';
  raise notice '2h. 最も古い購読 check-a の残り % 件（0 なら OK）', n;
end $$;
-- 2i. テスト通知の間隔制限: 1 回目 true、すぐの 2 回目 false
do $$ declare a boolean; b boolean; begin
  a := public.push_test_reserve();
  b := public.push_test_reserve();
  raise notice '2i. % / %（true / false なら OK）', a, b;
end $$;
-- 2j. mark_sales_seen(p_seen_at): 未来の時刻は now() に切り詰め、時刻は戻らない
do $$ declare t1 timestamptz; t2 timestamptz; begin
  perform public.mark_sales_seen(now() + interval '1 day');
  select last_seen_sales_at into t1 from public.family_members where user_id = auth.uid();
  perform public.mark_sales_seen(now() - interval '10 days');
  select last_seen_sales_at into t2 from public.family_members where user_id = auth.uid();
  raise notice '2j. % <= now() かつ % = %（なら OK）', t1, t1, t2;
end $$;

-- 3. B からは A の購読が見えない・消せない
select set_config('request.jwt.claims',
  json_build_object('sub', '<B の user id>', 'role', 'authenticated', 'email', '<B のメール>')::text, true);
do $$ declare n int; begin
  select count(*) into n from public.push_subscriptions where endpoint = 'https://fcm.googleapis.com/fcm/send/check-a';
  raise notice '3a. B から見える A の購読 % 件（0 なら OK）', n;
  delete from public.push_subscriptions where endpoint like 'https://fcm.googleapis.com/fcm/send/%';
  get diagnostics n = row_count;
  raise notice '3b. B が消せた A の購読 % 件（0 なら OK）', n;
end $$;
-- 3c. B が A の endpoint を別の鍵で登録しようとすると拒否される（付け替えの乗っ取り防止。レビュー P3 L-2）
do $$ begin
  perform public.register_push_subscription('https://fcm.googleapis.com/fcm/send/many-11', repeat('C', 87), repeat('c', 22), null);
  raise notice '3c. NG: 別の鍵で A の購読を付け替えられてしまった';
exception when others then
  raise notice '3c. OK: % % (42501 なら OK)', sqlstate, sqlerrm;
end $$;
-- 3d. 同じ鍵（同じ端末の同じ購読）なら B に付け替わる
do $$ declare u uuid; begin
  perform public.register_push_subscription('https://fcm.googleapis.com/fcm/send/many-11', repeat('B', 87), repeat('a', 22), null);
  select user_id into u from public.push_subscriptions where endpoint = 'https://fcm.googleapis.com/fcm/send/many-11';
  raise notice '3d. 付け替え後の user_id = %（B の user id なら OK）', u;
end $$;
reset role;

-- 4. A の招待メールを削除すると A の購読も消える（postgres ロールで確認）
do $$ declare n int; begin
  delete from public.allowed_emails where email = '<A のメール>' and role = 'member';
  select count(*) into n from public.push_subscriptions where user_id = '<A の user id>';
  raise notice '4. 招待削除後の A の購読 % 件（0 なら OK。A が owner の場合は確認できないので B と入れ替える）', n;
end $$;

rollback;
