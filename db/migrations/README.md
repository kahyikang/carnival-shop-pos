# Admin merchandise migration — approval and operation

No migration has been applied to the existing Supabase project by this development work. All execution and testing use isolated local PostgreSQL with fictional inventory. Commit/push/deployment and live SQL execution need separate owner approval.

## Files

- `001_admin_merchandise.sql`: transactional, repeatable migration after the original POS schema.
- `001_admin_merchandise.preflight.sql`: read-only inventory totals, record counts and RPC signatures.
- `001_admin_merchandise.verify.sql`: read-only post-migration checks.
- `001_admin_merchandise.recover.sql`: disable new Admin RPC access while retaining all data and inactive-item protection.

## What changes

Products gain `active` (defaults true for existing rows), `version` (starts at 1) and `updated_at`. Existing codes, metadata, quantities, opening stock, prices, costs and pending flags are not rewritten. A trigger makes existing codes and opening stock immutable and advances the version for every product update, including sales, cancellation and the legacy adjustment RPC.

Private tables hold short-lived administrator sessions, an idempotency journal, and product-change audits. The journal records terminal success or rejection, allowing lost responses to be reconciled safely. Audit rows contain before/after values, delta, reason, timestamp and shared administrator/counter label. A label is descriptive; there are no individual administrator accounts. Existing movement rows remain intact and appear in the history view; previously unrecorded before/after values or labels are shown as unavailable.

Admin login verifies the existing shop session and separate admin PIN. The admin token stays in page memory, expires after 15 minutes without activity, and is bound to its shop session. Lock Admin revokes that token. Shop logout/PIN rotation invalidates associated admin sessions through their foreign key. Neither existing PIN hash is changed by migration.

All product mutations are validated inside security-definer RPCs with a fixed search path. Anonymous/authenticated callers have no direct table mutation privileges. Stock operations require positive integer units, a reason and the expected product version. Unique IDs prevent repeated adjustments; stale forms cannot overwrite a cashier sale or another administrator's change. Existing opening stock is fixed; new products record their explicitly entered initial stock as opening stock.

Unpriced products retain NULL price/cost. Unpriced merchandise must remain pending in Admin mutations. Active and pending are independent flags: a pending or unpriced item cannot be sold even when its active flag is true. Admin activation never clears a pending hold. The editor requires a deliberate pending-checkbox change and a reason to clear a hold.

Flash and Buy 5 Free 1 keep their approved prices, eligibility and cost floors. Mix & Match, scarf, bulk and gacha retain their existing calculated rules; there are no new promotion opt-outs or stacking rules.

## Applying when separately approved

1. Review the migration, local test results and recovery file. Obtain explicit approval to execute SQL on the existing project; approval of local development or a Git commit does not grant this.
2. Identify the existing Supabase project in its dashboard. Privately back up the database and record the current frontend/deployed commit. Keep backups, results, inventory and actual PINs out of Git and chat. Choose a quiet operation window; pause real checkout/adjustment activity briefly if exact before/after count comparison is desired.
3. Run only `001_admin_merchandise.preflight.sql` in the SQL Editor. Save the results privately. Required original tables and all three legacy RPC signatures must exist. Do not run the original `schema.sql`, seed import or PIN-configuration script again.
4. Run the complete `001_admin_merchandise.sql` in one query. Its transaction serializes inventory mutations with the existing advisory lock. Any failure rolls the whole migration back; do not run isolated fragments to force it through. The final NOTIFY requests a PostgREST schema refresh.
5. Run `001_admin_merchandise.verify.sql`. Compare original inventory/record totals with preflight. Invalid quantities/versions, orphan lines, unfinished requests and missing success audits must be zero. RLS must be enabled and direct table mutation privileges false. `checkout_checks_active` and preserved legacy signatures must be true. If legitimate sales occurred between snapshots, reconcile the changed totals using recorded movements rather than resetting stock.
6. Leave the deployed frontend unchanged until its separate deployment approval. Its stock, sales, checkout, cancellation and adjustment RPC signatures still work. An older frontend may display an inactive item because it does not understand the new field; SQL rejects a new purchase regardless. Retrying an already completed sale still returns its original record, even after deactivation. Cancellation still restores inactive stock.
7. After separate frontend deployment approval, publish the reviewed frontend to the existing `carnival-shop-pos` branch `/docs` source. The existing Supabase URL/publishable key remain unchanged. Normal Admin access uses shop verification followed by the separate administrator PIN. Do not submit test transactions against actual inventory to verify deployment; all mutation tests remain local.

