begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

alter table pos_private.products add column if not exists product_id uuid not null default gen_random_uuid();
create unique index if not exists products_product_id_idx on pos_private.products(product_id);

create or replace function pos_private.matches_product(item pos_private.products, expected_id text) returns boolean
language sql stable set search_path='' as $$
  select case when expected_id is not null then item.product_id::text=expected_id
    else not exists(select 1 from pos_private.retired_item_codes where normalized_code=lower(item.code)) end;
$$;
revoke execute on function pos_private.matches_product(pos_private.products,text) from public,anon,authenticated;

-- Existing checkout RPCs return committed retries before reaching this trigger.
create or replace function pos_private.guard_sale_product_identity() returns trigger
language plpgsql set search_path='' as $$
begin
  if exists (
    select 1 from jsonb_to_recordset(new.request_payload->'items') as line(code text,product_id text)
    join pos_private.products p on p.code=line.code
    where not pos_private.matches_product(p,line.product_id)
  ) then raise exception 'Item code changed or was reused. Refresh stock and review the order.';end if;
  return new;
end $$;
revoke execute on function pos_private.guard_sale_product_identity() from public,anon,authenticated;
drop trigger if exists guard_sale_product_identity on pos_private.sales;
create trigger guard_sale_product_identity before insert on pos_private.sales
  for each row execute function pos_private.guard_sale_product_identity();

create or replace function public.pos_sales(p_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform pos_private.require_session(p_token);
  return coalesce((
    select jsonb_agg(to_jsonb(s)-'request_payload'-'item_buy_free'||
      jsonb_build_object('lines',receipt.lines,'item_buy_free',receipt.item_buy_free) order by s.created_at desc)
    from pos_private.sales s
    cross join lateral (
      select jsonb_agg(to_jsonb(l)-'sold_code' order by l.code) as lines,
        jsonb_object_agg(l.code,s.item_buy_free->coalesce(l.sold_code,l.code))
          filter (where s.item_buy_free ? coalesce(l.sold_code,l.code)) as item_buy_free
      from pos_private.sale_lines l where l.sale_id=s.id
    ) receipt
  ),'[]'::jsonb);
end $$;

create or replace function public.pos_item_photo_identified(p_token text,p_product_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform pos_private.require_session(p_token);
  return (select to_jsonb(replace(encode(photo.jpeg,'base64'),chr(10),''))
    from pos_private.products p join pos_private.product_photos photo using(code) where p.product_id=p_product_id);
end $$;
revoke execute on function public.pos_item_photo_identified(text,uuid) from public,anon,authenticated;
grant execute on function public.pos_item_photo_identified(text,uuid) to anon,authenticated;

do $migration$
declare
  mutation text:=pg_get_functiondef('public.pos_admin_mutate(text,text,uuid,text,text,bigint,jsonb,text)'::regprocedure);
  adjustment text:=pg_get_functiondef('public.pos_adjust(text,text,text,integer,integer,integer,boolean,integer,boolean,text,integer)'::regprocedure);
  history text:=pg_get_functiondef('public.pos_admin_history(text,text,text,integer,integer)'::regprocedure);
  retired_check constant text := $pattern$or[[:space:]]+\(lower\(r.code\) is distinct from lower\(previous.original_code\)[[:space:]]+and exists\(select 1 from pos_private.retired_item_codes where normalized_code=lower\(r.code\)\)\)$pattern$;
  after_product_read constant text := 'previous:=r;';
  history_filter constant text := 'p_code is null or coalesce(c.code,c.deleted_code)=p_code';
  adjustment_args constant text := 'p_expected_stock integer)';
begin
  if strpos(mutation,'pos_private.matches_product(r,')=0 then
    if (select count(*) from regexp_matches(mutation,retired_check,'g'))<>1
      or cardinality(string_to_array(mutation,'r.code:=p_code;'))<>2
      or cardinality(string_to_array(mutation,after_product_read))<>2 then
      raise exception 'Unrecognized Admin item code validation';
    end if;
    mutation:=regexp_replace(mutation,retired_check,'');
    mutation:=replace(mutation,'r.code:=p_code;','r.product_id:=gen_random_uuid();r.code:=p_code;');
    mutation:=replace(mutation,after_product_read,$sql$if not pos_private.matches_product(r,p_data->>'product_id') then
      raise exception 'Product changed on another device. Refresh before saving.';end if;
    p_data:=p_data-'product_id';
    previous:=r;$sql$);
    execute mutation;
  end if;

  if strpos(adjustment,'pos_private.matches_product(r,')=0 then
    if cardinality(string_to_array(adjustment,after_product_read))<>2
      or cardinality(string_to_array(adjustment,adjustment_args))<>2 then
      raise exception 'Unrecognized stock adjustment';
    end if;
    execute replace(adjustment,after_product_read,$sql$if not pos_private.matches_product(r,null) then
      raise exception 'Product code changed. Refresh the POS before adjusting stock.';end if;
  previous:=r;$sql$);
    adjustment:=replace(replace(adjustment,'public.pos_adjust(','public.pos_adjust_identified('),
      adjustment_args,'p_expected_stock integer, p_product_id uuid)');
    execute replace(adjustment,after_product_read,$sql$if p_product_id is null or not pos_private.matches_product(r,p_product_id::text) then
      raise exception 'Product code changed. Reopen the adjustment after refreshing stock.';end if;
  previous:=r;$sql$);
  end if;

  -- A deleted item's audit trail must not appear under a different item reusing its code.
  if strpos(history,history_filter)>0 then
    execute replace(history,history_filter,$sql$p_code is null or c.code=p_code or
        (c.deleted_code=p_code and not exists(select 1 from pos_private.products p where p.code=p_code))$sql$);
  end if;
end;
$migration$;

revoke execute on function public.pos_adjust_identified(text,text,text,integer,integer,integer,boolean,integer,boolean,text,integer,uuid) from public,anon,authenticated;
grant execute on function public.pos_adjust_identified(text,text,text,integer,integer,integer,boolean,integer,boolean,text,integer,uuid) to anon,authenticated;
notify pgrst,'reload schema';
commit;
