begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

-- Keep the audit trail after the live merchandise row has been removed.
alter table pos_private.product_changes add column if not exists deleted_code text;
alter table pos_private.product_changes alter column code drop not null;
do $constraint$
begin
  if not exists (select 1 from pg_constraint where conrelid='pos_private.product_changes'::regclass
    and conname='product_changes_code_fkey' and confupdtype='c' and confdeltype='n') then
    alter table pos_private.product_changes
      drop constraint product_changes_code_fkey,
      add constraint product_changes_code_fkey foreign key(code) references pos_private.products(code)
        on update cascade on delete set null,
      add constraint product_changes_keeps_code check (code is not null or deleted_code is not null);
  end if;
end;
$constraint$;

create or replace function pos_private.can_delete_merchandise(item pos_private.products) returns boolean
language sql stable set search_path='' as $$
  select item.opening_stock=0 and item.stock=0
    and (item.source='Merchandise image filename' or exists (
      select 1 from pos_private.product_changes where code=item.code and action='create'
    ))
    and not exists(select 1 from pos_private.sale_lines where code=item.code)
    and not exists(select 1 from pos_private.movements where code=item.code);
$$;
revoke execute on function pos_private.can_delete_merchandise(pos_private.products) from public,anon,authenticated;

create or replace function public.pos_admin_products(p_token text,p_admin_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s pos_private.admin_sessions%rowtype;
begin
  s:=pos_private.require_admin_session(p_token,p_admin_token);
  return jsonb_build_object(
    'products',coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('can_delete',pos_private.can_delete_merchandise(p)) order by code)
      from pos_private.products p),'[]'::jsonb),
    'categories',coalesce((select jsonb_agg(category order by category) from (select distinct category from pos_private.products) c),'[]'::jsonb),
    'collections',coalesce((select jsonb_agg(collection order by collection) from (select distinct collection from pos_private.products) c),'[]'::jsonb),
    'expires_at',s.expires_at);
end $$;

do $migration$
declare
  mutation text:=pg_get_functiondef('public.pos_admin_mutate(text,text,uuid,text,text,bigint,jsonb,text)'::regprocedure);
  history text:=pg_get_functiondef('public.pos_admin_history(text,text,text,integer,integer)'::regprocedure);
  anchors text[]:=array[
    $anchor$'create','edit','add_stock','reduce_stock','set_active')$anchor$,
    $anchor$when 'set_active' then array['active'] else array['quantity'] end;$anchor$
  ];
  replacements text[]:=array[
    $sql$'create','edit','add_stock','reduce_stock','set_active','delete')$sql$,
    $sql$when 'set_active' then array['active'] when 'delete' then array[]::text[] else array['quantity'] end;$sql$
  ];
  field_validation constant text :=
    $pattern$raise[[:space:]]+exception[[:space:]]+'Unexpected merchandise field'[[:space:]]*;[[:space:]]*end[[:space:]]+if[[:space:]]*;$pattern$;
  delete_branch constant text := $sql$
  if p_action='delete' then
    if not pos_private.can_delete_merchandise(r) then
      raise exception 'Only items added in Admin or by image import with no stock or sales history can be deleted. Use Deactivate instead.';
    end if;
    response_data:=jsonb_build_object('id',p_id,'status','applied','action',p_action,'product',to_jsonb(r),'deleted',true);
    insert into pos_private.product_changes(request_id,code,action,delta,reason,actor_label,before_data,after_data,request_payload,result)
      values(p_id,p_code,p_action,0,trim(p_reason),s.actor_label,to_jsonb(r),'null'::jsonb,payload,response_data);
    update pos_private.product_changes set deleted_code=p_code where code=p_code;
    insert into pos_private.retired_item_codes values(lower(p_code)) on conflict do nothing;
    delete from pos_private.product_photos where code=p_code;
    delete from pos_private.products where code=p_code;
    update pos_private.admin_requests set result=response_data where request_id=p_id;
    return response_data;
  end if;$sql$;
  i integer;
begin
  mutation:=replace(mutation,chr(13),'');
  if strpos(mutation,replacements[1])=0 then
    for i in 1..cardinality(anchors) loop
      if cardinality(string_to_array(mutation,anchors[i]))<>2 then
        raise exception 'Unrecognized Admin mutation at merchandise deletion step %',i;
      end if;
      mutation:=replace(mutation,anchors[i],replacements[i]);
    end loop;
    -- Insert after field validation without relying on the formatting of stock actions.
    if (select count(*) from regexp_matches(mutation,field_validation,'g'))<>1 then
      raise exception 'Unrecognized Admin merchandise field validation';
    end if;
    mutation:=regexp_replace(mutation,'('||field_validation||')',$replace$\1$replace$||delete_branch);
    execute mutation;
  end if;
  if strpos(history,'coalesce(c.code,c.deleted_code)')=0 then
    if cardinality(string_to_array(history,'as id,c.code,c.action'))<>2
      or cardinality(string_to_array(history,'p_code is null or c.code=p_code'))<>2 then
      raise exception 'Unrecognized Admin history definition';
    end if;
    execute replace(replace(history,'as id,c.code,c.action','as id,coalesce(c.code,c.deleted_code) as code,c.action'),
      'p_code is null or c.code=p_code','p_code is null or coalesce(c.code,c.deleted_code)=p_code');
  end if;
end;
$migration$;

notify pgrst,'reload schema';
commit;
