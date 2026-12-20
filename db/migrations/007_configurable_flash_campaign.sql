begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

create table if not exists pos_private.flash_campaign (
  id boolean primary key default true check (id),
  mode text not null check (mode in ('off','flash','buy5')),
  buy_quantity integer not null check (buy_quantity between 1 and 1999),
  free_quantity integer not null check (free_quantity between 1 and 1999),
  version integer not null default 1,
  check (buy_quantity + free_quantity <= 2000)
);
alter table pos_private.flash_campaign enable row level security;
insert into pos_private.flash_campaign(id,mode,buy_quantity,free_quantity)
select true,case when exists (
  select 1 from pos_private.products p where p.active and not p.pending
    and p.flash_price_cents>=p.cost_cents and p.flash_price_cents<p.price_cents
) then 'flash' else 'off' end,5,1 on conflict do nothing;

create or replace function public.pos_flash_campaign(p_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform pos_private.require_session(p_token);
  return (select to_jsonb(c)-'id' from pos_private.flash_campaign c where c.id);
end;
$$;

create or replace function public.pos_admin_flash_campaign(
  p_token text,p_admin_token text,p_mode text,p_buy integer,p_free integer,p_version integer
) returns jsonb language plpgsql security definer set search_path='' as $$
declare campaign pos_private.flash_campaign%rowtype;
begin
  perform pos_private.require_admin_session(p_token,p_admin_token);
  if p_mode is null or p_mode not in ('off','flash','buy5')
    or p_buy is null or p_buy not between 1 and 1999
    or p_free is null or p_free not between 1 and 1999
    or p_buy+p_free>2000 then raise exception 'Invalid Flash Sale settings'; end if;
  perform pg_advisory_xact_lock(7420102);
  select * into campaign from pos_private.flash_campaign where id for update;
  if campaign.mode=p_mode and campaign.buy_quantity=p_buy and campaign.free_quantity=p_free then
    return to_jsonb(campaign)-'id';
  end if;
  if p_version is distinct from campaign.version then
    raise exception 'Flash Sale settings changed. Reload and try again.';
  end if;
  update pos_private.flash_campaign set mode=p_mode,buy_quantity=p_buy,free_quantity=p_free,version=version+1
    where id returning * into campaign;
  return to_jsonb(campaign)-'id';
end;
$$;

revoke execute on function public.pos_flash_campaign(text),public.pos_admin_flash_campaign(text,text,text,integer,integer,integer) from public,anon,authenticated;
grant execute on function public.pos_flash_campaign(text),public.pos_admin_flash_campaign(text,text,text,integer,integer,integer) to anon,authenticated;

create or replace function pos_private.buy_free_eligible(price integer,cost integer) returns boolean
language sql stable set search_path='' as $$
  select price is not null and cost is not null
    and price::bigint*c.buy_quantity>=cost::bigint*(c.buy_quantity+c.free_quantity)
  from pos_private.flash_campaign c where c.id
$$;

create or replace function pos_private.buy_free_discount(price integer,cost integer,quantity integer) returns integer
language sql stable set search_path='' as $$
  select case when pos_private.buy_free_eligible(price,cost)
    then (quantity/(c.buy_quantity+c.free_quantity))*c.free_quantity*price else 0 end
  from pos_private.flash_campaign c where c.id
$$;
revoke execute on function pos_private.buy_free_eligible(integer,integer),pos_private.buy_free_discount(integer,integer,integer) from public,anon,authenticated;

-- Preserve the installed checkout, validation and replay guards.
do $migration$
declare
  routines regprocedure[] := array[
    'public.pos_checkout(text,uuid,integer,text,text,text,jsonb,integer)'::regprocedure,
    'pos_private.validate_merchandise(pos_private.products)'::regprocedure
  ];
  anchors text[] := array[
    'if r.buy5_enabled and r.cost_cents is not null and r.price_cents*5>=r.cost_cents*6 then buy5:=buy5+(i.qty/6)*r.price_cents;end if;',
    'r.buy5_enabled and (r.cost_cents is null or r.price_cents is null or r.price_cents::bigint*5<r.cost_cents::bigint*6)'
  ];
  replacements text[] := array[
    'if r.buy5_enabled then buy5:=buy5+pos_private.buy_free_discount(r.price_cents,r.cost_cents,i.qty);end if;',
    'r.buy5_enabled and not pos_private.buy_free_eligible(r.price_cents,r.cost_cents)'
  ];
  definition text;
  i integer;
begin
  for i in 1..cardinality(routines) loop
    definition:=pg_get_functiondef(routines[i]);
    if strpos(definition,replacements[i])>0 then continue; end if;
    if cardinality(string_to_array(definition,anchors[i]))<>2 then
      raise exception 'Unrecognized function definition: %',routines[i];
    end if;
    execute replace(replace(definition,anchors[i],replacements[i]),'Buy 5 Free 1 requires','Buy X Free Y requires');
  end loop;
end;
$migration$;

alter table pos_private.sales add column if not exists promotion_buy_quantity integer;
alter table pos_private.sales add column if not exists promotion_free_quantity integer;

create or replace function pos_private.enforce_flash_campaign() returns trigger
language plpgsql set search_path='' as $$
declare campaign pos_private.flash_campaign%rowtype;
begin
  select * into campaign from pos_private.flash_campaign where id;
  if (new.promotion='flash' and campaign.mode<>'flash')
    or (new.promotion='buy5' and campaign.mode<>'buy5')
    or (new.promotion in ('mix','scarf','mix_scarf') and campaign.mode<>'off') then
    raise exception 'Promotion not applicable: Flash Sale settings changed. Refresh and review the order.';
  end if;
  if new.promotion='buy5' then
    new.promotion_buy_quantity:=campaign.buy_quantity;
    new.promotion_free_quantity:=campaign.free_quantity;
  end if;
  return new;
end;
$$;
revoke execute on function pos_private.enforce_flash_campaign() from public,anon,authenticated;
drop trigger if exists pause_bundles_during_flash on pos_private.sales;
drop trigger if exists enforce_flash_campaign on pos_private.sales;
create trigger enforce_flash_campaign before insert on pos_private.sales
  for each row when (new.promotion in ('mix','scarf','mix_scarf','flash','buy5'))
  execute function pos_private.enforce_flash_campaign();

notify pgrst,'reload schema';
commit;
