-- SANITIZED TEMPLATE ONLY. Keep placeholders in this tracked file.
-- Copy to ignored private/configure_pin.sql, then into Supabase SQL Editor.
-- Replacing PINs invalidates sessions; do not run on the live project during tests.
-- Replace both placeholders with DIFFERENT
-- strong random access passphrases (12+ characters). Never save actual PINs here.
-- Use SQL-safe characters (letters/numbers/hyphens), not a quote.
do $$
declare shop text:='REPLACE_WITH_SHOP_PIN'; admin text:='REPLACE_WITH_ADMIN_PIN';
begin
  if shop like 'REPLACE_%' or admin like 'REPLACE_%' or length(shop)<12 or length(admin)<12 or shop=admin then
    raise exception 'Choose distinct shop/admin passphrases, 12+ characters';
  end if;
  insert into pos_private.settings values(1,extensions.crypt(shop,extensions.gen_salt('bf',10)),extensions.crypt(admin,extensions.gen_salt('bf',10)))
  on conflict(id) do update set shop_hash=excluded.shop_hash,admin_hash=excluded.admin_hash;
  delete from pos_private.sessions;
end $$;
