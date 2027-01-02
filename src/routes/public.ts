import type { Prisma } from "@prisma/client";
import { Hono, type Context } from "hono";
import { uploadImageToImgbb } from "../lib/imgbb";
import { verifyReceiptWithOcr } from "../lib/ocr";
import { isBeneficiaryAccountMismatch, isRateLimitAllowed, normalizeBankReference, normalizeBuyerTrustSnapshot, normalizeRiskReportInput, serializePayment } from "../lib/payments";
import type { AppEnv } from "../types";

export const publicRoutes = new Hono<AppEnv>();

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

async function enforcePublicRateLimit(
  c: Context<AppEnv>,
  binding: "PUBLIC_LOOKUP_LIMITER" | "RECEIPT_UPLOAD_LIMITER",
): Promise<boolean> {
  const limiter = c.env[binding];
  const clientIp = c.req.header("CF-Connecting-IP") ?? "unknown";
  return isRateLimitAllowed(limiter, clientIp); // Local/test environments may not configure Cloudflare bindings.
}

interface OcrFieldValue {
  value?: unknown;
  raw?: unknown;
  confidence?: unknown;
}

interface OcrPayloadShape {
  receipt_id?: unknown;
  risk?: {
    score?: unknown;
    level?: unknown;
    recommendation?: unknown;
  };
  bank?: {
    name?: unknown;
  };
  fields?: {
    amount?: OcrFieldValue | null;
    reference?: OcrFieldValue | null;
    datetime?: OcrFieldValue | null;
    beneficiary_account?: OcrFieldValue | null;
    status?: unknown;
  };
  signals?: unknown;
  buyer_trust?: unknown;
}

function asStringOrNull(val: unknown, maxLength = 200): string | null {
  if (typeof val === "string" && val.trim()) return val.trim().slice(0, maxLength);
  if (typeof val === "number" && Number.isFinite(val)) return String(val).slice(0, maxLength);
  return null;
}

function normalizeOcrSignals(raw: unknown): Array<{ code: string; weight: number; detail: string }> {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 25).flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const signal = entry as Record<string, unknown>;
    const code = typeof signal.code === "string" ? signal.code.trim().toUpperCase().slice(0, 60) : "";
    const detail = typeof signal.detail === "string" ? signal.detail.trim().slice(0, 240) : "";
    const weightRaw = typeof signal.weight === "number" && Number.isFinite(signal.weight) ? signal.weight : 0;
    if (!code) return [];
    return [{ code, weight: Math.max(0, Math.min(100, weightRaw)), detail }];
  });
}

publicRoutes.get("/payments/:paymentId", async (c) => {
  const trimmed = c.req.param("paymentId").trim();
  if (!await enforcePublicRateLimit(c, "PUBLIC_LOOKUP_LIMITER")) {
    return c.json({ error: "Too many payment lookups. Please wait and try again." }, 429, { "Retry-After": "60" });
  }
  if (!trimmed) {
    return c.json({ error: "Payment ID is required." }, 400);
  }

  const prisma = c.get("prisma");
  const payment = await prisma.payment.findFirst({
    where: { OR: [{ id: trimmed }, { orderId: trimmed }] },
    include: { receipts: { orderBy: { createdAt: "desc" } } },
  });

  if (!payment) {
    return c.json({ error: `Payment "${trimmed}" was not found.` }, 404);
  }

  const safePayment = serializePayment(payment);
  const buyerStatus =
    payment.status === "PENDING" ? "INVOICE_READY" :
    payment.status === "PROCESSING" ? "RECEIPT_PROCESSING" :
    payment.status === "REJECTED" ? "PAYMENT_REJECTED" :
    payment.dispatchStatus === "DELIVERED" ? "DELIVERED" : payment.dispatchStatus === "DISPATCHED" ? "DISPATCHED" : "PAYMENT_VERIFIED";
  return c.json({ payment: {
    id: safePayment.id, orderId: safePayment.orderId, merchantName: safePayment.merchantName,
    amount: safePayment.amount, currency: safePayment.currency, bankName: safePayment.bankName,
    accountNumber: safePayment.accountNumber, accountHolder: safePayment.accountHolder,
    items: safePayment.items, status: safePayment.status, buyerStatus, paymentLink: safePayment.paymentLink,
    stockHoldMinutes: safePayment.stockHoldMinutes,
    stockHoldExpiresAt: safePayment.stockHoldExpiresAt,
    courierName: safePayment.status === "VERIFIED" ? safePayment.courierName : null,
    trackingNumber: safePayment.status === "VERIFIED" ? safePayment.trackingNumber : null,
    dispatchStatus: safePayment.status === "VERIFIED" ? payment.dispatchStatus : null,
    dispatchedAt: safePayment.status === "VERIFIED" ? payment.dispatchedAt : null,
    deliveredAt: safePayment.status === "VERIFIED" ? payment.deliveredAt : null,
    createdAt: safePayment.createdAt, updatedAt: safePayment.updatedAt,
    latestReceipt: safePayment.latestReceipt ? {
      id: safePayment.latestReceipt.id, riskScore: safePayment.latestReceipt.riskScore,
      imageUrl: safePayment.latestReceipt.imageUrl, imageDisplayUrl: safePayment.latestReceipt.imageDisplayUrl,
      riskLevel: safePayment.latestReceipt.riskLevel, recommendation: safePayment.latestReceipt.recommendation,
      detectedBank: safePayment.latestReceipt.detectedBank, extractedAmount: safePayment.latestReceipt.extractedAmount,
      extractedReference: safePayment.latestReceipt.extractedReference, extractedDatetime: safePayment.latestReceipt.extractedDatetime,
      extractedStatus: safePayment.latestReceipt.extractedStatus, verdict: safePayment.latestReceipt.verdict,
      verdictAt: safePayment.latestReceipt.verdictAt, createdAt: safePayment.latestReceipt.createdAt,
    } : null,
  } });
});

