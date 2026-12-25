# Carnival Shop POS — GitHub Pages + Supabase

A responsive, dependency-free browser point-of-sale app for the four-day camp. It runs on phones, tablets and laptops. Shared stock and transactions live in Supabase PostgreSQL, not GitHub or a cashier's device.

- Repository: https://github.com/kahyikang/carnival-shop-pos
- Website: https://kahyikang.github.io/carnival-shop-pos/ (there is no `/docs/` suffix in the public URL).
- GitHub Pages publishes branch **`carnival-shop-pos`**, folder **`/docs`**. The repository default branch is `main`; changing `main` alone does not deploy this site.
- This development phase starts from deployed commit `ab7cdb4` on local branch `dev/promotion-checkout-reliability`. The owner has authorized publishing completed, tested updates to the existing GitHub Pages branch.
- The owner approved GitHub Pages publication of this reviewed frontend on 20 December 2026. The Admin database migration remains unapplied by this development work and needs separate approval before its merchandise controls can operate.

## Before going live
- No individual cashier accounts. Every device enters the same strong shop passphrase; cashier/counter is a label entered separately.
- A separate shared admin passphrase protects stock changes and cancellations.
- Checkout defaults to today's date in Malaysia. An order date from 23 through 26 December 2026 maps to Day 1 through Day 4. Other dates are recorded outside camp and can be filtered in Sales history. An override lasts until the next Malaysian calendar day on that browser tab. Pending checkout keeps its saved date on retry.
- The dedicated Admin page manages merchandise, activation, stock and promotion eligibility. Migration 017 lets Admin assign any free code when editing merchandise, with case-insensitive duplicate checks. Sales History, reports, and new CSV exports use the current code. Supabase preserves checkout requests for recovery and validates item identity when a code is reassigned.
- Migration 015 enables **Delete** for items added in Admin or from uploaded image filenames with zero stock and no sales or stock history. The uploaded photo is removed with the record. The audit trail and reservation of the item code are retained.
- The promotion dropdown selects and applies the best eligible promotion by default. Cashiers can choose another eligible promotion or No promotion. Manual choices stay selected while eligible. Choose Use best eligible promotion to resume automatic selection.
- Payment is recorded, **not collected or verified by the app**. Cash, DuitNow QR, Bank Transfer.
- The cashier Gacha mode records prizes already awarded. The separate **Gacha Machine** draws a prize, then the cashier records the RM5 sale and awarded item in POS.
- Requires internet for live checkout. If checkout response is interrupted or unreadable, keep the pending order and retry the same transaction ID; do not charge again. Pending requests are saved in browser local storage before being sent, including the saved basket and total. Do not clear browser data or switch browsers/URLs while a checkout is uncertain.
- Demo mode uses fictional data and device-local session storage; it is NOT shared and must not be used for actual sales.

## 1. Preview locally
Use Node.js 22 or newer. Open this project folder and start the isolated demo:

```sh
npm test
npm run start:demo
```

Then open http://127.0.0.1:8000. The demo server replaces the served configuration with an empty configuration without editing `docs/config.js`, so it cannot contact the live inventory database. It has no shop PIN and uses fictional stock. The preview serves only `docs/` and listens on this computer's loopback interface. Stop it with Ctrl+C. If port 8000 is already in use, stop the previous preview first.

On Windows PowerShell, if scripts are disabled, use `npm.cmd test` and `npm.cmd run start:demo`. No execution-policy changes are needed. `npm start` serves the unchanged configuration in `docs/config.js`; that may connect to the live database and must not be used for test sales. `?demo=1` also explicitly selects fictional demo data.

### Preview the Gacha Machine

Run `npm.cmd run start:demo` and open http://127.0.0.1:8000/gacha.html. The demo has fictional stock for all prize tiers.

In the live POS, open the shop and choose **Gacha Machine**. It opens on the same site and uses the existing shop session. A direct visit without an active session offers a link to unlock the shop first. The cashier uses the existing Gacha mode to record the awarded code and the RM5 sale separately.

