begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

do $migration$
declare
  mutation text:=pg_get_functiondef('public.pos_admin_mutate(text,text,uuid,text,text,bigint,jsonb,text)'::regprocedure);
  old_check constant text := 'or exists(select 1 from pos_private.retired_item_codes where normalized_code=lower(r.code))';
  new_check constant text := 'or (lower(r.code) is distinct from lower(previous.original_code)
          and exists(select 1 from pos_private.retired_item_codes where normalized_code=lower(r.code)))';
  old_reserve constant text := 'insert into pos_private.retired_item_codes values(lower(p_code));';
  new_reserve constant text := 'insert into pos_private.retired_item_codes values(lower(p_code)) on conflict do nothing;';
begin
  if strpos(mutation,new_check)>0 then return;end if;
  if cardinality(string_to_array(mutation,old_check))<>2 or cardinality(string_to_array(mutation,old_reserve))<>2 then
    raise exception 'Unrecognized Admin item code validation';
  end if;
  -- Keep retired codes reserved. The existing duplicate check still applies when restoring an original code.
  execute replace(replace(mutation,old_check,new_check),old_reserve,new_reserve);
end;
$migration$;

notify pgrst,'reload schema';
commit;