publicRoutes.post("/payments/:paymentId/report", async (c) => {
  const paymentId = c.req.param("paymentId").trim();
  if (!await enforcePublicRateLimit(c, "PUBLIC_LOOKUP_LIMITER")) {
    return c.json({ error: "Too many reports. Please wait and try again." }, 429, { "Retry-After": "60" });
  }
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  const normalizedReport = normalizeRiskReportInput(body?.category, body?.details);
  if (!body || !normalizedReport) return c.json({ error: "A valid report category is required." }, 400);
  const { category, details } = normalizedReport;
  const prisma = c.get("prisma");
  const payment = await prisma.payment.findFirst({ where: { OR: [{ id: paymentId }, { orderId: paymentId }] }, select: { id: true, status: true } });
  if (!payment) return c.json({ error: "Payment not found." }, 404);
  const report = await prisma.$transaction(async (tx) => {
    const created = await tx.paymentRiskReport.create({ data: { paymentId: payment.id, category, details } });
    await tx.paymentAuditEvent.create({
      data: { paymentId: payment.id, event: "BUYER_RISK_REPORT_SUBMITTED", metadata: { reportId: created.id, category } },
    });
    return created;
  });
  return c.json({ report: { id: report.id, category: report.category, status: report.status, createdAt: report.createdAt }, message: "Report submitted for review." }, 201);
});

