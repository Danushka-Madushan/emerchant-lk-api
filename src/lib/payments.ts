import type { Payment, ReceiptSubmission } from "@prisma/client";
import type { BuyerTrustSnapshot } from "./ocr";

export interface OrderItemDTO {
  sku?: string;
  name: string;
  quantity: number;
  unitPrice: number;
}

export interface OcrSignalDTO {
  code: string;
  weight: number;
  detail: string;
}

export interface ReceiptSubmissionDTO {
  id: string;
  paymentId: string;
  ocrReceiptId: string | null;
  imageUrl: string;
  imageDisplayUrl: string | null;
  sourceFileName: string | null;
  sourceFileType: string | null;
  wasPdfConverted: boolean;
  riskScore: number | null;
  riskLevel: string | null;
  recommendation: string | null;
  detectedBank: string | null;
  extractedAmount: string | null;
  extractedReference: string | null;
  extractedDatetime: string | null;
  extractedAccount: string | null;
  extractedStatus: string | null;
  signals: OcrSignalDTO[];
  ocrPayload: Record<string, unknown> | null;
  verdict: string;
  verdictAt: string | null;
  createdAt: string;
}

export type BuyerTrustLookupStatus = "NOT_PROVIDED" | "CHECKED" | "UNAVAILABLE";

export interface BuyerTrustDTO {
  status: BuyerTrustLookupStatus;
  score: number | null;
  flaggedCount: number | null;
  verifiedCount: number | null;
  lowTrustWarning: boolean;
  warningBanner: string | null;
  checkedAt: string | null;
}

export interface PaymentDTO {
  id: string;
  merchantId: string | null;
  orderId: string;
  merchantName: string;
  amount: string;
  currency: string;
  bankName: string;
  accountNumber: string;
  accountHolder: string | null;
  buyerPhone: string | null;
  buyerTrust: BuyerTrustDTO;
  buyerName: string | null;
  buyerAddress: string | null;
  buyerCity: string | null;
  buyerPostalCode: string | null;
  dispatchStatus: string;
  dispatchedAt: string | null;
  deliveredAt: string | null;
  items: OrderItemDTO[];
  stockHoldMinutes: number;
  stockHoldExpiresAt: string | null;
  courierName: string | null;
  trackingNumber: string | null;
  status: "PENDING" | "PROCESSING" | "VERIFIED" | "REJECTED";
  paymentLink: string;
  createdAt: string;
  updatedAt: string;
  latestReceipt: ReceiptSubmissionDTO | null;
  receipts: ReceiptSubmissionDTO[];
}

export type PaymentWithReceipts = Payment & {
  receipts: ReceiptSubmission[];
};

export interface RateLimitAdapter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** Keeps public-route limiter decisions testable while allowing local dev without Cloudflare bindings. */
export async function isRateLimitAllowed(limiter: RateLimitAdapter | undefined, key: string): Promise<boolean> {
  if (!limiter) return true;
  const result = await limiter.limit({ key });
  return result.success;
}

export function buildPaymentLink(portalBaseUrl: string, paymentId: string): string {
  const base = (portalBaseUrl || "http://localhost:5173").replace(/\/+$/, "");
  return `${base}/slip_upload/${encodeURIComponent(paymentId)}`;
}

export function sanitizeItems(raw: unknown): OrderItemDTO[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: OrderItemDTO[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const obj = entry as Record<string, unknown>;
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    if (!name) continue;
    const sku = typeof obj.sku === "string" && obj.sku.trim() ? obj.sku.trim().toUpperCase().slice(0, 40) : undefined;
    const quantityRaw = Number(obj.quantity ?? 1);
    const priceRaw = Number(obj.unitPrice ?? 0);
    if (!Number.isSafeInteger(quantityRaw) || quantityRaw < 1 || quantityRaw > 999) continue;
    if (!Number.isFinite(priceRaw) || priceRaw < 0 || priceRaw > 999_999_999) continue;
    const quantity = quantityRaw;
    const unitPrice = Math.round(priceRaw * 100) / 100;
    cleaned.push({ ...(sku ? { sku } : {}), name: name.slice(0, 120), quantity, unitPrice });
  }
  return cleaned.slice(0, 50);
}