## Recovery

- A failed migration transaction makes no partial changes. Read the error, keep normal cashier operation on the unchanged schema, and fix/retest locally before retrying after approval.
- If the migration committed but Admin needs to be disabled, obtain approval and run `001_admin_merchandise.recover.sql`. It revokes only the new Admin RPCs and clears new admin sessions. Existing shop sessions/PINs, products, sales, movements, audit records and the inactive checkout guard remain intact. The compatible cashier endpoints remain available.
- Do not drop the new columns/tables, restore an old checkout function that ignores inactive products, rerun seed stock, or restore an earlier stock snapshot over later sales.
- To correct an inventory/metadata edit, review its audit and current version. Apply an explicitly approved compensating stock delta or metadata correction with a reason. Never replace current quantities blindly with an old before-value.
- After a fix has passed all local tests, obtain approval to reapply the main migration. Reapplying restores the Admin grants without resetting product versions, audit records, PINs or inventory. Administrators unlock again; no old admin token is revived.

## Local preview

`npm.cmd run start:local` starts a private loopback HTTP server and fresh PostgreSQL database at http://127.0.0.1:8002. The terminal prints generated fictional shop/admin PINs for that run. Open `/admin.html`; verify shop access if requested, then unlock Admin. The server uses only its own temporary database and never reads `docs/config.js` or environment connection strings. Ctrl+C stops it and removes its fictional database. `-- --port=8003` selects another port when needed.

`npm.cmd run test:all` runs the regression tests, original SQL tests, migration/compatibility tests, existing cashier browser tests and the Admin browser tests against real local PostgreSQL. Browser requests to other hosts are blocked. Artifacts under `artifacts/` are ignored by Git. Hosted Supabase transport remains outside this local test scope and deferred.

## Scarf bundle price correction

For an existing project, apply `002_scarf_bundle.sql` in the Supabase SQL Editor after approval. It replaces the bundle calculation and works with either the original checkout or the Admin migration. Existing sales keep their recorded totals, including when a cashier retries an already completed sale.

Pause checkout while applying the SQL and publishing the matching frontend. A browser and database on different versions will disagree on some scarf totals. Verify the database calculation with this read-only query, then have cashiers refresh the site before resuming:

```sql
select 4000 - pos_private.bundle(2, 'scarf') as two_scarves_sen,
       6000 - pos_private.bundle(3, 'scarf') as three_scarves_sen;
```

Expect `3500` and `5000`. Use the migration file for the live update. Fresh local databases already have the new calculation in `db/schema.sql`.

## Mix & Match single tier

Apply `003_mix_match_single_tier.sql` after migration 002. Each order receives at most one Mix & Match tier. Existing sales keep their recorded totals. Pause checkout for the SQL and matching frontend release so both use the same calculation.

Verify with this read-only query:

```sql
select qty, qty * 600 - pos_private.bundle(qty, 'mix') as payable_sen
from (values (3), (5), (8), (9), (10), (20)) as basket(qty)
order by qty;
```

Expect `1700`, `2700`, `4500`, `5100`, `5000`, and `11000` respectively.

## Repeatable Mix & Match and scarf bundles

[Migration 004](004_combined_bundles.sql) disables new Bulk Purchase discounts, enables repeatable Mix & Match tiers and adds a combined Mix & Match and scarf checkout option. The migration preserves existing sales and their original totals on retry. It changes function definitions only. Apply it last if installing or reapplying earlier migrations, since those can replace the checkout or bundle function.

