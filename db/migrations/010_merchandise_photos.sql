begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

alter table pos_private.products add column if not exists photo_revision integer;
create table if not exists pos_private.product_photos (
  code text primary key references pos_private.products(code),
  jpeg bytea not null check (octet_length(jpeg) between 5 and 180000)
);
alter table pos_private.product_photos enable row level security;
revoke all on pos_private.product_photos from public,anon,authenticated;

create or replace function public.pos_item_photo(p_token text,p_code text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform pos_private.require_session(p_token);
  return (select to_jsonb(replace(encode(jpeg,'base64'),chr(10),'')) from pos_private.product_photos where code=p_code);
end;
$$;
revoke execute on function public.pos_item_photo(text,text) from public,anon,authenticated;
grant execute on function public.pos_item_photo(text,text) to anon,authenticated;

do $migration$
declare
  mutation text:=pg_get_functiondef('public.pos_admin_mutate(text,text,uuid,text,text,bigint,jsonb,text)'::regprocedure);
  anchors text[]:=array[
    'movement bigint; allowed text[];',
    'if p_action=''create'' then',
    'perform pos_private.validate_merchandise(r);',
    'free_quantity=r.free_quantity where code=p_code',
    'response_data:=jsonb_build_object(''id'',p_id,''status'',''applied'''
  ];
  replacements text[]:=array[
    'movement bigint; allowed text[]; photo bytea;',
    $sql$if p_data ? 'photo_jpeg' then
    if p_action not in ('create','edit') or jsonb_typeof(p_data->'photo_jpeg') is distinct from 'string'
      or length(p_data->>'photo_jpeg')>240000 then raise exception 'Invalid merchandise image';end if;
    photo:=decode(p_data->>'photo_jpeg','base64');
    if octet_length(photo) not between 5 and 180000 or substring(photo from 1 for 3)<>decode('ffd8ff','hex')
      or substring(photo from octet_length(photo)-1)<>decode('ffd9','hex')
      then raise exception 'Merchandise image must be a JPEG up to 180 KB';end if;
    p_data:=p_data-'photo_jpeg';
  end if;
  if p_action='create' then$sql$,
    $sql$perform pos_private.validate_merchandise(r);
  if photo is not null then r.photo_revision:=coalesce(r.photo_revision,0)+1;end if;$sql$,
    'free_quantity=r.free_quantity,photo_revision=r.photo_revision where code=p_code',
    $sql$if photo is not null then
    insert into pos_private.product_photos(code,jpeg) values(r.code,photo)
      on conflict(code) do update set jpeg=excluded.jpeg;
  end if;
  response_data:=jsonb_build_object('id',p_id,'status','applied'$sql$
  ];
  i integer;
begin
  if strpos(mutation,replacements[4])>0 then return;end if;
  for i in 1..cardinality(anchors) loop
    if i=2 then
      -- Use the first create branch, just after the idempotency journal opens.
      anchors[i]:=E'  begin\n  '||anchors[i];
      replacements[i]:=E'  begin\n  '||replacements[i];
      mutation:=replace(mutation,chr(13),'');
    end if;
    if cardinality(string_to_array(mutation,anchors[i]))<>2 then
      raise exception 'Unrecognized merchandise mutation at image step %',i;
    end if;
    mutation:=replace(mutation,anchors[i],replacements[i]);
  end loop;
  execute mutation;
end;
$migration$;

notify pgrst,'reload schema';
commit;
