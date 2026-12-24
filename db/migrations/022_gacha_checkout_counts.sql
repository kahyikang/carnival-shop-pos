begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

create index if not exists gacha_completed_sales_time_idx on pos_private.sales(created_at)
  where promotion='gacha' and status='completed';

create or replace function pos_private.gacha_checkout_units(p_at timestamptz)
returns table(code text,units bigint)
language sql stable set search_path='' as $$
  with day as (select (p_at at time zone 'Asia/Kuala_Lumpur')::date as local_date)
  select l.code,sum(l.quantity)
  from pos_private.sales s join pos_private.sale_lines l on l.sale_id=s.id cross join day
  where s.promotion='gacha' and s.status='completed'
    and s.created_at >= (day.local_date::timestamp at time zone 'Asia/Kuala_Lumpur')
    and s.created_at < ((day.local_date+1)::timestamp at time zone 'Asia/Kuala_Lumpur')
  group by l.code
$$;

do $migration$
declare
  snapshot text:=pg_get_functiondef('pos_private.gacha_snapshot(boolean,timestamptz)'::regprocedure);
  draw text:=pg_get_functiondef('public.pos_gacha_draw(text,uuid)'::regprocedure);
  counts constant text:=$sql$with awarded as (
    select * from pos_private.gacha_checkout_units(p_at)
  ), items as ($sql$;
  draw_debit constant text:=$sql$    update pos_private.gacha_pool_items set remaining=remaining-1 where product_id=(award->>'product_id')::uuid;
    update pos_private.gacha_settings set version=version+1 where singleton;
$sql$;
begin
  if strpos(snapshot,counts)=0 then
    if strpos(snapshot,'from pos_private.gacha_draws d cross join day')=0 or
       cardinality(string_to_array(snapshot,'), items as ('))<>2 then
      raise exception 'Unrecognized Gacha daily snapshot';
    end if;
    snapshot:=overlay(snapshot placing counts from strpos(snapshot,'with day as (')
      for strpos(snapshot,'), items as (')+length('), items as (')-strpos(snapshot,'with day as ('));
    snapshot:=replace(snapshot,'left join awarded a on a.product_id=p.product_id::text','left join awarded a on a.code=p.code');
    snapshot:=replace(snapshot,'''daily_limits'',true,','''daily_limits'',true,''checkout_counts'',true,');
    execute snapshot;
  end if;
  if strpos(draw,draw_debit)>0 then
    execute replace(draw,draw_debit,'');
  elsif strpos(draw,'set remaining=remaining-1')>0 then
    raise exception 'Unrecognized Gacha draw debit';
  end if;
end;
$migration$;

create or replace function pos_private.debit_gacha_pool_on_checkout() returns trigger
language plpgsql set search_path='' as $$
declare
  sale pos_private.sales%rowtype;
  product pos_private.products%rowtype;
  pool pos_private.gacha_pool_items%rowtype;
  odds jsonb;
  used_today bigint;
begin
  select * into sale from pos_private.sales where id=new.sale_id;
  if sale.promotion is distinct from 'gacha' or sale.status is distinct from 'completed' then return new;end if;
  perform pg_advisory_xact_lock(7420102);
  select s.odds into odds from pos_private.gacha_settings s where singleton;
  if odds is null then return new;end if;
  select * into product from pos_private.products where code=new.code;
  select * into pool from pos_private.gacha_pool_items where product_id=product.product_id for update;
  if not found or pool.remaining<new.quantity or coalesce((odds->>pos_private.gacha_tier(product))::integer,0)=0 then
    raise exception 'Gacha pool quantity unavailable: %',new.code;
  end if;
  if pool.daily_limit is not null then
    select u.units into used_today from pos_private.gacha_checkout_units(sale.created_at) u where u.code=new.code;
    if coalesce(used_today,0)+new.quantity>pool.daily_limit then
      raise exception 'Gacha daily limit reached: %',new.code;
    end if;
  end if;
  update pos_private.gacha_pool_items set remaining=remaining-new.quantity where product_id=product.product_id;
  update pos_private.gacha_settings set version=version+1 where singleton;
  return new;
end $$;

drop trigger if exists debit_gacha_pool_on_checkout on pos_private.sale_lines;
create trigger debit_gacha_pool_on_checkout before insert on pos_private.sale_lines
  for each row execute function pos_private.debit_gacha_pool_on_checkout();
revoke execute on function pos_private.gacha_checkout_units(timestamptz),pos_private.debit_gacha_pool_on_checkout()
  from public,anon,authenticated;

notify pgrst,'reload schema';
commit;
