begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

alter table pos_private.sales add column if not exists order_date date;
do $constraint$
declare old_constraint name;
begin
  if not exists (
    select 1 from pg_constraint where conrelid='pos_private.sales'::regclass and conname='sales_order_date_camp_day'
  ) then
    select conname into old_constraint from pg_constraint
    where conrelid='pos_private.sales'::regclass and contype='c'
      and pg_get_constraintdef(oid)='CHECK (((camp_day >= 1) AND (camp_day <= 4)))';
    if old_constraint is null then raise exception 'Unrecognized sales camp-day constraint';end if;
    execute format('alter table pos_private.sales drop constraint %I',old_constraint);
    alter table pos_private.sales add constraint sales_order_date_camp_day check (
      (order_date is null and camp_day between 1 and 4) or
      (order_date is not null and camp_day=case
        when order_date between date '2026-12-23' and date '2026-12-26' then order_date-date '2026-12-22'
        else 0 end)
    );
  end if;
end;
$constraint$;

-- Retain the original checkout RPC for older clients and pending requests.
do $migration$
declare
  checkout text:=pg_get_functiondef('public.pos_checkout(text,uuid,integer,text,text,text,jsonb,integer)'::regprocedure);
  anchors text[]:=array[
    'public.pos_checkout(',
    'p_expected_total integer)',
    'p_day is null or p_day not between 1 and 4',
    '''total'',p_expected_total);',
    'total_cents,request_payload) values(',
    'sub-disc,payload);'
  ];
  replacements text[]:=array[
    'public.pos_checkout_dated(',
    'p_expected_total integer, p_order_date date)',
    $sql$p_order_date is null or p_order_date not between date '0001-01-01' and date '9999-12-31'
      or p_day is distinct from (case when p_order_date between date '2026-12-23' and date '2026-12-26'
        then p_order_date-date '2026-12-22' else 0 end)$sql$,
    '''total'',p_expected_total,''order_date'',p_order_date);',
    'total_cents,request_payload,order_date) values(',
    'sub-disc,payload,p_order_date);'
  ];
  i integer;
begin
  for i in 1..cardinality(anchors) loop
    if cardinality(string_to_array(checkout,anchors[i]))<>2 then
      raise exception 'Unrecognized checkout definition at order-date step %',i;
    end if;
    checkout:=replace(checkout,anchors[i],replacements[i]);
  end loop;
  execute checkout;
end;
$migration$;

revoke execute on function public.pos_checkout_dated(text,uuid,integer,text,text,text,jsonb,integer,date) from public,anon,authenticated;
grant execute on function public.pos_checkout_dated(text,uuid,integer,text,text,text,jsonb,integer,date) to anon,authenticated;
notify pgrst,'reload schema';
commit;
