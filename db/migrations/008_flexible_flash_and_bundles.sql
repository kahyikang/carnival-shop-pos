begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

do $constraint$
declare old_name name;
begin
  select conname into old_name from pg_constraint
  where conrelid='pos_private.products'::regclass and contype='c'
    and strpos(pg_get_constraintdef(oid),'flash_price_cents >= cost_cents')>0;
  if old_name is not null then
    execute format('alter table pos_private.products drop constraint %I',old_name);
  end if;
  if not exists (
    select 1 from pg_constraint where conrelid='pos_private.products'::regclass
      and conname='products_flash_price_below_regular'
  ) then
    alter table pos_private.products add constraint products_flash_price_below_regular
      check (flash_price_cents is null or
        (price_cents is not null and flash_price_cents>0 and flash_price_cents<price_cents));
  end if;
end;
$constraint$;

create or replace function pos_private.buy_free_eligible(price integer,cost integer) returns boolean
language sql stable set search_path='' as $$
  select price is not null and price>0
$$;

create or replace function pos_private.special_campaign_item(p pos_private.products) returns boolean
language sql stable set search_path='' as $$
  select case c.mode when 'flash' then coalesce(p.flash_price_cents<p.price_cents,false)
    when 'buy5' then p.buy5_enabled else false end
  from pos_private.flash_campaign c where c.id
$$;
revoke execute on function pos_private.special_campaign_item(pos_private.products) from public,anon,authenticated;

do $migration$
declare
  checkout text := pg_get_functiondef('public.pos_checkout(text,uuid,integer,text,text,text,jsonb,integer)'::regprocedure);
  validation text := pg_get_functiondef('pos_private.validate_merchandise(pos_private.products)'::regprocedure);
  anchors text[] := array[
    '(''none'',''mix'',''scarf'',''bulk'',''flash'',''buy5'',''gacha'',''mix_scarf'')',
    'if r.price_cents=600 then mix:=mix+i.qty;end if;',
    'if r.category=''Scarves'' and r.price_cents=2000 then scarf:=scarf+i.qty;end if;',
    'r.flash_price_cents is not null and r.cost_cents is not null and r.flash_price_cents>=r.cost_cents and r.flash_price_cents<r.price_cents',
    'if p_promotion<>''none'' and p_promotion<>''gacha'' and disc=0'
  ];
  replacements text[] := array[
    '(''none'',''mix'',''scarf'',''bulk'',''flash'',''buy5'',''gacha'',''mix_scarf'',''flash_mix'',''flash_scarf'',''flash_mix_scarf'',''buy5_mix'',''buy5_scarf'',''buy5_mix_scarf'')',
    'if r.price_cents=600 and not pos_private.special_campaign_item(r) then mix:=mix+i.qty;end if;',
    'if r.category=''Scarves'' and r.price_cents=2000 and not pos_private.special_campaign_item(r) then scarf:=scarf+i.qty;end if;',
    'r.flash_price_cents is not null and r.flash_price_cents<r.price_cents',
    $sql$if p_promotion in ('flash_mix','flash_scarf','flash_mix_scarf','buy5_mix','buy5_scarf','buy5_mix_scarf') then
  disc:=case when left(p_promotion,6)='flash_' then flash else buy5 end;
  if disc=0
    or (p_promotion in ('flash_mix','flash_mix_scarf','buy5_mix','buy5_mix_scarf') and mix<3)
    or (p_promotion in ('flash_scarf','flash_mix_scarf','buy5_scarf','buy5_mix_scarf') and scarf<2)
  then raise exception 'Promotion not applicable';end if;
  if p_promotion in ('flash_mix','flash_mix_scarf','buy5_mix','buy5_mix_scarf') then disc:=disc+pos_private.bundle(mix,'mix');end if;
  if p_promotion in ('flash_scarf','flash_mix_scarf','buy5_scarf','buy5_mix_scarf') then disc:=disc+pos_private.bundle(scarf,'scarf');end if;
end if;
if p_promotion<>'none' and p_promotion<>'gacha' and disc=0$sql$
  ];
  flash_guard_pattern constant text := $pattern$\mif[[:space:]]+r\.flash_price_cents[[:space:]]+is[[:space:]]+not[[:space:]]+null\M$pattern$;
  buy_guard_pattern constant text := $pattern$\mif[[:space:]]+r\.buy5_enabled\M$pattern$;
  new_validation constant text := $new$if r.flash_price_cents is not null and
    (r.price_cents is null or r.flash_price_cents>=r.price_cents or r.flash_price_cents<=0) then
    raise exception 'Flash price must be positive and below the regular price';
  end if;$new$;
  i integer;
  flash_start integer;
  buy_start integer;
  old_validation text;
