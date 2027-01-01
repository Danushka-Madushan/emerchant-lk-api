-- Completes the partial development schema without dropping existing payment/receipt tables.
DO $$ BEGIN CREATE TYPE "UserRole" AS ENUM ('ADMIN', 'MERCHANT'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "AccountStatus" AS ENUM ('ACTIVE', 'SUSPENDED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "MerchantPlan" AS ENUM ('STARTER', 'GROWTH', 'ENTERPRISE'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "ApplicationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "ReservationStatus" AS ENUM ('HELD', 'COMMITTED', 'RELEASED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "Merchant" (
  "id" TEXT NOT NULL, "businessName" TEXT NOT NULL, "contactName" TEXT NOT NULL, "email" TEXT NOT NULL,
  "phone" TEXT, "bankName" TEXT NOT NULL, "accountNumber" TEXT NOT NULL, "accountHolder" TEXT,
  "plan" "MerchantPlan" NOT NULL DEFAULT 'STARTER', "status" "AccountStatus" NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Merchant_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "User" (
  "id" TEXT NOT NULL, "email" TEXT NOT NULL, "passwordHash" TEXT NOT NULL, "role" "UserRole" NOT NULL,
  "status" "AccountStatus" NOT NULL DEFAULT 'ACTIVE', "merchantId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "MerchantApplication" (
  "id" TEXT NOT NULL, "businessName" TEXT NOT NULL, "contactName" TEXT NOT NULL, "email" TEXT NOT NULL,
  "phone" TEXT NOT NULL, "bankName" TEXT NOT NULL, "accountNumber" TEXT NOT NULL, "accountHolder" TEXT,
  "plan" "MerchantPlan" NOT NULL DEFAULT 'STARTER', "notes" TEXT,
  "status" "ApplicationStatus" NOT NULL DEFAULT 'PENDING', "reviewedAt" TIMESTAMP(3), "reviewedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MerchantApplication_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "InventoryItem" (
  "id" TEXT NOT NULL, "merchantId" TEXT NOT NULL, "sku" TEXT NOT NULL, "name" TEXT NOT NULL, "description" TEXT,
  "unitPrice" DECIMAL(12,2) NOT NULL, "stockQuantity" INTEGER NOT NULL DEFAULT 0, "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "InventoryItem_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "InventoryReservation" (
  "id" TEXT NOT NULL, "paymentId" TEXT NOT NULL, "inventoryItemId" TEXT NOT NULL, "quantity" INTEGER NOT NULL,
  "status" "ReservationStatus" NOT NULL DEFAULT 'HELD', "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "releasedAt" TIMESTAMP(3), CONSTRAINT "InventoryReservation_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "OcrVerdictOutbox" (
  "id" TEXT NOT NULL,
  "receiptSubmissionId" TEXT NOT NULL,
  "ocrReceiptId" TEXT NOT NULL,
  "buyerPhone" TEXT,
  "verdict" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMP(3),
  "deliveredAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OcrVerdictOutbox_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OcrVerdictOutbox_receiptSubmissionId_key" UNIQUE ("receiptSubmissionId"),
  CONSTRAINT "OcrVerdictOutbox_receiptSubmissionId_fkey" FOREIGN KEY ("receiptSubmissionId") REFERENCES "ReceiptSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "OcrVerdictOutbox_status_nextAttemptAt_idx" ON "OcrVerdictOutbox"("status", "nextAttemptAt");
CREATE INDEX IF NOT EXISTS "OcrVerdictOutbox_lockedAt_idx" ON "OcrVerdictOutbox"("lockedAt");

ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "merchantId" TEXT;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "buyerTrustLookupStatus" TEXT NOT NULL DEFAULT 'NOT_PROVIDED';
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "buyerTrustScore" INTEGER;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "buyerTrustFlaggedCount" INTEGER;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "buyerTrustVerifiedCount" INTEGER;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "buyerTrustLowWarning" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "buyerTrustWarningBanner" TEXT;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "buyerTrustCheckedAt" TIMESTAMP(3);
ALTER TABLE "ReceiptSubmission" ADD COLUMN IF NOT EXISTS "imageHash" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "ReceiptSubmission_imageHash_key" ON "ReceiptSubmission"("imageHash");
CREATE UNIQUE INDEX IF NOT EXISTS "ReceiptSubmission_extractedReference_key" ON "ReceiptSubmission"("extractedReference");
CREATE INDEX IF NOT EXISTS "Payment_merchantId_createdAt_idx" ON "Payment"("merchantId", "createdAt" DESC);

CREATE UNIQUE INDEX IF NOT EXISTS "Merchant_email_key" ON "Merchant"("email");
CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User"("email");
CREATE INDEX IF NOT EXISTS "User_merchantId_idx" ON "User"("merchantId");
CREATE INDEX IF NOT EXISTS "MerchantApplication_status_createdAt_idx" ON "MerchantApplication"("status", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "InventoryItem_merchantId_isActive_idx" ON "InventoryItem"("merchantId", "isActive");
CREATE UNIQUE INDEX IF NOT EXISTS "InventoryItem_merchantId_sku_key" ON "InventoryItem"("merchantId", "sku");
CREATE INDEX IF NOT EXISTS "InventoryReservation_status_createdAt_idx" ON "InventoryReservation"("status", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "InventoryReservation_paymentId_inventoryItemId_key" ON "InventoryReservation"("paymentId", "inventoryItemId");

DO $$ BEGIN ALTER TABLE "User" ADD CONSTRAINT "User_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "Payment" ADD CONSTRAINT "Payment_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "Merchant"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_inventoryItemId_fkey" FOREIGN KEY ("inventoryItemId") REFERENCES "InventoryItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
