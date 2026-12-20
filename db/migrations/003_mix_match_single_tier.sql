-- Apply after 002_scarf_bundle.sql and before publishing the matching checkout.
begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

create or replace function pos_private.bundle(n integer, kind text)
returns integer language plpgsql immutable set search_path='' as $$
declare
  d integer[];
  i integer;
begin
  if kind = 'mix' then
    return case when n >= 10 then 1000 when n >= 5 then 300 when n >= 3 then 100 else 0 end;
  end if;

  -- Preserve the scarf bundle calculation from migration 002.
  d := array_fill(0, array[n+1]);
  for i in 1..n loop
    d[i+1] := d[i];
    if i >= 2 then d[i+1] := greatest(d[i+1], d[i-2+1]+500); end if;
    if i >= 3 then d[i+1] := greatest(d[i+1], d[i-3+1]+1000); end if;
  end loop;
  return d[n+1];
end;
$$;
commit;
