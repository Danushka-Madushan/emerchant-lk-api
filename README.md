# eMerchantLK API

Backend for eMerchantLK merchant web/mobile clients, customer receipt portal, and service/admin dashboard.

## Runtime and architecture
- Hono routes deployed on Cloudflare Workers (Wrangler).
- PostgreSQL through Prisma; one Prisma client per API request and disconnect after response.
- OCR is delegated to the companion `bank-slip-ocr` service via `OCR_API_URL`.
- Receipt image storage is delegated to ImgBB via `IMGBB_API_KEY`.
- This platform wraps direct bank transfers; it does not receive or route customer funds.

## Local development
1. Install Node 24 and pnpm.
2. Install dependencies: `pnpm install`.
3. Copy `.dev.vars.example` to `.dev.vars` and configure the Worker environment values. Keep secrets out of source control.
4. Configure PostgreSQL and `DATABASE_URL`.
5. For a fresh development database, apply the Prisma schema with `pnpm exec prisma db push`, then generate the client with `pnpm exec prisma generate`. Some Supabase pooler URLs can produce a prepared-statement conflict with Prisma schema sync; use the SQL scripts below for an existing partial schema.
6. For the legacy partial development schema, apply `node scripts/apply-dev-migration.mjs` once, then `node scripts/apply-dev-core-schema.mjs`. Both load `.dev.vars`/`.env`, use a transaction, and never drop existing payment/receipt tables. Confirm the configured database is non-production first.
7. Run database concurrency tests with `pnpm run db:integration-test`; it creates uniquely tagged temporary merchant/payment/inventory/receipt rows and cleans them up.
8. Run route-level Worker tests with `pnpm run db:api-test`; it starts local Wrangler, exercises authenticated/public/admin API routes against the test DB, then removes its tagged fixtures. If a prior forced stop leaves test fixtures, `pnpm run db:cleanup-test` removes only `API-TEST-*` merchants and their associated test records.
9. Run `pnpm dev`; the health endpoint is `GET /health`.

For an existing PostgreSQL database, apply `prisma/buyer-trust-snapshot-migration.sql`, `prisma/ocr-verdict-outbox-migration.sql`, and `prisma/p1-notifications-dispatch-migration.sql` before deploying the corresponding Worker changes. Fresh development databases receive these structures through the Prisma schema. The legacy development schema helper includes the P0 additions; apply the P1 migration explicitly until that helper is updated.

## Environment
| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string |
| `CORS_ALLOWED_ORIGINS` | Comma-separated allowed client origins |
| `RECEIPT_PORTAL_URL` | Base URL used to generate customer checkout links |
| `OCR_API_URL` | Bank-slip OCR service base URL |
| `OCR_INTERNAL_API_KEY` | Shared secret required by the OCR service for receipt analysis, buyer-trust lookup and verdict feedback; configure the same value in Cloudflare Worker secrets and Railway OCR variables |
| `FCM_PROJECT_ID` | Firebase project ID used by the FCM HTTP v1 provider |
| `FCM_CLIENT_EMAIL` | Firebase service-account client email |
| `FCM_PRIVATE_KEY` | Firebase service-account PEM private key; Cloudflare Worker secret only, never commit it |
| `IMGBB_API_KEY` | Receipt image storage credential |

## Production domains

| Domain | Responsibility |
| --- | --- |
| `https://api.emerchantlk.app` | Cloudflare Workers backend API |
| `https://ocr-api.emerchantlk.app` | Railway OCR verification API |
| `https://payments.emerchantlk.app` | Customer receipt upload portal and payment links |
| `https://portal.emerchantlk.app` | Merchant web dashboard |
| `https://emerchantlk.app` | Public homepage and admin dashboard |

The Worker CORS allowlist must include the three browser origins that call the API: `https://emerchantlk.app`, `https://portal.emerchantlk.app`, and `https://payments.emerchantlk.app`.

For the complete endpoint-to-repository mapping, implemented frontend calls, Postman alignment notes, and remaining mobile integration gap, see [API_CLIENT_INTEGRATION_MAP.md](./API_CLIENT_INTEGRATION_MAP.md).