1. Obtain approval to apply the migration to live Supabase. Pause checkout at every counter and resolve any uncertain checkouts before switching pricing versions.
2. Save the two previous function definitions privately using the read-only query below. The migration works with both the original checkout and the Admin checkout. If the installed pricing expressions differ from those migrations, it stops and rolls back.
3. Run the full `004_combined_bundles.sql` in the Supabase SQL Editor, then run the verification query. Do not rerun the schema, seed, or PIN scripts.
4. Publish the matching frontend. Have cashiers reload the POS before resuming sales.

```sql
select pg_get_functiondef('public.pos_checkout(text,uuid,integer,text,text,text,jsonb,integer)'::regprocedure)
       as checkout_before,
       pg_get_functiondef('pos_private.bundle(integer,text)'::regprocedure) as bundle_before;
```

```sql
select 4800 - pos_private.bundle(8, 'mix') as eight_mix_sen,
       12000 - pos_private.bundle(20, 'mix') as twenty_mix_sen,
       8800 - pos_private.bundle(8, 'mix') - pos_private.bundle(2, 'scarf') as combined_sen,
       position('mix_scarf' in definition)>0 as combined_option_installed,
       position('when ''bulk'' then 0' in definition)>0 as bulk_disabled
from (select pg_get_functiondef(
  'public.pos_checkout(text,uuid,integer,text,text,text,jsonb,integer)'::regprocedure
) as definition) checkout;
```

Expect `4400`, `10000`, `7900`, `true`, and `true`. To roll back after approval, pause checkout and resolve uncertain sales first. Restore both saved function definitions together in one transaction using `pg_advisory_xact_lock(7420102)`, then restore the matching frontend. Existing sales stay in place.

## Daily transaction codes

[Migration 005](005_daily_sale_numbers.sql) assigns a permanent number per camp day, including for existing and cancelled sales. Existing sales are numbered by creation time with UUID as the tie-breaker. Cancellation keeps the number, and retrying the same checkout keeps its UUID and number. The frontend can run before migration 005 and displays the existing IDs until the database supplies daily numbers.

After live migration approval, run the complete SQL script during a checkout pause. Use this read-only query to verify the result:

```sql
select camp_day, count(*) as sales, count(distinct sale_number) as unique_numbers,
       min(sale_number) as first_number, max(sale_number) as last_number
from pos_private.sales
group by camp_day
order by camp_day;
```

Each reported day should show equal sales and unique-number counts, with first number 1. If the frontend needs to be reverted, republish the previous frontend and leave assigned numbers in the database.

## Pause bundles during Flash Sale

[Migration 006](006_pause_bundles_during_flash.sql) pauses Mix & Match and Scarf bundles for new sales when an active, confirmed product has an enabled Flash Sale price. Bundles resume when all such flash prices are disabled, including any still enabled on sold-out items. A Flash Sale order uses the flash price for every eligible item in the basket. Regular prices apply to the remaining items when Flash Sale is selected. Buy 5 Free 1 and Gacha remain separate.

After approval, pause checkout, resolve uncertain orders, run migration 006, then deploy the matching frontend and reload cashier devices. Verify that the trigger is enabled with:

```sql
select tgname, tgenabled
from pg_trigger
where tgrelid = 'pos_private.sales'::regclass
  and tgname = 'pause_bundles_during_flash';
```

Expect one row with `tgenabled = 'O'`. Completed checkouts keep their original receipts and remain retryable. To revert, pause checkout and remove the `pause_bundles_during_flash` trigger from `pos_private.sales` with separate approval, then restore the matching frontend.

## Configurable Flash Sale

[Migration 007](007_configurable_flash_campaign.sql) requires the Admin schema and follows migration 006. It separates eligible item settings from the active offer. Admins select either **Flash Sale prices** or **Buy X Free Y**, then apply that offer. **End Flash Sale** restores Mix & Match and Scarf bundles. Existing active flash prices start in Flash Sale prices mode. Otherwise the campaign starts off.

Buy X Free Y uses complete groups of the same item code and keeps the effective price at or above confirmed cost. The chosen quantities are stored on each completed Buy X Free Y sale. Historical receipts and retries keep their recorded values.

