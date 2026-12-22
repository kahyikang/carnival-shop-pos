begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

alter table pos_private.products add column if not exists original_code text;
alter table pos_private.sale_lines add column if not exists sold_code text;
create table if not exists pos_private.retired_item_codes (normalized_code text primary key);
alter table pos_private.retired_item_codes enable row level security;
revoke all on pos_private.retired_item_codes from public,anon,authenticated;

-- The current code remains the stock and cancellation reference.
do $constraints$
declare fk record;
begin
  for fk in
    select conrelid::regclass as table_name, conname from pg_constraint
    where confrelid='pos_private.products'::regclass and contype='f' and confupdtype='a'
      and conrelid in ('pos_private.sale_lines'::regclass,'pos_private.movements'::regclass,
        'pos_private.product_changes'::regclass,'pos_private.product_photos'::regclass)
  loop
    execute format('alter table %s drop constraint %I, add constraint %I foreign key (code)
      references pos_private.products(code) on update cascade',fk.table_name,fk.conname,fk.conname);
  end loop;
end;
$constraints$;

create or replace function pos_private.guard_product_update() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.code is distinct from old.code then
    if new.original_code is distinct from coalesce(old.original_code,old.code)
      or (lower(new.code)<>lower(old.code) and not exists (
        select 1 from pos_private.retired_item_codes where normalized_code=lower(old.code)
      )) then raise exception 'Use Admin to change an item code';end if;
    update pos_private.sale_lines set sold_code=old.code where code=old.code and sold_code is null;
  elsif new.original_code is distinct from old.original_code then
    raise exception 'Original item code is immutable';
  end if;
  if new.opening_stock is distinct from old.opening_stock then raise exception 'Opening stock is immutable';end if;
  new.version:=old.version+1;
  new.updated_at:=clock_timestamp();
  return new;
end $$;

do $migration$
declare
  mutation text:=pg_get_functiondef('public.pos_admin_mutate(text,text,uuid,text,text,bigint,jsonb,text)'::regprocedure);
  sales text:=pg_get_functiondef('public.pos_sales(text)'::regprocedure);
  anchors text[]:=array[
    'where lower(code)=lower(p_code))',
    $anchor$then array['stock',$anchor$,
    'select * into r from jsonb_populate_record(r,p_data);',
    'update pos_private.products set name=r.name',
    'values(p_code,delta,trim(p_reason))',
    'values(p_id,p_code,p_action,delta'
  ];
  replacements text[]:=array[
    'where lower(code)=lower(p_code)) or exists(select 1 from pos_private.retired_item_codes where normalized_code=lower(p_code))',
    $sql$then array['code','stock',$sql$,
    $sql$if p_data ? 'code' and (jsonb_typeof(p_data->'code') is distinct from 'string'
        or length(p_data->>'code') not between 1 and 120 or trim(p_data->>'code')<>p_data->>'code') then
        raise exception 'Enter a valid item code';end if;
      select * into r from jsonb_populate_record(r,p_data);
      if p_action='edit' and r.code<>p_code then
        if exists(select 1 from pos_private.products where lower(code)=lower(r.code) and code<>p_code)
          or exists(select 1 from pos_private.retired_item_codes where normalized_code=lower(r.code)) then
          raise exception 'Item code already exists or was previously used';end if;
        r.original_code:=coalesce(previous.original_code,p_code);
        if lower(r.code)<>lower(p_code) then
          insert into pos_private.retired_item_codes values(lower(p_code));
        end if;
      end if;$sql$,
    'update pos_private.products set code=r.code,original_code=r.original_code,name=r.name',
    'values(r.code,delta,trim(p_reason))',
    'values(p_id,r.code,p_action,delta'
  ];
  i integer;
  line_snapshot text:='to_jsonb(l)-''sold_code''||jsonb_build_object(''code'',coalesce(l.sold_code,l.code)) order by coalesce(l.sold_code,l.code)';
begin
  if strpos(mutation,replacements[4])=0 then
    for i in 1..cardinality(anchors) loop
      if cardinality(string_to_array(mutation,anchors[i]))<>2 then
        raise exception 'Unrecognized Admin mutation at item code step %',i;
      end if;
      mutation:=replace(mutation,anchors[i],replacements[i]);
    end loop;
    execute mutation;
  end if;
  if strpos(sales,line_snapshot)=0 then
    if cardinality(string_to_array(sales,'to_jsonb(l) order by code'))<>2 then
      raise exception 'Unrecognized sales history definition';
    end if;
    execute replace(sales,'to_jsonb(l) order by code',line_snapshot);
  end if;
end;
$migration$;

notify pgrst,'reload schema';
commit;
