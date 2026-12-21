-- Add item codes confirmed from the uploaded image filenames.
-- Existing rows, stock, prices and sales are left intact.
begin;
select pg_catalog.pg_advisory_xact_lock(7420102);

with photo_codes(code,category,collection) as (values
  ('10-F01', 'Folders & posters', '2010'),
  ('10-F03', 'Folders & posters', '2010'),
  ('2017-B02', 'Badges', '2017'),
  ('2017-B03', 'Badges', '2017'),
  ('2017-MOP', 'Badges', '2017'),
  ('2018-S01', 'Scarves', '2018'),
  ('2018-S03', 'Scarves', '2018'),
  ('2018-S05', 'Scarves', '2018'),
  ('2019-B03 F', 'Sets', '2019'),
  ('2019-B03', 'Badges', '2019'),
  ('2019-B03a', 'Badges', '2019'),
  ('2019-B03b', 'Badges', '2019'),
  ('2019-B03c', 'Badges', '2019'),
  ('2019-B03d', 'Badges', '2019'),
  ('2019-B04a', 'Badges', '2019'),
  ('2019-B04b', 'Badges', '2019'),
  ('2019-B04c', 'Badges', '2019'),
  ('2019-B04d', 'Badges', '2019'),
  ('2020-B01', 'Badges', '2020'),
  ('2024-S01', 'Scarves', '2024'),
  ('2025-B02', 'Badges', '2025'),
  ('2026-B01', 'Badges', '2026'),
  ('2026-B02 SET', 'Sets', '2026'),
  ('2026-B02', 'Badges', '2026'),
  ('2026-B02a', 'Badges', '2026'),
  ('2026-B02b', 'Badges', '2026'),
  ('2026-B02c', 'Badges', '2026'),
  ('2026-B02d', 'Badges', '2026'),
  ('2026-S01', 'Scarves', '2026'),
  ('PS-01', 'Folders & posters', 'Other'),
  ('PS-02', 'Folders & posters', 'Other'),
  ('PS-03', 'Folders & posters', 'Other'),
  ('PS-04', 'Folders & posters', 'Other'),
  ('PS-05', 'Folders & posters', 'Other')
)
insert into pos_private.products(code,name,category,collection,opening_stock,stock,price_cents,cost_cents,pending,active,source)
select code,code,category,collection,0,0,null,null,true,false,'Merchandise image filename'
from photo_codes p
where not exists (select 1 from pos_private.products current_item where lower(current_item.code)=lower(p.code))
on conflict (code) do nothing;

commit;
