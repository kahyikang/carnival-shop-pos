begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

alter table pos_private.gacha_pool_items add column if not exists daily_limit integer
  check (daily_limit between 1 and 1000000);
create index if not exists gacha_awards_drawn_at_idx on pos_private.gacha_draws(drawn_at)
  where result->>'status'='awarded';

create or replace function pos_private.gacha_snapshot(p_admin boolean,p_at timestamptz) returns jsonb
language sql stable set search_path='' as $$
  with day as (
    select (p_at at time zone 'Asia/Kuala_Lumpur')::date as local_date
  ), awarded as (
    select d.result->'award'->>'product_id' as product_id,count(*)::integer as units
    from pos_private.gacha_draws d cross join day
    where d.result->>'status'='awarded'
      and d.drawn_at >= (day.local_date::timestamp at time zone 'Asia/Kuala_Lumpur')
      and d.drawn_at < ((day.local_date+1)::timestamp at time zone 'Asia/Kuala_Lumpur')
    group by 1
  ), items as (
    select p.product_id,p.code,p.name,pos_private.gacha_tier(p) as category,p.original_code,p.photo_revision,
      p.stock,coalesce(i.remaining,0) as remaining,i.daily_limit,coalesce(a.units,0) as awarded_today,
      p.active and not p.pending and coalesce(p.price_cents>0,false) and pos_private.gacha_tier(p) is not null as assignable
    from pos_private.products p left join pos_private.gacha_pool_items i using(product_id)
    left join awarded a on a.product_id=p.product_id::text
  ), availability as (
    select i.*,case when assignable then least(stock,remaining) else 0 end as pool_stock from items i
  ), prizes as (
    select a.*,case when daily_limit is null then pool_stock
      else least(pool_stock,greatest(daily_limit-awarded_today,0)) end as available
    from availability a
  )
  select jsonb_build_object(
    'version',s.version,'odds',s.odds,'daily_limits',true,
    'play_odds',case when s.odds is not null then coalesce((
      select jsonb_object_agg(o.key,o.value) from jsonb_each(s.odds) o
      where not (
        exists (select 1 from prizes p where p.category=o.key and p.assignable and p.awarded_today>=p.daily_limit)
        and not exists (select 1 from prizes p where p.category=o.key and p.available>0)
      )
    ),'{}'::jsonb) end,
    'items',coalesce((
      select jsonb_agg(to_jsonb(p)-'pool_stock' order by p.code) from prizes p
      where (p_admin and (p.assignable or p.remaining>0)) or p.available>0
    ),'[]'::jsonb)
  ) from pos_private.gacha_settings s where singleton
$$;

create or replace function pos_private.gacha_snapshot(p_admin boolean) returns jsonb
language sql stable set search_path='' as $$
  select pos_private.gacha_snapshot(p_admin,statement_timestamp())
$$;

-- Preserve the save RPC, request journal and optimistic version checks from migration 020.
do $migration$
declare
  routine regprocedure:='public.pos_admin_save_gacha_pool(text,text,uuid,bigint,jsonb,jsonb,text)'::regprocedure;
  definition text:=pg_get_functiondef(routine);
  previous_write constant text:=$old$delete from pos_private.gacha_pool_items;
  insert into pos_private.gacha_pool_items(product_id,remaining)
    select i.product_id,i.remaining from jsonb_to_recordset(p_items) as i(product_id uuid,remaining integer);$old$;
  new_write constant text:=$new$if exists (
    select 1 from jsonb_array_elements(p_items) entry where entry ? 'daily_limit'
      and jsonb_typeof(entry->'daily_limit')<>'null'
      and (jsonb_typeof(entry->'daily_limit')<>'number'
        or (entry->>'daily_limit') !~ '^([1-9][0-9]{0,5}|1000000)$')
  ) then raise exception 'Daily limits must be whole numbers from 1 to 1000000.';end if;
  delete from pos_private.gacha_pool_items old
    where not exists (select 1 from jsonb_to_recordset(p_items) as i(product_id uuid) where i.product_id=old.product_id);
  insert into pos_private.gacha_pool_items(product_id,remaining,daily_limit)
    select i.product_id,i.remaining,case when entry ? 'daily_limit' then i.daily_limit else old.daily_limit end
    from jsonb_array_elements(p_items) entry
    cross join lateral jsonb_to_record(entry) as i(product_id uuid,remaining integer,daily_limit integer)
    left join pos_private.gacha_pool_items old using(product_id)
    on conflict (product_id) do update set remaining=excluded.remaining,daily_limit=excluded.daily_limit;$new$;
begin
  if strpos(definition,new_write)>0 then return;end if;
  if cardinality(string_to_array(definition,previous_write))<>2 then
    raise exception 'Unrecognized Gacha settings save in %',routine;
  end if;
  execute replace(definition,previous_write,new_write);
end;
$migration$;

create or replace function public.pos_gacha_draw(p_token text,p_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  snapshot jsonb;
  odds jsonb;
  draw_time timestamptz;
  award jsonb;
  result jsonb;
  target_tier text;
  choice double precision;
begin
  perform pos_private.require_session(p_token);
  if p_id is null then raise exception 'Gacha draw ID is required.';end if;
  perform pg_advisory_xact_lock(7420102);
  select d.result into result from pos_private.gacha_draws d where d.id=p_id;
  if found then return result;end if;
  draw_time:=clock_timestamp();
  snapshot:=pos_private.gacha_snapshot(false,draw_time);
  odds:=coalesce(nullif(snapshot->'play_odds','null'::jsonb),'{}'::jsonb);
  if not exists (select 1 from jsonb_each_text(odds) o where o.value::integer>0)
    or exists (
      select 1 from jsonb_each_text(odds) o where o.value::integer>0 and not exists (
        select 1 from jsonb_array_elements(snapshot->'items') i where i->>'category'=o.key
      )
    ) then
    result:=jsonb_build_object('id',p_id,'status','unavailable');
  else
    select sum(value::integer)*random() into choice from jsonb_each_text(odds);
    select key into target_tier from (
      select key,sum(value::integer) over (order by key) as boundary
      from jsonb_each_text(odds) where value::integer>0
    ) tiers where choice<boundary order by boundary limit 1;
    select sum((i->>'available')::integer)*random() into choice
      from jsonb_array_elements(snapshot->'items') i where i->>'category'=target_tier;
    select item into award from (
      select i as item,sum((i->>'available')::integer) over (order by i->>'product_id') as boundary
      from jsonb_array_elements(snapshot->'items') i where i->>'category'=target_tier
    ) prizes where choice<boundary order by boundary limit 1;
    update pos_private.gacha_pool_items set remaining=remaining-1 where product_id=(award->>'product_id')::uuid;
    update pos_private.gacha_settings set version=version+1 where singleton;
    result:=jsonb_build_object('id',p_id,'status','awarded','award',
      award-array['stock','remaining','available','daily_limit','awarded_today','assignable']);
  end if;
  insert into pos_private.gacha_draws(id,drawn_at,result) values (p_id,draw_time,result);
  return result;
end $$;

revoke execute on function pos_private.gacha_snapshot(boolean,timestamptz) from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
