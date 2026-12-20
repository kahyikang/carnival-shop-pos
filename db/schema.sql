-- Run in a NEW dedicated Supabase project. Schema only; then run private/seed_stock.sql.
begin;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists pos_private;
revoke all on schema pos_private from public, anon, authenticated;
create table pos_private.settings (
  id integer primary key check (id=1), shop_hash text not null, admin_hash text not null
);
create table pos_private.sessions (
  token_hash text primary key, expires_at timestamptz not null
);
create table pos_private.attempts (at timestamptz not null default now());
create table pos_private.products (
  code text primary key, name text not null, category text not null, collection text not null,
  opening_stock integer not null check(opening_stock>=0),
  stock integer not null check(stock>=0), price_cents integer check(price_cents>0),
  cost_cents integer check(cost_cents>=0), pending boolean not null default false,
  note text not null default '', source text not null default '',
  flash_price_cents integer check(flash_price_cents>0), buy5_enabled boolean not null default false,
  check(flash_price_cents is null or (cost_cents is not null and price_cents is not null and flash_price_cents>=cost_cents and flash_price_cents<price_cents))
);
create table pos_private.sales (
  id uuid primary key, created_at timestamptz not null default now(), camp_day integer not null check(camp_day between 1 and 4),
  cashier text not null, payment text not null check(payment in ('Cash','DuitNow QR','Bank Transfer')),
  promotion text not null, subtotal_cents integer not null, discount_cents integer not null,
  total_cents integer not null check(total_cents>=0), status text not null default 'completed' check(status in ('completed','cancelled')),
  cancelled_at timestamptz, cancellation_reason text, request_payload jsonb not null
);
create table pos_private.sale_lines (
  sale_id uuid not null references pos_private.sales(id), code text not null references pos_private.products(code),
  name text not null, quantity int not null check(quantity>0), price_cents int not null, cost_cents int,
  primary key(sale_id,code)
);
create table pos_private.movements (
  id bigint generated always as identity primary key, created_at timestamptz not null default now(),
  code text not null references pos_private.products(code), delta int not null, reason text not null, sale_id uuid references pos_private.sales(id)
);
alter table pos_private.settings enable row level security;
alter table pos_private.sessions enable row level security;
alter table pos_private.attempts enable row level security;
alter table pos_private.products enable row level security;
alter table pos_private.sales enable row level security;
alter table pos_private.sale_lines enable row level security;
alter table pos_private.movements enable row level security;
revoke all on all tables in schema pos_private from public, anon, authenticated;

create function pos_private.valid_session(t text) returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from pos_private.sessions where token_hash=encode(extensions.digest(coalesce(t,''),'sha256'),'hex') and expires_at>now());
$$;
create function pos_private.require_session(t text) returns void language plpgsql security definer set search_path='' as $$
begin if not pos_private.valid_session(t) then raise exception 'Shop access expired. Open the shop again.'; end if; end;
$$;
create function pos_private.verify_admin(p text) returns boolean language plpgsql security definer set search_path='' as $$
declare h text;
begin
  perform pg_advisory_xact_lock(7420101);
  delete from pos_private.attempts where at < now()-interval '1 minute';
  if (select count(*) from pos_private.attempts)>=10 then return false; end if;
  select admin_hash into h from pos_private.settings where id=1;
  if p is null or length(p)>128 or h is null or extensions.crypt(p,h)<>h then
    insert into pos_private.attempts default values; return false;
  end if;
  return true;
end;
$$;
create function public.pos_login(p_pin text) returns jsonb language plpgsql security definer set search_path='' as $$
declare h text; t text;
begin
  perform pg_advisory_xact_lock(7420101);
  delete from pos_private.attempts where at < now()-interval '1 minute';
  if (select count(*) from pos_private.attempts)>=10 then return jsonb_build_object('error','Too many attempts. Try again in one minute.'); end if;
  select shop_hash into h from pos_private.settings where id=1;
  if h is null then return jsonb_build_object('error','Shop PIN not configured. Contact the administrator.'); end if;
  if p_pin is null or length(p_pin)>128 or extensions.crypt(p_pin,h)<>h then insert into pos_private.attempts default values;
    return jsonb_build_object('error','Incorrect shop PIN.'); end if;
  delete from pos_private.sessions where expires_at<=now();
  t:=encode(extensions.gen_random_bytes(32),'hex');
  insert into pos_private.sessions values(encode(extensions.digest(t,'sha256'),'hex'),now()+interval '12 hours');
  return jsonb_build_object('token',t);