After [migration 018](db/migrations/018_gacha_grand_prize.sql), the odds in both games are 0.5% for the RM80 item `10-F01`, 1% for other RM30 or RM40 Sets, 2% for scarves, 66.5% for RM6 badges, and 10% each for tattoos, wristbands and bags. Prizes require active stock, a confirmed price and a cleared pending hold. Ordinary prizes must cost RM6. The machine refreshes capsules and product photos every eight seconds while visible and idle, and rechecks stock before each draw. If stock cannot be read or a prize tier is empty, draws pause to preserve the configured odds.

The glass shows one capsule per eligible merchandise code in staggered rows. Capsule size follows the available space so each prize remains visible on smaller screens.

Select **Anywhere Door** on the Gacha page to open the door and spin the prize reel. The reel uses the same stock, draw odds and saved award as the claw. It slows over five seconds to the drawn item. In both games, badges reveal two stars, tattoos, wristbands and bags three, scarves four, and badge sets five.

After [migration 020](db/migrations/020_configurable_gacha_pool.sql), open **Admin → Gacha prize pool** to set the shared tier probabilities and the remaining quantity for each eligible prize code. Probabilities must total 100%. Set a tier to 0% to switch it off, and an item quantity to 0 to exclude it. Counts must fit current active, confirmed stock. For the initial setup, the form starts with the existing odds and current quantities for eligible items. Review them and save to activate the shared pool.

After activation, Supabase deducts one pool unit when either game awards a prize. The same draw ID recovers an interrupted result without using another unit. Within each tier, items with more available pool units are more likely to be drawn. Both games pause when any tier with positive odds runs out. The pool allocates draw opportunities. Physical stock is deducted when the cashier records the RM5 sale, so record each award promptly and keep the prize stock available for fulfilment. A sale cancellation restores inventory through the existing cashier flow. To add an awarded unit back to the pool, adjust its remaining quantity in Admin.

After [migration 021](db/migrations/021_gacha_daily_limits.sql), optionally set a **Daily limit** for any included prize code. For example, a pool quantity of 4 and a daily limit of 1 allows one award of that item per Malaysian calendar day until the four pool units are used. Both games share the cap. Admin shows awards already used today. If a tier has reached a daily cap and has no available prizes, its odds are distributed proportionally among the other tiers for the rest of the day. If every enabled tier is capped, both games wait for the next Malaysian day. A prize still requires remaining pool units and physical stock when its next daily window opens.

After [migration 022](db/migrations/022_gacha_checkout_counts.sql), completed Gacha cashier sales determine the daily count and consume pool units. Spins show a result without using stock, pool units or a daily slot. Supabase refuses checkout if another cashier used the last slot before payment was recorded. Cancelling a Gacha sale releases its daily slot and restores physical stock. Configure any pool replenishment separately in Admin.

After [migration 023](db/migrations/023_gacha_ten_roll_rounds.sql), both games offer **Play 10 · RM50** when an Admin prize pool is active. One press plays ten shorter animations in order and then shows the full prize grid. Each roll uses the eligible tier weights for that round. The ten results together fit current physical stock, pool quantities and daily caps. Cashiers record the ten shown prizes in Gacha checkout, including the quantity for repeated item codes. The round itself uses no stock or daily slots, and retrying recovers the same ten prizes.

Local browser checks cover both games, the shared Admin settings, stock failures, interrupted award recovery, depletion, fullscreen and responsive layouts.

For a database-backed Admin and cashier preview with fictional inventory:

```sh
npm ci
npm run start:local
```

Open http://127.0.0.1:8002/admin.html and use the **generated fictional** shop/admin PINs printed in that terminal. The cashier is at http://127.0.0.1:8002/. This preview runs the original SQL plus the Admin migration in its own temporary local PostgreSQL database; it never reads the live configuration or environment connection strings. Ctrl+C stops the server and removes its fictional database. Use `npm run start:local -- --port=8003` if needed. Browser-only `start:demo` does not support administrator mutations.