begin
  if strpos(checkout,replacements[1])=0 then
    for i in 1..cardinality(anchors) loop
      if cardinality(string_to_array(checkout,anchors[i]))<>2 then
        raise exception 'Unrecognized checkout definition at step %',i;
      end if;
      checkout:=replace(checkout,anchors[i],replacements[i]);
    end loop;
    execute checkout;
  end if;
  validation:=replace(validation,chr(13),'');
  if strpos(validation,replace(new_validation,chr(13),''))=0 then
    if (select count(*) from regexp_matches(validation,flash_guard_pattern,'gi'))<>1 or
       (select count(*) from regexp_matches(validation,buy_guard_pattern,'gi'))<>1 then
      raise exception 'Could not locate unique Flash Sale and Buy X Free Y guards in merchandise validation';
    end if;
    flash_start:=strpos(validation,substring(validation from '(?i)'||flash_guard_pattern));
    buy_start:=strpos(validation,substring(validation from '(?i)'||buy_guard_pattern));
    if buy_start<=flash_start then raise exception 'Unexpected order of merchandise promotion guards'; end if;
    old_validation:=substring(validation from flash_start for buy_start-flash_start);
    -- Keep other merchandise guards intact. Rewrite only a dedicated flash-price block.
    if old_validation !~* 'end[[:space:]]+if[[:space:]]*;[[:space:]]*$'
      or exists (
        select 1 from regexp_matches(old_validation,$pattern$\mr\.([a-z_]+)$pattern$,'gi') as field
        where lower(field[1]) not in ('flash_price_cents','price_cents','cost_cents','category')
      )
      or old_validation ~* $pattern$\m(insert|update|delete|execute|perform|return)\M$pattern$
    then raise exception 'Flash Sale guard contains other merchandise logic; review before applying migration 008'; end if;
    execute replace(overlay(validation placing new_validation||E'\n  ' from flash_start for buy_start-flash_start),
      'Buy X Free Y requires confirmed cost at or below effective price','Buy X Free Y requires a regular selling price');
  end if;
end;
$migration$;

create or replace function pos_private.enforce_flash_campaign() returns trigger
language plpgsql set search_path='' as $$
declare campaign pos_private.flash_campaign%rowtype;
begin
  select * into campaign from pos_private.flash_campaign where id;
  if (split_part(new.promotion,'_',1)='flash' and campaign.mode<>'flash')
    or (split_part(new.promotion,'_',1)='buy5' and campaign.mode<>'buy5') then
    raise exception 'Promotion not applicable: Flash Sale settings changed. Refresh and review the order.';
  end if;
  if split_part(new.promotion,'_',1)='buy5' then
    new.promotion_buy_quantity:=campaign.buy_quantity;
    new.promotion_free_quantity:=campaign.free_quantity;
  end if;
  return new;
end;
$$;
drop trigger if exists enforce_flash_campaign on pos_private.sales;
create trigger enforce_flash_campaign before insert on pos_private.sales
  for each row execute function pos_private.enforce_flash_campaign();

commit;
