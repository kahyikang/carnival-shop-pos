-- Run after migrations 002 and 003. Follow the release instructions in README.md.
begin;
select pg_catalog.pg_advisory_xact_lock(7420102);
set local search_path = pg_catalog;

-- Patch only the checkout pricing expressions. Both the original and the Admin
-- checkout use these expressions, so existing stock and replay guards stay intact.
do $migration$
declare
  checkout_definition text := pg_get_functiondef(
    'public.pos_checkout(text,uuid,integer,text,text,text,jsonb,integer)'::regprocedure
  );
  old_choices constant text := '(''none'',''mix'',''scarf'',''bulk'',''flash'',''buy5'',''gacha'')';
  new_choices constant text := '(''none'',''mix'',''scarf'',''bulk'',''flash'',''buy5'',''gacha'',''mix_scarf'')';
  old_discount constant text := $old$when 'bulk' then case when sub>25000 then round(sub*0.05)::int else 0 end$old$;
  new_discount constant text := $new$when 'bulk' then 0
  when 'mix_scarf' then case when mix>=3 and scarf>=2
    then pos_private.bundle(mix,'mix')+pos_private.bundle(scarf,'scarf') else 0 end$new$;
begin
  -- Keep bulk in the legacy request whitelist so completed IDs still replay.
  if strpos(checkout_definition, new_choices)>0 and strpos(checkout_definition, new_discount)>0 then
    return;
  end if;
  if cardinality(string_to_array(checkout_definition, old_choices))<>2
    or cardinality(string_to_array(checkout_definition, old_discount))<>2 then
    raise exception 'Unrecognized checkout definition. Review it before applying migration 004.';
  end if;
  execute replace(replace(checkout_definition, old_choices, new_choices), old_discount, new_discount);
end;
$migration$;

create or replace function pos_private.bundle(n integer, kind text)
returns integer language plpgsql immutable set search_path='' as $$
declare
  savings integer[] := array_fill(0, array[n+1], array[0]);
  i integer;
begin
  for i in 1..n loop
    savings[i] := savings[i-1];
    if kind = 'mix' then
      if i >= 3 then savings[i] := greatest(savings[i], savings[i-3]+100); end if;
      if i >= 5 then savings[i] := greatest(savings[i], savings[i-5]+300); end if;
      if i >= 10 then savings[i] := greatest(savings[i], savings[i-10]+1000); end if;
    else
      if i >= 2 then savings[i] := greatest(savings[i], savings[i-2]+500); end if;
      if i >= 3 then savings[i] := greatest(savings[i], savings[i-3]+1000); end if;
    end if;
  end loop;
  return savings[n];
end;
$$;

commit;