function parseOrderItems(raw: unknown): OrderItemDTO[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .map((item) => ({
      ...(typeof item.sku === "string" && item.sku.trim() ? { sku: item.sku.trim().toUpperCase().slice(0, 40) } : {}),
      name: String(item.name ?? "Order item"),
      quantity: Math.max(1, Number(item.quantity ?? 1) || 1),
      unitPrice: Math.max(0, Number(item.unitPrice ?? 0) || 0),
    }));
}

function parseSignals(raw: unknown): OcrSignalDTO[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((sig): sig is Record<string, unknown> => typeof sig === "object" && sig !== null)
    .map((sig) => ({
      code: String(sig.code ?? ""),
      weight: Number(sig.weight ?? 0) || 0,
      detail: String(sig.detail ?? ""),
    }));
}

export function serializeReceipt(r: ReceiptSubmission): ReceiptSubmissionDTO {
  return {
    id: r.id,
    paymentId: r.paymentId,
    ocrReceiptId: r.ocrReceiptId,
    imageUrl: r.imageUrl,
    imageDisplayUrl: r.imageDisplayUrl,
    sourceFileName: r.sourceFileName,
    sourceFileType: r.sourceFileType,
    wasPdfConverted: r.wasPdfConverted,
    riskScore: r.riskScore,
    riskLevel: r.riskLevel,
    recommendation: r.recommendation,
    detectedBank: r.detectedBank,
    extractedAmount: r.extractedAmount,
    extractedReference: r.extractedReference,
    extractedDatetime: r.extractedDatetime,
    extractedAccount: r.extractedAccount,
    extractedStatus: r.extractedStatus,
    signals: parseSignals(r.signals),
    ocrPayload:
      r.ocrPayload && typeof r.ocrPayload === "object" && !Array.isArray(r.ocrPayload)
        ? (r.ocrPayload as Record<string, unknown>)
        : null,
    verdict: r.verdict,
    verdictAt: r.verdictAt ? r.verdictAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
  };
}

export type DispatchState = "NOT_DISPATCHED" | "DISPATCHED" | "DELIVERED";

export function validateDispatchTransition(paymentStatus: string, current: DispatchState, next: DispatchState): string | null {
  if (paymentStatus !== "VERIFIED") return "Fulfillment can only start after payment verification.";
  if (current === next) return null;
  if (current === "DELIVERED") return "Delivered orders cannot transition back to an earlier dispatch state.";
  if (next === "DELIVERED" && current !== "DISPATCHED") return "Mark the order DISPATCHED before marking it DELIVERED.";
  if (next === "NOT_DISPATCHED") return "Dispatch status cannot be reset once fulfillment begins.";
  return null;
}

export function normalizeBankReference(value: string): string {
  return value.trim().replace(/\s+/g, "").toUpperCase();
}

export function isBeneficiaryAccountMismatch(extracted: string | null | undefined, expected: string): boolean {
  const normalizedExtracted = extracted?.replace(/[\s-]/g, "").toUpperCase() ?? "";
  const normalizedExpected = expected.replace(/[\s-]/g, "").toUpperCase();
  return normalizedExtracted.length >= 6 && normalizedExtracted !== normalizedExpected;
}

export function normalizePhoneDigits(value: string | null | undefined): string {
  return value?.replace(/\D/g, "") ?? "";
}

export const RISK_REPORT_CATEGORIES = ["PAYMENT_SUSPECTED_FRAUD", "MERCHANT_CONCERN", "DELIVERY_ISSUE", "OTHER"] as const;
export type RiskReportCategory = typeof RISK_REPORT_CATEGORIES[number];

export function normalizeRiskReportInput(category: unknown, details: unknown): { category: RiskReportCategory; details: string | null } | null {
  if (typeof category !== "string" || !RISK_REPORT_CATEGORIES.includes(category as RiskReportCategory)) return null;
  return { category: category as RiskReportCategory, details: typeof details === "string" && details.trim() ? details.trim().slice(0, 500) : null };
}

