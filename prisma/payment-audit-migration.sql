-- Apply to the existing PostgreSQL database before deploying code that writes PaymentAuditEvent.
CREATE TABLE "PaymentAuditEvent" (
  "id" TEXT NOT NULL,
  "paymentId" TEXT NOT NULL,
  "actorUserId" TEXT,
  "event" TEXT NOT NULL,
  "fromStatus" "PaymentStatus",
  "toStatus" "PaymentStatus",
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentAuditEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentAuditEvent_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "PaymentAuditEvent_paymentId_createdAt_idx" ON "PaymentAuditEvent"("paymentId", "createdAt" DESC);
CREATE INDEX "PaymentAuditEvent_event_createdAt_idx" ON "PaymentAuditEvent"("event", "createdAt" DESC);

ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "merchantId" TEXT;
ALTER TABLE "ReceiptSubmission" ADD COLUMN IF NOT EXISTS "imageHash" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "ReceiptSubmission_imageHash_key" ON "ReceiptSubmission"("imageHash");
CREATE UNIQUE INDEX IF NOT EXISTS "ReceiptSubmission_extractedReference_key" ON "ReceiptSubmission"("extractedReference");
ALTER TABLE "Payment" ADD COLUMN "buyerName" TEXT;
ALTER TABLE "Payment" ADD COLUMN "buyerAddress" TEXT;
ALTER TABLE "Payment" ADD COLUMN "buyerCity" TEXT;
ALTER TABLE "Payment" ADD COLUMN "buyerPostalCode" TEXT;
ALTER TABLE "Payment" ADD COLUMN "dispatchStatus" TEXT NOT NULL DEFAULT 'NOT_DISPATCHED';
ALTER TABLE "Payment" ADD COLUMN "dispatchedAt" TIMESTAMP(3);
ALTER TABLE "Payment" ADD COLUMN "deliveredAt" TIMESTAMP(3);

CREATE TABLE "PaymentRiskReport" (
  "id" TEXT NOT NULL,
  "paymentId" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "details" TEXT,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "reviewedBy" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentRiskReport_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentRiskReport_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "PaymentRiskReport_status_createdAt_idx" ON "PaymentRiskReport"("status", "createdAt" DESC);
CREATE INDEX "PaymentRiskReport_paymentId_createdAt_idx" ON "PaymentRiskReport"("paymentId", "createdAt" DESC);