## Route overview
| Route | Access | Purpose |
| --- | --- | --- |
| `GET /health` | Public | API liveness |
| `/api/auth/*` | Public/login + authenticated | Merchant/admin login and session identity |
| `/api/public/payments/:paymentId` | Public | Buyer-safe payment summary and live status |
| `POST /api/public/payments/:paymentId/receipt` | Public | Upload bank-slip image, invoke OCR, persist receipt and set processing state |
| `/api/public/applications` | Public | Merchant onboarding application |
| `/api/merchant/payments` | Merchant/Admin | List and create checkout payments |
| `GET /api/merchant/payments?page=1&pageSize=50&status=PENDING&q=order` | Merchant/Admin | Filtered, paginated payment history (status/search optional) |
| `GET /api/merchant/payments/recoverable` | Merchant/Admin | Pending links older than 24h without a receipt |
| `GET /api/merchant/analytics` | Merchant/Admin | Payment counts, current pending/processing/verified LKR amounts, 30-day verified amount, and average/median time from link creation to merchant verification |
| `GET /api/merchant/analytics/daily?days=30` | Merchant/Admin | Link-created cohorts with current pending/processing amounts and verified share; verification-day event counts/amounts and conversion-time metrics; 7–90 days, Asia/Colombo |
| `/api/merchant/payments/:paymentId/verdict` | Merchant/Admin | Record merchant receipt verdict and courier data |
| `PATCH /api/merchant/payments/:paymentId/tracking` | Merchant/Admin | Update courier and tracking number for verified orders; changes are audited |
| `PATCH /api/merchant/payments/:paymentId/dispatch` | Merchant/Admin | Transition verified order to DISPATCHED then DELIVERED; auditable and ordered |
| `GET /api/merchant/payments/:paymentId/audit` | Merchant/Admin | Merchant-scoped payment lifecycle history (admin can access all) |
| `GET /api/merchant/fulfillment/export.csv` | Merchant/Admin | Download verified orders with buyer shipping and dispatch fields for courier fulfillment |
| `GET /api/merchant/fulfillment/koombiyo.csv` | Merchant/Admin | Export a Koombiyo dispatch manifest using recipient, phone, address, city, postal, order/item, COD and product-value fields (manifest, not a certified portal template) |
| `GET /api/merchant/fulfillment/labels.html` | Merchant/Admin | Generate print-ready A4 HTML labels for verified orders with shipping addresses |
| `/api/merchant/devices` | Authenticated merchant | Register or revoke an Android/iOS FCM device token; token values are never returned by the API |
| `GET /api/merchant/devices/notifications` | Authenticated merchant | Paginated merchant notification history and delivery status |
| `/api/merchant/dispatch-batches` | Merchant/Admin | Create and list immutable dispatch batches from verified, undispatched merchant orders |
| `GET /api/merchant/dispatch-batches/:batchId/manifest.csv` | Merchant/Admin | Export a batch-specific courier manifest |
| `GET /api/merchant/dispatch-batches/:batchId/labels.html` | Merchant/Admin | Open print-ready A4 QR labels; browser print supports Save as PDF |
| `POST /api/public/payments/:paymentId/report` | Public buyer | Submit a categorized payment, merchant or delivery concern for admin review |
| `GET /api/admin/risk-reports?status=OPEN` | Admin only | Review buyer-submitted concerns |
| `GET /api/admin/merchants/:id/risk-profile` | Admin only | Aggregated operational risk indicators with transparent penalties and insufficient-data handling (not a fraud/credit decision) |
| `PATCH /api/admin/risk-reports/:id` | Admin only | Mark report REVIEWED or DISMISSED; action is audited |
| `/api/merchant/inventory` | Merchant/Admin | Merchant inventory operations |
| `/api/admin/*` | Admin only | Platform overview, merchant applications, and administration |

## Core flow and safety rules
1. Merchant creates a payment/order; API returns a customer link and configured stock-hold expiry. Optional shipping fields are `buyerName`, `buyerAddress`, `buyerCity`, and `buyerPostalCode`; supplying an address requires a name and city. The merchant fulfillment CSV/label endpoints include these fields.
2. Customer follows the link, pays directly using their bank app, and uploads a receipt.
3. API validates upload size/type, computes a server-side SHA-256 image fingerprint, rejects known duplicate images, and sends the image to OCR when configured.
4. OCR findings and risk signals are stored for merchant review. OCR is advisory; it does not independently verify funds.
5. Merchant records the verdict. Public link reflects processing, verified, or rejected state; OCR never verifies payment by itself.
6. After verification, merchant records DISPATCHED and then DELIVERED in order. Courier/tracking and dispatch timestamps are visible to the buyer; address/recipient details stay merchant-side.
7. Buyers can submit categorized payment/merchant/delivery concerns. Admin reviews or dismisses them; report actions are captured in payment audit history.
8. Merchant/admin APIs enforce role checks and tenant scoping. Public endpoints return only buyer-safe fields.

