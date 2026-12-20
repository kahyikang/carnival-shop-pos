-- Apply to an existing POS database before publishing the matching checkout.
begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

-- Scarves at RM20 each: save RM5 for two or RM10 for three.
-- Keep the existing Mix & Match tiers and maximize savings for larger baskets.
create or replace function pos_private.bundle(n integer, kind text)
returns integer language plpgsql immutable set search_path='' as $$
declare
  d integer[] := array_fill(0, array[n+1]);
  i integer;
begin
  for i in 1..n loop
    d[i+1] := d[i];
    if kind = 'mix' then
      if i >= 3 then d[i+1] := greatest(d[i+1], d[i-3+1]+100); end if;
      if i >= 5 then d[i+1] := greatest(d[i+1], d[i-5+1]+300); end if;
      if i >= 10 then d[i+1] := greatest(d[i+1], d[i-10+1]+1000); end if;
    else
      if i >= 2 then d[i+1] := greatest(d[i+1], d[i-2+1]+500); end if;
      if i >= 3 then d[i+1] := greatest(d[i+1], d[i-3+1]+1000); end if;
    end if;
  end loop;
  return d[n+1];
end;
$$;
commit;
