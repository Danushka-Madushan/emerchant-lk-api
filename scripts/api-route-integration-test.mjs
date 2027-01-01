import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { signJwt } from "../src/lib/auth.ts";

if (existsSync(".env")) process.loadEnvFile(".env");
else if (existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");
if (!process.env.DATABASE_URL || !process.env.JWT_SECRET) throw new Error("DATABASE_URL and JWT_SECRET must be configured in .env/.dev.vars.");

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4, connectionTimeoutMillis: 10000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
const tag = `API-TEST-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`.toUpperCase();
let merchantId;
let merchantUserId;
let adminUserId;
let otherMerchantId;
let paymentId;

const secret = process.env.JWT_SECRET;
const wranglerCli = fileURLToPath(import.meta.resolve("wrangler"));
const port = 8787 + Math.floor(Math.random() * 1000);
const baseUrl = `http://127.0.0.1:${port}`;
const workerProcess = spawn(process.execPath, [wranglerCli, "dev", "--local", "--port", String(port), "--ip", "127.0.0.1"], { env: process.env, stdio: "ignore", windowsHide: true });

async function waitForWorker() {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (workerProcess.exitCode !== null) throw new Error("Wrangler dev exited early before the health endpoint became available.");
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(3000) });
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Wrangler dev health endpoint did not become available within 20 seconds.");
}