## Merchant analytics semantics

`GET /api/merchant/analytics` returns current counts and current requested/outstanding amounts for PENDING and PROCESSING payments, plus current verified amount. Pending/processing amounts are not funds collected or held by eMerchantLK. The response also includes the verified amount in the trailing 30-day period and average/median conversion time measured from payment creation to the `MERCHANT_VERIFIED_PAYMENT` audit event. Currency is currently LKR and the reporting timezone is `Asia/Colombo`.

`GET /api/merchant/analytics/daily?days=30` accepts 7–90 days. `linksCreated`, `pendingAmount`, `processingAmount` and `verifiedCohortCount` are grouped by the local date the link was created; pending/processing amounts reflect each payment's current status, and `conversionRate` is the current verified share of that creation-day cohort. `verifiedAmount` and `verifiedCount` are grouped by the local date of the merchant-verification audit event. This intentionally separates creation cohorts from the day verification activity occurred. The existing `verifiedRevenue` daily field remains as a compatibility alias for `verifiedAmount`. All day boundaries are computed in `Asia/Colombo`, independent of the Worker host's UTC timezone.

## Scheduled expiry and fulfillment
- Cloudflare Cron runs every five minutes and marks pending, receipt-free payment links as `REJECTED` when their configured stock-hold expiry passes.
- The recoverable-sales endpoint currently selects pending, receipt-free links older than 24 hours and returns WhatsApp drafts only. Since the same scheduled expiry changes unsubmitted links to `REJECTED` after the configured 10–15 minute stock hold, this eligibility rule does not match the normal lifecycle. Do not reactivate expired links or send reminders automatically; recovery policy must be resolved before implementing scheduled recovery.
- Expiry does not mark bank transfers verified or decrement inventory.
- CSV export and tracking updates are merchant-tenant scoped; admins can operate across merchants.

## P1 merchant notifications

The receipt transaction inserts one `MerchantNotification` row after the receipt is stored and the payment transition to `PROCESSING` is successfully claimed. The event is unique per receipt and contains only the order identifier, safe notification text and a dashboard deep-link; it does not contain the uploaded receipt, buyer address or bank data.

Merchant users register device tokens with authenticated `POST /api/merchant/devices` using `{ platform: "ANDROID" | "IOS", token, deviceLabel? }`. A user can revoke only their own device token with `DELETE /api/merchant/devices/:deviceId`. The paginated notification history is available at `GET /api/merchant/devices/notifications`. Tokens are never included in API responses.

Cloudflare Cron retries queued events every five minutes using a two-minute lease, bounded provider requests, exponential backoff and an eight-attempt terminal failure state. FCM `UNREGISTERED` tokens are deactivated. Events with no registered devices are marked `NO_DEVICES` rather than falsely reported as delivered. FCM is implemented using the HTTP v1 API and a service-account JWT signed with WebCrypto. The Firebase service-account project ID, client email and private key must be configured in Cloudflare; credentials are not stored in the repository.

## P1 dispatch batches

A merchant can create a batch from 1–100 verified, not-yet-dispatched orders belonging to that merchant. Each batch item stores an immutable recipient/order snapshot and an opaque random scan identifier. An active-item partial unique index prevents an order from being in two active batches; completing or cancelling a batch releases those items for a future batch while preserving the old snapshots and event history.

Batch states are `OPEN → READY → DISPATCHED → COMPLETED`; an `OPEN` or `READY` batch may be cancelled. Dispatching/completing a batch updates the corresponding payment dispatch state in the same database transaction. Batch CSV manifests and A4 print layouts are generated from the stored snapshots, not current payment fields. The QR in the print layout encodes only the opaque scan identifier and is rendered through QuickChart; do not replace it with buyer or order PII. The print page invokes the browser print dialog, where the operator can choose Save as PDF. This avoids bundling a PDF renderer in the Worker.

## Current delivery tracking
See [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md) for phases, gaps, acceptance criteria, and follow-on work. API/client contract changes should be coordinated with the web dashboard, mobile POS, receipt portal, and service dashboard.

For current request fields, buyer lifecycle states, SKU inventory reservation behavior, authorization and external-service caveats, see [CLIENT_INTEGRATION_CONTRACT.md](./CLIENT_INTEGRATION_CONTRACT.md).