Admin supports search and category/collection/status filters; existing or newly typed category/year values; create/edit; separate Add Stock and Reduce Stock; and activation without deletion. Active, inactive, pending, unpriced and out-of-stock badges are independent. Clearing a pending hold requires an explicit editor change and reason. Blank price/cost stays unknown rather than becoming zero. The editor shows approved flash prices and Buy 5 Free 1 eligibility without changing their rules.

Admin records an audit label automatically when the optional change note is blank. Stock actions use positive units and the displayed product version or ask you to refresh when stock changes. Keep uncertain requests until Retry or Check outcome confirms the result. Admin tokens are kept in page memory, expire after 15 minutes without activity, and can be revoked with Lock Admin. History includes recorded before/after values, stock delta, reason, label and UTC+8 timestamps.

Open **Promotions** in Admin to view the current offers. For Flash Sale or Buy 5 Free 1, select item codes individually or select all eligible items shown, then enable them together. To end the offer, select all enabled items shown and disable them. Each item is saved separately through Supabase. If one change fails or has an uncertain outcome, the batch stops and shows how many changes were confirmed.

For all development checks after a fresh clone:

```sh
npm ci
npm run test:all
```

The frontend and preview server need no runtime dependencies. All development testing is local; no hosted Supabase test project is created or required. `test:all` runs `npm test`, `test:db` and `test:browser`. The pinned development dependencies provide an isolated PostgreSQL 17 test process. `test:db` creates a unique temporary database, loads the existing schema, creates fictional products and temporary test credentials, and removes its own temporary database after testing. It does not read live configuration, private inventory, environment connection strings or actual PINs. It does not install a system database service. On Linux, run as a normal user, not root.

`test:browser` uses an installed Chrome/Chromium in a temporary profile and blocks external browser requests. Set `POS_CHROME_PATH` if Chrome is installed elsewhere. It checks all four tabs at 1440, 768, 390 and 320 pixels, immediate promotion selection, cancellation, pending-checkout recovery, completed/cancelled reports, all four camp days, stock counts and downloaded stock/sales CSV files. CSV checks cover totals, all payment methods, quoted and multiline Unicode fields, blank unconfirmed prices, and cancelled records. Screenshots, downloaded fictional CSVs and its report are written to ignored `artifacts/browser/`.

The Admin browser suite also runs real local PostgreSQL RPCs through the isolated HTTP preview. It checks verification, merchandise and stock workflows, stale edits during cashier sales, lost success/rejection responses, same-ID recovery, deactivation, audit history, lock/expiry and all four screen widths. Its ignored screenshots and report are under `artifacts/admin-browser/`.

To test the cashier flow manually, add five sample badges. The promotion dropdown selects Mix & Match with RM3 savings and RM27 payable. Choose No promotion and change quantities to verify that the manual choice stays selected. Choose Use best eligible promotion to resume automatic selection. Only fictional demo sales should be submitted during local testing.

An uncertain checkout locks its basket and payment fields. **Retry same transaction** resubmits its saved ID and payload. **Check sales history** can confirm a completed or cancelled sale without submitting it again. A missing history entry does not prove failure and never clears the pending request. A known first-attempt SQL rejection, such as insufficient stock, confirms that no sale was recorded and unlocks the basket. After an earlier uncertain attempt, failed retries remain pending for reconciliation. Browser storage failures block new requests; restore browser storage and reload before retrying.

## 2. Existing Supabase setup
The existing live project already has its schema and stock. **Do not rerun the initial schema or stock import against it.** The Admin migration is prepared for review and has only been executed in temporary local databases. Live execution requires separate owner approval. See [the migration guide](db/migrations/README.md) for backup, preflight, application, verification and recovery steps. The separate pending-item migration remains deferred; existing holds are retained.

