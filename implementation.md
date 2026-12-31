# eMerchantLK API — Implementation Audit and Delivery Checklist

**Repository:** `emerchant-lk-api`  
**Baseline branch:** `backend/implementation-baseline`  
**Audit date:** 2026-12-31  
**Basis:** Current repository plan/status/source inspection plus the eMerchantLK FYP proposal (Feature List, page 4; workflow, pages 5–6). Statuses below describe code presence, not production certification.

## Delivery order requested

1. **P1 — Checkout and receipt workflow (work first):** checkout/payment link, 10–15 minute stock hold, public buyer lookup, receipt upload, image/reference duplicate checks, OCR and bank-specific parsing, payment processing/merchant verdict, buyer status link, expiry/release and idempotent lifecycle.
2. **P4 — Risk hardening and release readiness:** validation and upload content checks, abuse controls/rate limiting, audit trail, privacy boundaries, concurrency/idempotency tests, migrations and runtime verification.
3. **P2 — Merchant operations:** inventory/payment operations, recovery reminders, complete daily revenue trends and conversion velocity, client contract integration.
4. **P3 — Automation and fulfillment:** scheduled expiry/recovery, carrier-specific exports, A4 labels/barcodes, dispatch/tracking lifecycle.
5. **Final release gate:** client compatibility, database migration rehearsal, automated tests, typecheck/build and documented deployment runbook.

## Existing implementation baseline

| Requirement | Current code/evidence | Status / caveat |
|---|---|---|
| Hono + Cloudflare Worker + Prisma/PostgreSQL foundation | `src/index.ts`, `src/lib/prisma.ts`, `prisma/schema.prisma` | Implemented; runtime/database verification still required |
| Auth, roles and merchant tenant scoping | `src/routes/auth.ts`, `src/middleware/auth.ts`, merchant/admin routes | Implemented in routes; regression tests missing |
| Checkout creation and dynamic customer URL | `src/routes/merchant.ts`, `src/lib/payments.ts` | Implemented; client contract and edge-case tests needed |
| SKU-aware transactional stock reservation | Merchant checkout + `InventoryReservation` schema | Implemented only when line items include SKU; legacy SKU-less lines do not reserve |
| Hold expiry and stock restoration | `src/index.ts` scheduled handler | Implemented for pending orders with no receipt; review status semantics and concurrency |
| Reservation commitment on merchant verification | Merchant verdict route | Implemented; lifecycle/idempotency tests needed |
| Public payment lookup and receipt upload | `src/routes/public.ts` | Implemented; buyer-safe response and upload hardening need tests |
| Receipt image SHA-256 duplicate protection | Public upload route + unique schema field | Implemented; simultaneous duplicate request and DB migration checks outstanding |
| OCR service integration and persistence | Public upload route + receipt schema | Integration present; OCR accuracy/timeout/error handling and validation incomplete |
| OCR transaction reference normalization/duplicate check | Public upload route + unique reference field | Implemented baseline; DB validation, cross-payment behavior and concurrency tests outstanding |
| Bank-specific identification and tailored extraction | External OCR service integration | Not proven complete in API; verify OCR microservice supports proposal's bank identification/parsers (FriMi, Flash, BOC, Sampath Vishwa) |
| OCR amount/date/bank matching to checkout | Public receipt workflow | Partial/not established end-to-end; implement deterministic mismatch/risk signals without auto-verifying transfer |
| Customer link states: invoice, processing, verified, dispatched/tracking | Public payment serialization + merchant status/tracking | Partial; dispatch state and public tracking contract require completion |
| Merchant payment list/filter/search/pagination | `src/routes/merchant.ts` | Implemented; dedicated detail contract/client tests needed |
| Basic analytics and recoverable-sales query | Merchant routes | Implemented baseline; daily series and conversion velocity missing |
| Generic verified-order CSV | Merchant route | Implemented; carrier templates and output validation missing |
| Scheduled expiry | Worker scheduled handler, Cron every five minutes | Implemented; no reminder notification provider |
| Carrier-specific CSV and A4 label/barcode output | No confirmed module | Missing |
| Trust score and merchant abuse reports | No confirmed model/routes | Missing |
| Rate limiting, audit events and advanced upload hardening | No confirmed complete implementation | Missing/partial |
| Automated unit/integration/regression tests | No configured suite confirmed | Missing |
| Production migration/runtime and all-client integration verification | Not confirmed | Missing |

## P1 — Checkout and receipt workflow acceptance checklist