end;
$$;
create function public.pos_logout(p_token text) returns jsonb language plpgsql security definer set search_path='' as $$
begin delete from pos_private.sessions where token_hash=encode(extensions.digest(coalesce(p_token,''),'sha256'),'hex');return jsonb_build_object('ok',true);end;
$$;
create function public.pos_stock(p_token text) returns jsonb language plpgsql security definer set search_path='' as $$
begin perform pos_private.require_session(p_token);
return coalesce((select jsonb_agg(to_jsonb(p) order by code) from pos_private.products p),'[]'::jsonb);end;
$$;
-- Max discount for repeatable bundles. All money is integer sen.
create function pos_private.bundle(n integer, kind text) returns integer language plpgsql immutable set search_path='' as $$
declare d integer[]:=array_fill(0,array[n+1]);i int;
begin
for i in 1..n loop
  d[i+1]:=d[i];
  if kind='mix' then
    if i>=3 then d[i+1]:=greatest(d[i+1],d[i-3+1]+100);end if;
    if i>=5 then d[i+1]:=greatest(d[i+1],d[i-5+1]+300);end if;
    if i>=10 then d[i+1]:=greatest(d[i+1],d[i-10+1]+1000);end if;
  else
    if i>=2 then d[i+1]:=greatest(d[i+1],d[i-2+1]+500);end if;
    if i>=3 then d[i+1]:=greatest(d[i+1],d[i-3+1]+1000);end if;
  end if;
