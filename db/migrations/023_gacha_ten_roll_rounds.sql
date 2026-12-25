begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

do $migration$
begin
  if to_regprocedure('pos_private.gacha_checkout_units(timestamptz)') is null then
    raise exception 'Apply Gacha checkout-count migration 022 first.';
  end if;
end;
$migration$;

create or replace function public.pos_gacha_pool(p_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform pos_private.require_session(p_token);
  return pos_private.gacha_snapshot(false)||jsonb_build_object('ten_roll_rounds',true);
end $$;

create or replace function public.pos_gacha_draw_round(p_token text,p_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  draw_time timestamptz;
  snapshot jsonb;
  odds jsonb;
  awards jsonb:='[]'::jsonb;
  used jsonb:='{}'::jsonb;
  candidates jsonb;
  award jsonb;
  result jsonb;
  item_id text;
  target_tier text;
  ticket double precision;
begin
  perform pos_private.require_session(p_token);
  if p_id is null then raise exception 'Gacha round ID is required.';end if;
  perform pg_advisory_xact_lock(7420102);
  select d.result into result from pos_private.gacha_draws d where d.id=p_id;
  if found then
    if not (result ? 'awards') then raise exception 'Gacha draw ID belongs to a single roll.';end if;
    return result;
  end if;
  draw_time:=clock_timestamp();
  snapshot:=pos_private.gacha_snapshot(false,draw_time);
  odds:=coalesce(nullif(snapshot->'play_odds','null'::jsonb),'{}'::jsonb);
  select coalesce(jsonb_agg(i),'[]'::jsonb) into candidates
    from jsonb_array_elements(snapshot->'items') i where (odds->>(i->>'category'))::integer>0;
  if coalesce((select sum((i->>'available')::integer) from jsonb_array_elements(candidates) i),0)>=10
    and not exists (
      select 1 from jsonb_each_text(odds) o where o.value::integer>0 and not exists (
        select 1 from jsonb_array_elements(candidates) i where i->>'category'=o.key
      )
    ) then
    for roll in 1..10 loop
      -- Count earlier prizes in this round against the same stock, pool and daily slots.
      select jsonb_agg(i||jsonb_build_object('slots',(i->>'available')::integer-coalesce((used->>(i->>'product_id'))::integer,0)))
        into candidates from jsonb_array_elements(candidates) i
        where (i->>'available')::integer>coalesce((used->>(i->>'product_id'))::integer,0);
      with weights as (
        select key,value::integer as weight from jsonb_each_text(odds)
        where exists (select 1 from jsonb_array_elements(candidates) i where i->>'category'=key)
      ), ranges as (
        select key,sum(weight) over (order by key) as boundary from weights
      ), sample as materialized (
        select sum(weight)*random() as position from weights
      )
      select key into target_tier from ranges cross join sample where position<boundary order by boundary limit 1;

      select sum((i->>'slots')::integer)*random() into ticket
        from jsonb_array_elements(candidates) i where i->>'category'=target_tier;
      select item into award from (
        select i as item,sum((i->>'slots')::integer) over (order by i->>'product_id') as boundary
        from jsonb_array_elements(candidates) i where i->>'category'=target_tier
      ) prizes where ticket<boundary order by boundary limit 1;
      item_id:=award->>'product_id';
      used:=jsonb_set(used,array[item_id],to_jsonb(coalesce((used->>item_id)::integer,0)+1));
      awards:=awards||jsonb_build_array(award-array['stock','remaining','available','daily_limit','awarded_today','assignable','slots']);
    end loop;
  end if;
  result:=jsonb_build_object('id',p_id,'status',case when jsonb_array_length(awards)=10 then 'awarded' else 'unavailable' end,'awards',awards);
  insert into pos_private.gacha_draws(id,drawn_at,result) values(p_id,draw_time,result);
  return result;
end $$;

revoke execute on function public.pos_gacha_draw_round(text,uuid) from public,anon,authenticated;
grant execute on function public.pos_gacha_draw_round(text,uuid) to anon,authenticated;
notify pgrst,'reload schema';
commit;