Use isolated local PostgreSQL and fictional demo inventory for all development tests. Do not create a separate hosted Supabase project or run test transactions against the existing inventory database. Hosted RPC transport and physical-device network behaviour are outside local test coverage and remain deferred; they are not prerequisites for local development approval.

For reference, the existing setup used `db/schema.sql` and the private one-time stock import. Do not execute those again on the live project. The sanitized `db/configure_pin.example.sql` contains placeholders only; any owner-approved PIN maintenance must use an ignored copy at `private/configure_pin.sql`. Never save actual PINs in the tracked template. Share only the shop passphrase with cashiers and keep the admin passphrase with supervisors.

The private stock file was produced from 2026 Carnival Purchase Form(2).xlsx, Stock Reference, with available = source quantity - reserved. Do not upload this file or stock.json to a public repository. Existing product rows are not overwritten if the seed SQL is accidentally run again.

## 3. Connect the frontend
The existing live connection in `docs/config.js` stays unchanged during development testing. For reference, browser configuration contains only the Project URL and **publishable** API key (or legacy anon key):
```js
window.POS_CONFIG = {
  supabaseUrl: "https://YOUR_PROJECT_REF.supabase.co",
  publishableKey: "YOUR_PUBLISHABLE_KEY"
};
```
Never place a secret/service_role key, database password, shop passphrase or admin passphrase in browser code, GitHub, or configuration committed to Git. The publishable key is intentionally public; the SQL limits access to explicitly granted RPC functions and requires a shop session for stock and sales.

## 4. Publish on GitHub Pages
The existing repository publishes branch `carnival-shop-pos`, folder `/docs`, at https://kahyikang.github.io/carnival-shop-pos/. Publish completed updates after local testing, then verify the hosted release. Changes to Pages settings or live SQL still require separate owner approval. Coordinate checkout releases that depend on a live migration with that migration.

Before preparing a local commit for review:
```sh
git branch --show-current
git status --short
git check-ignore private/stock.json private/seed_stock.sql private/configure_pin.sql
git diff
git diff --cached --name-only
```

Include `scripts/serve.mjs`, the sanitized `db/configure_pin.example.sql`, `package-lock.json`, frontend modules and tests in the reviewed change. Only the template containing placeholders belongs in Git; populated PIN scripts stay in ignored `private/`. Review the exact file list before any owner-approved push. Never stage files from a parent folder.

GitHub Pages is public. The site requires a server-validated shared passphrase to access live records; the admin passphrase is required to mutate stock or cancel sales. A shared passphrase is less accountable than individual authentication. Do not share it outside the team. Rotate it via the PIN setup SQL if needed (existing sessions are invalidated). The provided login throttle is global, so wrong attempts can temporarily lock everybody out. This is an initial operational prototype, not a professionally audited payment system.

## 5. Test before using real sales
Use fictional inventory in isolated local PostgreSQL. `npm test` checks pricing, promotion selection, checkout recovery and the preview server. `test:db` exercises the actual SQL functions with separate cashier connections; `test:browser` checks the browser workflow, reports, CSV exports and responsive layout. No hosted test project is required. Hosted testing remains deferred.
- Confirm the actual product codes, prices and available quantities.
- Test baskets of 3, 5, 8, 10 and 20 RM6 items, then add two or three eligible scarves. Confirm there is no Bulk Purchase option above RM250 and verify that manual promotion selection still works.
- Admin activates approved flash prices only after confirming cost, and selects eligible items for buy five free one.
- Run simultaneous cashier requests through separate local PostgreSQL connections for the same last unit. Only one completion should succeed; the other should get an unavailable-stock error. Never perform this test through the live Pages site.
- Simulate interrupted checkout, retry same request ID; there must be one sale only.
- Cancel a test sale using admin passphrase and verify items return exactly once.
- Confirm stock and transaction CSVs match. Reports exclude cancelled sales; exports include them with status.
- Verify stock adjustments cannot overwrite stock changed by another cashier.
- Confirm cash, QR and bank transfer records are accurate. Keep bank verification/manual refund outside POS.
- Keep the existing live database, opening stock and transaction records intact. Only the unique temporary local test database is disposable; never reseed or erase actual sales to clear test data.

