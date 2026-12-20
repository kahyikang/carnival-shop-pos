-- READ ONLY. Run on the existing POS only after owner approval of the change window.
-- Save results privately for comparison with the verification query. Do not upload results.
select current_database() as database_name, now() as checked_at;
select count(*) as products,coalesce(sum(stock),0) as stock_units,coalesce(sum(opening_stock),0) as opening_units,
  coalesce(sum(price_cents),0) as confirmed_price_sum,coalesce(sum(cost_cents),0) as confirmed_cost_sum,
  count(*) filter(where price_cents is null) as unpriced_items,count(*) filter(where cost_cents is null) as unknown_cost_items,
  count(*) filter(where pending) as pending_items from pos_private.products;
select (select count(*) from pos_private.sales) as sales,(select count(*) from pos_private.sale_lines) as sale_lines,
  (select count(*) from pos_private.movements) as movements,(select count(*) from pos_private.settings) as credential_records;
select to_regprocedure('public.pos_checkout(text,uuid,integer,text,text,text,jsonb,integer)') as checkout_rpc,
  to_regprocedure('public.pos_adjust(text,text,text,integer,integer,integer,boolean,integer,boolean,text,integer)') as legacy_adjustment_rpc,
  to_regprocedure('public.pos_cancel(text,text,uuid,text)') as cancellation_rpc;