async function call(path, method = "GET", token, body) {
  const response = await fetch(`${baseUrl}${path}`, { signal: AbortSignal.timeout(10000),
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => null);
  return { response, payload };
}

async function callMultipart(path, formData) {
  const response = await fetch(`${baseUrl}${path}`, { method: "POST", body: formData, signal: AbortSignal.timeout(10000) });
  const payload = await response.json().catch(() => null);
  return { response, payload };
}

try {
  await waitForWorker();
  const merchant = await prisma.merchant.create({
    data: {
      businessName: tag,
      contactName: "API Integration",
      email: `${tag.toLowerCase()}@example.invalid`,
      bankName: "Test Bank",
      accountNumber: "TEST-1234",
    },
  });
  merchantId = merchant.id;
  const merchantUser = await prisma.user.create({
    data: { email: `${tag.toLowerCase()}-merchant@example.invalid`, passwordHash: "unused-in-test", role: "MERCHANT", status: "ACTIVE", merchantId },
  });
  merchantUserId = merchantUser.id;
  const adminUser = await prisma.user.create({
    data: { email: `${tag.toLowerCase()}-admin@example.invalid`, passwordHash: "unused-in-test", role: "ADMIN", status: "ACTIVE" },
  });
  adminUserId = adminUser.id;
  const merchantToken = await signJwt({ sub: merchantUser.id, email: merchantUser.email, role: "MERCHANT", merchantId }, secret);
  const adminToken = await signJwt({ sub: adminUser.id, email: adminUser.email, role: "ADMIN", merchantId: null }, secret);
  await prisma.inventoryItem.create({ data: { merchantId, sku: tag, name: "API Test Item", unitPrice: "25.00", stockQuantity: 3 } });
  const inventoryCheck = await prisma.inventoryItem.findFirst({ where: { merchantId, sku: tag, isActive: true } });
  assert.ok(inventoryCheck, "test inventory should be visible to the merchant scope");
  console.log("Test inventory created:", inventoryCheck.id, inventoryCheck.sku, inventoryCheck.merchantId);

  const checkout = await call("/api/merchant/payments", "POST", merchantToken, {
    orderId: tag,
    amount: "25.00",
    bankName: "Test Bank",
    accountNumber: "TEST-1234",
    buyerName: "API Test Buyer",
    buyerPhone: "+94771234567",
    buyerAddress: "22 Test Avenue",
    buyerCity: "Colombo",
    buyerPostalCode: "00100",
    items: [{ sku: tag, name: "API Test Item", quantity: 1, unitPrice: 25 }],
  });
  assert.equal(checkout.response.status, 201, JSON.stringify(checkout.payload));
  paymentId = checkout.payload.payment.id;
  assert.ok(["CHECKED", "UNAVAILABLE"].includes(checkout.payload.payment.buyerTrust?.status), "checkout should return an explicit buyer-trust lookup status");
  assert.equal(typeof checkout.payload.payment.buyerTrust?.lowTrustWarning, "boolean");
  console.log("PASS: authenticated merchant checkout + stock reservation + explicit buyer-trust lookup status");

  const invalidReceipt = new FormData();
  invalidReceipt.append("image", new File([new Uint8Array([0, 1, 2, 3])], "receipt.png", { type: "image/png" }));
  const invalidUpload = await callMultipart(`/api/public/payments/${paymentId}/receipt`, invalidReceipt);
  assert.equal(invalidUpload.response.status, 415, JSON.stringify(invalidUpload.payload));
  assert.match(invalidUpload.payload.error, /content does not match/i);
  const stillPending = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
  assert.equal(stillPending.status, "PENDING", "invalid receipt bytes must not mutate payment status");
  console.log("PASS: multipart receipt signature validation rejects spoofed image and preserves payment state");

  await prisma.payment.update({ where: { id: paymentId }, data: { status: "PROCESSING" } });
  const secondReceipt = new FormData();
  secondReceipt.append("image", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "second.png", { type: "image/png" }));
  const duplicateSubmission = await callMultipart(`/api/public/payments/${paymentId}/receipt`, secondReceipt);
  assert.equal(duplicateSubmission.response.status, 409, "a payment already processing a receipt must reject a second receipt");
  await prisma.payment.update({ where: { id: paymentId }, data: { status: "PENDING" } });
  console.log("PASS: receipt endpoint rejects a second submission after receipt processing begins");


  const lookup = await call(`/api/public/payments/${paymentId}`);
  assert.equal(lookup.response.status, 200);
  assert.equal(lookup.payload.payment.buyerStatus, "INVOICE_READY");
  assert.equal("buyerAddress" in lookup.payload.payment, false, "public lookup must not expose full shipping address");
  assert.equal("buyerTrust" in lookup.payload.payment, false, "public lookup must not expose merchant-only buyer trust data");
  console.log("PASS: buyer-safe public lookup excludes shipping address and internal buyer trust data");

  const unauthenticatedMerchant = await call("/api/merchant/payments");
  assert.equal(unauthenticatedMerchant.response.status, 401, "merchant routes must reject missing credentials");
  const unauthenticatedAdmin = await call("/api/admin/overview");
  assert.equal(unauthenticatedAdmin.response.status, 401, "admin routes must reject missing credentials");
  const merchantOnAdminRoute = await call("/api/admin/risk-reports", "GET", merchantToken);
  assert.equal(merchantOnAdminRoute.response.status, 403, "merchant role must not access admin-only endpoints");
  const authorizedAdmin = await call("/api/admin/overview", "GET", adminToken);
  assert.equal(authorizedAdmin.response.status, 200, "admin token should access admin overview");
  console.log("PASS: unauthenticated and role-based route authorization matrix");

  // Exercise the complete authenticated verdict route with two simultaneous
  // decisions. A database-only claim test cannot catch route regressions.
  const verdictRacePayment = await prisma.payment.create({
    data: {
      merchantId,
      orderId: `${tag}-VERDICT-RACE`,
      merchantName: tag,
      amount: "1.00",
      bankName: "Test Bank",
      accountNumber: "TEST-1234",
      paymentLink: "http://localhost:5173/slip_upload/verdict-race",
      status: "PROCESSING",
    },
  });
  await prisma.receiptSubmission.create({
    data: { paymentId: verdictRacePayment.id, imageUrl: "https://example.invalid/test-verdict.jpg" },
  });
  const concurrentVerdicts = await Promise.all([
    call(`/api/merchant/payments/${verdictRacePayment.id}/verdict`, "POST", merchantToken, { verdict: "approved" }),
    call(`/api/merchant/payments/${verdictRacePayment.id}/verdict`, "POST", merchantToken, { verdict: "rejected_fraud" }),
  ]);
  assert.equal(concurrentVerdicts.filter((result) => result.response.status === 200).length, 1,
    "exactly one simultaneous route verdict should succeed");
  assert.equal(concurrentVerdicts.filter((result) => result.response.status === 409).length, 1,
    "the losing simultaneous route verdict should receive conflict");
  const finalVerdictPayment = await prisma.payment.findUniqueOrThrow({ where: { id: verdictRacePayment.id }, include: { receipts: true } });
  assert.equal(finalVerdictPayment.status, finalVerdictPayment.receipts[0].verdict === "approved" ? "VERIFIED" : "REJECTED");
  console.log("PASS: route-level concurrent verdict requests have exactly one winner");

  const report = await call(`/api/public/payments/${paymentId}/report`, "POST", undefined, { category: "DELIVERY_ISSUE", details: "API integration report" });
  assert.equal(report.response.status, 201);
  const adminReports = await call("/api/admin/risk-reports?status=OPEN", "GET", adminToken);
  assert.equal(adminReports.response.status, 200);
  assert.ok(adminReports.payload.reports.some((r) => r.id === report.payload.report.id));
  const review = await call(`/api/admin/risk-reports/${report.payload.report.id}`, "PATCH", adminToken, { status: "REVIEWED" });
  assert.equal(review.response.status, 200);
  const riskProfile = await call(`/api/admin/merchants/${merchantId}/risk-profile`, "GET", adminToken);
  assert.equal(riskProfile.response.status, 200);
  console.log("PASS: public concern report + admin review and merchant risk profile");

  await prisma.payment.update({ where: { id: paymentId }, data: { status: "VERIFIED" } });
  const dispatch = await call(`/api/merchant/payments/${paymentId}/dispatch`, "PATCH", merchantToken, { status: "DISPATCHED", courierName: "Test Courier", trackingNumber: "TEST-TRACK-1" });
  assert.equal(dispatch.response.status, 200, JSON.stringify(dispatch.payload));
  const delivered = await call(`/api/merchant/payments/${paymentId}/dispatch`, "PATCH", merchantToken, { status: "DELIVERED" });
  assert.equal(delivered.response.status, 200, JSON.stringify(delivered.payload));
  const buyerAfterDelivery = await call(`/api/public/payments/${paymentId}`);
  assert.equal(buyerAfterDelivery.payload.payment.buyerStatus, "DELIVERED");
  console.log("PASS: merchant dispatch/delivery and public buyer status");

  const audit = await call(`/api/merchant/payments/${paymentId}/audit`, "GET", merchantToken);
  assert.equal(audit.response.status, 200);
  const events = audit.payload.events.map((event) => event.event);
  assert.ok(events.includes("CHECKOUT_CREATED"));
  assert.ok(events.includes("ORDER_DISPATCHED"));
  assert.ok(events.includes("ORDER_DELIVERED"));
  assert.ok(events.includes("BUYER_RISK_REPORT_SUBMITTED"));
  console.log("PASS: tenant-scoped payment audit history");

  const otherMerchant = await prisma.merchant.create({
    data: { businessName: `${tag}-OTHER`, contactName: "Other Merchant", email: `${tag.toLowerCase()}-other@example.invalid`, bankName: "Test Bank", accountNumber: "TEST-5678" },
  });
  otherMerchantId = otherMerchant.id;
  const otherPayment = await prisma.payment.create({
    data: { merchantId: otherMerchantId, orderId: `${tag}-OTHER-ORDER`, merchantName: "Other", amount: "1.00", bankName: "Test Bank", accountNumber: "TEST-5678", paymentLink: "http://localhost:5173/slip_upload/other" },
  });
  const merchantList = await call("/api/merchant/payments", "GET", merchantToken);
  assert.equal(merchantList.response.status, 200);
  assert.ok(!merchantList.payload.payments.some((p) => p.id === otherPayment.id), "merchant payment list must not include another tenant");
  const crossTenantAudit = await call(`/api/merchant/payments/${otherPayment.id}/audit`, "GET", merchantToken);
  assert.equal(crossTenantAudit.response.status, 404);
  console.log("PASS: route-level merchant tenant isolation");
} finally {
  console.log("Cleanup: removing temporary API test data.");
  await pool.query("BEGIN");
  try {
    for (const merchant of [otherMerchantId, merchantId].filter(Boolean)) {
      await pool.query('DELETE FROM "InventoryReservation" WHERE "paymentId" IN (SELECT "id" FROM "Payment" WHERE "merchantId" = $1)', [merchant]);
      await pool.query('DELETE FROM "ReceiptSubmission" WHERE "paymentId" IN (SELECT "id" FROM "Payment" WHERE "merchantId" = $1)', [merchant]);
      await pool.query('DELETE FROM "PaymentRiskReport" WHERE "paymentId" IN (SELECT "id" FROM "Payment" WHERE "merchantId" = $1)', [merchant]);
      await pool.query('DELETE FROM "PaymentAuditEvent" WHERE "paymentId" IN (SELECT "id" FROM "Payment" WHERE "merchantId" = $1)', [merchant]);
      await pool.query('DELETE FROM "Payment" WHERE "merchantId" = $1', [merchant]);
    }
    if (otherMerchantId) await pool.query('DELETE FROM "Merchant" WHERE "id" = $1', [otherMerchantId]);
    if (merchantId) {
      await pool.query('DELETE FROM "InventoryItem" WHERE "merchantId" = $1', [merchantId]);
      await pool.query('DELETE FROM "User" WHERE "merchantId" = $1', [merchantId]);
      await pool.query('DELETE FROM "Merchant" WHERE "id" = $1', [merchantId]);
    }
    if (adminUserId) await pool.query('DELETE FROM "User" WHERE "id" = $1', [adminUserId]);
    await pool.query("COMMIT");
  } catch (error) {
    await pool.query("ROLLBACK").catch(() => {});
    console.error("API integration cleanup failed.", error instanceof Error ? error.message : "unknown error");
    process.exitCode = 1;
  }
  const leftovers = await pool.query('SELECT count(*)::int AS count FROM "Merchant" WHERE "businessName" LIKE \'API-TEST-%\'');
  assert.equal(leftovers.rows[0].count, 0, "API integration test merchants must be cleaned up");
  await prisma.$disconnect().catch(() => {});
  await pool.end().catch(() => {});
  workerProcess.kill("SIGKILL");
  console.log("PASS: API integration records cleaned up; stopping local Worker.");
  process.exit(process.exitCode ?? 0);
}