end loop; return d[n+1];
end;
$$;
create function public.pos_checkout(p_token text,p_id uuid,p_day integer,p_cashier text,p_payment text,p_promotion text,p_items jsonb,p_expected_total integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare i record; r pos_private.products%rowtype; old pos_private.sales%rowtype; sub int:=0; disc int:=0; mix int:=0; scarf int:=0; flash int:=0; buy5 int:=0; units int:=0; payload jsonb;
begin
perform pos_private.require_session(p_token);
if p_id is null or p_day is null or p_day not between 1 and 4 or p_cashier is null or length(trim(p_cashier)) not between 1 and 60 or p_payment is null or p_payment not in ('Cash','DuitNow QR','Bank Transfer') or p_promotion is null or p_promotion not in ('none','mix','scarf','bulk','flash','buy5','gacha') then raise exception 'Invalid sale fields';end if;
if p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)<1 or jsonb_array_length(p_items)>150 then raise exception 'Invalid basket';end if;
payload:=jsonb_build_object('day',p_day,'cashier',trim(p_cashier),'payment',p_payment,'promotion',p_promotion,'items',p_items,'total',p_expected_total);
-- Serialize mutations, and lock each selected SKU. This guarantees atomic deduction.
perform pg_advisory_xact_lock(7420102);
select * into old from pos_private.sales where id=p_id;
if found then if old.request_payload<>payload then raise exception 'Transaction ID was already used for a different cart';end if;return jsonb_build_object('id',old.id,'total_cents',old.total_cents,'status',old.status);end if;
for i in select x.code,x.qty from jsonb_to_recordset(p_items) as x(code text,qty integer) order by x.code loop
 if i.qty is null or i.qty<1 or i.qty>2000 or i.code is null then raise exception 'Invalid quantity';end if;
 if (select count(*) from jsonb_to_recordset(p_items) as x(code text,qty integer) where x.code=i.code)>1 then raise exception 'Duplicate item code';end if;
 select * into r from pos_private.products where code=i.code for update;
 if not found or r.pending or r.price_cents is null or r.stock<i.qty then raise exception 'Unavailable stock: %',i.code;end if;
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
end;
$$;
create function public.pos_sales(p_token text) returns jsonb language plpgsql security definer set search_path='' as $$
begin perform pos_private.require_session(p_token);
return coalesce((select jsonb_agg(to_jsonb(s)-'request_payload'||jsonb_build_object('lines',(select jsonb_agg(to_jsonb(l) order by code) from pos_private.sale_lines l where l.sale_id=s.id)) order by s.created_at desc) from pos_private.sales s),'[]'::jsonb);
end;
$$;
create function public.pos_adjust(p_token text,p_admin text,p_code text,p_stock int,p_price int,p_cost int,p_pending boolean,p_flash int,p_buy5 boolean,p_reason text,p_expected_stock int) returns jsonb language plpgsql security definer set search_path='' as $$
declare r pos_private.products%rowtype;
begin perform pos_private.require_session(p_token);
if not pos_private.verify_admin(p_admin) then return jsonb_build_object('error','Admin PIN incorrect or rate-limited');end if;
if p_stock is null or p_stock<0 or p_price is null or p_price<=0 or p_price>100000 or p_pending is null or p_buy5 is null or p_reason is null or length(trim(p_reason)) not between 1 and 200 or p_cost<0 or (p_flash is not null and (p_cost is null or p_flash<p_cost or p_flash>=p_price or p_flash<=0)) then raise exception 'Invalid stock, price, cost or flash price';end if;
if p_buy5 and (p_cost is null or p_price*5<p_cost*6) then raise exception 'Buy 5 Free 1 requires confirmed cost at or below effective price';end if;
-- Flash sale must match source plan and cost floor.
if p_flash is not null and not ((p_price=500 and p_flash=400) or (p_price=600 and p_flash=500) or (p_price=800 and p_flash=700) or (p_price=1000 and p_flash=800) or (p_price=2000 and p_flash=1600 and exists(select 1 from pos_private.products where code=p_code and category='Scarves'))) then raise exception 'Flash price not in approved plan';end if;
perform pg_advisory_xact_lock(7420102);
select * into r from pos_private.products where code=p_code for update;
if not found then raise exception 'Unknown product';end if;
if p_expected_stock is distinct from r.stock then raise exception 'Stock changed on another device. Refresh before adjusting.';end if;
update pos_private.products set stock=p_stock,price_cents=p_price,cost_cents=p_cost,pending=p_pending,flash_price_cents=p_flash,buy5_enabled=p_buy5 where code=p_code;
insert into pos_private.movements(code,delta,reason) values(p_code,p_stock-r.stock,'Stock adjustment: '||trim(p_reason));
return jsonb_build_object('ok',true);
end;
$$;
create function public.pos_cancel(p_token text,p_admin text,p_id uuid,p_reason text) returns jsonb language plpgsql security definer set search_path='' as $$
declare line record; s pos_private.sales%rowtype;
begin perform pos_private.require_session(p_token);
if not pos_private.verify_admin(p_admin) then return jsonb_build_object('error','Admin PIN incorrect or rate-limited');end if;
if p_reason is null or length(trim(p_reason)) not between 1 and 200 then raise exception 'Cancellation reason required';end if;
perform pg_advisory_xact_lock(7420102);
select * into s from pos_private.sales where id=p_id for update;
if not found then raise exception 'Sale not found';end if;
if s.status='cancelled' then return jsonb_build_object('ok',true);end if;
for line in select * from pos_private.sale_lines where sale_id=p_id loop
 update pos_private.products set stock=stock+line.quantity where code=line.code;
 insert into pos_private.movements(code,delta,reason,sale_id) values(line.code,line.quantity,'Cancellation: '||trim(p_reason),p_id);
end loop;
update pos_private.sales set status='cancelled',cancelled_at=now(),cancellation_reason=trim(p_reason) where id=p_id;
return jsonb_build_object('ok',true);
end;
$$;
-- No direct table access. Only explicit narrow RPCs, gated by a shop session.
revoke execute on all functions in schema pos_private from public,anon,authenticated;
revoke execute on function public.pos_login(text),public.pos_logout(text),public.pos_stock(text),public.pos_checkout(text,uuid,integer,text,text,text,jsonb,integer),public.pos_sales(text),public.pos_adjust(text,text,text,int,int,int,boolean,int,boolean,text,int),public.pos_cancel(text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.pos_login(text),public.pos_logout(text),public.pos_stock(text),public.pos_checkout(text,uuid,integer,text,text,text,jsonb,integer),public.pos_sales(text),public.pos_adjust(text,text,text,int,int,int,boolean,int,boolean,text,int),public.pos_cancel(text,text,uuid,text) to anon, authenticated;
commit;
