# eMerchantLK API Client Integration Map

This document maps the endpoints in `postman/eMerchantLK.postman_collection.json` to the repositories and screens that call them. The route modules in `src/routes/` are the implementation source of truth; Postman request examples are checked against those validators before being used by a client.

## Production domains

| Domain | Service | Used by |
| --- | --- | --- |
| `https://api.emerchantlk.app` | Cloudflare Worker API | Receipt portal, merchant dashboard, homepage/admin |
| `https://ocr-api.emerchantlk.app` | Railway OCR service | API Worker only; not called directly by browser clients |
| `https://payments.emerchantlk.app` | Customer receipt portal | Buyer payment-link destination |
| `https://portal.emerchantlk.app` | Merchant dashboard | Merchant login and workspace |
| `https://emerchantlk.app` | Homepage and admin dashboard | Merchant application and admin operations |

## Endpoint ownership and client mapping

### Public / buyer endpoints

| Method and route | Backend implementation | Client integration |
| --- | --- | --- |
| `GET /health` | `src/index.ts` | Operational health checks and Postman; not part of a browser workflow. |
| `POST /api/public/applications` | `src/routes/public.ts` | `emerchant-lk-web-admin/src/lib/api.ts` — `submitApplication`; used by the homepage's Apply page. |
| `GET /api/public/payments/:paymentId` | `src/routes/public.ts` | `emerchant-lk-receipt-portal/src/lib/api.ts` — `getPaymentDetails`; loads the buyer's payment, receipt status, stock-hold expiry and delivery state. The response includes the receipt image URLs used by the processing screen. |
| `POST /api/public/payments/:paymentId/receipt` | `src/routes/public.ts` | `emerchant-lk-receipt-portal/src/lib/api.ts` — `submitReceiptToApi`; multipart fields are `image`, `sourceFileName`, `sourceFileType`, and `wasPdfConverted`. The Worker owns OCR invocation, duplicate checks, image storage and receipt persistence. Do not send client-calculated OCR scores. |
| `POST /api/public/payments/:paymentId/report` | `src/routes/public.ts` | `emerchant-lk-receipt-portal/src/lib/api.ts` — `submitPaymentReport`; the receipt page exposes a buyer concern form. Allowed categories are `PAYMENT_SUSPECTED_FRAUD`, `MERCHANT_CONCERN`, `DELIVERY_ISSUE`, and `OTHER`. Details are optional and limited to 500 characters. |

### Authentication endpoints

| Method and route | Backend implementation | Client integration |
| --- | --- | --- |
| `POST /api/auth/login` | `src/routes/auth.ts` | `emerchant-lk-web-admin/src/lib/api.ts` — `adminLogin`; `emerchant-lk-web-client/src/lib/api.ts` — `merchantLogin`. Both use the same endpoint; the admin client verifies the returned role before storing the token. |
| `GET /api/auth/me` | `src/routes/auth.ts` | Merchant client — `getMe`; admin client — `getAdminMe`. The admin dashboard checks the returned role before loading administrator data. |

### Merchant endpoints

The merchant dashboard is `emerchant-lk-web-client` (`https://portal.emerchantlk.app`). API helpers live in `src/lib/api.ts`; current page integration is in `src/pages/DashboardPage.tsx`.

| Method and route | Client helper | Dashboard use |
| --- | --- | --- |
| `GET /api/merchant/payments?page=&pageSize=&status=&q=` | `listPayments` | Payment links list and optional server-side filtering/pagination. |
| `POST /api/merchant/payments` | `createPayment` | Create payment links. The helper always sends an `items` array because the backend requires one (it may be empty). Response includes a merchant-only `buyerTrust` snapshot with `CHECKED`, `UNAVAILABLE` or `NOT_PROVIDED` status. The lookup is advisory and fail-open. |
| `POST /api/merchant/payments/:paymentId/verdict` | `submitVerdict` | Approve or reject a receipt while the payment is in `PROCESSING`. |
| `GET /api/merchant/payments/:paymentId/audit` | `getPaymentAudit` | Inspect the payment lifecycle audit events. |
| `GET /api/merchant/payments/recoverable` | `listRecoverablePayments` | Show old pending links and prepare WhatsApp recovery messages. Backend notification mode is `draft_only`; the client does not send messages automatically. |
| `GET /api/merchant/analytics` | `getMerchantAnalytics` | Payment counts, current pending/processing/verified LKR amounts, 30-day verified amount and average/median time from link creation to the merchant-verification audit event. |
| `GET /api/merchant/analytics/daily?days=` | `getDailyAnalytics` | Link-created cohorts include current pending/processing amounts and their verified share; verification-day event counts/amounts are grouped by merchant-verification day; Asia/Colombo boundaries. |
| `PATCH /api/merchant/payments/:paymentId/tracking` | `updatePaymentTracking` | Save courier and tracking details after payment verification. |
| `PATCH /api/merchant/payments/:paymentId/dispatch` | `updatePaymentDispatch` | Move a verified order through `DISPATCHED` then `DELIVERED`. The API enforces transition ordering. |
| `GET /api/merchant/fulfillment/export.csv` | `downloadFulfillmentFile("export")` | Download the general fulfillment export. |
| `GET /api/merchant/fulfillment/koombiyo.csv` | `downloadFulfillmentFile("koombiyo")` | Download the Koombiyo manifest. |
| `GET /api/merchant/fulfillment/labels.html` | `downloadFulfillmentFile("labels")` | Download print-ready shipping labels. |
| `/api/merchant/devices` | Mobile client contract (not wired yet) | Register/revoke FCM device tokens for the authenticated merchant user. Token is never returned; platform is `ANDROID` or `IOS`. |
| `GET /api/merchant/devices/notifications` | Mobile client contract (not wired yet) | Read merchant notification history/status. |
| `GET /api/merchant/dispatch-batches` | `listDispatchBatches` | List the merchant dispatch batches. |
| `POST /api/merchant/dispatch-batches` | `createDispatchBatch` | Create a batch from verified, undispatched payment IDs. |
| `PATCH /api/merchant/dispatch-batches/:batchId/status` | `updateDispatchBatchStatus` | Transition a batch through ready, dispatched, completed or cancelled. |
| `GET /api/merchant/dispatch-batches/:batchId/manifest.csv` | `downloadDispatchManifest` | Download an immutable batch manifest. |
| `GET /api/merchant/dispatch-batches/:batchId/labels.html` | `openDispatchLabels` | Open A4 print-ready QR labels; use browser Save as PDF. |
| `GET /api/merchant/inventory` | `listInventory` | Inventory list. |
| `POST /api/merchant/inventory` | `createInventoryItem` | Create an inventory item. |
| `PATCH /api/merchant/inventory/:inventoryId` | `updateInventoryItem` | Update name, price, stock quantity or active state. |
| `DELETE /api/merchant/inventory/:inventoryId` | `deleteInventoryItem` | Delete an inventory item. |

