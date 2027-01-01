-- Add merchant-visible, checkout-time buyer trust snapshots to existing payments.
-- Safe to run more than once on an existing PostgreSQL database.
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "buyerTrustLookupStatus" TEXT NOT NULL DEFAULT 'NOT_PROVIDED';
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "buyerTrustScore" INTEGER;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "buyerTrustFlaggedCount" INTEGER;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "buyerTrustVerifiedCount" INTEGER;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "buyerTrustLowWarning" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "buyerTrustWarningBanner" TEXT;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "buyerTrustCheckedAt" TIMESTAMP(3);