### Checkout and dynamic link
- [x] Checkout validates amount type/decimal precision, LKR-only currency, order ID, 10–15 minute hold range, and strict line-item count/name/quantity/price; merchant and buyer contact fields still need length/format rules.
- [ ] Prevent duplicate order creation safely at database boundary and return stable conflict response.
- [x] Generate buyer link; public payment lookup now emits a buyer-safe subset (security/client contract tests still needed).
- [ ] Require SKU-backed inventory lines where reservation is expected; clearly handle legacy/non-stock items.
- [ ] Reserve all requested quantities atomically, with merchant ownership, active item and available-stock checks.
- [x] Hold stock for configured 10–15 minutes; record expiry and reservation rows consistently (scheduled release concurrency still needs integration tests).
- [ ] Repeated requests and failures must not double-reserve or leave partial orders.

### Receipt upload and OCR
- [x] Preserve current 10 MB cap and allowed image types; API validates MIME, extension, and JPEG/PNG/WebP signature bytes (runtime tests still needed).
- [x] Hash actual bytes and make duplicate detection race-safe through unique DB constraints; Prisma unique-conflict errors return 409 (runtime/concurrent tests remain).
- [x] Persist receipt submission and OCR result when available; OCR request has a 20-second timeout and fails safely to pending manual review when unavailable (retry/job queue remains future work).
- [x] Normalize transaction references (trim whitespace, uppercase) and parse amount; exact full-length beneficiary account mismatch adds a manual-review risk signal. Bank/date parsing normalization still needs service contract validation.
- [x] Check reused transaction references across payments with database-enforced uniqueness and actionable duplicate signal (normalization and runtime test coverage remain).
- [x] Compare parseable OCR amount with checkout amount and raise a high-risk/manual-review signal on mismatch; beneficiary-account mismatch also flags manual review. Currency/bank cross-checks and automated tests remain.
- [ ] Confirm bank identification and tailored parsing are supported by the connected OCR microservice for proposal-listed banks; document any service-side gap.
- [x] Receipt submission atomically claims eligible payment state and moves it to PROCESSING; merchant queue is the existing status-filtered payment list (notification/push integration remains).

### Merchant verdict, buyer status and stock lifecycle
- [x] Merchant verification remains authoritative; OCR alone never marks funds verified.
- [x] Verdict endpoint atomically claims PROCESSING state before updating verdict/reservations; repeated/concurrent verdicts return 409 or rollback (integration tests remain).
- [x] On rejection, HELD reservation rows are conditionally transitioned to RELEASED and stock restored only when the transition succeeds.
- [x] On verification, HELD reservations conditionally transition to COMMITTED; concurrency tests remain.
- [x] Expiry without receipt conditionally releases HELD reservations once; current compatibility behavior maps expiry to REJECTED (distinct EXPIRED status still needs a migration/client decision).
- [ ] Public buyer link displays invoice/upload, processing, verified/rejected, and dispatched/tracking states with buyer-safe fields.
- [ ] Add tests for parallel checkout against scarce stock, duplicate receipt upload, reused reference, repeated verdict, expiry racing with upload/verdict, and tenant/public data access.

## Later phases

### P4 — Risk hardening and release
- [ ] Strict request schemas and consistent errors.
- [ ] Upload signature validation, limits, safe storage and OCR service resilience.
- [ ] Rate limiting/abuse protection for public lookup and upload.
- [ ] Audit events for receipt verdict, stock release/commit, tracking changes and admin actions.
- [ ] Privacy-controlled buyer risk/reporting design; no cross-merchant exposure of raw sensitive data.
- [ ] Authorization, tenant isolation, concurrency and lifecycle automated tests.
- [ ] Database migration rehearsal against non-production PostgreSQL; typecheck, build, tests and runtime smoke tests.

### P2 — Merchant operations
- [x] Inventory CRUD and tenant-scoped validation (existing baseline; regression tests needed).
- [x] Payment history pagination, status filtering and search (existing baseline).
- [x] Recoverable payment query for links older than 24 hours without receipt.
- [ ] Reminder generation/notification integration and one-click WhatsApp-friendly message contract.
- [ ] Daily revenue time series, pending vs verified funds and conversion velocity (link creation to payment/verification).
- [ ] Validate dashboard/POS API adapters and contract compatibility.

### P3 — Automation and fulfillment
- [x] Scheduled receipt-free payment expiry and stock release (existing baseline; test/review needed).
- [x] Generic verified-order CSV export (existing baseline).
- [ ] Configurable, tested Koombiyo and Prompt Xpress CSV layouts.
- [ ] Printable A4 shipping labels with customized recipient details and barcodes.
- [ ] Dispatch batch/status lifecycle and customer-facing courier tracking.
- [ ] Recovery reminder automation and operational retry/logging.

## Verification policy

A feature is **Implemented** only when source code provides it; **Partial** when a core path exists but required behavior, client contract, or edge cases are absent; **Missing** when no implementation is confirmed. “Implemented” is not equivalent to tested, migrated, deployed, or production-ready.

Do not claim completion until the checkout/receipt acceptance checklist is backed by automated tests and successful verification in this repository. Do not apply schema changes to production or deploy as part of implementation without a separate release decision.