## Inventory decisions requiring confirmation
- The new workbook has 111 product rows (including zero-stock and provisional items); 9,534 available units as recorded before pending holds.
- Pending blocked from sale: 10-F01 (red, zero), 10-F02 (128 coin collection folders with no price), 2023-S01 (4, red code), and 2018-F01 F / 2018-F01 SET (26 and 24). The two 2018 entries may overlap. Confirm their true separate counts and adjust both before activating. The 24 component allocations remain reserved until reconciled.
- Latest Stock Reference prices are used verbatim rather than the earlier standardized prices: e.g. 10-B00 RM10, 2011-WG1/OTR-WG1 RM10, 2019-B02 RM6. Confirm if this was intentional.
- Where source-row references matched the old original stock workbook, recorded unit cost was carried over. Other cost is unknown, including assembled sets. Reported opening cost is partial, not proof of break-even.
- Stale 'stock to confirm' notes for products already assigned updated codes are not imported a second time. Extra 2016 two loose badges remain unresolved.
- Buy 5 Free 1 is conservatively calculated for six of the same product code (five paid + one free), only when admin enables that product and recorded cost does not exceed its effective selling price. Confirm if 'same type' means category instead.
- Mix & Match covers RM6 items at three for RM17, five for RM27, or ten for RM50. Eligible RM20 scarves are two for RM35 or three for RM48 after [migration 019](db/migrations/019_scarf_three_for_48.sql). Both bundle promotions can repeat and combine on the same order for the lowest price. The bulk discount is disabled for new sales. Flash Sale, Buy 5 Free 1 and Gacha stay separate.
- Price and stock adjustments, including unblocking pending items, need a reason and admin passphrase. After the approved migration and frontend deployment, add new products through Admin with a verified unique code and initial quantity.

## Project structure
- docs/: static responsive frontend; GitHub Pages publishing folder
- db/schema.sql: SQL migrations, restricted functions, database transaction rules
- db/configure_pin.example.sql: private passphrase setup template, no real credentials
- private/seed_stock.sql and stock.json: private import for Supabase, excluded from Git
- docs/promotions.js: automatic recommendations and immediate manual selection; uses unchanged pricing.js rules
- docs/checkout.js: RPC handling, durable pending requests, same-ID retries and history reconciliation
- docs/admin.html, admin.js, admin-core.js and admin.css: dedicated server-validated merchandise management, access expiry and adjustment recovery
- db/migrations/: reviewed Admin SQL, read-only preflight/verification, recovery and application instructions
- tests/: pricing, promotion selection, checkout recovery and preview tests
- tests/database/: existing SQL tested against fictional inventory in an isolated local PostgreSQL database
- scripts/serve.mjs: local preview server and isolated demo mode (only serves docs/, no Python dependency)
- scripts/verify-browser.mjs: isolated browser regression and responsive layout checks
- scripts/local-database.mjs and local-preview.mjs: temporary PostgreSQL with fictional inventory and a loopback RPC preview
- scripts/verify-admin-browser.mjs and browser-session.mjs: real local Admin browser workflows and responsive checks

## Operational caveats
The database serializes sales and stock mutations inside transaction-scoped locks, checks stock server-side, and snapshots line prices. Client-side totals are not authoritative; the database recalculates. Synchronization uses an eight-second stock poll plus immediate refresh after checkout. No offline transactions. SQL concurrency is tested locally with separate connections; hosted transport/network behaviour remains deferred. Do not expose privileged keys. Maintain backups/export each day.

Pending recovery is tied to this browser's storage and the configured database URL. It cannot survive browser-data deletion or storage loss; an unresolved order must be reconciled by a supervisor before accepting payment again. Where supported, Web Locks coordinate checkout attempts across tabs on the same browser. Security improvements remain deferred during initial development and must be reviewed before actual camp operations.
