# Carnival Shop POS — GitHub Pages + Supabase

A responsive, dependency-free browser point-of-sale app for the four-day camp. It runs on phones, tablets and laptops. Shared stock and transactions live in Supabase PostgreSQL, not GitHub or a cashier's device.

## Before going live
- No individual cashier accounts. Every device enters the same strong shop passphrase; cashier/counter is a label entered separately.
- A separate shared admin passphrase protects stock changes and cancellations.
- One promotion per basket, automatically suggested (largest eligible saving) with manual selection.
- Payment is recorded, **not collected or verified by the app**. Cash, DuitNow QR, Bank Transfer.
- Gacha mode records prizes already awarded; it does not generate prizes. The agreed distribution is 68.5% badge, 10% tattoo, 10% wristband, 10% bag, 1% scarf, 0.5% set. No gacha stacking.
- Requires internet for live checkout. If checkout response is interrupted, retry the same transaction ID; do not charge again.
- Demo mode uses fictional data and device-local session storage; it is NOT shared and must not be used for actual sales.

## 1. Preview locally
Extract the ZIP into a new project folder. In Codex, open that folder. Start a local HTTP server:

```sh
npm test
npm start
```

Then open http://127.0.0.1:8000. No dependencies need installing; only Node.js is required. The preview serves only `docs/` and listens on this computer's loopback interface. Stop it with Ctrl+C. The demo has no shop PIN; try a checkout (fictional data), reports, stock export and cancel.

On Windows PowerShell, if scripts are disabled, use `npm.cmd test` and `npm.cmd start`. No execution-policy changes are needed.

## 2. Create a dedicated Supabase project
Create a new project at https://supabase.com/dashboard. Do not use a production database for this first test.

In its SQL Editor, run these files in order (each in a separate query):
1. `db/schema.sql` (creates restricted database tables and transactional RPC functions).
2. `private/seed_stock.sql` (initialises your actual updated inventory; one-time only).
3. Copy `db/configure_pin.example.sql` to `private/configure_pin.sql` (ignored by Git), replace both placeholders with two **different strong random passphrases of 12+ characters**, and run it. Keep these values private. Share only the shop passphrase with cashiers. Keep the admin passphrase with supervisors.

The private stock file was produced from 2026 Carnival Purchase Form(2).xlsx, Stock Reference, with available = source quantity - reserved. Do not upload this file or stock.json to a public repository. Existing product rows are not overwritten if the seed SQL is accidentally run again.

## 3. Connect the frontend
In your Supabase project, copy the Project URL and **publishable** API key (or legacy anon key). Edit `docs/config.js`:
```js
window.POS_CONFIG = {
  supabaseUrl: "https://YOUR_PROJECT_REF.supabase.co",
  publishableKey: "YOUR_PUBLISHABLE_KEY"
};
```
Never place a secret/service_role key, database password, shop passphrase or admin passphrase in browser code, GitHub, or configuration committed to Git. The publishable key is intentionally public; the SQL limits access to explicitly granted RPC functions and requires a shop session for stock and sales.

## 4. Publish on GitHub Pages
Create a new GitHub repository (e.g. carnival-shop-pos). The .gitignore excludes private/; verify with git status before pushing. First run `git rev-parse --show-toplevel`: if it points to a parent folder such as Desktop, initialise a separate repository inside this project folder before staging anything. Never stage or commit the parent folder's files.

From the extracted folder:
```sh
git init
git check-ignore private/stock.json private/seed_stock.sql
git add .gitignore README.md AGENTS.md package.json docs db scripts tests
git diff --cached --name-only
git commit -m "Initial Carnival Shop POS"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/carnival-shop-pos.git
git push -u origin main
```

In GitHub repository Settings > Pages, choose **Deploy from a branch**, main, /docs, then Save. GitHub will provide your Pages URL. See https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site.