publicRoutes.post("/payments/:paymentId/receipt", async (c) => {
  const trimmedId = c.req.param("paymentId").trim();
  if (!await enforcePublicRateLimit(c, "RECEIPT_UPLOAD_LIMITER")) {
    return c.json({ error: "Receipt upload limit reached. Please wait before trying again." }, 429, { "Retry-After": "60" });
  }
  let formData: FormData;
  try {
    formData = await c.req.formData();
  } catch {
    return c.json({ error: "Expected multipart/form-data payload." }, 400);
  }

  const imageEntry = formData.get("image");
  if (!(imageEntry instanceof File) || imageEntry.size === 0) {
    return c.json({ error: "Receipt image file is required." }, 400);
  }
  if (imageEntry.size > MAX_UPLOAD_BYTES) {
    return c.json({ error: "Receipt image exceeds 10 MB limit." }, 413);
  }
  const mimeType = imageEntry.type.toLowerCase();
  const hasAllowedExt = /\.(jpe?g|png|webp)$/i.test(imageEntry.name || "");
  if (!ALLOWED_IMAGE_TYPES.has(mimeType) || !hasAllowedExt) {
    return c.json(
      { error: `Unsupported image type "${imageEntry.type || imageEntry.name}".` },
      415
    );
  }

  // MIME and filename are user-controlled. Check actual image signatures
  // before hashing, forwarding to OCR, or uploading to remote image storage.
  const header = new Uint8Array(await imageEntry.slice(0, 12).arrayBuffer());
  const isJpeg = header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
  const isPng = header.length >= 8 && header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47 && header[4] === 0x0d && header[5] === 0x0a && header[6] === 0x1a && header[7] === 0x0a;
  const isWebp = header.length >= 12 && String.fromCharCode(...header.slice(0, 4)) === "RIFF" && String.fromCharCode(...header.slice(8, 12)) === "WEBP";
  const signatureMatches = mimeType === "image/jpeg" || mimeType === "image/jpg" ? isJpeg : mimeType === "image/png" ? isPng : mimeType === "image/webp" ? isWebp : false;
  if (!signatureMatches) {
    return c.json({ error: "The uploaded file content does not match a supported image type." }, 415);
  }

  const prisma = c.get("prisma");
  const existing = await prisma.payment.findFirst({
    where: { OR: [{ id: trimmedId }, { orderId: trimmedId }] },
  });

  if (!existing) {
    return c.json({ error: `Payment "${trimmedId}" was not found.` }, 404);
  }
  if (existing.status !== "PENDING") {
    return c.json({ error: "This payment is no longer accepting receipt uploads." }, 409);
  }

  // Server-side image fingerprint blocks exact duplicate receipt uploads.
  const imageHash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", await imageEntry.arrayBuffer())),
  )
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  const duplicateImage = await prisma.receiptSubmission.findFirst({ where: { imageHash } });
  if (duplicateImage) {
    return c.json({ error: "This receipt image was already submitted." }, 409);
  }

  let parsedOcr: OcrPayloadShape | null = null;
  // OCR data is trusted only when returned by the server-side OCR service.
  // Client-supplied OCR could forge risk scores, banks, and transaction refs.
  if (c.env.OCR_API_URL) {
    const payload = await verifyReceiptWithOcr(c.env.OCR_API_URL, {
      image: imageEntry,
      filename: imageEntry.name || "receipt.png",
      orderId: existing.orderId,
      expectedAmount: existing.amount.toFixed(2),
      expectedAccount: existing.accountNumber,
      buyerPhone: existing.buyerPhone,
    }, fetch, 20_000, c.env.OCR_INTERNAL_API_KEY);
    parsedOcr = payload as OcrPayloadShape | null;
  }

  const buyerTrustSnapshot = normalizeBuyerTrustSnapshot(parsedOcr?.buyer_trust);

  const sourceFileName =
    typeof formData.get("sourceFileName") === "string"
      ? String(formData.get("sourceFileName")).slice(0, 180)
      : imageEntry.name;
  const sourceFileType =
    typeof formData.get("sourceFileType") === "string"
      ? String(formData.get("sourceFileType")).slice(0, 80)
      : imageEntry.type;
  const wasPdfConverted = formData.get("wasPdfConverted") === "true";

  const ocrReceiptId = asStringOrNull(parsedOcr?.receipt_id);
  let riskScore =
    typeof parsedOcr?.risk?.score === "number" && Number.isFinite(parsedOcr.risk.score)
      ? Math.max(0, Math.min(100, parsedOcr.risk.score))
      : null;
  let riskLevel = asStringOrNull(parsedOcr?.risk?.level, 24);
  let recommendation = asStringOrNull(parsedOcr?.risk?.recommendation, 120);
  const detectedBank = asStringOrNull(parsedOcr?.bank?.name, 80);
  const extractedAmount = asStringOrNull(
    parsedOcr?.fields?.amount?.value ?? parsedOcr?.fields?.amount?.raw, 32
  );
  const amountDigits = extractedAmount?.replace(/[^0-9.]/g, "") ?? "";
  const extractedAmountNumber = amountDigits && /^\d+(\.\d{1,2})?$/.test(amountDigits) ? Number(amountDigits) : null;
  const amountMismatch = extractedAmountNumber !== null && Math.abs(extractedAmountNumber - Number(existing.amount)) > 0.01;

  if (amountMismatch) {
    riskLevel = "REVIEW";
    recommendation = "manual_review_amount_mismatch";
    riskScore = Math.max(riskScore ?? 0, 70);
  }
  const extractedReference = asStringOrNull(
    parsedOcr?.fields?.reference?.value ?? parsedOcr?.fields?.reference?.raw, 160
  );
  const extractedDatetime = asStringOrNull(
    parsedOcr?.fields?.datetime?.value ?? parsedOcr?.fields?.datetime?.raw, 80
  );
  const extractedAccount = asStringOrNull(
    parsedOcr?.fields?.beneficiary_account?.value ??
      parsedOcr?.fields?.beneficiary_account?.raw, 40
  );
  const accountMismatch = isBeneficiaryAccountMismatch(extractedAccount, existing.accountNumber);
  if (accountMismatch) {
    riskLevel = "REVIEW";
    recommendation = "manual_review_beneficiary_account_mismatch";
    riskScore = Math.max(riskScore ?? 0, 75);
  }

  let extractedStatus: string | null = null;
  const rawStatus = parsedOcr?.fields?.status;
  if (typeof rawStatus === "string") {
    extractedStatus = rawStatus;
  } else if (rawStatus && typeof rawStatus === "object") {
    const statusObj = rawStatus as OcrFieldValue;
    extractedStatus = asStringOrNull(statusObj.value ?? statusObj.raw);
  }

  // OCR reference IDs are globally unique: a slip cannot be reused for another order.
  // The database unique constraint is the final protection against concurrent uploads.
  if (extractedReference) {
    const normalizedReference = normalizeBankReference(extractedReference);
    const reusedReference = await prisma.receiptSubmission.findFirst({
      where: { extractedReference: normalizedReference, paymentId: { not: existing.id } },
      select: { id: true },
    });
    if (reusedReference) {
      return c.json({ error: "This bank transaction reference was already submitted for another payment." }, 409);
    }
  }

  let uploaded;
  try {
    uploaded = await uploadImageToImgbb(
      imageEntry,
      c.env.IMGBB_API_KEY,
      imageEntry.name || "receipt.png"
    );
  } catch (error) {
    console.error("Receipt image storage failed:", error instanceof Error ? error.message : "unknown error");
    return c.json({ error: "Receipt image storage is temporarily unavailable. Your payment has not been changed; please retry." }, 502);
  }

  let updated;
  try {
    updated = await prisma.$transaction(async (tx) => {
    const receipt = await tx.receiptSubmission.create({
      data: {
        paymentId: existing.id,
        ocrReceiptId,
        imageHash,
        imageUrl: uploaded.url,
        imageDisplayUrl: uploaded.displayUrl,
        imageDeleteUrl: uploaded.deleteUrl,
        sourceFileName,
        sourceFileType,
        wasPdfConverted,
        riskScore,
        riskLevel,
        recommendation,
        detectedBank,
        extractedAmount,
        extractedReference: extractedReference?.trim().replace(/\s+/g, "").toUpperCase() ?? null,
        extractedDatetime,
        extractedAccount,
        extractedStatus,
        signals: normalizeOcrSignals(parsedOcr?.signals).concat(
          [
            ...(amountMismatch ? [{ code: "AMOUNT_MISMATCH", weight: 70, detail: `OCR amount ${extractedAmount} does not match checkout amount ${existing.amount.toFixed(2)} ${existing.currency}.` }] : []),
            ...(accountMismatch ? [{ code: "BENEFICIARY_ACCOUNT_MISMATCH", weight: 75, detail: "OCR beneficiary account differs from the account provided for this payment." }] : []),
          ]
        ) as unknown as Prisma.InputJsonValue,
        ocrPayload: parsedOcr
          ? ({
              receipt_id: asStringOrNull(parsedOcr.receipt_id, 80),
              risk: { score: riskScore, level: riskLevel, recommendation },
              bank: { name: detectedBank },
              fields: {
                amount: { value: extractedAmount },
                reference: { value: extractedReference },
                datetime: { value: extractedDatetime },
                beneficiary_account: { value: extractedAccount },
                status: extractedStatus,
              },
              signals: normalizeOcrSignals(parsedOcr.signals),
              ...(buyerTrustSnapshot ? {
                buyer_trust: {
                  trust_score: buyerTrustSnapshot.score,
                  flagged_count: buyerTrustSnapshot.flaggedCount,
                  verified_count: buyerTrustSnapshot.verifiedCount,
                  low_trust_warning: buyerTrustSnapshot.lowTrustWarning,
                  warning_banner: buyerTrustSnapshot.warningBanner,
                },
              } : {}),
            } as unknown as Prisma.InputJsonValue)
          : undefined,
        verdict: "pending",
      },
    });

    const statusClaim = await tx.payment.updateMany({
      where: { id: existing.id, status: "PENDING" },
      data: {
        status: "PROCESSING",
        ...(buyerTrustSnapshot ? {
          buyerTrustLookupStatus: "CHECKED",
          buyerTrustScore: buyerTrustSnapshot.score,
          buyerTrustFlaggedCount: buyerTrustSnapshot.flaggedCount,
          buyerTrustVerifiedCount: buyerTrustSnapshot.verifiedCount,
          buyerTrustLowWarning: buyerTrustSnapshot.lowTrustWarning,
          buyerTrustWarningBanner: buyerTrustSnapshot.warningBanner,
          buyerTrustCheckedAt: new Date(),
        } : {}),
      },
    });
    if (statusClaim.count !== 1) throw new Error("PAYMENT_STATE_CHANGED");
    await tx.paymentAuditEvent.create({
      data: {
        paymentId: existing.id,
        event: "RECEIPT_SUBMITTED",
        fromStatus: existing.status,
        toStatus: "PROCESSING",
        metadata: {
          receiptId: receipt.id, ocrAvailable: Boolean(ocrReceiptId), riskScore,
          buyerTrustRefreshed: Boolean(buyerTrustSnapshot),
          buyerTrustLowWarning: buyerTrustSnapshot?.lowTrustWarning ?? false,
        },
      },
    });
    if (existing.merchantId) {
      await tx.merchantNotification.create({
        data: {
          merchantId: existing.merchantId,
          paymentId: existing.id,
          receiptId: receipt.id,
          type: "RECEIPT_SUBMITTED",
          title: "New receipt submitted",
          body: `A buyer submitted a bank slip for order ${existing.orderId}.`,
          target: `/dashboard?payment=${encodeURIComponent(existing.id)}`,
        },
      });
    }
    return tx.payment.findUniqueOrThrow({
      where: { id: existing.id },
      include: { receipts: { orderBy: { createdAt: "desc" } } },
    });
    });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      return c.json({ error: "This receipt image or bank transaction reference has already been submitted." }, 409);
    }
    if (error instanceof Error && error.message === "PAYMENT_STATE_CHANGED") {
      return c.json({ error: "Payment status changed while submitting the receipt. Reload the payment and try again if still eligible." }, 409);
    }
    throw error;
  }

  return c.json({ payment: serializePayment(updated) }, 201);
});

