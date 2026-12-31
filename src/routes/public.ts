import type { Prisma } from "@prisma/client";
import { Hono } from "hono";
import { uploadImageToImgbb } from "../lib/imgbb";
import { serializePayment } from "../lib/payments";
import type { AppEnv } from "../types";

export const publicRoutes = new Hono<AppEnv>();

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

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
}

function asStringOrNull(val: unknown): string | null {
  if (typeof val === "string" && val.trim()) return val.trim();
  if (typeof val === "number" && Number.isFinite(val)) return String(val);
  return null;
}

publicRoutes.get("/payments/:paymentId", async (c) => {
  const trimmed = c.req.param("paymentId").trim();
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
  return c.json({ payment: {
    id: safePayment.id, orderId: safePayment.orderId, merchantName: safePayment.merchantName,
    amount: safePayment.amount, currency: safePayment.currency, bankName: safePayment.bankName,
    accountNumber: safePayment.accountNumber, accountHolder: safePayment.accountHolder,
    items: safePayment.items, status: safePayment.status, paymentLink: safePayment.paymentLink,
    courierName: safePayment.courierName, trackingNumber: safePayment.trackingNumber,
    createdAt: safePayment.createdAt, updatedAt: safePayment.updatedAt,
    latestReceipt: safePayment.latestReceipt ? {
      id: safePayment.latestReceipt.id, riskScore: safePayment.latestReceipt.riskScore,
      riskLevel: safePayment.latestReceipt.riskLevel, recommendation: safePayment.latestReceipt.recommendation,
      detectedBank: safePayment.latestReceipt.detectedBank, extractedAmount: safePayment.latestReceipt.extractedAmount,
      extractedReference: safePayment.latestReceipt.extractedReference, extractedDatetime: safePayment.latestReceipt.extractedDatetime,
      extractedStatus: safePayment.latestReceipt.extractedStatus, verdict: safePayment.latestReceipt.verdict,
      verdictAt: safePayment.latestReceipt.verdictAt, createdAt: safePayment.latestReceipt.createdAt,
    } : null,
  } });
});

publicRoutes.post("/payments/:paymentId/receipt", async (c) => {
  const trimmedId = c.req.param("paymentId").trim();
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
  if (existing.status !== "PENDING" && existing.status !== "PROCESSING") {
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
    // Server-to-server OCR verification so buyers cannot tamper with OCR scores
    const ocrForm = new FormData();
    ocrForm.append("file", imageEntry, imageEntry.name || "receipt.png");
    ocrForm.append("order_id", existing.orderId);
    ocrForm.append("expected_amount", existing.amount.toFixed(2));
    ocrForm.append("expected_account", existing.accountNumber);
    if (existing.buyerPhone) {
      ocrForm.append("buyer_phone", existing.buyerPhone);
    }

    const ocrBase = c.env.OCR_API_URL.replace(/\/+$/, "");
    const ocrRes = await fetch(`${ocrBase}/verify-receipt`, {
      method: "POST",
      body: ocrForm,
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);

    if (ocrRes?.ok) {
      parsedOcr = (await ocrRes.json().catch(() => null)) as OcrPayloadShape | null;
    }
  }

  const sourceFileName =
    typeof formData.get("sourceFileName") === "string"
      ? String(formData.get("sourceFileName")).slice(0, 180)
      : imageEntry.name;
  const sourceFileType =
    typeof formData.get("sourceFileType") === "string"
      ? String(formData.get("sourceFileType")).slice(0, 80)
      : imageEntry.type;
  const wasPdfConverted = formData.get("wasPdfConverted") === "true";

  const uploaded = await uploadImageToImgbb(
    imageEntry,
    c.env.IMGBB_API_KEY,
    imageEntry.name || "receipt.png"
  );

  const ocrReceiptId = asStringOrNull(parsedOcr?.receipt_id);
  let riskScore =
    typeof parsedOcr?.risk?.score === "number" && Number.isFinite(parsedOcr.risk.score)
      ? parsedOcr.risk.score
      : null;
  let riskLevel = asStringOrNull(parsedOcr?.risk?.level);
  let recommendation = asStringOrNull(parsedOcr?.risk?.recommendation);
  const detectedBank = asStringOrNull(parsedOcr?.bank?.name);
  const extractedAmount = asStringOrNull(
    parsedOcr?.fields?.amount?.value ?? parsedOcr?.fields?.amount?.raw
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
    parsedOcr?.fields?.reference?.value ?? parsedOcr?.fields?.reference?.raw
  );
  const extractedDatetime = asStringOrNull(
    parsedOcr?.fields?.datetime?.value ?? parsedOcr?.fields?.datetime?.raw
  );
  const extractedAccount = asStringOrNull(
    parsedOcr?.fields?.beneficiary_account?.value ??
      parsedOcr?.fields?.beneficiary_account?.raw
  );
  const extractedAccountNormalized = extractedAccount?.replace(/[\s-]/g, "").toUpperCase() ?? "";
  const expectedAccountNormalized = existing.accountNumber.replace(/[\s-]/g, "").toUpperCase();
  const accountMismatch = extractedAccountNormalized.length >= 6 && extractedAccountNormalized.length === expectedAccountNormalized.length && extractedAccountNormalized !== expectedAccountNormalized;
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
    const normalizedReference = extractedReference.trim().replace(/\\s+/g, "").toUpperCase();
    const reusedReference = await prisma.receiptSubmission.findFirst({
      where: { extractedReference: normalizedReference, paymentId: { not: existing.id } },
      select: { id: true },
    });
    if (reusedReference) {
      return c.json({ error: "This bank transaction reference was already submitted for another payment." }, 409);
    }
  }

  let updated;
  try {
    updated = await prisma.$transaction(async (tx) => {
    await tx.receiptSubmission.create({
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
        signals: (Array.isArray(parsedOcr?.signals) ? parsedOcr.signals : []).concat(
          [
            ...(amountMismatch ? [{ code: "AMOUNT_MISMATCH", weight: 70, detail: `OCR amount ${extractedAmount} does not match checkout amount ${existing.amount.toFixed(2)} ${existing.currency}.` }] : []),
            ...(accountMismatch ? [{ code: "BENEFICIARY_ACCOUNT_MISMATCH", weight: 75, detail: "OCR beneficiary account differs from the account provided for this payment." }] : []),
          ]
        ) as unknown as Prisma.InputJsonValue,
        ocrPayload: parsedOcr
          ? (parsedOcr as unknown as Prisma.InputJsonValue)
          : undefined,
        verdict: "pending",
      },
    });

    const statusClaim = await tx.payment.updateMany({
      where: { id: existing.id, status: { in: ["PENDING", "PROCESSING"] } },
      data: { status: "PROCESSING" },
    });
    if (statusClaim.count !== 1) throw new Error("PAYMENT_STATE_CHANGED");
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
