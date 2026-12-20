# Local development review

Prepared on branch `dev/promotion-checkout-reliability`, based on deployed commit `ab7cdb4`. Changes are staged for owner review; no commit, push or deployment has been made.

## Scope

- A single promotion dropdown with automatic best savings, eligible manual choices and no promotion. Discounts apply immediately, eligible manual choices are retained, and totals update with basket changes. The separate discount approval step has been removed at the owner's request.
- Durable pending checkout records, identical IDs/payloads on retry, repeated-click protection and history reconciliation. Missing history or unreadable responses never clear an uncertain request.
- Missing preview/setup files, a sanitized PIN template, safe fictional demo mode, dependency lockfile and updated development/publishing instructions.
- Local testing only. No hosted Supabase test project is required or created. Tests never read actual inventory, real PINs or live database connection settings.

The existing `docs/pricing.js`, `db/schema.sql` and `docs/config.js` are unchanged. No live database migration, stock reset or price/eligibility change is included. The pending-item SQL migration remains deferred.

## Verified results

Command: `npm.cmd run test:all`

| Suite | Result | Coverage |
| --- | --- | --- |
| `npm test` | 84 passed, 0 failed | Existing promotion boundaries, immediate manual/automatic selection, no stacking, recovery, duplicate clicks and preview isolation |
| `npm run test:db` | 54 passed, 0 failed | Actual SQL in temporary local PostgreSQL; separate cashier connections; last-unit race; atomic insufficient-stock rejection; duplicate IDs; interrupted-response recovery; cancellation restoration; promotion rules and original sales-history snapshots |
| `npm run test:browser` | Passed; 0 runtime errors | All four tabs at 1440, 768, 390 and 320 pixels; one dropdown without an approval step, cancellation, reload recovery, reports and downloaded CSV files |

Browser external requests: **0**. The browser permits only its isolated loopback preview and local blob downloads.

Reports were checked against fictional completed and cancelled orders across all four camp days. Checks include net revenue, discounts, units sold, available stock, gacha sales, partial recorded cost and top merchandise. Cancelled orders are excluded from report totals and retained in exports.

Downloaded CSV checks include eight stock rows and five sales lines across four fictional transactions. Three completed transactions total RM62 and seven units; one cancelled transaction remains in the export. Tests verify all payment methods, one set of totals per transaction, CSV quoting, Unicode, multiline fields, formula-prefix handling and blank prices for pending unconfirmed products.

## Local use and limits

Use Node.js 22+ and an installed Chrome/Chromium. Run `npm.cmd ci` after a fresh clone, then `npm.cmd run test:all`. `POS_CHROME_PATH` can identify a nonstandard Chrome installation.

For manual fictional sales, run `npm.cmd run start:demo` and open http://127.0.0.1:8000. This serves an empty database configuration without editing the live configuration file. Do not submit test transactions using `npm start` or the published site's live configuration.

Hosted Supabase RPC transport and physical-device network behaviour remain deferred and are outside these local results. They are not prerequisites for local development approval. Pending recovery still depends on keeping the browser's stored data while a transaction is uncertain. The pre-camp security review remains deferred.

Owner approval is required before committing. Pushing, merging into the publishing branch or deploying requires separate approval. Private inventory, populated PIN scripts, dependencies, downloaded CSVs and screenshots are excluded from the staged change.

Unrelated untracked files under `img/` are left untouched and are excluded from this staged review.
