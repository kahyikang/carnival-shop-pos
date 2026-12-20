-- See db/migrations/README.md for rollout and verification.
begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

create or replace function pos_private.pause_bundles_during_flash()
returns trigger language plpgsql set search_path='' as $$
begin
  if exists (
    select 1 from pos_private.products p
    where coalesce((to_jsonb(p)->>'active')::boolean,true)
      and not p.pending
      and p.flash_price_cents>=p.cost_cents
      and p.flash_price_cents<p.price_cents
  ) then
    raise exception 'Promotion not applicable: Mix & Match and Scarf bundles are paused during Flash Sale. Refresh and review the order.';
  end if;
  return new;
end;
$$;

revoke execute on function pos_private.pause_bundles_during_flash() from public,anon,authenticated;
drop trigger if exists pause_bundles_during_flash on pos_private.sales;
create trigger pause_bundles_during_flash before insert on pos_private.sales
  for each row when (new.promotion in ('mix','scarf','mix_scarf'))
  execute function pos_private.pause_bundles_during_flash();

commit;