Pause checkout and resolve uncertain requests before running the migration. Save the installed definitions of `public.pos_checkout(text,uuid,integer,text,text,text,jsonb,integer)` and `pos_private.validate_merchandise(pos_private.products)` with `pg_get_functiondef` before the change. After approval, run the full migration, verify the settings row below, deploy the matching frontend and reload cashier devices.

```sql
select mode,buy_quantity,free_quantity,version from pos_private.flash_campaign;
```

Expect one row with `buy_quantity = 5` and `free_quantity = 1` before any administrator changes. If rollback is needed, pause checkout and obtain approval before removing the `enforce_flash_campaign` trigger, restoring the saved functions, reapplying migration 006, and restoring the previous frontend. Retain the sales columns and data.

## Custom Flash Sale prices and eligible bundles in the same basket

[Migration 008](008_flexible_flash_and_bundles.sql) follows migration 007. Admin can set any positive special price below the regular selling price for active, priced merchandise. Flash prices and Buy X Free Y can apply below cost or to merchandise with unrecorded cost. Pending holds remain enforced by checkout.

Mix & Match and Scarf bundles use only item codes outside the active special offer. An item code enrolled in Buy X Free Y stays outside both bundle pools, even when the basket has too few units of that code for a free unit. Completed sales keep the original promotion and total on retry.

Pause checkout and resolve uncertain requests before release. Save the installed definitions of checkout, merchandise validation, `pos_private.buy_free_eligible(integer,integer)`, `pos_private.enforce_flash_campaign()`, and the product flash-price constraint before applying the approved migration. Run the script as one transaction, publish the matching frontend, then reload cashier devices. To roll back with approval, pause checkout and review any special prices with unknown or higher costs before restoring the saved database rules and the previous frontend. Keep all sales and stock data.

Verify the new check constraint and the checkout function without recording a sale:

```sql
select exists (
  select 1 from pg_constraint
  where conrelid='pos_private.products'::regclass
    and conname='products_flash_price_below_regular' and convalidated
) as custom_prices_enabled,
position('flash_mix_scarf' in pg_get_functiondef(
  'public.pos_checkout(text,uuid,integer,text,text,text,jsonb,integer)'::regprocedure
))>0 as mixed_offers_enabled;
```

## Per-item Buy X Free Y

[Migration 009](009_per_item_buy_free.sql) follows migration 008. It adds optional buy and free quantities per item. Existing participating items use the campaign defaults until a pair is saved from the item editor. New sales record the actual offer for each discounted item code, even when the same basket uses different quantities.

After approval, pause checkout, resolve uncertain requests and run the full migration. Publish the matching frontend after the SQL succeeds. The following read-only check should return one enabled trigger:

```sql
select tgname, tgenabled from pg_trigger
where tgrelid='pos_private.sales'::regclass and tgname='snapshot_item_buy_free';
```

Before applying the script, save the current checkout and Admin merchandise mutation definitions with `pg_get_functiondef`. To roll back with approval, pause checkout, restore those functions and the previous frontend, and remove the `snapshot_item_buy_free` trigger. Keep the sales snapshots and product quantities.

## Merchandise images and new item codes

[Migration 010](010_merchandise_photos.sql) follows migration 009. It adds one uploaded JPEG per product. The Admin create or edit operation saves the photo with the merchandise record, with the same administrator verification and version checks. The authenticated photo RPC reads one JPEG when needed. Stock and sales responses carry no image bytes. The frontend falls back to the published item photo until an uploaded photo is available.

[Migration 011](011_merchandise_photo_codes.sql) adds the confirmed photo codes as inactive, pending records with zero opening and current stock, a blank selling price and unknown cost. Existing codes are skipped, including case-insensitive matches. Front-view photos and cabinet artwork do not create duplicate merchandise records.

After approval, save the existing Admin mutation function definition with `pg_get_functiondef`, then run migration 010 and 011 in order. Publish the matching frontend after both succeed. In Admin, set the selling price, clear the pending hold, add stock and activate each new item when ready. Use **Item image** in Add or Edit merchandise to save a new JPEG, PNG or WebP file. The browser optimizes the upload as a JPEG.

