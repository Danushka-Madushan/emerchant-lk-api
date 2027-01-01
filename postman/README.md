# eMerchantLK Postman tests

## Import

1. In Postman, import `eMerchantLK.postman_collection.json`.
2. Import `eMerchantLK.local.postman_environment.json` and select **eMerchantLK — Local Development**.
3. Set `baseUrl` to your Worker URL (default: `http://localhost:8787`).
4. Set `adminEmail` / `adminPassword` to an existing development admin account. The collection creates the merchant application and provisions its test password during approval. Do not put production credentials in this environment.

## Run the collection in dependency order

Use **Postman Collection Runner** to run the whole collection from top to bottom. Do not run dependent requests individually unless you have already populated their required environment variables. The collection-level pre-request script skips requests whose prerequisites are missing.

1. **Health** runs first and clears IDs/tokens from the previous run.
2. **Apply as merchant** creates a fresh application (the email is timestamped for repeatable runs).
3. **Admin login → Applications → Approve application** authenticates the admin and approves that application. The approval request provisions the test merchant password used by the next step.
4. **Merchant login → Current user** runs only after approval. The collection stores separate `adminToken` and `merchantToken` values so admin authentication remains available after merchant login.
5. **Create checkout payment** runs before buyer payment lookup, receipt upload and buyer concern. The response stores `paymentId` / `orderId`.
6. **Review risk report** runs after buyer concern creates `riskReportId`.
7. Receipt approval, tracking and dispatch requests are gated on successful receipt upload and approval. Rejection examples are skipped unless you provide separate `rejectPaymentId` / `rejectApplicationId` values.
8. Inventory create/update/delete runs in order using the captured `inventoryId`.

For a receipt test, open **Upload receipt image**, select a JPEG/PNG/WebP test image in the form-data `image` field, and send it. The API requires ImgBB credentials for successful storage; OCR is optional/advisory.

## Important notes

- Use only a development/test database. Several requests create records; verdict, dispatch, delivery, merchant status, and risk-report requests mutate records.
- The admin account must already exist. The merchant account is created by applying and approving the application; the approval request uses the development-only password configured in the collection.
- The receipt upload is multipart form-data. Select the image file manually after importing; Postman cannot carry a machine-local file path between computers.
- Inventory checkout requires all order lines to have valid merchant-owned SKUs. The included checkout example intentionally uses a non-inventory order.
- Payment verdict requires a receipt and a `PROCESSING` payment. Receipt upload accepts only `PENDING` payments.
- The collection includes separate approve and reject examples. Do not run both against the same payment.
- Empty environment variables are intentional. Set credentials locally; do not commit secrets.
