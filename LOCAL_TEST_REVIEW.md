# Local development review

Prepared on branch `dev/promotion-checkout-reliability`, based on deployed commit `ab7cdb4`. Includes the Admin implementation in `73e557f` and the final request-validation/documentation corrections. On 20 December 2026, the owner approved committing, pushing and publishing this reviewed frontend through the existing GitHub Pages branch. Live database migration remains separately gated and has not been performed by this development work.

## Scope

- A single promotion dropdown with automatic best savings, eligible manual choices and no promotion. Discounts apply immediately, eligible manual choices are retained, and totals update with basket changes. The separate discount approval step has been removed at the owner's request.
- Durable pending checkout records, identical IDs/payloads on retry, repeated-click protection and history reconciliation. Missing history or unreadable responses never clear an uncertain request.
- Missing preview/setup files, a sanitized PIN template, safe fictional demo mode, dependency lockfile and updated development/publishing instructions.
- A dedicated responsive Admin page with separate server-verified administrator access, 15-minute inactivity expiry, Lock Admin, merchandise creation/editing/activation, existing or new category/year values, and independent inventory status badges.
- Separate reasoned Add Stock and Reduce Stock actions, version checks against concurrent sales/edits, immutable existing item codes/opening stock, saved same-ID recovery, and server-journaled terminal outcomes. NULL costs/prices and imported pending holds remain intact.
- Audit history includes before/after values for administrator edits, quantities, reasons, labels and Malaysian timestamps. Original sale/cancellation movement rows remain visible without invented audit fields.
- Migration `db/migrations/001_admin_merchandise.sql`, read-only preflight/verification queries and a recovery script that disables new Admin access while preserving all records and inactive-item checkout protection.
- Local testing only. No hosted Supabase test project is required or created. Tests never read actual inventory, real PINs or live database connection settings.

The existing `docs/pricing.js`, `db/schema.sql` and `docs/config.js` are unchanged. The new migration has been applied only to disposable fictional local databases. Original checkout calculations and replay behavior are identical; only its availability predicate gains the authoritative active flag. No live stock reset or promotion price/eligibility change is included. The separate pending-item SQL migration remains deferred.

## Changed files

| Files | Purpose |
| --- | --- |
| `docs/admin.html`, `admin.css`, `admin.js`, `admin-core.js` | Dedicated responsive Admin page, editing/filtering, server access, stock actions, history and durable adjustment recovery |
| `docs/index.html`, `style.css`, `app.js` | Admin entry link and inactive-item availability handling while retaining the cashier workflow |
| `docs/checkout.js`, `promotions.js` | Existing checkout recovery/simple promotion work; carry journaled Admin rejections for reconciliation |
| `db/migrations/001_admin_merchandise.sql`, `.preflight.sql`, `.verify.sql`, `.recover.sql`, `db/migrations/README.md` | Additive migration, legacy RPC compatibility, authoritative validation/audit, verification and recovery |
| `scripts/local-database.mjs`, `local-preview.mjs`, `browser-session.mjs`, `verify-admin-browser.mjs` | Isolated real PostgreSQL preview and Admin browser testing |
| `tests/admin.test.js`, `tests/migration-contract.test.js`, `tests/database/admin.test.js` | New Admin and migration regression coverage |
| `package.json`, `package-lock.json`, existing setup/checkout/promotion/browser tests and scripts | Fresh-clone setup and full local test commands from the earlier development phase |
| `README.md`, `AGENTS.md`, `LOCAL_TEST_REVIEW.md` | Local preview, approval boundaries, operational instructions and results |

## Verified results

Command: `npm.cmd run test:all`

| Suite | Result | Coverage |
| --- | --- | --- |
| `npm test` | 100 passed, 0 failed | Promotion boundaries/selection, checkout recovery, duplicate clicks, preview isolation, Admin access/idle expiry/locking, statuses, NULL handling, invalid-request prevention, same-ID Admin recovery and unchanged SQL checkout calculations |
| `npm run test:db` | 72 passed, 0 failed | Original 54 tests plus 18 Admin/migration tests (including parent test): separate cashier/admin connections, stock races, atomic rejection, ID recovery, cancellation, full promotion parity, legacy compatibility, credential/data preservation, audit, expiry, verification/recovery scripts and repeatable migration |
| `npm run test:browser` | Both suites passed; 0 runtime errors | Cashier 9 check groups and Admin 12 check groups; workflows, reports, downloaded CSVs and layouts at 1440, 768, 390 and 320 pixels |

Browser external requests: **0**. The browser permits only its isolated loopback preview and local blob downloads.

The Admin browser suite uses real local PostgreSQL through the loopback RPC server. It verifies an open stale form during a separate cashier sale, interrupted committed and rejected requests, reload/re-verification and exactly-once retries, inactive checkout rejection from older sessions, cancellation restoration, audit values, lock/expiry, and pending/unpriced/out-of-stock handling. Mobile dialog save buttons remain reachable. Desktop, tablet and phone screenshots were also inspected visually. Ignored reports/screenshots are under `artifacts/browser/` and `artifacts/admin-browser/`.

Reports were checked against fictional completed and cancelled orders across all four camp days. Checks include net revenue, discounts, units sold, available stock, gacha sales, partial recorded cost and top merchandise. Cancelled orders are excluded from report totals and retained in exports.

Downloaded CSV checks include eight stock rows and five sales lines across four fictional transactions. Three completed transactions total RM62 and seven units; one cancelled transaction remains in the export. Tests verify all payment methods, one set of totals per transaction, CSV quoting, Unicode, multiline fields, formula-prefix handling and blank prices for pending unconfirmed products.

## Local use and limits

Use Node.js 22+ and an installed Chrome/Chromium. Run `npm.cmd ci` after a fresh clone, then `npm.cmd run test:all`. `POS_CHROME_PATH` can identify a nonstandard Chrome installation.

For manual fictional sales, run `npm.cmd run start:demo` and open http://127.0.0.1:8000. This serves an empty database configuration without editing the live configuration file. Do not submit test transactions using `npm start` or the published site's live configuration.

For Admin and concurrent cashier testing, run `npm.cmd run start:local` and open http://127.0.0.1:8002/admin.html. Use the generated fictional shop/admin PINs printed in that terminal; the cashier is at the same origin's root URL. Each run starts a fresh isolated database. Ctrl+C stops it and removes its fictional records. It never reads live configuration or environment database URLs. Use `-- --port=8003` if the default port is occupied.

Follow [the migration guide](db/migrations/README.md) only after separate approval to access the existing project: private backup, read-only preflight, complete transactional migration, read-only verification and reconciliation, then separate approval for frontend deployment. Do not rerun original schema/seed/PIN setup scripts. The recovery script preserves stock, historical records, credentials and inactive-item checks while revoking only new Admin access.

Hosted Supabase RPC transport and physical-device network behaviour remain deferred and are outside these local results. They are not prerequisites for local development approval. Pending recovery still depends on keeping the browser's stored data while a request is uncertain. Administrator labels are descriptive shared labels, not individual authenticated identities. Legacy movements lack some before/after/administrator data. The pre-camp security review remains deferred.

The current reviewed frontend is approved for GitHub publication. Live SQL execution and subsequent development releases still require separate owner approval. Publishing the Admin page does not install its database RPCs; its merchandise controls require the separately approved migration. Private inventory, populated PIN scripts, dependencies, downloaded CSVs and screenshots are ignored and excluded from the tracked change.

Unrelated untracked files under `img/` are left untouched and excluded from this review.