Verify without making a sale:

```sql
select to_regprocedure('public.pos_item_photo(text,text)') is not null as photos_enabled;
select code, stock, price_cents, pending, active
from pos_private.products where source = 'Merchandise image filename'
order by code;
```

To roll back the frontend, republish the previous release. If a database rollback is separately approved, restore the saved Admin function definition. Keep the photo table and any inventory records already created.

## Stock quantity in Edit merchandise

[Migration 012](012_edit_merchandise_stock.sql) follows migration 010 and enables an absolute stock quantity in the Admin edit request. Product edits and their stock changes commit together. Checkout can invalidate a stale edit, retries keep the original request ID, and the existing movement and audit history record the difference. Imported opening stock stays unchanged.

After approval, save the current Admin mutation definition with `pg_get_functiondef`, then run the full migration and publish the matching frontend. To roll back with approval, restore that saved function and the previous frontend. Keep all stock adjustments and audit records.

## Order dates outside the camp

[Migration 013](013_order_dates.sql) records the selected order date separately from the transaction timestamp. Dates from 23 through 26 December 2026 retain their existing camp-day numbers. Other dates appear under **Outside camp dates** in Sales history and use the `CS-00` sequence. Pending requests from prior releases can still use the original checkout RPC.

After approval, pause checkout, resolve uncertain transactions, and run the full migration before publishing the matching frontend. Verify the dated RPC without creating a live sale:

```sql
select to_regprocedure(
  'public.pos_checkout_dated(text,uuid,integer,text,text,text,jsonb,integer,date)'
) is not null as dated_checkout_enabled;
```

If the frontend needs to be reverted, switch to the previous frontend only after resolving dated pending checkouts. Keep the date column, dated RPC and saved transactions.

## Edit merchandise item codes

[Migration 014](014_edit_merchandise_code.sql) follows migration 013. It enables **Admin → Edit → Item code**. Supabase checks for case-insensitive duplicates across active and inactive merchandise. A retired code stays reserved so a stale checkout cannot buy a different item with that code. Sale receipts and exports keep the code recorded at checkout. Cancellation restores stock to the current code. Photos, promotion settings and inventory history follow the merchandise.

After approval, take a database backup and apply the full script in Supabase SQL Editor during a quiet period. Pause checkout and resolve pending sales or unrecorded Gacha awards before changing a code. Cashiers should refresh and re-add the renamed item to any unsubmitted basket. Saved checkout retries keep their original request.

Verify without changing merchandise or creating sales:

```sql
select to_regclass('pos_private.retired_item_codes') is not null as code_edit_schema,
  position('original_code=r.original_code' in pg_get_functiondef(
    'public.pos_admin_mutate(text,text,uuid,text,text,bigint,jsonb,text)'::regprocedure
  )) > 0 as code_edit_enabled;
select conrelid::regclass as linked_table, convalidated, confupdtype
from pg_constraint where confrelid='pos_private.products'::regclass and contype='f';
```

Expect both values to be true, and the sale lines, movements, product changes and product photos links to be validated with update type `c` (cascade). If the script fails, its transaction rolls back. If the editor needs to be disabled after a successful migration, republish the previous Admin page while keeping the updated database, receipt snapshots and current product codes for cancellation and audit history.

## Delete unused merchandise records

[Migration 015](015_delete_unused_merchandise.sql) follows migration 014. It enables **Delete** in Admin for merchandise added in Admin or by image filename import that has zero opening stock, zero on-hand stock and no sales or stock movements. Items with stock or history can be deactivated. Confirmed deletion removes the record and any JPEG uploaded through Admin. The audit entries remain visible in **Inventory history**, and the deleted item code stays reserved.

After approval, take a backup and apply the full script in Supabase SQL Editor. Refresh Admin to see Delete on eligible items. Verify without deleting any live merchandise:

