-- READ ONLY. Compare inventory/record totals with the privately saved preflight
-- before making any new changes. Legitimate intervening sales can change stock/record totals.
select version,applied_at from pos_private.migrations where version='001_admin_merchandise';
select count(*) as products,coalesce(sum(stock),0) as stock_units,coalesce(sum(opening_stock),0) as opening_units,
  coalesce(sum(price_cents),0) as confirmed_price_sum,coalesce(sum(cost_cents),0) as confirmed_cost_sum,
  count(*) filter(where price_cents is null) as unpriced_items,count(*) filter(where cost_cents is null) as unknown_cost_items,
  count(*) filter(where pending) as pending_items from pos_private.products;
select (select count(*) from pos_private.sales) as sales,(select count(*) from pos_private.sale_lines) as sale_lines,
  (select count(*) from pos_private.movements) as movements,(select count(*) from pos_private.settings) as credential_records;
select count(*) filter(where stock<0 or opening_stock<0) as invalid_quantities,
  count(*) filter(where version<1) as invalid_versions,
  count(*) filter(where active is null) as missing_active_flags from pos_private.products;
select count(*) as orphan_sale_lines from pos_private.sale_lines l left join pos_private.products p on p.code=l.code where p.code is null;
select count(*) as unfinished_admin_requests from pos_private.admin_requests where result->>'status' not in ('applied','rejected');
select count(*) as missing_success_audits from pos_private.admin_requests r
  where r.result->>'status'='applied' and not exists(select 1 from pos_private.product_changes c where c.request_id=r.request_id);
select c.relname,c.relrowsecurity as rls_enabled,
  has_table_privilege('anon',c.oid,'INSERT,UPDATE,DELETE') as anon_can_mutate,
  has_table_privilege('authenticated',c.oid,'INSERT,UPDATE,DELETE') as authenticated_can_mutate
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='pos_private' and c.relname in ('products','admin_sessions','admin_requests','product_changes') order by c.relname;
select p.proname,p.prosecdef as security_definer,p.proconfig,
  has_function_privilege('anon',p.oid,'EXECUTE') as anon_rpc_enabled
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'pos_admin_%' order by p.proname;
select position('not r.active' in pg_get_functiondef('public.pos_checkout(text,uuid,integer,text,text,text,jsonb,integer)'::regprocedure))>0 as checkout_checks_active;
select to_regprocedure('public.pos_adjust(text,text,text,integer,integer,integer,boolean,integer,boolean,text,integer)') is not null as legacy_adjustment_preserved,
  to_regprocedure('public.pos_cancel(text,text,uuid,text)') is not null as cancellation_preserved;
