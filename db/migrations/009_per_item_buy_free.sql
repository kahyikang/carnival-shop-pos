begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

alter table pos_private.products add column if not exists buy_quantity integer;
alter table pos_private.products add column if not exists free_quantity integer;
do $constraint$
begin
  if not exists (
    select 1 from pg_constraint where conrelid='pos_private.products'::regclass
      and conname='products_buy_free_quantities'
  ) then
    alter table pos_private.products add constraint products_buy_free_quantities check (
      (buy_quantity is null and free_quantity is null) or
      (buy_quantity is not null and free_quantity is not null
       and buy_quantity between 1 and 1999 and free_quantity between 1 and 1999
       and buy_quantity::bigint+free_quantity<=2000)
    );
  end if;
end;
$constraint$;

create or replace function pos_private.item_buy_free_discount(p pos_private.products,quantity integer) returns integer
language sql stable set search_path='' as $$
  select case when p.buy5_enabled and p.price_cents>0 then
    quantity/(coalesce(p.buy_quantity,c.buy_quantity)+coalesce(p.free_quantity,c.free_quantity))
      *coalesce(p.free_quantity,c.free_quantity)*p.price_cents
    else 0 end
  from pos_private.flash_campaign c where c.id
$$;
revoke execute on function pos_private.item_buy_free_discount(pos_private.products,integer) from public,anon,authenticated;

do $migration$
declare
  checkout text := pg_get_functiondef('public.pos_checkout(text,uuid,integer,text,text,text,jsonb,integer)'::regprocedure);
  admin_mutate text := pg_get_functiondef('public.pos_admin_mutate(text,text,uuid,text,text,bigint,jsonb,text)'::regprocedure);
  old_discount constant text := 'pos_private.buy_free_discount(r.price_cents,r.cost_cents,i.qty)';
  new_discount constant text := 'pos_private.item_buy_free_discount(r,i.qty)';
  old_fields constant text := '''flash_price_cents'',''buy5_enabled'']';
  new_fields constant text := '''flash_price_cents'',''buy5_enabled'',''buy_quantity'',''free_quantity'']';
  old_update constant text := 'buy5_enabled=r.buy5_enabled where code=p_code';
  new_update constant text := 'buy5_enabled=r.buy5_enabled,buy_quantity=r.buy_quantity,free_quantity=r.free_quantity where code=p_code';
begin
  if strpos(checkout,new_discount)=0 then
    if cardinality(string_to_array(checkout,old_discount))<>2 then raise exception 'Unrecognized checkout buy/free calculation'; end if;
    execute replace(checkout,old_discount,new_discount);
  end if;
  if strpos(admin_mutate,new_update)=0 then
    if cardinality(string_to_array(admin_mutate,old_fields))<>3
      or cardinality(string_to_array(admin_mutate,old_update))<>2 then
      raise exception 'Unrecognized Admin merchandise fields';
    end if;
    execute replace(replace(admin_mutate,old_fields,new_fields),old_update,new_update);
  end if;
end;
$migration$;

alter table pos_private.sales add column if not exists item_buy_free jsonb;
create or replace function pos_private.snapshot_item_buy_free() returns trigger
language plpgsql set search_path='' as $$
begin
  select jsonb_object_agg(p.code,jsonb_build_object(
    'buy',coalesce(p.buy_quantity,c.buy_quantity),'free',coalesce(p.free_quantity,c.free_quantity)
  )) into new.item_buy_free
  from jsonb_to_recordset(new.request_payload->'items') as item(code text,qty integer)
  join pos_private.products p on p.code=item.code
  cross join pos_private.flash_campaign c
  where c.id and pos_private.item_buy_free_discount(p,item.qty)>0;
  return new;
end;
$$;
revoke execute on function pos_private.snapshot_item_buy_free() from public,anon,authenticated;
drop trigger if exists snapshot_item_buy_free on pos_private.sales;
create trigger snapshot_item_buy_free before insert on pos_private.sales
  for each row when (split_part(new.promotion,'_',1)='buy5')
  execute function pos_private.snapshot_item_buy_free();

commit;
