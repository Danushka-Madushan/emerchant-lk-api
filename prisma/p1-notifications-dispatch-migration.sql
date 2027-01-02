-- P1 merchant notifications and dispatch batches.
-- Additive migration. Run once against the existing PostgreSQL database.

CREATE TABLE IF NOT EXISTS "MerchantDeviceToken" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "platform" TEXT NOT NULL,
  "token" TEXT NOT NULL UNIQUE,
  "tokenHash" TEXT NOT NULL UNIQUE,
  "deviceLabel" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "MerchantDeviceToken_userId_active_idx" ON "MerchantDeviceToken"("userId", "active");

CREATE TABLE IF NOT EXISTS "MerchantNotification" (
  "id" TEXT PRIMARY KEY,
  "merchantId" TEXT NOT NULL REFERENCES "Merchant"("id") ON DELETE CASCADE,
  "paymentId" TEXT NOT NULL REFERENCES "Payment"("id") ON DELETE CASCADE,
  "receiptId" TEXT NOT NULL UNIQUE,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'QUEUED',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMP(3),
  "deliveredAt" TIMESTAMP(3),
  "lastError" TEXT,
  "deliveredTokenHashes" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "MerchantNotification_status_nextAttemptAt_idx" ON "MerchantNotification"("status", "nextAttemptAt");
CREATE INDEX IF NOT EXISTS "MerchantNotification_merchantId_createdAt_idx" ON "MerchantNotification"("merchantId", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "DispatchBatch" (
  "id" TEXT PRIMARY KEY,
  "merchantId" TEXT NOT NULL REFERENCES "Merchant"("id") ON DELETE CASCADE,
  "batchNumber" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closedAt" TIMESTAMP(3),
  "dispatchedAt" TIMESTAMP(3),
  CONSTRAINT "DispatchBatch_merchantId_batchNumber_key" UNIQUE ("merchantId", "batchNumber")
);
CREATE INDEX IF NOT EXISTS "DispatchBatch_merchantId_status_createdAt_idx" ON "DispatchBatch"("merchantId", "status", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "DispatchBatchItem" (
  "id" TEXT PRIMARY KEY,
  "batchId" TEXT NOT NULL REFERENCES "DispatchBatch"("id") ON DELETE CASCADE,
  "paymentId" TEXT NOT NULL REFERENCES "Payment"("id") ON DELETE RESTRICT,
  "snapshot" JSONB NOT NULL,
  "qrValue" TEXT NOT NULL UNIQUE,
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DispatchBatchItem_batchId_paymentId_key" UNIQUE ("batchId", "paymentId")
);
CREATE INDEX IF NOT EXISTS "DispatchBatchItem_paymentId_idx" ON "DispatchBatchItem"("paymentId");

CREATE TABLE IF NOT EXISTS "DispatchBatchEvent" (
  "id" TEXT PRIMARY KEY,
  "batchId" TEXT NOT NULL REFERENCES "DispatchBatch"("id") ON DELETE CASCADE,
  "actorUserId" TEXT,
  "event" TEXT NOT NULL,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "DispatchBatchEvent_batchId_createdAt_idx" ON "DispatchBatchEvent"("batchId", "createdAt" DESC);

-- A payment may be present in only one active batch. Mark items inactive
-- transactionally when a batch is completed or cancelled.
CREATE UNIQUE INDEX IF NOT EXISTS "DispatchBatchItem_one_active_batch_per_payment"
ON "DispatchBatchItem" ("paymentId") WHERE "active" = TRUE;
