-- =====================================================================
-- 0001_init.sql : スーパー価格管理アプリ 初期スキーマ（P1）
-- 実行: Supabase Dashboard > SQL Editor（postgres ロール）で 1 回だけ
-- =====================================================================
begin;

-- ---------------------------------------------------------------------
-- 1. 家族・招待・所属
-- ---------------------------------------------------------------------
create table public.families (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 50),
  created_at timestamptz not null default now()
);

create table public.family_members (
  user_id            uuid primary key references auth.users(id) on delete cascade,
  family_id          uuid not null references public.families(id) on delete cascade,
  email              text not null check (email = lower(email)),  -- 参加時のメール（除外・参加済み判定に使う）
  role               text not null default 'member' check (role in ('owner', 'member')),
  display_name       text not null check (char_length(display_name) between 1 and 30),
  last_seen_sales_at timestamptz not null default now(),
  created_at         timestamptz not null default now()
);
create index family_members_family_idx on public.family_members (family_id);
create index family_members_email_idx  on public.family_members (email);

-- ---------------------------------------------------------------------
-- 2. ヘルパ関数（RLS・既定値から使う。security definer で RLS の再帰を避ける）
-- ---------------------------------------------------------------------
create or replace function public.current_family_id()
returns uuid
language sql stable security definer set search_path = ''
as $$
  select fm.family_id from public.family_members fm where fm.user_id = auth.uid()
$$;

create or replace function public.is_family_owner()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.family_members fm
     where fm.user_id = auth.uid() and fm.role = 'owner'
  )
$$;