```sql
select to_regprocedure('pos_private.can_delete_merchandise(pos_private.products)') is not null as delete_check_exists,
  position('pos_private.can_delete_merchandise(r)' in pg_get_functiondef(
    'public.pos_admin_mutate(text,text,uuid,text,text,bigint,jsonb,text)'::regprocedure
  )) > 0 as delete_mutation_enabled;
```

Expect both values to be true. A failed migration rolls back. To disable deletion after a successful migration, with separate approval restore the pre-migration Admin mutation and inventory list function definitions. Keep the updated audit history and reserved codes. Recover deleted merchandise or photos from a backup to a separate database for review.

If an earlier copy failed with `Unrecognized Admin mutation at merchandise deletion step 3`, rerun the full updated 015 script in a fresh SQL Editor tab. The updated script locates the merchandise field validation independently of stock action formatting.

## Restore an item's original code

[Migration 016](016_restore_original_item_code.sql) lets Admin restore a merchandise record's own original code if no other record currently uses it. Retired codes remain reserved against other records, and deleted merchandise stays deleted. The script updates the Admin function without renaming any products. After approval, run it in Supabase SQL Editor, then use **Admin → Edit → Item code** to save the original code. Past receipts retain their recorded codes.

## Reuse free item codes and update sales records

[Migration 017](017_reuse_item_codes.sql) follows migration 016. In **Admin → Edit → Item code**, any code that has no current merchandise record can be used, including a code used by a different item in the past. Duplicate checks include inactive products and ignore letter case. Sales History, reports, and fresh CSV exports use each item's current code for old and new sales. The original checkout request, totals, and the Admin audit trail remain available for recovery and review. The script itself performs no renames.

After approval, take a backup and publish the matching frontend. Complete any open checkout or unrecorded Gacha award before enabling code reuse. Apply the full script in Supabase SQL Editor and refresh open cashier, Admin and Gacha tabs. Older tabs can still recover confirmed sales, but code-only requests for reused codes are rejected. Use the existing frontend for tests only with the fictional local database.

Verify without writing any live records:

```sql
select to_regclass('pos_private.products_product_id_idx') is not null as item_identity_ready,
  exists(select 1 from pg_trigger where tgrelid='pos_private.sales'::regclass
    and tgname='guard_sale_product_identity' and tgenabled='O') as checkout_guard_enabled;
```

Expect both values to be true. A migration error rolls back the transaction. If code reuse must be paused after deployment, stop renames and keep the checkout guard, item identities, and existing sales records. Restoring the old frontend alone leaves old tabs unable to sell reassigned codes.

## Grand Prize and revised Gacha odds

[Migration 018](018_gacha_grand_prize.sql) follows migration 017. It lets both checkout endpoints record `10-F01` as an awarded prize when its selling price is RM80, even if it is categorized outside Sets. Stock, prices, and existing sale records require no data updates from this script. The new frontend uses the existing odds until Supabase reports support for the new tiers.

After approval, verify `10-F01` is the intended set, has a selling price of RM80 and is active, in stock and cleared for sale. Apply the full script in Supabase SQL Editor, then refresh open Gacha and POS tabs. If the item or any other required tier is unavailable, draws pause rather than redistributing its odds. Previously awarded prizes can still be recorded through the existing workflow.

## Three scarves for RM48

[Migration 019](019_scarf_three_for_48.sql) updates the three-scarf bundle for eligible RM20 scarves. The two-scarf bundle remains RM35. The checkout reads the current three-scarf price from Supabase, and existing completed sales retain their totals. Apply the full script in Supabase SQL Editor after approval, then refresh the cashier tabs.

## 020 · Shared Gacha prize pool

[Migration 020](020_configurable_gacha_pool.sql) follows migration 019. It adds administrator-verified pool settings, an audit log and a same-ID draw record shared by both games. Existing odds continue until an administrator saves a pool. Checkout continues recording a separate RM5 sale.

1. Pause draws and record outstanding awards. Use the existing database backup procedure. Save the stock RPC definition privately with `select pg_get_functiondef('public.pos_stock(text)'::regprocedure);`.
2. After owner approval, run the full migration in Supabase SQL Editor. Use the read-only queries below to verify installation. Open **Admin → Gacha prize pool**, review the initial odds and remaining units, and save the approved pool. Refresh every open game tab before resuming draws.
3. Verify both games display currently available prizes from the same pool. Use the local preview for trial draws.

