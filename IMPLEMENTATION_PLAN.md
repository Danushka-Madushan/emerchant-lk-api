# eMerchantLK API Implementation Plan

## Scope and compatibility
The API is the shared backend for the merchant web dashboard, merchant mobile POS, customer receipt portal, and admin/service dashboard. Keep the existing Hono + Cloudflare Workers runtime, Prisma + PostgreSQL data access, current route prefixes, and client-facing response shapes compatible unless a coordinated change is needed. OCR is delegated to the existing bank-slip OCR service; the API remains responsible for workflow, persistence, fraud checks, and orchestration.

## Current baseline (workspace review)
- Existing API entrypoint, auth middleware/routes, merchant/public/admin route modules, Prisma schema, payment-link helpers, and ImgBB/OCR integrations are present.
- Current schema already models users/merchants/applications, inventory, payments, receipt submissions, payment status and stock-hold expiry.
- Clients already consume public payment lookup/receipt upload, merchant payments/inventory/auth, and admin applications/overview.
- The project proposal specifies the core buyer-to-merchant flow, 10–15 minute stock locks, receipt duplicate detection by image hash and transaction/reference ID, OCR bank/amount/reference parsing, customer-facing evolving payment state, cart recovery after 24 hours, courier CSV and A4 label PDF export, trust score, and revenue/conversion analytics.

## Delivery sequence
### P0 — Foundation and integration safety
- Document environment setup, API routes, data ownership boundaries, and client integration contracts.
- Verify health endpoint, auth/role checks, CORS, validation, error handling, Prisma lifecycle, and baseline typecheck/build.
- Preserve response shapes currently used by web, mobile, receipt portal, and service dashboard.

### P1 — Checkout and receipt workflow
- Merchant payment/order creation and dynamic public link.
- Buyer payment lookup and multipart receipt upload with type/size validation.
- Store receipt/OCR results, duplicate image/reference detection, status transitions, and merchant confirmation/rejection.
- Enforce stock-hold expiry/release semantics; make writes transaction-safe and idempotent.

### P2 — Merchant operations
- Inventory CRUD with merchant-scoped access and non-negative stock validation.
- Payment list/detail/filter and operational order status.
- Recoverable-sales query and reminders for links older than 24h with no receipt.
- Dashboard aggregates: daily revenue, payment state counts, and conversion time.

### P3 — Automation and fulfillment
- Scheduled expiry/recovery tasks (Cloudflare-compatible scheduled handler or explicit protected task endpoint).
- Courier batch export (CSV formats configurable per carrier) and printable shipping-label output.
- Courier/tracking fields and public link status/tracking response.

### P4 — Risk, hardening, and release
- Trust-score signals/merchant fraud reports with clear privacy and abuse controls.
- Rate limiting, upload hardening, audit trail, secrets/config validation, pagination, API contract docs.
- Automated tests for authorization, duplicate receipts, payment lifecycle, stock concurrency, and exports; run typecheck and tests before release.

## Acceptance criteria
- Every client can complete its currently implemented flow using documented API contracts.
- Public receipt endpoints expose only buyer-safe payment/receipt information; merchant/admin data remains role- and tenant-scoped.
- Payment status transitions and stock locks are consistent under concurrent requests and repeated calls.
- Exact duplicate images and reused OCR transaction references are detected and surfaced for manual review.
- Export and analytics endpoints return stable documented formats.
- Build/typecheck/tests pass, or outstanding environment-specific blockers are recorded.

## Implementation notes
- Build incrementally against the existing schema and frontend API adapters; avoid speculative breaking redesign.
- Use database uniqueness/transactions as the final concurrency boundary, not client-side checks.
- Never auto-mark a transfer verified solely from OCR; merchant confirmation remains authoritative.
- Keep funds peer-to-peer: this backend does not collect or route customer money.
