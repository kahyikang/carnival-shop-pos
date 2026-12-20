-- OWNER APPROVAL REQUIRED. Disable only the new Admin feature without discarding
-- product data/audits or weakening the inactive-item checkout protection.
-- This does not revert any approved administrator inventory/price edits.
begin;
select pg_advisory_xact_lock(7420102);
delete from pos_private.admin_sessions;
revoke execute on function public.pos_admin_login(text,text,text),public.pos_admin_keepalive(text,text),public.pos_admin_logout(text,text),
  public.pos_admin_products(text,text),public.pos_admin_mutate(text,text,uuid,text,text,bigint,jsonb,text),
  public.pos_admin_request(text,text,uuid),public.pos_admin_history(text,text,text,integer,integer) from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