```sql
select to_regprocedure('public.pos_gacha_pool(text)') as pool_read,
       to_regprocedure('public.pos_gacha_draw(text,uuid)') as draw_rpc,
       to_regprocedure('public.pos_admin_save_gacha_pool(text,text,uuid,bigint,jsonb,jsonb,text)') as admin_save;
select version, odds from pos_private.gacha_settings;
select p.code, i.remaining, p.stock
from pos_private.gacha_pool_items i join pos_private.products p using (product_id)
order by p.code;
```

For recovery, pause the games and resolve any interrupted draw on its original tab first. To resume with the pre-migration odds, restore the saved `pos_stock` function definition and run `notify pgrst,'reload schema';`, then refresh every game tab. Retain the new tables so pool quantities, changes and draw records remain available for reconciliation. Reapplying the migration restores the pool capability and retains the saved pool.

## 021 · Daily prize limits

[Migration 021](021_gacha_daily_limits.sql) requires migration 020. It uses the existing award log, including awards recorded earlier on the same Malaysian calendar day. Existing prizes start without a cap and retain their remaining quantities. No sales or stock records are changed.

1. After owner approval, apply the full script in Supabase SQL Editor and reload Admin and both game tabs.
2. Open **Admin → Gacha prize pool**, enter a positive **Daily limit** beside each prize you want to cap, and save. A blank field means no cap.
3. Verify that the fields and today's award counts appear in Admin. The read-only query below shows stored limits and quantities. Test awards only in the local preview.

```sql
select p.code, i.remaining, i.daily_limit
from pos_private.gacha_pool_items i join pos_private.products p using (product_id)
order by p.code;
```

To remove a cap, clear that item's Daily limit and save. The award log and remaining pool quantities are retained. If recovering by reapplying migration 020, reapply 021 afterwards to restore daily enforcement before resuming draws.

## 022 · Count Gacha checkouts

[Migration 022](022_gacha_checkout_counts.sql) requires migration 021. After approval, run the full script in Supabase SQL Editor and refresh the cashier, Admin and game tabs. Admin displays **Checked out today**. This sums completed Gacha sale quantities by the recorded checkout time in Malaysia, including any earlier qualifying sales from today. Existing draw history and pool balances are preserved. Prior spins, including manually logged draws, are excluded from the daily count. Review any pool quantities reduced by earlier accidental spins and correct them in Admin as needed.

Checkout enforces the configured pool quantities and daily limits in the same transaction as the sale. A rejected checkout leaves the pool and stock unchanged. A cancelled sale releases its daily slot and restores stock, and any pool replenishment is managed separately.

Verify installation without making a live sale:

```sql
select item->>'code' as code, item->>'awarded_today' as checked_out_today,
       item->>'daily_limit' as daily_limit, item->>'remaining' as pool_remaining
from jsonb_array_elements(pos_private.gacha_snapshot(true)->'items') item
where item->>'code'='10-F01';
```

To recover the 021 behavior, pause the games and checkouts, drop trigger `debit_gacha_pool_on_checkout` from `pos_private.sale_lines` and reapply migration 021 before reopening. This retains all existing sales, draws and pool balances.

## 023 · Ten-roll Gacha rounds

[Migration 023](023_gacha_ten_roll_rounds.sql) requires migration 022. After approval, run it in Supabase SQL Editor and refresh both game tabs. **Play 10 · RM50** appears with an active Admin prize pool. A round returns ten results together or reports that ten prizes are unavailable. The round enforces available quantities and caps within its ten results while allowing checkout to remain the point at which the prize quantities are consumed. The journal stores the entire result under one retry ID.

Verify with `select to_regprocedure('public.pos_gacha_draw_round(text,uuid)');`. Use the local preview for trial rounds. To hide new rounds during recovery, restore the `pos_gacha_pool` definition from migration 020, which omits the ten-roll capability flag. Existing pending rounds can still be recovered.