publicRoutes.post("/applications", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    return c.json({ error: "Invalid JSON payload." }, 400);
  }

  const businessName = typeof body.businessName === "string" ? body.businessName.trim() : "";
  const contactName = typeof body.contactName === "string" ? body.contactName.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  const bankName = typeof body.bankName === "string" ? body.bankName.trim() : "";
  const accountNumber = typeof body.accountNumber === "string" ? body.accountNumber.trim() : "";
  const accountHolder =
    typeof body.accountHolder === "string" && body.accountHolder.trim()
      ? body.accountHolder.trim()
      : null;
  const notes =
    typeof body.notes === "string" && body.notes.trim() ? body.notes.trim().slice(0, 500) : null;

  const rawPlan = typeof body.plan === "string" ? body.plan.toUpperCase() : "STARTER";
  const plan =
    rawPlan === "GROWTH" || rawPlan === "ENTERPRISE" ? rawPlan : "STARTER";

  if (!businessName || !contactName || !email || !phone || !bankName || !accountNumber) {
    return c.json(
      { error: "Business name, contact name, email, phone, bank name, and account number are required." },
      400
    );
  }

  const prisma = c.get("prisma");
  const application = await prisma.merchantApplication.create({
    data: {
      businessName: businessName.slice(0, 120),
      contactName: contactName.slice(0, 120),
      email: email.slice(0, 160),
      phone: phone.slice(0, 32),
      bankName: bankName.slice(0, 80),
      accountNumber: accountNumber.slice(0, 40),
      accountHolder: accountHolder ? accountHolder.slice(0, 120) : null,
      plan,
      notes,
    },
  });

  return c.json({ application }, 201);
});
