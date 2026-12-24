begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

create or replace function pos_private.gacha_tier(p pos_private.products) returns text
language sql immutable set search_path='' as $$
  select case
    when lower(p.code)='10-f01' then case when p.price_cents=8000 then 'grand' end
    when p.category='Sets' and p.price_cents in (3000,4000) then 'set'
    when p.category='Scarves' then 'scarf'
    when p.price_cents=600 then case p.category when 'Badges' then 'badge'
      when 'Tattoo stickers' then 'tattoo' when 'Wristbands' then 'wristband' when 'Bags' then 'bag' end
  end
$$;

create table if not exists pos_private.gacha_settings (
  singleton boolean primary key check (singleton),
  version bigint not null default 0,
  odds jsonb
);
insert into pos_private.gacha_settings(singleton) values (true) on conflict do nothing;

create table if not exists pos_private.gacha_pool_items (
  product_id uuid primary key references pos_private.products(product_id) on delete cascade,
  remaining integer not null check (remaining between 0 and 1000000)
);

create table if not exists pos_private.gacha_pool_changes (
  id uuid primary key,
  version bigint not null,
  changed_at timestamptz not null default now(),
  admin_label text,
  reason text not null,
  request jsonb not null,
  before_pool jsonb not null
);

create table if not exists pos_private.gacha_draws (
  id uuid primary key,
  drawn_at timestamptz not null default now(),
  result jsonb not null
);

alter table pos_private.gacha_settings enable row level security;
alter table pos_private.gacha_pool_items enable row level security;
alter table pos_private.gacha_pool_changes enable row level security;
alter table pos_private.gacha_draws enable row level security;

create or replace function pos_private.gacha_snapshot(p_admin boolean) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('version',s.version,'odds',s.odds,'items',coalesce((
    select jsonb_agg(jsonb_build_object(
      'product_id',p.product_id,'code',p.code,'name',p.name,'category',pos_private.gacha_tier(p),
      'original_code',p.original_code,'photo_revision',p.photo_revision,
      'stock',p.stock,'remaining',coalesce(i.remaining,0),
      'assignable',p.active and not p.pending and coalesce(p.price_cents>0,false) and pos_private.gacha_tier(p) is not null,
      'available',case when p.active and not p.pending and p.price_cents>0 then
        least(p.stock,coalesce(i.remaining,0)) else 0 end
    ) order by p.code)
    from pos_private.products p left join pos_private.gacha_pool_items i using(product_id)
    where (pos_private.gacha_tier(p) is not null or (p_admin and i.remaining>0))
      and ((p_admin and (i.remaining>0 or (p.active and not p.pending and p.price_cents>0)))
        or (i.remaining>0 and p.active and not p.pending and p.price_cents>0 and p.stock>0))
  ),'[]'::jsonb)) from pos_private.gacha_settings s where singleton
$$;

