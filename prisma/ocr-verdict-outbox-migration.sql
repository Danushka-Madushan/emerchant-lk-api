-- Durable, idempotent delivery queue for merchant verdict feedback to OCR.
-- Safe to run more than once on an existing PostgreSQL database.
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
  CONSTRAINT "OcrVerdictOutbox_receiptSubmissionId_fkey"
    FOREIGN KEY ("receiptSubmissionId") REFERENCES "ReceiptSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "OcrVerdictOutbox_status_nextAttemptAt_idx"
  ON "OcrVerdictOutbox"("status", "nextAttemptAt");
CREATE INDEX IF NOT EXISTS "OcrVerdictOutbox_lockedAt_idx"
  ON "OcrVerdictOutbox"("lockedAt");
