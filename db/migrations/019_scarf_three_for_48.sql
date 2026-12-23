begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

do $migration$
declare
  definition text:=pg_get_functiondef('pos_private.bundle(integer,text)'::regprocedure);
  old_saving constant text:='savings[i-3]+1000';
  new_saving constant text:='savings[i-3]+1200';
begin
  if strpos(definition,new_saving)>0 then return;end if;
  if cardinality(string_to_array(definition,old_saving))<>2 then
    raise exception 'Unrecognized three-scarf discount';
  end if;
  execute replace(definition,old_saving,new_saving);
end;
$migration$;

create or replace function public.pos_flash_campaign(p_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform pos_private.require_session(p_token);
  return (select to_jsonb(c)-'id'||jsonb_build_object(
    'scarf_three_price_cents',6000-pos_private.bundle(3,'scarf')
  ) from pos_private.flash_campaign c where c.id);
end;
$$;

notify pgrst,'reload schema';
commit;