create or replace function public.pos_gacha_pool(p_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform pos_private.require_session(p_token);
  return pos_private.gacha_snapshot(false);
end $$;

create or replace function public.pos_admin_gacha_pool(p_token text,p_admin_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform pos_private.require_admin_session(p_token,p_admin_token);
  return pos_private.gacha_snapshot(true);
end $$;

create or replace function public.pos_admin_save_gacha_pool(
  p_token text,p_admin_token text,p_id uuid,p_version bigint,p_odds jsonb,p_items jsonb,p_reason text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  version_now bigint;
  previous jsonb;
  payload jsonb:=jsonb_build_object('version',p_version,'odds',p_odds,'items',p_items,'reason',p_reason);
  prior pos_private.gacha_pool_changes%rowtype;
  tier text;
  weight integer;
  total integer:=0;
  label text;
begin
  select a.actor_label into label from pos_private.require_admin_session(p_token,p_admin_token) a;
  perform pg_advisory_xact_lock(7420102);
  select version into version_now from pos_private.gacha_settings where singleton for update;
  select * into prior from pos_private.gacha_pool_changes where id=p_id;
  if found then
    if prior.request is distinct from payload then raise exception 'Gacha settings request ID was already used.';end if;
    return jsonb_build_object('id',p_id,'version',prior.version);
  end if;
  if p_version is distinct from version_now then raise exception 'Prize pool has changed. Reload before saving.';end if;
  if p_id is null or coalesce(length(btrim(p_reason)),0) not between 1 and 200
     or jsonb_typeof(p_odds) is distinct from 'object' or jsonb_typeof(p_items) is distinct from 'array'
     or jsonb_array_length(p_items)>5000 then raise exception 'Invalid prize pool settings.';end if;
  if (select count(*) from jsonb_object_keys(p_odds))<>7 then raise exception 'Set odds for every prize tier.';end if;
  foreach tier in array array['grand','set','scarf','badge','tattoo','wristband','bag'] loop
    if jsonb_typeof(p_odds->tier) is distinct from 'number' or coalesce(p_odds->>tier,'') !~ '^[0-9]{1,5}$' then
      raise exception 'Invalid prize probability.';
    end if;
    weight:=(p_odds->>tier)::integer;
    if weight>10000 then raise exception 'Invalid prize probability.';end if;
    total:=total+weight;
  end loop;
  if total<>10000 then raise exception 'Prize probabilities must total 100%%.';end if;
  if exists (
    select 1 from jsonb_to_recordset(p_items) as i(product_id uuid,remaining integer)
    left join pos_private.products p using(product_id)
    where i.remaining is null or i.remaining not between 1 and 1000000
      or i.remaining>p.stock or p.active is distinct from true or p.pending or p.price_cents is null
      or p.price_cents<=0 or pos_private.gacha_tier(p) is null
  ) then raise exception 'Prize quantities must fit current active, confirmed stock.';end if;
  if (select count(distinct i.product_id) from jsonb_to_recordset(p_items) as i(product_id uuid))
    <>jsonb_array_length(p_items) then raise exception 'Duplicate prize item.';end if;
  if exists (
    select 1 from jsonb_each_text(p_odds) o where o.value::integer>0 and not exists (
      select 1 from jsonb_to_recordset(p_items) as i(product_id uuid)
      join pos_private.products p using(product_id) where pos_private.gacha_tier(p)=o.key
    )
  ) then raise exception 'Each prize tier with positive odds needs at least one item.';end if;
  previous:=pos_private.gacha_snapshot(true);
  delete from pos_private.gacha_pool_items;
  insert into pos_private.gacha_pool_items(product_id,remaining)
    select i.product_id,i.remaining from jsonb_to_recordset(p_items) as i(product_id uuid,remaining integer);
  update pos_private.gacha_settings set odds=p_odds,version=version+1 where singleton returning version into version_now;
  insert into pos_private.gacha_pool_changes(id,version,admin_label,reason,request,before_pool)
    values (p_id,version_now,label,btrim(p_reason),payload,previous);
  return jsonb_build_object('id',p_id,'version',version_now);
end $$;

create or replace function public.pos_gacha_draw(p_token text,p_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  settings pos_private.gacha_settings%rowtype;
  snapshot jsonb;
  award jsonb;
  result jsonb;
  target_tier text;
  choice double precision;
begin
  perform pos_private.require_session(p_token);
  if p_id is null then raise exception 'Gacha draw ID is required.';end if;
  perform pg_advisory_xact_lock(7420102);
  select * into settings from pos_private.gacha_settings where singleton for update;
  select d.result into result from pos_private.gacha_draws d where d.id=p_id;
  if found then return result;end if;
  snapshot:=pos_private.gacha_snapshot(false);
  if settings.odds is null or exists (
    select 1 from jsonb_each_text(settings.odds) o where o.value::integer>0 and not exists (
      select 1 from jsonb_array_elements(snapshot->'items') i where i->>'category'=o.key
    )
  ) then
    result:=jsonb_build_object('id',p_id,'status','unavailable');
  else
    choice:=random()*10000;
    select key into target_tier from (
      select key,sum(value::integer) over (order by key) as boundary
      from jsonb_each_text(settings.odds) where value::integer>0
    ) tiers where choice<boundary order by boundary limit 1;
    select sum((i->>'available')::integer)*random() into choice
      from jsonb_array_elements(snapshot->'items') i where i->>'category'=target_tier;
    select item into award from (
      select i as item,sum((i->>'available')::integer) over (order by i->>'product_id') as boundary
      from jsonb_array_elements(snapshot->'items') i where i->>'category'=target_tier
    ) prizes where choice<boundary order by boundary limit 1;
    update pos_private.gacha_pool_items set remaining=remaining-1 where product_id=(award->>'product_id')::uuid;
    update pos_private.gacha_settings set version=version+1 where singleton;
    result:=jsonb_build_object('id',p_id,'status','awarded','award',award-'stock'-'remaining'-'available');
  end if;
  insert into pos_private.gacha_draws(id,result) values (p_id,result);
  return result;
end $$;

create or replace function public.pos_stock(p_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform pos_private.require_session(p_token);
  return coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('gacha_prize_tiers',2,'configurable_gacha',true) order by code)
    from pos_private.products p),'[]'::jsonb);
end $$;

revoke execute on function pos_private.gacha_tier(pos_private.products),pos_private.gacha_snapshot(boolean),
  public.pos_gacha_pool(text),public.pos_admin_gacha_pool(text,text),
  public.pos_admin_save_gacha_pool(text,text,uuid,bigint,jsonb,jsonb,text),public.pos_gacha_draw(text,uuid)
  from public,anon,authenticated;
grant execute on function public.pos_gacha_pool(text),public.pos_admin_gacha_pool(text,text),
  public.pos_admin_save_gacha_pool(text,text,uuid,bigint,jsonb,jsonb,text),public.pos_gacha_draw(text,uuid) to anon,authenticated;

notify pgrst,'reload schema';
commit;
