# eMerchantLK API implementation status

Branch: `backend/implementation-baseline`

## Implemented in this branch

- Payment listing with pagination, status filtering, and search.
- Payment counts, conversion ratio, and last-30-day verified revenue endpoint.
- Recoverable pending links query (older than 24 hours without a receipt).
- Server-side SHA-256 receipt image duplicate detection and database uniqueness.
- OCR transaction reference normalization, duplicate checks, and database uniqueness.
- Duplicate order ID pre-check.
- Inventory create/update input bounds and tenant-scoped operations.
- Merchant-scoped courier/tracking update for verified payments.
- Verified order fulfillment CSV export (up to 1,000 rows), CSV quoting and formula-injection mitigation.
- Cloudflare Cron every five minutes marks expired pending payment links without receipts as rejected.
- README/API route documentation updated.

## Still outstanding / needs follow-up

- Actual inventory reservation/decrement/release tied to checkout line item IDs. Existing order JSON only keeps name, quantity, and price; safely adding stock locks requires coordinated client payload changes and a reservation model/migration.
- Recovery reminders/notifications (there is no notification provider configured).
- Carrier-specific CSV templates and printable PDF shipping labels.
- Trust score, abuse/report workflow, and audit trail.
- Rate limiting and automated unit/integration tests.
- Full migration and runtime testing against a non-production PostgreSQL database, plus client compatibility tests.

## Important expiry behavior

Cron currently transitions old receipt-free `PENDING` payments to `REJECTED`. It does not reserve or release inventory, and it never marks bank transfers verified. Verify product/client semantics for this transition before production deployment.