export function calculateMerchantRiskProfile(totalPayments: number, verifiedPayments: number, rejectedPayments: number, openReports: number) {
  if (totalPayments <= 0) return { score: null, level: "INSUFFICIENT_DATA", totalPayments, verifiedPayments, rejectedPayments, openReports, rejectionPenalty: 0, reportPenalty: 0 };
  const rejectionPenalty = Math.min(30, Math.round(Math.max(0, rejectedPayments) / totalPayments * 30));
  const reportPenalty = Math.min(40, Math.max(0, openReports) * 10);
  const score = Math.max(0, 100 - rejectionPenalty - reportPenalty);
  const level = score >= 80 ? "LOW" : score >= 50 ? "REVIEW" : "HIGH";
  return { score, level, totalPayments, verifiedPayments, rejectedPayments, openReports, rejectionPenalty, reportPenalty };
}

/** Converts the OCR service's snake_case trust payload into a validated internal snapshot. */
export function normalizeBuyerTrustSnapshot(raw: unknown): BuyerTrustSnapshot | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;
  const score = data.trust_score ?? data.score;
  const flaggedCount = data.flagged_count ?? data.flaggedCount;
  const verifiedCount = data.verified_count ?? data.verifiedCount;
  const lowTrustWarning = data.low_trust_warning ?? data.lowTrustWarning;
  if (
    typeof score !== "number" || !Number.isInteger(score) || score < 0 || score > 100 ||
    typeof flaggedCount !== "number" || !Number.isSafeInteger(flaggedCount) || flaggedCount < 0 ||
    typeof verifiedCount !== "number" || !Number.isSafeInteger(verifiedCount) || verifiedCount < 0 ||
    typeof lowTrustWarning !== "boolean"
  ) return null;
  const warning = data.warning_banner ?? data.warningBanner;
  return {
    score,
    flaggedCount,
    verifiedCount,
    lowTrustWarning,
    warningBanner: typeof warning === "string" ? warning.trim().slice(0, 240) || null : null,
  };
}

export function serializePayment(p: PaymentWithReceipts): PaymentDTO {
  const receipts = p.receipts.map(serializeReceipt);
  return {
    id: p.id,
    merchantId: p.merchantId,
    orderId: p.orderId,
    merchantName: p.merchantName,
    amount: p.amount.toFixed(2),
    currency: p.currency,
    bankName: p.bankName,
    accountNumber: p.accountNumber,
    accountHolder: p.accountHolder,
    buyerPhone: p.buyerPhone,
    buyerTrust: {
      status: p.buyerTrustLookupStatus === "CHECKED" || p.buyerTrustLookupStatus === "UNAVAILABLE"
        ? p.buyerTrustLookupStatus
        : "NOT_PROVIDED",
      score: p.buyerTrustScore,
      flaggedCount: p.buyerTrustFlaggedCount,
      verifiedCount: p.buyerTrustVerifiedCount,
      lowTrustWarning: p.buyerTrustLowWarning,
      warningBanner: p.buyerTrustWarningBanner,
      checkedAt: p.buyerTrustCheckedAt ? p.buyerTrustCheckedAt.toISOString() : null,
    },
    buyerName: p.buyerName,
    buyerAddress: p.buyerAddress,
    buyerCity: p.buyerCity,
    buyerPostalCode: p.buyerPostalCode,
    dispatchStatus: p.dispatchStatus,
    dispatchedAt: p.dispatchedAt ? p.dispatchedAt.toISOString() : null,
    deliveredAt: p.deliveredAt ? p.deliveredAt.toISOString() : null,
    items: parseOrderItems(p.items),
    stockHoldMinutes: p.stockHoldMinutes,
    stockHoldExpiresAt: p.stockHoldExpiresAt ? p.stockHoldExpiresAt.toISOString() : null,
    courierName: p.courierName,
    trackingNumber: p.trackingNumber,
    status: p.status,
    paymentLink: p.paymentLink,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    latestReceipt: receipts[0] ?? null,
    receipts,
  };
}
