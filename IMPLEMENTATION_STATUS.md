# eMerchantLK API implementation status

Branch: `backend/implementation-baseline`

## Implemented in this branch
- Payment listing with pagination, status filtering, and search.
- Payment counts, conversion ratio, and last-30-day verified revenue endpoint.
- Recoverable pending links query (older than 24 hours without a receipt).
- Server-side SHA-256 receipt image duplicate detection and database uniqueness.
- OCR transaction reference normalization, duplicate checks, and database uniqueness.
- Duplicate order ID pre-check and database unique constraint error handling.
- Inventory create/update input bounds and tenant-scoped operations.
- Optional SKU preservation in checkout item payloads for backward compatibility.
- Atomic stock reservation at checkout for order items containing SKU: merchant-owned active inventory only, conditional stock decrement, held reservation rows; database transaction rolls back order and stock together if inventory is unavailable.
- Stock reservation release and stock restoration after merchant rejection or cron expiry; reservation commitment when merchant verifies payment.
- Merchant-scoped courier/tracking update for verified payments.
- Verified order fulfillment CSV export (up to 1,000 rows), CSV quoting and formula-injection mitigation.
- Cloudflare Cron every five minutes expires pending receipt-free links and releases their held stock.
- README/API route documentation updated.
- Node 24 built-in test runner configured; six executable unit tests cover payment-link encoding/fallback and checkout item sanitization.

## Still outstanding / needs follow-up
- Clients must send inventory SKU on line items to activate stock reservation. Legacy lines without SKU remain non-reserved so existing clients don't break; coordinate payload support in POS/dashboard.
- Full checkout/receipt lifecycle integration tests against PostgreSQL, including parallel scarce-stock checkout, receipt hash/reference races, verdict idempotency, and upload/expiry races.
- Public buyer status page/client contract verification.
- Bank-specific OCR identification/parsers and OCR response contract validation.
- Recovery reminders/notifications (there is no notification provider configured).
- Carrier-specific CSV templates and printable PDF shipping labels.
- Trust score, abuse/report workflow, and audit trail.
- Rate limiting and authorization/tenant-isolation regression tests.
- Full migration and runtime testing against a non-production PostgreSQL database, plus client compatibility tests.

## Important expiry behavior
Cron transitions old receipt-free `PENDING` payments to `REJECTED` and restores inventory for held reservations. It never marks bank transfers verified. Review status naming/product semantics before production deployment.

## Validation
- `npm test`: 6/6 unit tests pass (pure utility coverage only; not route/database integration).
- `npm run typecheck`: passed.
- `npm exec prisma validate`: passed.
- Production migration, database concurrency tests, deployment and client integration remain unverified.
