-- =====================================================================
-- rls_check.sql : RLS・制約・RPC の手動確認（設計書 10.2）
-- 実行: Supabase SQL Editor。0001_init.sql の実行後、2 家族（A, B）・各ユーザーを用意してから。
-- <…> のプレースホルダを実際の ID に置き換える。結果は Messages（raise notice）に出る。
-- 各確認は do ブロックの例外処理で囲んでいるので、失敗を期待する文でも中断しない。
-- 最後に rollback するのでデータは残らない。
-- =====================================================================
begin;

-- ---------------------------------------------------------------------
-- 0. anon ロールでは全テーブルが権限エラー
-- ---------------------------------------------------------------------
set local role anon;
do $$
declare t text;
begin
  foreach t in array array['families','allowed_emails','family_members','stores','products',
                           'product_aliases','prices','price_history','system_heartbeat'] loop
    begin
      execute format('select count(*) from public.%I', t);
      raise notice '0. NG: anon が % を読めてしまった', t;
    exception when insufficient_privilege then
      raise notice '0. OK: anon は % を読めない', t;
    end;
  end loop;
end $$;
reset role;

-- ---------------------------------------------------------------------
-- 以降は A 家族の owner として実行
-- ---------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', '<A の owner user id>', 'role', 'authenticated', 'email', 'a@example.com')::text, true);

-- 1. 自分の家族の行だけ見える
do $$ begin
  raise notice '1. products visible = % (A の家族の件数と一致すること)', (select count(*) from public.products);
  raise notice '1. family_members visible = % (A の家族の人数と一致すること)', (select count(*) from public.family_members);
end $$;

-- 2. 他家族の商品を参照する価格は作れない（失敗が正しい）
do $$ begin
  insert into public.prices (product_id, store_id, kind, price_incl_tax)
    values ('<B 家族の product id>', '<A 家族の store id>', 'regular', 100);
  raise notice '2. NG: 他家族の商品で価格を作れてしまった';
exception when others then
  raise notice '2. OK: % %', sqlstate, sqlerrm;
end $$;

-- 3. push_notified_at はクライアントから変更できない
do $$ declare v int; begin
  update public.prices set push_notified_at = now() where kind = 'sale';
  select count(*) into v from public.prices where push_notified_at is not null;
  raise notice '3. % (0 なら OK)', v;
end $$;

-- 4. save_prices: 同名・内容量違いは別商品、同一リクエスト内の同名同サイズは 1 件に
do $$ declare r jsonb; begin
  r := public.save_prices('{"store_id":"<A store>","source":"manual","items":[
    {"product_id":null,"new_product":{"name":"テスト牛乳","name_key":"テストギュウニュウ","quantity":1000,"unit":"ml"},"kind":"regular","price_incl_tax":258},
    {"product_id":null,"new_product":{"name":"テスト牛乳","name_key":"テストギュウニュウ","quantity":500,"unit":"ml"},"kind":"regular","price_incl_tax":138},
    {"product_id":null,"new_product":{"name":"テスト牛乳","name_key":"テストギュウニュウ","quantity":1000.0001,"unit":"ml"},"kind":"sale","price_incl_tax":228,"sale_start":"2026-12-10","sale_end":"2026-12-12"},
    {"product_id":null,"new_product":{"name":"テスト鶏むね","name_key":"テストトリムネ","is_per_100g":true},"kind":"regular","price_incl_tax":63}]}');
  raise notice '4. % (products_created = 3 なら OK)', r;
exception when others then
  raise notice '4. NG: % %', sqlstate, sqlerrm;
end $$;

-- 4b. 同じセールの再登録は skipped_duplicates に数えられる
do $$ declare r jsonb; begin
  r := public.save_prices('{"store_id":"<A store>","source":"manual","items":[
    {"product_id":null,"new_product":{"name":"テスト牛乳","name_key":"テストギュウニュウ","quantity":1000,"unit":"ml"},"kind":"sale","price_incl_tax":228,"sale_start":"2026-12-10","sale_end":"2026-12-12"}]}');
  raise notice '4b. % (saved=0, skipped_duplicates=1, products_created=0 なら OK)', r;
exception when others then
  raise notice '4b. NG: % %', sqlstate, sqlerrm;
end $$;

-- 5. 量り売り商品に内容量は付けられない（失敗が正しい）
do $$ begin
  insert into public.products (name, name_key, quantity, unit, is_per_100g)
    values ('x', 'x', 100, 'g', true);
  raise notice '5. NG';
exception when others then
  raise notice '5. OK: %', sqlstate;
end $$;

-- 6. 内容量なし商品は同じ name_key で 1 件のみ（2 件目は 23505）
do $$ begin
  insert into public.products (name, name_key) values ('テスト食パン', 'テストショクパン');
  insert into public.products (name, name_key) values ('テスト食パン', 'テストショクパン');
  raise notice '6. NG: 重複できてしまった';
