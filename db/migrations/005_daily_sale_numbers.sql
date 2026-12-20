-- See the release and verification instructions in db/migrations/README.md.
begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

alter table pos_private.sales add column if not exists sale_number integer;

-- Number older sales, including cancellations, without rewriting their UUIDs.
-- Keep existing assigned numbers if the migration is run again.
with last_number as (
  select camp_day,max(sale_number) as last
  from pos_private.sales
  group by camp_day
), numbered as (
  select s.id,coalesce(d.last,0)+row_number() over (
    partition by s.camp_day order by s.created_at,s.id
  ) as sale_number
  from pos_private.sales s
  join last_number d using (camp_day)
  where s.sale_number is null
)
update pos_private.sales s set sale_number=n.sale_number
from numbered n where s.id=n.id;

alter table pos_private.sales alter column sale_number set not null;
create unique index if not exists sales_camp_day_sale_number
  on pos_private.sales(camp_day,sale_number);

create or replace function pos_private.assign_sale_number()
returns trigger language plpgsql set search_path='' as $$
begin
  -- Checkout uses this same lock before checking for an earlier transaction ID.
  perform pg_catalog.pg_advisory_xact_lock(7420102);
  select coalesce(max(s.sale_number),0)+1 into new.sale_number
  from pos_private.sales s where s.camp_day=new.camp_day;
  return new;
end;
$$;
revoke execute on function pos_private.assign_sale_number() from public,anon,authenticated;
drop trigger if exists assign_sale_number on pos_private.sales;
create trigger assign_sale_number before insert on pos_private.sales
  for each row execute function pos_private.assign_sale_number();

commit;