### Admin endpoints

The homepage/admin application is `emerchant-lk-web-admin` (`https://emerchantlk.app`). API helpers live in `src/lib/api.ts`; the administrator screens live in `src/pages/`.

| Method and route | Client helper | Admin use |
| --- | --- | --- |
| `GET /api/admin/overview` | `getAdminOverview` | Platform KPI cards. |
| `GET /api/admin/applications?status=` | `listApplications` | Merchant application queue. |
| `POST /api/admin/applications/:applicationId/approve` | `approveApplication` | Approve an application and provision credentials. |
| `POST /api/admin/applications/:applicationId/reject` | `rejectApplication` | Reject an application. |
| `GET /api/admin/merchants` | `listMerchants` | Provisioned merchant list. |
| `POST /api/admin/merchants` | `createMerchantAccount` | Manually provision a merchant. |
| `PATCH /api/admin/merchants/:merchantId` | `updateMerchant` | Activate/suspend a merchant or change its plan. |
| `GET /api/admin/merchants/:merchantId/risk-profile` | `getMerchantRiskProfile` | Display the operational merchant risk indicator and its explanatory caveat. It is not a fraud finding or automated suspension decision. |
| `GET /api/admin/risk-reports?status=OPEN` | `listRiskReports` | Buyer-submitted concern queue. |
| `PATCH /api/admin/risk-reports/:riskReportId` | `updateRiskReport` | Mark a report `REVIEWED` or `DISMISSED`. |

## Recoverable-sales lifecycle caveat

The current `GET /api/merchant/payments/recoverable` helper returns `draft_only` WhatsApp drafts for `PENDING` payments older than 24 hours with no receipt. The Worker Cron expires receipt-free payments after their configured 10–15 minute stock hold and changes them to `REJECTED`. This is a contract/lifecycle mismatch: ordinary unsubmitted links will no longer be PENDING after 24 hours. Do not assume this list contains active links, reactivate expired payments, or send reminders automatically. Decide whether merchant-initiated recovery should create a fresh payment link and reservation before extending this workflow.

## Server-to-server OCR integration

Browser applications must not invoke OCR directly. The receipt portal submits the file to `POST /api/public/payments/:paymentId/receipt`; the Worker calls the OCR service using `OCR_API_URL` and the server-owned payment context. Checkout creation also queries `GET /buyers/{phone}/trust`, and receipt upload refreshes the trust snapshot from the OCR response. The Worker records each merchant verdict in PostgreSQL's `OcrVerdictOutbox` in the same transaction as the payment decision, attempts delivery immediately, and retries failures from the five-minute scheduled handler with a lease and backoff. OCR treats a replay of the same verdict as already applied and rejects a conflicting verdict. Private OCR routes require the shared `OCR_INTERNAL_API_KEY` in the `X-OCR-API-Key` header; configure the same secret in Cloudflare Worker and Railway OCR variables. The OCR base URL is `https://ocr-api.emerchantlk.app` in production.

## Mobile client status

`emerchant-lk-mobile-client` is not connected to the API yet. The P1 push-notification backend contract is now ready for later wiring: register FCM tokens after authenticated login, revoke them on sign-out/token rotation, and load notification history through the merchant devices routes. No mobile repository files were changed in this pass.

Its Android entry point currently renders the Compose starter `App()`. The POS screen and repository are demo implementations; `PosScreen` is not referenced by the app entry point, and the project has no configured shared HTTP client or token/session flow.

Do not treat its local order creation or payment-link string as a real backend checkout. A separate mobile integration pass needs to implement login and token storage, `/api/auth/me`, payment/inventory requests, and server-returned payment links before those screens can be considered live.

## Postman alignment notes

- The collection's buyer report example now uses `PAYMENT_SUSPECTED_FRAUD`. The old `PAYMENT_ISSUE` value did not pass `normalizeRiskReportInput` in `src/lib/payments.ts`.
- `postman/eMerchantLK.local.postman_environment.json` intentionally keeps `baseUrl` at `http://localhost:8787`; it is the local-development environment, not the production API configuration.
- Routes listed here are present in the current Worker route modules. This map does not imply that deployment, database configuration, or external Railway/Cloudflare environment variables have been updated or verified remotely.
