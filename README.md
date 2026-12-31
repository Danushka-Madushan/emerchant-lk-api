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
5. Apply the Prisma schema to your development database with `pnpm exec prisma db push`, then generate the client with `pnpm exec prisma generate`.
6. Run `pnpm dev`; the health endpoint is `GET /health`.

## Environment
| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string |
| `CORS_ALLOWED_ORIGINS` | Comma-separated allowed client origins |
| `RECEIPT_PORTAL_URL` | Base URL used to generate customer checkout links |
| `OCR_API_URL` | Optional bank-slip OCR service base URL |
| `IMGBB_API_KEY` | Receipt image storage credential |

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
| `GET /api/merchant/analytics` | Merchant/Admin | Payment counts, conversion ratio, and last-30-day verified revenue |
| `/api/merchant/payments/:paymentId/verdict` | Merchant/Admin | Record merchant receipt verdict and courier data |
| `PATCH /api/merchant/payments/:paymentId/tracking` | Merchant/Admin | Update courier and tracking number for verified orders |
| `GET /api/merchant/fulfillment/export.csv` | Merchant/Admin | Download up to 1,000 verified orders for courier/fulfillment |
| `/api/merchant/inventory` | Merchant/Admin | Merchant inventory operations |
| `/api/admin/*` | Admin only | Platform overview, merchant applications, and administration |

## Core flow and safety rules
1. Merchant creates a payment/order; API returns a customer link and configured stock-hold expiry.
2. Customer follows the link, pays directly using their bank app, and uploads a receipt.
3. API validates upload size/type, computes a server-side SHA-256 image fingerprint, rejects known duplicate images, and sends the image to OCR when configured.
4. OCR findings and risk signals are stored for merchant review. OCR is advisory; it does not independently verify funds.
5. Merchant records the verdict. Public link reflects processing, verified, or rejected state.
6. Merchant/admin APIs enforce role checks and tenant scoping. Public endpoints must return only buyer-safe fields.

## Scheduled expiry and fulfillment
- Cloudflare Cron runs every five minutes and marks pending, receipt-free payment links as `REJECTED` when their configured stock-hold expiry passes.
- Expiry does not mark bank transfers verified or decrement inventory.
- CSV export and tracking updates are merchant-tenant scoped; admins can operate across merchants.

## Current delivery tracking
See [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md) for phases, gaps, acceptance criteria, and follow-on work. API/client contract changes should be coordinated with the web dashboard, mobile POS, receipt portal, and service dashboard.
