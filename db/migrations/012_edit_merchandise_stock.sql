begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

do $migration$
declare
  mutation text:=pg_get_functiondef('public.pos_admin_mutate(text,text,uuid,text,text,bigint,jsonb,text)'::regprocedure);
  edit_fields constant text := $pattern$when[[:space:]]+'edit'[[:space:]]+then[[:space:]]+array\[$pattern$;
  edit_stock constant text := $pattern$when[[:space:]]+'edit'[[:space:]]+then[[:space:]]+array\[[[:space:]]*'stock'$pattern$;
  field_validation constant text := 'if exists(select 1 from jsonb_object_keys(p_data)';
begin
  if mutation ~ edit_stock then return; end if;
  if (select count(*) from regexp_matches(mutation,edit_fields,'g'))<>1
    or cardinality(string_to_array(mutation,field_validation))<>2 then
    raise exception 'Unrecognized Admin merchandise mutation';
  end if;
  mutation:=regexp_replace(mutation,'('||edit_fields||')', $replace$\1'stock',$replace$);
  mutation:=replace(mutation,field_validation,
    $sql$if p_action='edit' and p_data ? 'stock' and
    (jsonb_typeof(p_data->'stock') is distinct from 'number' or (p_data->>'stock')!~'^[0-9]+$') then
    raise exception 'Stock quantity must be a non-negative whole number';
  end if;
  $sql$||field_validation);
  execute mutation;
end;
$migration$;

commit;
