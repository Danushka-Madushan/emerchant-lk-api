import type { Payment, ReceiptSubmission } from "@prisma/client";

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