GitHub Pages is public. The site requires a server-validated shared passphrase to access live records; the admin passphrase is required to mutate stock or cancel sales. A shared passphrase is less accountable than individual authentication. Do not share it outside the team. Rotate it via the PIN setup SQL if needed (existing sessions are invalidated). The provided login throttle is global, so wrong attempts can temporarily lock everybody out. This is an initial operational prototype, not a professionally audited payment system.

## 5. Test before using real sales
Use a separate test Supabase project or a test copy of stock. `npm test` checks JavaScript pricing and the local preview server, including that private files cannot be served. Verify phone/laptop rendering, database deployment and two-device behaviour before going live; local tests do not verify the Supabase RPCs.
- Confirm the actual product codes, prices and available quantities.
- Test a RM6 basket of 3, 5, 10 and split-quantity combinations; scarves 2/3; bulk exactly RM250 and above; ensure no stacking. Choose other promotion manually.
- Admin activates approved flash prices only after confirming cost, and selects eligible items for buy five free one.
- Open the Pages link on two devices, enter the shared passphrase, select the same last unit. Only one completion should succeed; the other should get an unavailable-stock error.
- Simulate interrupted checkout, retry same request ID; there must be one sale only.
- Cancel a test sale using admin passphrase and verify items return exactly once.
- Confirm stock and transaction CSVs match. Reports exclude cancelled sales; exports include them with status.
- Verify stock adjustments cannot overwrite stock changed by another cashier.
- Confirm cash, QR and bank transfer records are accurate. Keep bank verification/manual refund outside POS.
- Use a fresh production project/database and seed clean opening stock after testing; never erase actual sales to clear demo/test data.

## Inventory decisions requiring confirmation
- The new workbook has 111 product rows (including zero-stock and provisional items); 9,534 available units as recorded before pending holds.
- Pending blocked from sale: 10-F01 (red, zero), 10-F02 (128 coin collection folders with no price), 2023-S01 (4, red code), and 2018-F01 F / 2018-F01 SET (26 and 24). The two 2018 entries may overlap. Confirm their true separate counts and adjust both before activating. The 24 component allocations remain reserved until reconciled.
- Latest Stock Reference prices are used verbatim rather than the earlier standardized prices: e.g. 10-B00 RM10, 2011-WG1/OTR-WG1 RM10, 2019-B02 RM6. Confirm if this was intentional.
- Where source-row references matched the old original stock workbook, recorded unit cost was carried over. Other cost is unknown, including assembled sets. Reported opening cost is partial, not proof of break-even.
- Stale 'stock to confirm' notes for products already assigned updated codes are not imported a second time. Extra 2016 two loose badges remain unresolved.
- Buy 5 Free 1 is conservatively calculated for six of the same product code (five paid + one free), only when admin enables that product and recorded cost does not exceed its effective selling price. Confirm if 'same type' means category instead.
- All RM6 merchandise can participate in Mix & Match; scarf bundle applies only to scarves, not T-shirts. Bulk is strictly above RM250. Flash prices follow the original plan; no below-cost flash sale.
- Price and stock adjustments, including unblocking pending items, need a reason and admin passphrase. For adding entirely new products, use a controlled SQL insert after verifying the code and quantity.

## Project structure
- docs/: static responsive frontend; GitHub Pages publishing folder
- db/schema.sql: SQL migrations, restricted functions, database transaction rules
- db/configure_pin.example.sql: private passphrase setup template, no real credentials
- private/seed_stock.sql and stock.json: private import for Supabase, excluded from Git
- tests/: pricing and local preview tests
- scripts/serve.mjs: local preview server (only serves docs/, no Python dependency)

## Operational caveats
The database serializes sales and stock mutations inside transaction-scoped locks, checks stock server-side, and snapshots line prices. Client-side totals are not authoritative; the database recalculates. Synchronization uses an eight-second stock poll plus immediate refresh after checkout. No offline transactions. The SQL and real Supabase concurrency must be verified before use. Do not expose privileged keys. Maintain backups/export each day.
