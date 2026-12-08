-- owner@example.com を実際のオーナーのメールに置き換えて 1 回実行
with f as (
  insert into public.families (name) values ('我が家') returning id
)
insert into public.allowed_emails (email, family_id, role)
select lower('owner@example.com'), f.id, 'owner' from f;
