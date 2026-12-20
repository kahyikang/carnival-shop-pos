-- OWNER APPROVAL REQUIRED before applying to the existing Supabase project.
-- Apply after db/schema.sql. No seed imports, stock resets or credential changes.
-- One transaction; safe to re-run without resetting data or product versions.
begin;
select pg_advisory_xact_lock(7420102);
do $$ begin
  if to_regclass('pos_private.products') is null or to_regprocedure('public.pos_checkout(text,uuid,integer,text,text,text,jsonb,integer)') is null then
    raise exception 'Install the existing POS schema first; do not run this migration on an unrelated database';
  end if;
end $$;

create table if not exists pos_private.migrations (version text primary key, applied_at timestamptz not null default now());
alter table pos_private.products add column if not exists active boolean not null default true;
alter table pos_private.products add column if not exists version bigint not null default 1;
alter table pos_private.products add column if not exists updated_at timestamptz not null default now();
create table if not exists pos_private.admin_sessions (
  token_hash text primary key,
  shop_token_hash text not null references pos_private.sessions(token_hash) on delete cascade,
  actor_label text not null,
  expires_at timestamptz not null
);
create table if not exists pos_private.product_changes (
  id bigint generated always as identity primary key,
  request_id uuid not null unique,
  code text not null references pos_private.products(code),
  action text not null,
  delta integer not null,
  reason text not null,
  actor_label text,
  created_at timestamptz not null default now(),
  before_data jsonb,
  after_data jsonb not null,
  movement_id bigint unique references pos_private.movements(id),
  request_payload jsonb not null,
  result jsonb not null
);
create table if not exists pos_private.admin_requests (
  request_id uuid primary key,
  request_payload jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists product_changes_code_time on pos_private.product_changes(code,created_at desc,id desc);
create index if not exists movements_code_time on pos_private.movements(code,created_at desc,id desc);
alter table pos_private.migrations enable row level security;
alter table pos_private.admin_sessions enable row level security;
alter table pos_private.product_changes enable row level security;
alter table pos_private.admin_requests enable row level security;
revoke all on pos_private.migrations,pos_private.admin_sessions,pos_private.product_changes,pos_private.admin_requests from public,anon,authenticated;

create or replace function pos_private.guard_product_update() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.code is distinct from old.code then raise exception 'Item codes are immutable';end if;
  if new.opening_stock is distinct from old.opening_stock then raise exception 'Opening stock is immutable';end if;
  new.version:=old.version+1;
  new.updated_at:=clock_timestamp();
  return new;
end $$;
drop trigger if exists guard_product_update on pos_private.products;
create trigger guard_product_update before update on pos_private.products for each row execute function pos_private.guard_product_update();

create or replace function pos_private.require_admin_session(p_token text,p_admin_token text) returns pos_private.admin_sessions
language plpgsql security definer set search_path='' as $$
declare s pos_private.admin_sessions%rowtype; shop_expiry timestamptz;
begin
  perform pos_private.require_session(p_token);
  select * into s from pos_private.admin_sessions
    where token_hash=encode(extensions.digest(coalesce(p_admin_token,''),'sha256'),'hex')
      and shop_token_hash=encode(extensions.digest(coalesce(p_token,''),'sha256'),'hex') for update;
  if not found or s.expires_at<=now() then raise exception 'Administrator access expired. Unlock Admin again.';end if;
  select expires_at into shop_expiry from pos_private.sessions where token_hash=s.shop_token_hash;
  update pos_private.admin_sessions set expires_at=least(now()+interval '15 minutes',shop_expiry)
    where token_hash=s.token_hash returning * into s;
  return s;
end $$;

create or replace function public.pos_admin_login(p_token text,p_admin text,p_label text default '') returns jsonb
language plpgsql security definer set search_path='' as $$
declare t text; expiry timestamptz; label text;
begin
  perform pos_private.require_session(p_token);
  label:=coalesce(nullif(trim(p_label),''),'Shared admin');
  if length(label)>60 then raise exception 'Administrator label is too long';end if;
  if not pos_private.verify_admin(p_admin) then return jsonb_build_object('error','Admin PIN incorrect or rate-limited');end if;
  select least(now()+interval '15 minutes',expires_at) into expiry from pos_private.sessions
    where token_hash=encode(extensions.digest(p_token,'sha256'),'hex');
  delete from pos_private.admin_sessions where expires_at<=now();
  t:=encode(extensions.gen_random_bytes(32),'hex');
  insert into pos_private.admin_sessions values(encode(extensions.digest(t,'sha256'),'hex'),encode(extensions.digest(p_token,'sha256'),'hex'),label,expiry);
  return jsonb_build_object('token',t,'expires_at',expiry,'idle_seconds',900,'label',label);
end $$;
create or replace function public.pos_admin_keepalive(p_token text,p_admin_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s pos_private.admin_sessions%rowtype;
begin s:=pos_private.require_admin_session(p_token,p_admin_token);return jsonb_build_object('expires_at',s.expires_at);end $$;
create or replace function public.pos_admin_logout(p_token text,p_admin_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  delete from pos_private.admin_sessions where token_hash=encode(extensions.digest(coalesce(p_admin_token,''),'sha256'),'hex')
    and shop_token_hash=encode(extensions.digest(coalesce(p_token,''),'sha256'),'hex');
  return jsonb_build_object('ok',true);
end $$;

create or replace function pos_private.validate_merchandise(r pos_private.products) returns void
language plpgsql set search_path='' as $$
begin
  if r.name is null or length(trim(r.name)) not between 1 and 300 or r.category is null or length(trim(r.category)) not between 1 and 100
    or r.collection is null or length(trim(r.collection)) not between 1 and 100 or r.note is null or length(r.note)>2000
    or r.stock is null or r.stock<0 or r.active is null or r.pending is null or r.buy5_enabled is null
    or (r.price_cents is not null and (r.price_cents<=0 or r.price_cents>100000)) or r.cost_cents<0 then
    raise exception 'Invalid merchandise values';
  end if;
  if r.price_cents is null and not r.pending then raise exception 'Unpriced merchandise must remain pending';end if;
  if r.flash_price_cents is not null then
    if r.price_cents is null or r.cost_cents is null or r.flash_price_cents<r.cost_cents or r.flash_price_cents>=r.price_cents or r.flash_price_cents<=0 then
      raise exception 'Invalid stock, price, cost or flash price';
    end if;
    if not ((r.price_cents=500 and r.flash_price_cents=400) or (r.price_cents=600 and r.flash_price_cents=500)
      or (r.price_cents=800 and r.flash_price_cents=700) or (r.price_cents=1000 and r.flash_price_cents=800)
      or (r.price_cents=2000 and r.flash_price_cents=1600 and r.category='Scarves')) then raise exception 'Flash price not in approved plan';end if;
  end if;
  if r.buy5_enabled and (r.cost_cents is null or r.price_cents is null or r.price_cents::bigint*5<r.cost_cents::bigint*6) then
    raise exception 'Buy 5 Free 1 requires confirmed cost at or below effective price';
  end if;
end $$;

create or replace function public.pos_admin_products(p_token text,p_admin_token text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s pos_private.admin_sessions%rowtype;
begin
  s:=pos_private.require_admin_session(p_token,p_admin_token);
  return jsonb_build_object('products',coalesce((select jsonb_agg(to_jsonb(p) order by code) from pos_private.products p),'[]'::jsonb),
    'categories',coalesce((select jsonb_agg(category order by category) from (select distinct category from pos_private.products) c),'[]'::jsonb),
    'collections',coalesce((select jsonb_agg(collection order by collection) from (select distinct collection from pos_private.products) c),'[]'::jsonb),
    'expires_at',s.expires_at);
end $$;

create or replace function public.pos_admin_mutate(p_token text,p_admin_token text,p_id uuid,p_action text,p_code text,p_expected_version bigint,p_data jsonb,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s pos_private.admin_sessions%rowtype; r pos_private.products%rowtype; previous pos_private.products%rowtype;
  old pos_private.product_changes%rowtype; prior pos_private.admin_requests%rowtype; payload jsonb; response_data jsonb; quantity bigint; delta integer:=0; movement bigint; allowed text[];
begin
  s:=pos_private.require_admin_session(p_token,p_admin_token);
  if p_id is null or p_action is null or p_action not in ('create','edit','add_stock','reduce_stock','set_active') or p_code is null
    or length(p_code) not between 1 and 120 or trim(p_code)<>p_code or p_reason is null or length(trim(p_reason)) not between 1 and 200
    or p_data is null or jsonb_typeof(p_data)<>'object' then raise exception 'Invalid administrator request';end if;
  payload:=jsonb_build_object('action',p_action,'code',p_code,'expected_version',p_expected_version,'data',p_data,'reason',p_reason);
  perform pg_advisory_xact_lock(7420102);
  select * into prior from pos_private.admin_requests where request_id=p_id;
  if found then
    if prior.request_payload<>payload then raise exception 'Request ID was already used for different changes';end if;
    return prior.result;
  end if;
  select * into old from pos_private.product_changes where request_id=p_id;
  if found then
    if old.request_payload<>payload then raise exception 'Request ID was already used for different changes';end if;
    return old.result;
  end if;
  insert into pos_private.admin_requests(request_id,request_payload,result) values(p_id,payload,jsonb_build_object('id',p_id,'status','processing'));
  begin
  if p_action='create' then
    if p_expected_version is not null then raise exception 'Invalid administrator request';end if;
    if exists(select 1 from pos_private.products where lower(code)=lower(p_code)) then raise exception 'Item code already exists';end if;
    r.code:=p_code;r.name:='';r.category:='';r.collection:='';r.stock:=0;r.opening_stock:=0;r.price_cents:=null;r.cost_cents:=null;
    r.pending:=true;r.active:=false;r.note:='';r.source:='';r.flash_price_cents:=null;r.buy5_enabled:=false;r.version:=1;r.updated_at:=clock_timestamp();
    allowed:=array['name','category','collection','stock','price_cents','cost_cents','pending','active','note','flash_price_cents','buy5_enabled'];
  else
    select * into r from pos_private.products where code=p_code for update;
    if not found then raise exception 'Unknown product';end if;
    if p_expected_version is null or p_expected_version<>r.version then raise exception 'Product changed on another device. Refresh before saving.';end if;
    previous:=r;
    allowed:=case p_action when 'edit' then array['name','category','collection','price_cents','cost_cents','pending','note','flash_price_cents','buy5_enabled']
      when 'set_active' then array['active'] else array['quantity'] end;
  end if;
  if exists(select 1 from jsonb_object_keys(p_data) k where not(k=any(allowed))) then raise exception 'Unexpected merchandise field';end if;
  begin
    if p_action in ('add_stock','reduce_stock') then
      if jsonb_typeof(p_data->'quantity') is distinct from 'number' or (p_data->>'quantity')!~'^[1-9][0-9]*$' then raise exception 'Invalid stock quantity';end if;
      quantity:=(p_data->>'quantity')::bigint;
      if quantity>2147483647 then raise exception 'Invalid stock quantity';end if;
      if p_action='reduce_stock' and quantity>r.stock then raise exception 'Insufficient stock for reduction';end if;
      if p_action='add_stock' and r.stock::bigint+quantity>2147483647 then raise exception 'Stock quantity is too large';end if;
      r.stock:=r.stock+case when p_action='add_stock' then quantity else -quantity end;
    else
      select * into r from jsonb_populate_record(r,p_data);
    end if;
  exception when data_exception then raise exception 'Invalid merchandise values';end;
  if p_action in ('create','edit') then r.name:=trim(r.name);r.category:=trim(r.category);r.collection:=trim(r.collection);end if;
  perform pos_private.validate_merchandise(r);
  if p_action='create' then
    r.opening_stock:=r.stock;
    insert into pos_private.products select r.* returning * into r;
    delta:=r.stock;
  else
    delta:=r.stock-previous.stock;
    update pos_private.products set name=r.name,category=r.category,collection=r.collection,stock=r.stock,price_cents=r.price_cents,cost_cents=r.cost_cents,
      pending=r.pending,active=r.active,note=r.note,flash_price_cents=r.flash_price_cents,buy5_enabled=r.buy5_enabled where code=p_code returning * into r;
  end if;
  if delta<>0 then insert into pos_private.movements(code,delta,reason) values(p_code,delta,trim(p_reason)) returning id into movement;end if;
  response_data:=jsonb_build_object('id',p_id,'status','applied','action',p_action,'product',to_jsonb(r));
  insert into pos_private.product_changes(request_id,code,action,delta,reason,actor_label,before_data,after_data,movement_id,request_payload,result)
    values(p_id,p_code,p_action,delta,trim(p_reason),s.actor_label,case when p_action='create' then null else to_jsonb(previous) end,to_jsonb(r),movement,payload,response_data);
  update pos_private.admin_requests set result=response_data where request_id=p_id;
  return response_data;
  exception when raise_exception or data_exception or unique_violation or check_violation or not_null_violation then
    -- The subtransaction rolls back any product/audit write. Persist the terminal
    -- rejection so a lost response can be reconciled without abandoning its ID.
    response_data:=jsonb_build_object('id',p_id,'status','rejected','error',sqlerrm,'code','P0001');
    update pos_private.admin_requests set result=response_data where request_id=p_id;
    return response_data;
  end;
end $$;

create or replace function public.pos_admin_request(p_token text,p_admin_token text,p_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  perform pos_private.require_admin_session(p_token,p_admin_token);
  select c.result into result from pos_private.admin_requests c where request_id=p_id;
  if not found then select c.result into result from pos_private.product_changes c where request_id=p_id;end if;
  return coalesce(result,jsonb_build_object('id',p_id,'status','unknown'));
end $$;

create or replace function public.pos_admin_history(p_token text,p_admin_token text,p_code text default null,p_limit integer default 50,p_offset integer default 0) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  perform pos_private.require_admin_session(p_token,p_admin_token);
  if p_limit is null or p_limit not between 1 and 100 or p_offset is null or p_offset not between 0 and 100000 then raise exception 'Invalid history pagination';end if;
  with entries as (
    select 'admin:'||c.id as id,c.code,c.action,c.delta,c.reason,c.actor_label,c.created_at,c.before_data,c.after_data,c.request_id,c.movement_id,null::uuid as sale_id
      from pos_private.product_changes c where p_code is null or c.code=p_code
    union all
    select 'movement:'||m.id,m.code,case when m.sale_id is not null then case when m.delta<0 then 'sale' else 'cancellation' end else 'legacy_adjustment' end,
      m.delta,m.reason,null::text,m.created_at,null::jsonb,null::jsonb,null::uuid,m.id,m.sale_id
      from pos_private.movements m where (p_code is null or m.code=p_code) and not exists(select 1 from pos_private.product_changes c where c.movement_id=m.id)
  ) select jsonb_build_object('entries',coalesce((select jsonb_agg(to_jsonb(e) order by e.created_at desc,e.id desc)
      from (select * from entries order by created_at desc,id desc limit p_limit offset p_offset) e),'[]'::jsonb),'total',(select count(*) from entries)) into result;
  return result;
end $$;

-- Keep the deployed 11-argument adjustment RPC callable. It retains its PIN and
-- expected-stock checks, uses the same validation/audit, and cannot change codes/opening stock.
create or replace function public.pos_adjust(p_token text,p_admin text,p_code text,p_stock int,p_price int,p_cost int,p_pending boolean,p_flash int,p_buy5 boolean,p_reason text,p_expected_stock int) returns jsonb
language plpgsql security definer set search_path='' as $$
declare r pos_private.products%rowtype; previous pos_private.products%rowtype; movement bigint; request uuid:=extensions.gen_random_uuid(); result jsonb;
begin
  perform pos_private.require_session(p_token);
  if not pos_private.verify_admin(p_admin) then return jsonb_build_object('error','Admin PIN incorrect or rate-limited');end if;
  if p_reason is null or length(trim(p_reason)) not between 1 and 200 then raise exception 'Invalid stock, price, cost or flash price';end if;
  perform pg_advisory_xact_lock(7420102);
  select * into r from pos_private.products where code=p_code for update;
  if not found then raise exception 'Unknown product';end if;
  previous:=r;
  r.stock:=p_stock;r.price_cents:=p_price;r.cost_cents:=p_cost;r.pending:=p_pending;r.flash_price_cents:=p_flash;r.buy5_enabled:=p_buy5;
  perform pos_private.validate_merchandise(r);
  if r is not distinct from previous then return jsonb_build_object('ok',true);end if;
  if p_expected_stock is distinct from previous.stock then raise exception 'Stock changed on another device. Refresh before adjusting.';end if;
  update pos_private.products set stock=r.stock,price_cents=r.price_cents,cost_cents=r.cost_cents,pending=r.pending,
    flash_price_cents=r.flash_price_cents,buy5_enabled=r.buy5_enabled where code=p_code returning * into r;
  insert into pos_private.movements(code,delta,reason) values(p_code,r.stock-previous.stock,'Stock adjustment: '||trim(p_reason)) returning id into movement;
  result:=jsonb_build_object('ok',true);
  insert into pos_private.product_changes(request_id,code,action,delta,reason,actor_label,before_data,after_data,movement_id,request_payload,result)
    values(request,p_code,'legacy_adjustment',r.stock-previous.stock,trim(p_reason),'Legacy admin (label unavailable)',to_jsonb(previous),to_jsonb(r),movement,'{}'::jsonb,result);
  return result;
end $$;

-- Checkout signature, price calculations, locks and ID replay contract are unchanged.
-- Only the availability predicate adds the authoritative active flag.
create or replace function public.pos_checkout(p_token text,p_id uuid,p_day integer,p_cashier text,p_payment text,p_promotion text,p_items jsonb,p_expected_total integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare i record; r pos_private.products%rowtype; old pos_private.sales%rowtype; sub int:=0; disc int:=0; mix int:=0; scarf int:=0; flash int:=0; buy5 int:=0; units int:=0; payload jsonb;
begin
perform pos_private.require_session(p_token);
if p_id is null or p_day is null or p_day not between 1 and 4 or p_cashier is null or length(trim(p_cashier)) not between 1 and 60 or p_payment is null or p_payment not in ('Cash','DuitNow QR','Bank Transfer') or p_promotion is null or p_promotion not in ('none','mix','scarf','bulk','flash','buy5','gacha') then raise exception 'Invalid sale fields';end if;
if p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)<1 or jsonb_array_length(p_items)>150 then raise exception 'Invalid basket';end if;
payload:=jsonb_build_object('day',p_day,'cashier',trim(p_cashier),'payment',p_payment,'promotion',p_promotion,'items',p_items,'total',p_expected_total);
perform pg_advisory_xact_lock(7420102);
select * into old from pos_private.sales where id=p_id;
if found then if old.request_payload<>payload then raise exception 'Transaction ID was already used for a different cart';end if;return jsonb_build_object('id',old.id,'total_cents',old.total_cents,'status',old.status);end if;
for i in select x.code,x.qty from jsonb_to_recordset(p_items) as x(code text,qty integer) order by x.code loop
 if i.qty is null or i.qty<1 or i.qty>2000 or i.code is null then raise exception 'Invalid quantity';end if;
 if (select count(*) from jsonb_to_recordset(p_items) as x(code text,qty integer) where x.code=i.code)>1 then raise exception 'Duplicate item code';end if;
 select * into r from pos_private.products where code=i.code for update;
 if not found or not r.active or r.pending or r.price_cents is null or r.stock<i.qty then raise exception 'Unavailable stock: %',i.code;end if;
 units:=units+i.qty; if units>2000 then raise exception 'Basket exceeds 2,000 units';end if;
 sub:=sub+r.price_cents*i.qty;
 if r.price_cents=600 then mix:=mix+i.qty;end if;
 if r.category='Scarves' and r.price_cents=2000 then scarf:=scarf+i.qty;end if;
 if r.flash_price_cents is not null and r.cost_cents is not null and r.flash_price_cents>=r.cost_cents and r.flash_price_cents<r.price_cents then flash:=flash+(r.price_cents-r.flash_price_cents)*i.qty;end if;
 if r.buy5_enabled and r.cost_cents is not null and r.price_cents*5>=r.cost_cents*6 then buy5:=buy5+(i.qty/6)*r.price_cents;end if;
 if p_promotion='gacha' and not ((r.price_cents=600 and r.category in ('Badges','Tattoo stickers','Wristbands','Bags')) or r.category='Scarves' or r.category='Sets') then raise exception 'Not an eligible gacha prize: %',i.code;end if;
end loop;
disc:=case p_promotion when 'mix' then pos_private.bundle(mix,'mix') when 'scarf' then pos_private.bundle(scarf,'scarf') when 'bulk' then case when sub>25000 then round(sub*0.05)::int else 0 end when 'flash' then flash when 'buy5' then buy5 when 'gacha' then sub-units*500 else 0 end;
if p_promotion<>'none' and p_promotion<>'gacha' and disc=0 then raise exception 'Promotion not applicable';end if;
if p_expected_total is null or p_expected_total<>sub-disc then raise exception 'Price or promotion changed. Refresh and review the order.';end if;
insert into pos_private.sales(id,camp_day,cashier,payment,promotion,subtotal_cents,discount_cents,total_cents,request_payload) values(p_id,p_day,trim(p_cashier),p_payment,p_promotion,sub,disc,sub-disc,payload);
for i in select x.code,x.qty from jsonb_to_recordset(p_items) as x(code text,qty integer) order by code loop
 select * into r from pos_private.products where code=i.code;
 update pos_private.products set stock=stock-i.qty where code=i.code;
 insert into pos_private.sale_lines values(p_id,i.code,r.name,i.qty,r.price_cents,r.cost_cents);
 insert into pos_private.movements(code,delta,reason,sale_id) values(i.code,-i.qty,'Sale',p_id);
end loop;
return jsonb_build_object('id',p_id,'total_cents',sub-disc,'status','completed');
end $$;

revoke execute on function pos_private.guard_product_update(),pos_private.require_admin_session(text,text),pos_private.validate_merchandise(pos_private.products) from public,anon,authenticated;
revoke execute on function public.pos_admin_login(text,text,text),public.pos_admin_keepalive(text,text),public.pos_admin_logout(text,text),public.pos_admin_products(text,text),
  public.pos_admin_mutate(text,text,uuid,text,text,bigint,jsonb,text),public.pos_admin_request(text,text,uuid),public.pos_admin_history(text,text,text,integer,integer) from public,anon,authenticated;
grant execute on function public.pos_admin_login(text,text,text),public.pos_admin_keepalive(text,text),public.pos_admin_logout(text,text),public.pos_admin_products(text,text),
  public.pos_admin_mutate(text,text,uuid,text,text,bigint,jsonb,text),public.pos_admin_request(text,text,uuid),public.pos_admin_history(text,text,text,integer,integer) to anon,authenticated;
insert into pos_private.migrations(version) values('001_admin_merchandise') on conflict do nothing;
notify pgrst,'reload schema';
commit;
