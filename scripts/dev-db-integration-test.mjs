import { existsSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import assert from "node:assert/strict";

if (existsSync(".env")) process.loadEnvFile(".env");
else if (existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is missing from .env/.dev.vars.");

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4, connectionTimeoutMillis: 10000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
const tag = `DEVTEST-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let merchantId;
let otherMerchantId;

function paymentData(orderId) {
  return {
    merchantId,
    orderId,
    merchantName: "eMerchantLK integration test",
    amount: "1.00",
    currency: "LKR",
    bankName: "Test Bank",
    accountNumber: "TEST-1234",
    paymentLink: `http://localhost:5173/slip_upload/${orderId}`,
  };
}

try {
  const target = await pool.query("SELECT current_database() AS db, current_schema() AS schema");
  console.log("Integration test database:", target.rows[0].db, "schema:", target.rows[0].schema);
  const schema = await pool.query(`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name IN ('PaymentAuditEvent', 'PaymentRiskReport')
  `);
  assert.equal(schema.rows.length, 2, "audit and risk-report tables must exist after migration");
  const columns = await pool.query(`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Payment'
      AND column_name IN ('buyerName','buyerAddress','buyerCity','buyerPostalCode','dispatchStatus','dispatchedAt','deliveredAt')
  `);
  assert.equal(columns.rows.length, 7, "all new checkout/dispatch fields must exist");

  const merchant = await prisma.merchant.create({
    data: {
      businessName: tag,
      contactName: "Integration Test",
      email: `${tag.toLowerCase()}@example.invalid`,
      bankName: "Test Bank",
      accountNumber: "TEST-1234",
    },
  });
  merchantId = merchant.id;
  const otherMerchant = await prisma.merchant.create({
    data: { businessName: `${tag}-OTHER`, contactName: "Isolation Test", email: `${tag.toLowerCase()}-other@example.invalid`, bankName: "Test Bank", accountNumber: "TEST-5678" },
  });
  otherMerchantId = otherMerchant.id;
  const inventory = await prisma.inventoryItem.create({
    data: { merchantId, sku: tag, name: "Concurrency Test Item", unitPrice: "1.00", stockQuantity: 1 },
  });

  async function checkout(orderId) {
    return prisma.$transaction(async (tx) => {
      const payment = await tx.payment.create({ data: paymentData(orderId) });
      const update = await tx.inventoryItem.updateMany({
        where: { id: inventory.id, isActive: true, stockQuantity: { gte: 1 } },
        data: { stockQuantity: { decrement: 1 } },
      });
      if (update.count !== 1) throw new Error("INSUFFICIENT_TEST_STOCK");
      await tx.inventoryReservation.create({ data: { paymentId: payment.id, inventoryItemId: inventory.id, quantity: 1, status: "HELD" } });
      await tx.paymentAuditEvent.create({ data: { paymentId: payment.id, event: "INTEGRATION_TEST_STOCK_RESERVED", metadata: { test: true } } });
      return payment.id;
    });
  }

  const stockRace = await Promise.allSettled([checkout(`${tag}-STOCK-A`), checkout(`${tag}-STOCK-B`)]);
  assert.equal(stockRace.filter((result) => result.status === "fulfilled").length, 1, "only one concurrent checkout may reserve the single available unit");
  const stockAfter = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: inventory.id } });
  assert.equal(stockAfter.stockQuantity, 0, "successful reservation should decrement stock exactly once");
  const heldReservations = await prisma.inventoryReservation.count({ where: { inventoryItemId: inventory.id, status: "HELD" } });
  assert.equal(heldReservations, 1, "only one HELD reservation should exist");
  console.log("PASS: scarce-stock concurrent checkout race");

  const receiptPayments = await Promise.all([
    prisma.payment.create({ data: paymentData(`${tag}-RECEIPT-A`) }),
    prisma.payment.create({ data: paymentData(`${tag}-RECEIPT-B`) }),
  ]);
  const duplicateReceipt = (paymentId) => prisma.receiptSubmission.create({
    data: { paymentId, imageHash: `${tag}-HASH`, extractedReference: `${tag}-REF`, imageUrl: "https://example.invalid/test-receipt.jpg" },
  });
  const duplicateRace = await Promise.allSettled([duplicateReceipt(receiptPayments[0].id), duplicateReceipt(receiptPayments[1].id)]);
  assert.equal(duplicateRace.filter((result) => result.status === "fulfilled").length, 1, "unique receipt hash/reference should allow only one concurrent insert");
  console.log("PASS: duplicate receipt unique-index race");

  const verdictPayment = await prisma.payment.create({ data: { ...paymentData(`${tag}-VERDICT-RACE`), status: "PROCESSING" } });
  const verdictReceipt = await prisma.receiptSubmission.create({ data: { paymentId: verdictPayment.id, imageHash: `${tag}-VERDICT-HASH`, imageUrl: "https://example.invalid/verdict.jpg" } });
  const claimVerdict = (status) => prisma.payment.updateMany({ where: { id: verdictPayment.id, status: "PROCESSING" }, data: { status } });
  const verdictRace = await Promise.all([claimVerdict("VERIFIED"), claimVerdict("REJECTED")]);
  assert.equal(verdictRace.filter((result) => result.count === 1).length, 1, "conditional status claim must permit one concurrent verdict only");
  assert.equal(verdictRace.filter((result) => result.count === 0).length, 1, "losing concurrent verdict must see a changed state");
  const claimedVerdict = await prisma.payment.findUniqueOrThrow({ where: { id: verdictPayment.id } });
  assert.ok(claimedVerdict.status === "VERIFIED" || claimedVerdict.status === "REJECTED");
  await prisma.receiptSubmission.update({ where: { id: verdictReceipt.id }, data: { verdict: claimedVerdict.status === "VERIFIED" ? "approved" : "rejected_fraud", verdictAt: new Date() } });
  console.log("PASS: concurrent payment verdict conditional claim has exactly one winner");

  // Race the receipt transaction's final PROCESSING claim against the cron's
  // expired-PENDING claim. Only one state transition may commit; if expiry
  // wins, the receipt insert must roll back with its failed claim.
  const expiryRacePayment = await prisma.payment.create({
    data: { ...paymentData(`${tag}-RECEIPT-EXPIRY-RACE`), stockHoldExpiresAt: new Date(Date.now() - 60_000) },
  });
  const submitReceipt = () => prisma.$transaction(async (tx) => {
    const receipt = await tx.receiptSubmission.create({
      data: { paymentId: expiryRacePayment.id, imageHash: `${tag}-EXPIRY-HASH`, imageUrl: "https://example.invalid/expiry-race.jpg" },
    });
    const claim = await tx.payment.updateMany({ where: { id: expiryRacePayment.id, status: "PENDING" }, data: { status: "PROCESSING" } });
    if (claim.count !== 1) throw new Error("RECEIPT_STATE_RACE");
    return receipt;
  });
  const expirePayment = () => prisma.payment.updateMany({
    where: { id: expiryRacePayment.id, status: "PENDING", stockHoldExpiresAt: { lt: new Date() }, receipts: { none: {} } },
    data: { status: "REJECTED" },
  });
  const expiryRace = await Promise.allSettled([submitReceipt(), expirePayment()]);
  const expiryRaceFinal = await prisma.payment.findUniqueOrThrow({ where: { id: expiryRacePayment.id }, include: { receipts: true } });
  if (expiryRaceFinal.status === "PROCESSING") {
    assert.equal(expiryRaceFinal.receipts.length, 1, "receipt winner must commit its receipt and processing state together");
  } else {
    assert.equal(expiryRaceFinal.status, "REJECTED", "expiry winner must reject the stale pending payment");
    assert.equal(expiryRaceFinal.receipts.length, 0, "expiry winner must not leave a receipt attached to an expired payment");
  }
  assert.ok(expiryRace.some((result) => result.status === "fulfilled"), "one state-transition contender should succeed");
  console.log("PASS: receipt submission vs expired-payment claim race preserves consistent state");

  const deliveryPayment = await prisma.payment.create({
    data: { ...paymentData(`${tag}-DELIVERY`), status: "VERIFIED", buyerName: "Test Buyer", buyerAddress: "123 Test Road", buyerCity: "Colombo", dispatchStatus: "NOT_DISPATCHED" },
  });
  const dispatchedAt = new Date();
  await prisma.payment.update({ where: { id: deliveryPayment.id }, data: { dispatchStatus: "DISPATCHED", dispatchedAt } });
  const deliveredAt = new Date();
  const delivered = await prisma.payment.update({ where: { id: deliveryPayment.id }, data: { dispatchStatus: "DELIVERED", deliveredAt } });
  assert.equal(delivered.dispatchStatus, "DELIVERED", "dispatch state should persist to delivered");
  assert.ok(delivered.dispatchedAt && delivered.deliveredAt, "dispatch timestamps should persist");
  const report = await prisma.paymentRiskReport.create({ data: { paymentId: deliveryPayment.id, category: "DELIVERY_ISSUE", details: "test report" } });
  const reviewed = await prisma.paymentRiskReport.update({ where: { id: report.id }, data: { status: "REVIEWED", reviewedAt: new Date() } });
  assert.equal(reviewed.status, "REVIEWED", "admin review state should persist");
  await prisma.paymentAuditEvent.create({ data: { paymentId: deliveryPayment.id, event: "INTEGRATION_TEST_REPORT_REVIEWED", metadata: { test: true } } });
  console.log("PASS: dispatch/delivery lifecycle and buyer risk report persistence");

  const otherPayment = await prisma.payment.create({ data: { ...paymentData(`${tag}-OTHER-PAYMENT`), merchantId: otherMerchantId } });
  const tenantPayments = await prisma.payment.findMany({ where: { merchantId } });
  assert.ok(!tenantPayments.some((p) => p.id === otherPayment.id), "merchant-scoped DB query must not return another merchant's payment");
  console.log("PASS: merchant tenant query isolation");
  console.log("PASS: audit/risk tables and checkout/dispatch columns verified");
} finally {
  if (otherMerchantId) {
    await prisma.payment.deleteMany({ where: { merchantId: otherMerchantId } }).catch(() => {});
    await prisma.merchant.delete({ where: { id: otherMerchantId } }).catch(() => {});
  }
  if (merchantId) {
    await prisma.payment.deleteMany({ where: { merchantId } }).catch(() => {});
    await prisma.inventoryReservation.deleteMany({ where: { inventoryItem: { merchantId } } }).catch(() => {});
    await prisma.inventoryItem.deleteMany({ where: { merchantId } }).catch(() => {});
    await prisma.merchant.delete({ where: { id: merchantId } }).catch(() => {});
  }
  const leftoverTestMerchants = await prisma.merchant.count({ where: { businessName: { startsWith: "DEVTEST-" } } }).catch(() => -1);
  assert.equal(leftoverTestMerchants, 0, "temporary integration test merchants should be cleaned up");
  console.log("PASS: temporary integration records cleaned up");
  await prisma.$disconnect().catch(() => {});
  await pool.end().catch(() => {});
}