exception when unique_violation then
  raise notice '6. OK: 23505';
end $$;

-- 7. 監査列はクライアント送信値を無視（created_by = 自分、family_id は自家族）
do $$ declare r record; begin
  insert into public.stores (name, created_by, family_id)
    values ('テスト監査店', '00000000-0000-0000-0000-000000000000', public.current_family_id())
    returning created_by, family_id into r;
  raise notice '7. created_by=% (A の owner id なら OK)', r.created_by;
exception when others then
  raise notice '7. NG: % %', sqlstate, sqlerrm;
end $$;

-- 8. price_history: 更新・削除が記録され、商品削除（カスケード）はエラーにならない
do $$ declare v_pid uuid; v_cnt int; begin
  select id into v_pid from public.prices
   where kind = 'regular' and product_id in (select id from public.products where name_key = 'テストギュウニュウ') limit 1;
  update public.prices set price_incl_tax = price_incl_tax + 1 where id = v_pid;
  delete from public.prices where id = v_pid;
  select count(*) into v_cnt from public.price_history where price_id = v_pid;
  raise notice '8. history rows = % (2 なら OK)', v_cnt;
  delete from public.products where name_key = 'テストトリムネ';
  raise notice '8. OK: 商品削除（カスケード）でエラーなし';
exception when others then
  raise notice '8. NG: % %', sqlstate, sqlerrm;
end $$;

-- 9. merge_products: 価格・別名が統合先へ移り、統合元の name_key が別名になる
do $$ declare v_src uuid; v_dst uuid; v_cnt int; begin
  insert into public.products (name, name_key, quantity, unit) values ('統合元', 'トウゴウモト', 1, '個') returning id into v_src;
  insert into public.products (name, name_key, quantity, unit) values ('統合先', 'トウゴウサキ', 1, '個') returning id into v_dst;
  insert into public.prices (product_id, store_id, kind, price_incl_tax) values (v_src, '<A store>', 'regular', 100);
  perform public.merge_products(v_src, v_dst);
  select count(*) into v_cnt from public.prices where product_id = v_dst;
  raise notice '9. target prices = % (1 なら OK)', v_cnt;
  select count(*) into v_cnt from public.product_aliases where product_id = v_dst and alias_key = 'トウゴウモト';
  raise notice '9. alias = % (1 なら OK)', v_cnt;
  select count(*) into v_cnt from public.products where id = v_src;
  raise notice '9. source remains = % (0 なら OK)', v_cnt;
exception when others then
  raise notice '9. NG: % %', sqlstate, sqlerrm;
end $$;

-- 10. system_heartbeat は P1 では authenticated から読めない（ポリシーなし・権限なし）
do $$ begin
  perform count(*) from public.system_heartbeat;
  raise notice '10. NG: 読めてしまった';
exception when insufficient_privilege then
  raise notice '10. OK: 42501';
end $$;

-- 11. owner は許可メールを追加でき、削除すると該当メンバーの所属が消える
do $$ declare v_cnt int; begin
  insert into public.allowed_emails (email) values ('rls-check@example.com');
  raise notice '11. OK: owner が追加できた';
  delete from public.allowed_emails where email = '<A 家族の member のメール>';
  select count(*) into v_cnt from public.family_members where email = '<A 家族の member のメール>';
  raise notice '11. members with that email = % (0 なら OK)', v_cnt;
exception when others then
  raise notice '11. NG: % %', sqlstate, sqlerrm;
end $$;

-- 12. owner 行は削除できない（RLS で 0 件削除）
do $$ declare v_cnt int; begin
  delete from public.allowed_emails where role = 'owner';
  get diagnostics v_cnt = row_count;
  raise notice '12. deleted owner rows = % (0 なら OK)', v_cnt;
end $$;

-- ---------------------------------------------------------------------
-- 13. owner 以外（A 家族の member）は許可メールを追加できない
-- ---------------------------------------------------------------------
select set_config('request.jwt.claims',
  json_build_object('sub', '<A の member user id>', 'role', 'authenticated', 'email', 'm@example.com')::text, true);
do $$ begin
  insert into public.allowed_emails (email) values ('rls-check2@example.com');
  raise notice '13. NG: member が追加できてしまった';
exception when others then
  raise notice '13. OK: % %', sqlstate, sqlerrm;
end $$;

-- ---------------------------------------------------------------------
-- 14. 所属のないユーザーは何も見えず、save_prices も拒否される
-- ---------------------------------------------------------------------
select set_config('request.jwt.claims',
  json_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'email', 'stranger@example.com')::text, true);
do $$ begin
  raise notice '14. stranger sees products = % (0 なら OK)', (select count(*) from public.products);
  perform public.save_prices('{"store_id":"<A store>","items":[]}');
  raise notice '14. NG';
exception when others then
  raise notice '14. OK: % %', sqlstate, sqlerrm;
end $$;

rollback;
