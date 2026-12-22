begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

do $migration$
declare
  checkout regprocedure;
  definition text;
  existing_rule constant text := $sql$or r.category='Sets') then raise exception 'Not an eligible gacha prize: %'$sql$;
  new_rule constant text := $sql$or r.category='Sets'
    or (lower(r.code)='10-f01' and r.price_cents=8000)) then raise exception 'Not an eligible gacha prize: %'$sql$;
begin
  foreach checkout in array array[
    'public.pos_checkout(text,uuid,integer,text,text,text,jsonb,integer)'::regprocedure,
    'public.pos_checkout_dated(text,uuid,integer,text,text,text,jsonb,integer,date)'::regprocedure
  ] loop
    definition:=pg_get_functiondef(checkout);
    if strpos(definition,new_rule)>0 then continue;end if;
    if cardinality(string_to_array(definition,existing_rule))<>2 then
      raise exception 'Unrecognized Gacha validation in %',checkout;
    end if;
    execute replace(definition,existing_rule,new_rule);
  end loop;
end;
$migration$;

-- Enable the new draw rules only once the cashier can record the new prize.
create or replace function public.pos_stock(p_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform pos_private.require_session(p_token);
  return coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('gacha_prize_tiers',2) order by code)
    from pos_private.products p),'[]'::jsonb);
end $$;

notify pgrst,'reload schema';
commit;