create table public.allowed_emails (
  email      text primary key
             check (email = lower(email)
                    and char_length(email) <= 254
                    and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  family_id  uuid not null default public.current_family_id()
             references public.families(id) on delete cascade,
  role       text not null default 'member' check (role in ('owner', 'member')),
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index allowed_emails_family_idx on public.allowed_emails (family_id);

-- invited_by / created_at の偽装防止
create or replace function public.tg_allowed_emails_before_insert()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.invited_by := coalesce(auth.uid(), new.invited_by);
  new.created_at := now();
  return new;
end
$$;
create trigger allowed_emails_before_insert before insert on public.allowed_emails
  for each row execute function public.tg_allowed_emails_before_insert();

-- 監査列の強制設定（クライアントが送った created_by 等は無視）
create or replace function public.tg_audit()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.updated_at := now();
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.updated_by := new.created_by;
  else
    new.family_id  := old.family_id;          -- 家族の付け替え禁止
    new.created_at := old.created_at;
    new.created_by := old.created_by;
    if auth.uid() is not null then
      new.updated_at := now();
      new.updated_by := auth.uid();
    else
      -- service role（通知フラグ更新など）では更新者・更新日時を変えない
      new.updated_at := old.updated_at;
      new.updated_by := old.updated_by;
    end if;
  end if;
  return new;
end
$$;

-- ---------------------------------------------------------------------
-- 3. 店舗・商品
-- ---------------------------------------------------------------------
create table public.stores (
  id         uuid primary key default gen_random_uuid(),
  family_id  uuid not null default public.current_family_id()
             references public.families(id) on delete cascade,
  name       text not null check (char_length(btrim(name)) between 1 and 40),
  note       text check (char_length(note) <= 200),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  constraint stores_family_name_uq unique (family_id, name),
  constraint stores_id_family_uq   unique (id, family_id)
);
create trigger stores_audit before insert or update on public.stores
  for each row execute function public.tg_audit();

create table public.products (
  id          uuid primary key default gen_random_uuid(),
  family_id   uuid not null default public.current_family_id()
              references public.families(id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 80),
  name_key    text not null check (char_length(name_key) between 1 and 80),  -- 内容量表現を除いた正規化名
  quantity    numeric(10,3) check (quantity > 0 and quantity <= 100000),     -- 内容量（基準単位）
  unit        text check (unit in ('g','ml','個','枚','本','袋','パック')),    -- kg/L は g/ml に換算済み
  is_per_100g boolean not null default false,  -- 量り売り: 価格は 100g あたり（精肉など）
  brand       text check (char_length(brand) <= 40),
  category    text check (char_length(category) <= 20),
  note        text check (char_length(note) <= 200),
  created_at  timestamptz not null default now(),
  created_by  uuid references auth.users(id) on delete set null,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references auth.users(id) on delete set null,
  constraint products_qty_unit_ck  check ((quantity is null) = (unit is null)),
  constraint products_per100_ck    check (not is_per_100g or quantity is null),
  constraint products_id_family_uq unique (id, family_id)
);
-- 商品の同一性 = 正規化名 + 内容量 + 単位 + 量り売りフラグ（内容量なしも 1 つの「サイズ」として一意）
create unique index products_identity_uq on public.products
  (family_id, name_key, coalesce(quantity, 0), coalesce(unit, ''), is_per_100g);
create index products_family_category_idx on public.products (family_id, category);
create trigger products_audit before insert or update on public.products
  for each row execute function public.tg_audit();

create table public.product_aliases (
  id         uuid primary key default gen_random_uuid(),
  family_id  uuid not null default public.current_family_id(),
  product_id uuid not null,
  alias_key  text not null check (char_length(alias_key) between 1 and 80),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  constraint product_aliases_product_fk foreign key (product_id, family_id)
    references public.products(id, family_id) on delete cascade,
  -- 同じ表記が複数サイズの商品の別名になりうる（例: 「おいしい牛乳」→ 1L 商品と 500ml 商品）
  constraint product_aliases_family_key_uq unique (family_id, alias_key, product_id)
);
create index product_aliases_product_idx on public.product_aliases (product_id);
create index product_aliases_key_idx on public.product_aliases (family_id, alias_key);

-- ---------------------------------------------------------------------
-- 4. 価格
-- ---------------------------------------------------------------------
create table public.prices (
  id               uuid primary key default gen_random_uuid(),
  family_id        uuid not null default public.current_family_id(),
  product_id       uuid not null,
  store_id         uuid not null,
  kind             text not null check (kind in ('regular', 'sale')),
  price_incl_tax   integer not null check (price_incl_tax between 1 and 999999),
  price_excl_tax   integer check (price_excl_tax between 1 and 999999),
  tax_rate         smallint check (tax_rate in (8, 10)),
  sale_start       date,
  sale_end         date,
  source           text not null default 'manual' check (source in ('manual', 'tag', 'flyer')),
  observed_on      date not null default ((now() at time zone 'Asia/Tokyo')::date),
  note             text check (char_length(note) <= 200),
  push_notified_at timestamptz,   -- P3 で使用（列は P1 から用意）
  created_at       timestamptz not null default now(),
  created_by       uuid references auth.users(id) on delete set null,
  updated_at       timestamptz not null default now(),
  updated_by       uuid references auth.users(id) on delete set null,
  constraint prices_product_fk foreign key (product_id, family_id)
    references public.products(id, family_id) on delete cascade,
  constraint prices_store_fk foreign key (store_id, family_id)
    references public.stores(id, family_id) on delete cascade,
  constraint prices_kind_period_ck check (
       (kind = 'regular' and sale_start is null and sale_end is null)
    or (kind = 'sale' and sale_start is not null and sale_end is not null
        and sale_start <= sale_end and sale_end - sale_start <= 62))
);
-- 通常価格は 商品×店舗 で 1 行（更新は upsert）
create unique index prices_regular_uq on public.prices (product_id, store_id)
  where kind = 'regular';
-- 同一セールの重複登録防止（同じチラシを 2 回読んだ場合など）
create unique index prices_sale_uq on public.prices
  (product_id, store_id, sale_start, sale_end, price_incl_tax)
  where kind = 'sale';
create index prices_product_idx on public.prices (product_id);
create index prices_store_idx   on public.prices (store_id);
create index prices_family_sale_idx on public.prices (family_id, sale_end)
  where kind = 'sale';
create index prices_notify_idx on public.prices (sale_start)
  where kind = 'sale' and push_notified_at is null;

create trigger prices_audit before insert or update on public.prices
  for each row execute function public.tg_audit();

-- クライアントは push_notified_at を変更できない（service role のみ）
create or replace function public.tg_prices_guard()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.push_notified_at := null;
    else
      new.push_notified_at := old.push_notified_at;
    end if;
  end if;
  return new;
end
$$;
create trigger prices_guard before insert or update on public.prices
  for each row execute function public.tg_prices_guard();

-- ---------------------------------------------------------------------
-- 5. 価格履歴（旧値を記録）
-- ---------------------------------------------------------------------
create table public.price_history (
  id             uuid primary key default gen_random_uuid(),
  family_id      uuid not null references public.families(id) on delete cascade,
  price_id       uuid not null,               -- 削除後も残すため FK なし
  product_id     uuid not null references public.products(id) on delete cascade,
  store_id       uuid not null references public.stores(id) on delete cascade,
  kind           text not null,
  price_incl_tax integer not null,
  sale_start     date,
  sale_end       date,
  change_type    text not null check (change_type in ('update', 'delete')),
  changed_at     timestamptz not null default now(),
  changed_by     uuid references auth.users(id) on delete set null
);
create index price_history_product_idx on public.price_history (product_id, changed_at desc);

create or replace function public.tg_prices_history()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    -- 商品・店舗の削除に伴うカスケード削除時は記録しない（親が既に無い）
    if not exists (select 1 from public.products p where p.id = old.product_id)
       or not exists (select 1 from public.stores s where s.id = old.store_id) then
      return old;
    end if;
    insert into public.price_history
      (family_id, price_id, product_id, store_id, kind, price_incl_tax,
       sale_start, sale_end, change_type, changed_by)
    values
      (old.family_id, old.id, old.product_id, old.store_id, old.kind, old.price_incl_tax,
       old.sale_start, old.sale_end, 'delete', auth.uid());
    return old;
  end if;

  if (old.price_incl_tax, old.sale_start, old.sale_end)
     is distinct from
     (new.price_incl_tax, new.sale_start, new.sale_end) then
    insert into public.price_history
      (family_id, price_id, product_id, store_id, kind, price_incl_tax,
       sale_start, sale_end, change_type, changed_by)
    values
      (old.family_id, old.id, old.product_id, old.store_id, old.kind, old.price_incl_tax,
       old.sale_start, old.sale_end, 'update', auth.uid());
  end if;
  return new;
end
$$;
create trigger prices_history after update or delete on public.prices
  for each row execute function public.tg_prices_history();

-- ---------------------------------------------------------------------
-- 6. ハートビート（毎日のジョブ。P1 から使用）
-- ---------------------------------------------------------------------
create table public.system_heartbeat (
  id          smallint primary key check (id = 1),
  last_run_at timestamptz,
  last_result jsonb      -- {ok, phase, claimed, families, sent, gone, failed, scanLogsDeleted, ms, error}
);
insert into public.system_heartbeat (id) values (1);

-- ---------------------------------------------------------------------
-- 7. 招待メール削除時に所属を即時解除（メールは family_members.email で照合。
--    Auth 側でメールが変更されても確実に外れる。P3 で購読削除を追加する）
-- ---------------------------------------------------------------------
create or replace function public.tg_allowed_emails_after_delete()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.family_members fm
   where fm.family_id = old.family_id and fm.email = old.email;
  return old;
end
$$;
create trigger allowed_emails_after_delete after delete on public.allowed_emails
  for each row execute function public.tg_allowed_emails_after_delete();

-- ---------------------------------------------------------------------
-- 8. RPC
-- ---------------------------------------------------------------------
-- 初回ログイン時に招待情報から所属を作成
create or replace function public.join_family(p_display_name text)
returns public.family_members
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_email   text := lower(auth.jwt() ->> 'email');
  v_allowed public.allowed_emails;
  v_row     public.family_members;
begin
  if v_uid is null or v_email is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select * into v_row from public.family_members where user_id = v_uid;
  if found then
    return v_row;
  end if;
  select * into v_allowed from public.allowed_emails where email = v_email;
  if not found then
    raise exception 'not invited' using errcode = '42501';
  end if;
  insert into public.family_members (user_id, family_id, email, role, display_name)
  values (v_uid, v_allowed.family_id, v_email, v_allowed.role,
          left(coalesce(nullif(btrim(p_display_name), ''), split_part(v_email, '@', 1)), 30))
  returning * into v_row;
  return v_row;
end
$$;

create or replace function public.update_my_display_name(p_display_name text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if char_length(btrim(coalesce(p_display_name, ''))) not between 1 and 30 then
    raise exception 'display_name must be 1..30 chars' using errcode = '22023';
  end if;
  update public.family_members set display_name = btrim(p_display_name)
   where user_id = auth.uid();
end
$$;

-- P3 の未読バッジ用（P1 で作成しておいてよい）
create or replace function public.mark_sales_seen()
returns void
language sql security definer set search_path = ''
as $$
  update public.family_members set last_seen_sales_at = now() where user_id = auth.uid()
$$;

-- 価格の一括保存（手入力・値札・チラシ共通）。RLS を効かせるため security invoker。
-- 内容量は商品の属性。新規商品は name_key + quantity + unit + is_per_100g で既存を探し、無ければ作成する。
-- 数値はクライアント（validateSavePricesPayload）で整数・小数 3 桁以内を保証して送る。
-- p = {
--   "store_id": uuid, "source": "manual"|"tag"|"flyer",
--   "items": [{
--     "product_id": uuid|null,
--     "new_product": {"name","name_key","quantity":number|null,"unit":text|null,   -- 単位は g/ml/個…（換算済み）
--                     "is_per_100g":boolean,"brand","category"}|null,             -- product_id が null のとき必須
--     "alias_key": text|null,                                        -- 読み取り表記を別名として学習
--     "kind": "regular"|"sale",
--     "price_incl_tax": int, "price_excl_tax": int|null, "tax_rate": 8|10|null,  -- 量り売りは 100g あたり
--     "sale_start": "YYYY-MM-DD"|null, "sale_end": "YYYY-MM-DD"|null,
--     "observed_on": "YYYY-MM-DD"|null, "note": text|null }] }
create or replace function public.save_prices(p jsonb)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_family  uuid := public.current_family_id();
  v_store   uuid;
  v_source  text := coalesce(p ->> 'source', 'manual');
  v_item    jsonb;
  v_np      jsonb;
  v_product uuid;
  v_qty     numeric;
  v_unit    text;
  v_per100  boolean;
  v_kind    text;
  v_saved   integer := 0;
  v_created integer := 0;
  v_skipped integer := 0;
  v_rows    integer;
  v_today   date := (now() at time zone 'Asia/Tokyo')::date;
begin
  if v_family is null then
    raise exception 'not a family member' using errcode = '42501';
  end if;
  if v_source not in ('manual', 'tag', 'flyer') then
    raise exception 'invalid source' using errcode = '22023';
  end if;
  if jsonb_typeof(p -> 'items') is distinct from 'array'
     or jsonb_array_length(p -> 'items') not between 1 and 200 then
    raise exception 'items must be an array of 1..200' using errcode = '22023';
  end if;
  v_store := (p ->> 'store_id')::uuid;
  if v_store is null or not exists (select 1 from public.stores where id = v_store) then
    raise exception 'store not found' using errcode = 'P0002';
  end if;

  for v_item in select value from jsonb_array_elements(p -> 'items') loop
    v_product := nullif(v_item ->> 'product_id', '')::uuid;
    if v_product is null then
      v_np := v_item -> 'new_product';
      if v_np is null or jsonb_typeof(v_np) <> 'object' then
        raise exception 'new_product required when product_id is null' using errcode = '22023';
      end if;
      v_per100 := coalesce((v_np ->> 'is_per_100g')::boolean, false);
      -- 列と同じ精度に丸めてから検索する（丸め前の値で検索すると既存を見落とし 23505 になる）
      v_qty  := case when v_per100 then null else round((v_np ->> 'quantity')::numeric, 3) end;
      v_unit := case when v_per100 then null else nullif(v_np ->> 'unit', '') end;
      -- 同じ名前・同じ内容量の商品があればそれを使う（同じリクエスト内の重複にも対応）
      select id into v_product from public.products
       where family_id = v_family
         and name_key = v_np ->> 'name_key'
         and quantity is not distinct from v_qty
         and unit     is not distinct from v_unit
         and is_per_100g = v_per100;
      if v_product is null then
        insert into public.products (name, name_key, quantity, unit, is_per_100g, brand, category)
        values (btrim(v_np ->> 'name'),
                v_np ->> 'name_key',
                v_qty, v_unit, v_per100,
                nullif(btrim(v_np ->> 'brand'), ''),
                nullif(btrim(v_np ->> 'category'), ''))
        returning id into v_product;
        v_created := v_created + 1;
      end if;
    end if;

    if nullif(v_item ->> 'alias_key', '') is not null then
      insert into public.product_aliases (product_id, alias_key)
      values (v_product, v_item ->> 'alias_key')
      on conflict (family_id, alias_key, product_id) do nothing;
    end if;

    v_kind := v_item ->> 'kind';
    if v_kind = 'regular' then
      insert into public.prices
        (product_id, store_id, kind, price_incl_tax, price_excl_tax, tax_rate,
         source, observed_on, note)
      values
        (v_product, v_store, 'regular',
         (v_item ->> 'price_incl_tax')::integer,
         (v_item ->> 'price_excl_tax')::integer,
         (v_item ->> 'tax_rate')::smallint,
         v_source,
         coalesce((v_item ->> 'observed_on')::date, v_today),
         nullif(btrim(v_item ->> 'note'), ''))
      on conflict (product_id, store_id) where kind = 'regular'
      do update set
        price_incl_tax = excluded.price_incl_tax,
        price_excl_tax = excluded.price_excl_tax,
        tax_rate       = excluded.tax_rate,
        source         = excluded.source,
        observed_on    = excluded.observed_on,
        note           = excluded.note;
      v_saved := v_saved + 1;
    elsif v_kind = 'sale' then
      insert into public.prices
        (product_id, store_id, kind, price_incl_tax, price_excl_tax, tax_rate,
         sale_start, sale_end, source, observed_on, note)
      values
        (v_product, v_store, 'sale',
         (v_item ->> 'price_incl_tax')::integer,
         (v_item ->> 'price_excl_tax')::integer,
         (v_item ->> 'tax_rate')::smallint,
         (v_item ->> 'sale_start')::date,
         (v_item ->> 'sale_end')::date,
         v_source,
         coalesce((v_item ->> 'observed_on')::date, v_today),
         nullif(btrim(v_item ->> 'note'), ''))
      on conflict (product_id, store_id, sale_start, sale_end, price_incl_tax) where kind = 'sale'
      do nothing;
      get diagnostics v_rows = row_count;
      v_saved   := v_saved + v_rows;
      v_skipped := v_skipped + (1 - v_rows);
    else
      raise exception 'invalid kind' using errcode = '22023';
    end if;
  end loop;

  return jsonb_build_object('saved', v_saved, 'products_created', v_created,
                            'skipped_duplicates', v_skipped);
end
$$;

-- 商品の統合（誤登録の修正用。source を target に寄せて source を削除）
-- 内容量が異なる商品同士の統合も DB では許可する（UI で警告・2 段階確認。2.4 S06）。
-- 重複で消える通常価格・セールは price_history に 'delete' として残る（S06 の確認文で告知。レビュー L-7）。
-- price_history の付け替えが必要なため security definer。家族チェックを明示的に行う。
create or replace function public.merge_products(p_source uuid, p_target uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_family  uuid := public.current_family_id();
  v_src_key text;
begin
  if v_family is null then
    raise exception 'not a family member' using errcode = '42501';
  end if;
  if p_source = p_target then
    raise exception 'source and target are the same' using errcode = '22023';
  end if;
  select name_key into v_src_key from public.products
   where id = p_source and family_id = v_family;
  if not found or not exists (
       select 1 from public.products where id = p_target and family_id = v_family) then
    raise exception 'product not found' using errcode = 'P0002';
  end if;

  -- 通常価格が同じ店舗で衝突する場合は updated_at が新しい方を残す
  delete from public.prices s using public.prices t
   where s.product_id = p_source and t.product_id = p_target
     and s.kind = 'regular' and t.kind = 'regular'
     and s.store_id = t.store_id and s.updated_at <= t.updated_at;
  delete from public.prices t using public.prices s
   where s.product_id = p_source and t.product_id = p_target
     and s.kind = 'regular' and t.kind = 'regular'
     and s.store_id = t.store_id and t.updated_at < s.updated_at;
  -- 同一セールの重複は source 側を削除
  delete from public.prices s using public.prices t
   where s.product_id = p_source and t.product_id = p_target
     and s.kind = 'sale' and t.kind = 'sale' and s.store_id = t.store_id
     and s.sale_start = t.sale_start and s.sale_end = t.sale_end
     and s.price_incl_tax = t.price_incl_tax;

  update public.prices        set product_id = p_target where product_id = p_source and family_id = v_family;
  update public.price_history set product_id = p_target where product_id = p_source and family_id = v_family;
  -- 別名: target に同じ alias_key が既にあるものは捨て、残りを付け替える
  delete from public.product_aliases a using public.product_aliases t
   where a.product_id = p_source and t.product_id = p_target and a.alias_key = t.alias_key;
  update public.product_aliases set product_id = p_target where product_id = p_source and family_id = v_family;
  if v_src_key is distinct from (select name_key from public.products where id = p_target) then
    insert into public.product_aliases (family_id, product_id, alias_key, created_by)
    values (v_family, p_target, v_src_key, auth.uid())
    on conflict (family_id, alias_key, product_id) do nothing;
  end if;

  delete from public.products where id = p_source and family_id = v_family;
end
$$;

-- ---------------------------------------------------------------------
-- 9. Auth Hook: 招待されていないメールのユーザー作成を拒否
--    Dashboard > Authentication > Hooks > Before User Created に登録する
-- ---------------------------------------------------------------------
create or replace function public.hook_before_user_created(event jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text := lower(event -> 'user' ->> 'email');
begin
  if v_email is not null
     and exists (select 1 from public.allowed_emails where email = v_email) then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object('error', jsonb_build_object(
    'message', 'このメールアドレスは招待されていません',
    'http_code', 403));
end
$$;

-- ---------------------------------------------------------------------
-- 10. RLS
-- ---------------------------------------------------------------------
alter table public.families           enable row level security;
alter table public.allowed_emails     enable row level security;
alter table public.family_members     enable row level security;
alter table public.stores             enable row level security;
alter table public.products           enable row level security;
alter table public.product_aliases    enable row level security;
alter table public.prices             enable row level security;
alter table public.price_history      enable row level security;
alter table public.system_heartbeat   enable row level security;  -- P1 はポリシーなし = service role のみ

-- families
create policy families_select on public.families for select to authenticated
  using (id = (select public.current_family_id()));
create policy families_update on public.families for update to authenticated
  using (id = (select public.current_family_id()) and (select public.is_family_owner()))
  with check (id = (select public.current_family_id()));

-- allowed_emails（閲覧は家族全員、追加・削除は owner。owner 行は削除不可）
create policy allowed_emails_select on public.allowed_emails for select to authenticated
  using (family_id = (select public.current_family_id()));
create policy allowed_emails_insert on public.allowed_emails for insert to authenticated
  with check (family_id = (select public.current_family_id())
              and (select public.is_family_owner())
              and role = 'member');
create policy allowed_emails_delete on public.allowed_emails for delete to authenticated
  using (family_id = (select public.current_family_id())
         and (select public.is_family_owner())
         and role = 'member');

-- family_members（閲覧のみ。作成・更新は RPC 経由）
create policy family_members_select on public.family_members for select to authenticated
  using (family_id = (select public.current_family_id()));

-- stores
create policy stores_select on public.stores for select to authenticated
  using (family_id = (select public.current_family_id()));
create policy stores_insert on public.stores for insert to authenticated
  with check (family_id = (select public.current_family_id()));
create policy stores_update on public.stores for update to authenticated
  using (family_id = (select public.current_family_id()))
  with check (family_id = (select public.current_family_id()));
create policy stores_delete on public.stores for delete to authenticated
  using (family_id = (select public.current_family_id()));

-- products
create policy products_select on public.products for select to authenticated
  using (family_id = (select public.current_family_id()));
create policy products_insert on public.products for insert to authenticated
  with check (family_id = (select public.current_family_id()));
create policy products_update on public.products for update to authenticated
  using (family_id = (select public.current_family_id()))
  with check (family_id = (select public.current_family_id()));
create policy products_delete on public.products for delete to authenticated
  using (family_id = (select public.current_family_id()));

-- product_aliases
create policy product_aliases_select on public.product_aliases for select to authenticated
  using (family_id = (select public.current_family_id()));
create policy product_aliases_insert on public.product_aliases for insert to authenticated
  with check (family_id = (select public.current_family_id()));
create policy product_aliases_delete on public.product_aliases for delete to authenticated
  using (family_id = (select public.current_family_id()));

-- prices
create policy prices_select on public.prices for select to authenticated
  using (family_id = (select public.current_family_id()));
create policy prices_insert on public.prices for insert to authenticated
  with check (family_id = (select public.current_family_id()));
create policy prices_update on public.prices for update to authenticated
  using (family_id = (select public.current_family_id()))
  with check (family_id = (select public.current_family_id()));
create policy prices_delete on public.prices for delete to authenticated
  using (family_id = (select public.current_family_id()));

-- price_history（閲覧のみ。書き込みはトリガ/RPC）
create policy price_history_select on public.price_history for select to authenticated
  using (family_id = (select public.current_family_id()));

-- ---------------------------------------------------------------------
-- 11. 権限（anon には何も許可しない。authenticated は必要最小限）
-- ---------------------------------------------------------------------
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated, public;

grant select, update                 on public.families           to authenticated;
grant select, insert, delete         on public.allowed_emails     to authenticated;
grant select                         on public.family_members     to authenticated;
grant select, insert, update, delete on public.stores             to authenticated;
grant select, insert, update, delete on public.products           to authenticated;
grant select, insert, delete         on public.product_aliases    to authenticated;
grant select, insert, update, delete on public.prices             to authenticated;
grant select                         on public.price_history      to authenticated;

grant execute on function public.current_family_id()          to authenticated, service_role;
grant execute on function public.is_family_owner()            to authenticated, service_role;
grant execute on function public.join_family(text)            to authenticated;
grant execute on function public.update_my_display_name(text) to authenticated;
grant execute on function public.mark_sales_seen()            to authenticated;
grant execute on function public.save_prices(jsonb)           to authenticated;
grant execute on function public.merge_products(uuid, uuid)   to authenticated;

grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;
grant usage on schema public to supabase_auth_admin;

commit;
