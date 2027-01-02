import { PaymentStatus, Prisma } from "@prisma/client";
import { Hono } from "hono";
import { randomHex } from "../lib/auth";
import { lookupBuyerTrust } from "../lib/ocr";
import { dispatchOcrVerdictOutbox } from "../lib/ocr-verdict-outbox";
import { buildPaymentLink, normalizePhoneDigits, sanitizeItems, serializePayment, validateDispatchTransition, type DispatchState } from "../lib/payments";
import { requireAuth } from "../middleware/auth";
import type { AppEnv } from "../types";
import { buildDailyAnalyticsSeries, sriLankaDayStartUtc, summarizeVerifications } from "../lib/analytics";

export const merchantRoutes = new Hono<AppEnv>();

merchantRoutes.use("*", requireAuth(["MERCHANT", "ADMIN"]));

merchantRoutes.get("/payments", async (c) => {
  const user = c.get("authUser")!;
  const prisma = c.get("prisma");

  const statusRaw = c.req.query("status");
  const status = statusRaw === "PENDING" || statusRaw === "PROCESSING" || statusRaw === "VERIFIED" || statusRaw === "REJECTED"
    ? statusRaw as PaymentStatus
    : undefined;
  const search = c.req.query("q")?.trim().slice(0, 80);
  const page = Math.max(1, Math.min(10000, Number(c.req.query("page")) || 1));
  const pageSize = Math.max(1, Math.min(100, Number(c.req.query("pageSize")) || 50));
  const where = {
    ...(user.role === "ADMIN" ? {} : { merchantId: user.merchantId ?? "__none__" }),
    ...(status ? { status } : {}),
    ...(search ? { OR: [{ orderId: { contains: search, mode: "insensitive" as const } }, { merchantName: { contains: search, mode: "insensitive" as const } }] } : {}),
  };
  const total = await c.get("prisma").payment.count({ where });
  const payments = await prisma.payment.findMany({
    where,
    include: { receipts: { orderBy: { createdAt: "desc" } } },
    orderBy: { createdAt: "desc" },
    skip: (page - 1) * pageSize,
    take: pageSize,
  });

  return c.json({ payments: payments.map(serializePayment), pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
});

merchantRoutes.get("/payments/:paymentId/audit", async (c) => {
  const user = c.get("authUser")!;
  const paymentId = c.req.param("paymentId").trim();
  const prisma = c.get("prisma");
  const payment = await prisma.payment.findFirst({
    where: {
      OR: [{ id: paymentId }, { orderId: paymentId }],
      ...(user.role === "ADMIN" ? {} : { merchantId: user.merchantId ?? "__none__" }),
    },
    select: { id: true },
  });
  if (!payment) return c.json({ error: "Payment was not found." }, 404);
  const events = await prisma.paymentAuditEvent.findMany({
    where: { paymentId: payment.id },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, actorUserId: true, event: true, fromStatus: true, toStatus: true, metadata: true, createdAt: true },
  });
  return c.json({ paymentId: payment.id, events });
});

merchantRoutes.get("/analytics", async (c) => {
  const user = c.get("authUser")!;
  const prisma = c.get("prisma");
  const where = user.role === "ADMIN" ? {} : { merchantId: user.merchantId ?? "__none__" };
  const since = sriLankaDayStartUtc(new Date(), 29);

  const [
    total,
    verified,
    processing,
    rejected,
    pending,
    pendingAmount,
    processingAmount,
    verifiedAmount,
    verificationEvents,
  ] = await Promise.all([
    prisma.payment.count({ where }),
    prisma.payment.count({ where: { ...where, status: "VERIFIED" } }),
    prisma.payment.count({ where: { ...where, status: "PROCESSING" } }),
    prisma.payment.count({ where: { ...where, status: "REJECTED" } }),
    prisma.payment.count({ where: { ...where, status: "PENDING" } }),
    prisma.payment.aggregate({ where: { ...where, status: "PENDING" }, _sum: { amount: true } }),
    prisma.payment.aggregate({ where: { ...where, status: "PROCESSING" }, _sum: { amount: true } }),
    prisma.payment.aggregate({ where: { ...where, status: "VERIFIED" }, _sum: { amount: true } }),
    prisma.paymentAuditEvent.findMany({
      where: {
        event: "MERCHANT_VERIFIED_PAYMENT",
        createdAt: { gte: since },
        payment: { is: where },
      },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true, payment: { select: { amount: true, createdAt: true } } },
      take: 10_000,
    }),
  ]);

  const verification = summarizeVerifications(verificationEvents);
  const verifiedAmount30d = verification.verifiedAmount;

  return c.json({
    analytics: {
      totalPayments: total,
      verifiedPayments: verified,
      processingPayments: processing,
      rejectedPayments: rejected,
      pendingPayments: pending,
      conversionRate: total ? Number((verified / total * 100).toFixed(2)) : 0,
      pendingAmount: pendingAmount._sum.amount?.toFixed(2) ?? "0.00",
      processingAmount: processingAmount._sum.amount?.toFixed(2) ?? "0.00",
      verifiedAmount: verifiedAmount._sum.amount?.toFixed(2) ?? "0.00",
      verifiedAmount30d,
      // Keep the established property for existing dashboard consumers.
      revenue30d: verifiedAmount30d,
      revenueCurrency: "LKR",
      currency: "LKR",
      periodDays: 30,
      periodStart: since.toISOString(),
      reportingTimeZone: "Asia/Colombo",
      averageVerificationMinutes30d: verification.averageVerificationMinutes,
      medianVerificationMinutes30d: verification.medianVerificationMinutes,
      conversionTimeSampleCount30d: verification.conversionTimeSampleCount,
    },
  });
});

merchantRoutes.get("/analytics/daily", async (c) => {
  const user = c.get("authUser")!;
  const prisma = c.get("prisma");
  const where = user.role === "ADMIN" ? {} : { merchantId: user.merchantId ?? "__none__" };
  const daysRaw = Number(c.req.query("days") ?? 30);
  const days = Number.isSafeInteger(daysRaw) ? Math.max(7, Math.min(90, daysRaw)) : 30;
  const start = sriLankaDayStartUtc(new Date(), days - 1);

  const [payments, verificationEvents] = await Promise.all([
    prisma.payment.findMany({
      where: { ...where, createdAt: { gte: start } },
      select: { amount: true, status: true, createdAt: true },
      orderBy: { createdAt: "asc" },
      take: 10_000,
    }),
    prisma.paymentAuditEvent.findMany({
      where: {
        event: "MERCHANT_VERIFIED_PAYMENT",
        createdAt: { gte: start },
        payment: { is: where },
      },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true, payment: { select: { amount: true, createdAt: true } } },
      take: 10_000,
    }),
  ]);

  const series = buildDailyAnalyticsSeries(days, start, payments, verificationEvents);
  return c.json({
    days,
    currency: "LKR",
    reportingTimeZone: "Asia/Colombo",
    periodStart: start.toISOString(),
    series,
  });
});

merchantRoutes.post("/payments", async (c) => {
  const user = c.get("authUser")!;
  const prisma = c.get("prisma");
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    return c.json({ error: "Invalid JSON payload." }, 400);
  }

  const merchant = user.merchantId
    ? await prisma.merchant.findUnique({ where: { id: user.merchantId } })
    : null;

  const orderId = typeof body.orderId === "string" ? body.orderId.trim() : "";
  const merchantName =
    typeof body.merchantName === "string" && body.merchantName.trim()
      ? body.merchantName.trim()
      : merchant?.businessName ?? "eMerchantLK Store";
  const bankName =
    typeof body.bankName === "string" && body.bankName.trim()
      ? body.bankName.trim()
      : merchant?.bankName ?? "";
  const accountNumber =
    typeof body.accountNumber === "string" && body.accountNumber.trim()
      ? body.accountNumber.trim()
      : merchant?.accountNumber ?? "";
  const accountHolder =
    typeof body.accountHolder === "string" && body.accountHolder.trim()
      ? body.accountHolder.trim()
      : merchant?.accountHolder ?? null;
  const buyerPhone =
    typeof body.buyerPhone === "string" && body.buyerPhone.trim()
      ? body.buyerPhone.trim()
      : null;
  const courierName =
    typeof body.courierName === "string" && body.courierName.trim()
      ? body.courierName.trim()
      : "Local Express";
  const buyerName = typeof body.buyerName === "string" && body.buyerName.trim() ? body.buyerName.trim() : null;
  const buyerAddress = typeof body.buyerAddress === "string" && body.buyerAddress.trim() ? body.buyerAddress.trim() : null;
  const buyerCity = typeof body.buyerCity === "string" && body.buyerCity.trim() ? body.buyerCity.trim() : null;
  const buyerPostalCode = typeof body.buyerPostalCode === "string" && body.buyerPostalCode.trim() ? body.buyerPostalCode.trim() : null;
  const currency = typeof body.currency === "string" && body.currency.trim()
    ? body.currency.trim().toUpperCase()
    : "LKR";

  const amountNum = Number(body.amount);
  if (currency !== "LKR") return c.json({ error: "Only LKR payments are currently supported." }, 400);
  if (typeof body.amount !== "number" && typeof body.amount !== "string") {
    return c.json({ error: "Amount must be a number or decimal string." }, 400);
  }
  if (typeof body.amount === "string" && !/^\d+(\.\d{1,2})?$/.test(body.amount.trim())) {
    return c.json({ error: "Amount must be a positive amount with at most two decimal places." }, 400);
  }
  if (!orderId || orderId.length > 64) {
    return c.json({ error: "Order ID is required (1–64 characters)." }, 400);
  }
  const orderAlreadyExists = await prisma.payment.findUnique({ where: { orderId }, select: { id: true } });
  if (orderAlreadyExists) {
    return c.json({ error: "A payment with this order ID already exists." }, 409);
  }
  if (!Number.isFinite(amountNum) || amountNum <= 0 || amountNum > 999_999_999) {
    return c.json({ error: "Amount must be a positive number." }, 400);
  }
  if (!bankName || bankName.length > 80 || !accountNumber || accountNumber.length > 40) {
    return c.json({ error: "Bank name (1–80 chars) and account number (1–40 chars) are required." }, 400);
  }
  if (!/^[A-Za-z0-9 -]{4,40}$/.test(accountNumber)) {
    return c.json({ error: "Account number contains unsupported characters or is too short." }, 400);
  }
  if (merchantName.length > 80 || (accountHolder !== null && accountHolder.length > 80) || courierName.length > 80) {
    return c.json({ error: "Merchant, account holder, and courier names must be at most 80 characters." }, 400);
  }
  if (buyerPhone !== null && (!/^[+()0-9 -]{7,24}$/.test(buyerPhone) || normalizePhoneDigits(buyerPhone).length < 7)) {
    return c.json({ error: "Buyer phone must be a valid phone-like number (7–24 characters)." }, 400);
  }
  if ((buyerName !== null && buyerName.length > 120) || (buyerAddress !== null && buyerAddress.length > 240) || (buyerCity !== null && buyerCity.length > 100) || (buyerPostalCode !== null && buyerPostalCode.length > 20)) {
    return c.json({ error: "Buyer shipping fields exceed their maximum length." }, 400);
  }
  if (buyerAddress !== null && (!buyerName || !buyerCity)) {
    return c.json({ error: "Shipping address requires buyerName and buyerCity." }, 400);
  }

  const holdRaw = Number(body.stockHoldMinutes ?? 15);
  if (!Number.isSafeInteger(holdRaw) || holdRaw < 10 || holdRaw > 15) {
    return c.json({ error: "stockHoldMinutes must be between 10 and 15 minutes." }, 400);
  }
  const stockHoldMinutes = holdRaw;
  const stockHoldExpiresAt = new Date(Date.now() + stockHoldMinutes * 60 * 1000);
  if (!Array.isArray(body.items) || body.items.length > 50) {
    return c.json({ error: "items must be an array with at most 50 order lines." }, 400);
  }
  const items = sanitizeItems(body.items);
  if (items.length !== body.items.length) return c.json({ error: "Each item needs a name, valid quantity, and valid unit price." }, 400);
  const skuLines = items.filter((item) => item.sku).length;
  if (skuLines > 0 && skuLines !== items.length) {
    return c.json({ error: "For inventory-managed orders, every line item must include its inventory SKU. Remove SKUs from all lines for a legacy non-stock order." }, 400);
  }
  const paymentId = `pay_${randomHex(6)}`;
  const paymentLink = buildPaymentLink(c.env.RECEIPT_PORTAL_URL ?? "", paymentId);

  // Trust lookup is advisory and bounded; OCR outages must never block checkout creation.
  const buyerTrust = buyerPhone
    ? await lookupBuyerTrust(c.env.OCR_API_URL, buyerPhone, fetch, 2_500, c.env.OCR_INTERNAL_API_KEY)
    : null;
  const buyerTrustLookupStatus = !buyerPhone ? "NOT_PROVIDED" : buyerTrust ? "CHECKED" : "UNAVAILABLE";
  const buyerTrustCheckedAt = buyerPhone && c.env.OCR_API_URL?.trim() ? new Date() : null;

  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      const payment = await tx.payment.create({
        data: {
          id: paymentId,
          merchantId: user.merchantId,
          orderId,
          merchantName: merchantName.slice(0, 80),
          amount: new Prisma.Decimal(amountNum.toFixed(2)),
          currency,
          bankName: bankName.slice(0, 80),
          accountNumber: accountNumber.slice(0, 40),
          accountHolder: accountHolder ? accountHolder.slice(0, 80) : null,
          buyerPhone: buyerPhone ? buyerPhone.slice(0, 32) : null,
          buyerTrustLookupStatus,
          buyerTrustScore: buyerTrust?.score ?? null,
          buyerTrustFlaggedCount: buyerTrust?.flaggedCount ?? null,
          buyerTrustVerifiedCount: buyerTrust?.verifiedCount ?? null,
          buyerTrustLowWarning: buyerTrust?.lowTrustWarning ?? false,
          buyerTrustWarningBanner: buyerTrust?.warningBanner ?? null,
          buyerTrustCheckedAt,
          buyerName: buyerName ? buyerName.slice(0, 120) : null,
          buyerAddress: buyerAddress ? buyerAddress.slice(0, 240) : null,
          buyerCity: buyerCity ? buyerCity.slice(0, 100) : null,
          buyerPostalCode: buyerPostalCode ? buyerPostalCode.slice(0, 20) : null,
          items: items.length > 0 ? (items as unknown as Prisma.InputJsonValue) : undefined,
          stockHoldMinutes,
          stockHoldExpiresAt,
          courierName: courierName.slice(0, 80),
          status: "PENDING",
          paymentLink,
        },
      });
      await tx.paymentAuditEvent.create({
        data: {
          paymentId: payment.id,
          actorUserId: user.id,
          event: "CHECKOUT_CREATED",
          fromStatus: null,
          toStatus: "PENDING",
          metadata: {
            orderId, amount: amountNum.toFixed(2), currency, itemCount: items.length,
            buyerTrustLookupStatus, buyerTrustLowWarning: buyerTrust?.lowTrustWarning ?? false,
          },
        },
      });
      const quantities = new Map<string, number>();
      for (const item of items) if (item.sku) quantities.set(item.sku, (quantities.get(item.sku) ?? 0) + item.quantity);
      for (const [sku, quantity] of quantities) {
        if (!user.merchantId) throw new Error("INVENTORY_MERCHANT_REQUIRED");
        const inventory = await tx.inventoryItem.findFirst({ where: { merchantId: user.merchantId, sku, isActive: true } });
        if (!inventory) throw new Error(`INVENTORY_SKU_NOT_FOUND:${sku}`);
        const reserved = await tx.inventoryItem.updateMany({ where: { id: inventory.id, stockQuantity: { gte: quantity }, isActive: true }, data: { stockQuantity: { decrement: quantity } } });
        if (reserved.count !== 1) throw new Error(`INSUFFICIENT_STOCK:${sku}`);
        await tx.inventoryReservation.create({ data: { paymentId: payment.id, inventoryItemId: inventory.id, quantity, status: "HELD" } });
        await tx.paymentAuditEvent.create({
          data: { paymentId: payment.id, actorUserId: user.id, event: "INVENTORY_STOCK_RESERVED", metadata: { sku, quantity, inventoryItemId: inventory.id } },
        });
      }
      return tx.payment.findUniqueOrThrow({ where: { id: payment.id }, include: { receipts: true } });
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("INSUFFICIENT_STOCK:")) return c.json({ error: `Insufficient inventory for SKU ${message.split(":")[1]}.` }, 409);
    if (message.startsWith("INVENTORY_SKU_NOT_FOUND:")) return c.json({ error: `Inventory SKU ${message.split(":")[1]} is not active or does not exist for this merchant.` }, 400);
    if (message === "INVENTORY_MERCHANT_REQUIRED") return c.json({ error: "Inventory reservations require a merchant account." }, 400);
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return c.json({ error: "A payment with this order ID already exists." }, 409);
    throw error;
  }

  return c.json({ payment: serializePayment(created) }, 201);
});

merchantRoutes.post("/payments/:paymentId/verdict", async (c) => {
  const user = c.get("authUser")!;
  const prisma = c.get("prisma");
  const trimmedId = decodeURIComponent(c.req.param("paymentId")).trim();
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);

  const verdict = body?.verdict;
  if (verdict !== "approved" && verdict !== "rejected_fraud") {
    return c.json({ error: 'verdict must be "approved" or "rejected_fraud".' }, 400);
  }

  const courierName =
    typeof body?.courierName === "string" && body.courierName.trim()
      ? body.courierName.trim().slice(0, 80)
      : undefined;
  const trackingNumber =
    typeof body?.trackingNumber === "string" && body.trackingNumber.trim()
      ? body.trackingNumber.trim().slice(0, 80)
      : undefined;

  const payment = await prisma.payment.findFirst({
    where: {
      OR: [{ id: trimmedId }, { orderId: trimmedId }],
      ...(user.role === "ADMIN" ? {} : { merchantId: user.merchantId ?? "__none__" }),
    },
    include: { receipts: { orderBy: { createdAt: "desc" } } },
  });

  if (!payment) {
    return c.json({ error: `Payment "${trimmedId}" was not found.` }, 404);
  }

  if (payment.status !== "PROCESSING") {
    return c.json({ error: "A verdict can only be recorded for a payment currently under receipt review." }, 409);
  }

  const latestReceipt = payment.receipts[0];
  if (!latestReceipt) {
    return c.json({ error: "Cannot record a verdict before a receipt is uploaded." }, 400);
  }

  let ocrVerdictResult: unknown = null;
  let ocrSyncWarning: string | null = null;
  let ocrOutboxId: string | null = null;

  const nextStatus = verdict === "approved" ? "VERIFIED" : "REJECTED";
  let updated;
  try {
    updated = await prisma.$transaction(async (tx) => {
    const statusClaim = await tx.payment.updateMany({
      where: { id: payment.id, status: "PROCESSING" },
      data: {
        status: nextStatus,
        ...(courierName !== undefined ? { courierName } : {}),
        ...(trackingNumber !== undefined ? { trackingNumber } : {}),
      },
    });
    if (statusClaim.count !== 1) throw new Error("PAYMENT_VERDICT_RACE");
    await tx.receiptSubmission.update({
      where: { id: latestReceipt.id },
      data: { verdict, verdictAt: new Date() },
    });
    if (latestReceipt.ocrReceiptId) {
      const outbox = await tx.ocrVerdictOutbox.create({
        data: {
          receiptSubmissionId: latestReceipt.id,
          ocrReceiptId: latestReceipt.ocrReceiptId,
          buyerPhone: payment.buyerPhone,
          verdict,
        },
      });
      ocrOutboxId = outbox.id;
    }
    await tx.paymentAuditEvent.create({
      data: {
        paymentId: payment.id,
        actorUserId: user.id,
        event: verdict === "approved" ? "MERCHANT_VERIFIED_PAYMENT" : "MERCHANT_REJECTED_PAYMENT",
        fromStatus: "PROCESSING",
        toStatus: nextStatus,
        metadata: {
          receiptId: latestReceipt.id,
          verdict,
          courierUpdated: courierName !== undefined || trackingNumber !== undefined,
          ocrVerdictOutboxId: ocrOutboxId,
        },
      },
    });

    const heldReservations = await tx.inventoryReservation.findMany({ where: { paymentId: payment.id, status: "HELD" } });
    for (const reservation of heldReservations) {
      if (nextStatus === "REJECTED") {
        const released = await tx.inventoryReservation.updateMany({ where: { id: reservation.id, status: "HELD" }, data: { status: "RELEASED", releasedAt: new Date() } });
        if (released.count === 1) {
          await tx.inventoryItem.update({ where: { id: reservation.inventoryItemId }, data: { stockQuantity: { increment: reservation.quantity } } });
          await tx.paymentAuditEvent.create({ data: { paymentId: payment.id, actorUserId: user.id, event: "INVENTORY_STOCK_RELEASED", metadata: { inventoryItemId: reservation.inventoryItemId, quantity: reservation.quantity, reason: "MERCHANT_REJECTION" } } });
        }
      } else {
        const committed = await tx.inventoryReservation.updateMany({ where: { id: reservation.id, status: "HELD" }, data: { status: "COMMITTED" } });
        if (committed.count === 1) {
          await tx.paymentAuditEvent.create({ data: { paymentId: payment.id, actorUserId: user.id, event: "INVENTORY_STOCK_COMMITTED", metadata: { inventoryItemId: reservation.inventoryItemId, quantity: reservation.quantity } } });
        }
      }
    }

    return tx.payment.findUniqueOrThrow({
      where: { id: payment.id },
      include: { receipts: { orderBy: { createdAt: "desc" } } },
    });
    });
  } catch (error) {
    if (error instanceof Error && error.message === "PAYMENT_VERDICT_RACE") {
      return c.json({ error: "Payment was already reviewed or its status changed. Refresh before retrying." }, 409);
    }
    throw error;
  }

  // PostgreSQL verdict and outbox record are already committed. Attempt delivery
  // immediately, but leave failures queued for the scheduled retry worker.
  if (ocrOutboxId) {
    try {
      const dispatch = await dispatchOcrVerdictOutbox(prisma, c.env, { onlyId: ocrOutboxId, limit: 1 });
      const result = dispatch.results.find((item) => item.id === ocrOutboxId);
      if (result?.delivered) ocrVerdictResult = result.response ?? { synchronized: true };
      else ocrSyncWarning = "OCR verdict synchronization is queued for automatic retry.";
    } catch {
      ocrSyncWarning = "OCR verdict synchronization is queued for automatic retry.";
    }
  }

  return c.json({
    payment: serializePayment(updated),
    ocrVerdictResult,
    ocrSyncWarning,
  });
});

merchantRoutes.get("/payments/recoverable", async (c) => {
  const user = c.get("authUser")!;
  const prisma = c.get("prisma");
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const payments = await prisma.payment.findMany({
    where: {
      ...(user.role === "ADMIN" ? {} : { merchantId: user.merchantId ?? "__none__" }),
      createdAt: { lt: cutoff },
      status: "PENDING",
      receipts: { none: {} },
    },
    orderBy: { createdAt: "asc" },
    take: 100,
    include: { receipts: true },
  });
  const recoveryPayments = payments.map((payment) => {
    const message = `Hi! Your ${payment.merchantName} payment link for order ${payment.orderId} (LKR ${payment.amount.toFixed(2)}) is still awaiting payment. Please complete the transfer and upload your receipt here: ${payment.paymentLink}`;
    const phone = normalizePhoneDigits(payment.buyerPhone);
    return {
      ...serializePayment(payment),
      recoveryMessage: message,
      whatsappUrl: phone.length >= 7 ? `https://wa.me/${phone}?text=${encodeURIComponent(message)}` : null,
    };
  });
  return c.json({ payments: recoveryPayments, count: payments.length, cutoff: cutoff.toISOString(), notificationMode: "draft_only" });
});

merchantRoutes.get("/inventory", async (c) => {
  const user = c.get("authUser")!;
  if (!user.merchantId) {
    return c.json({ items: [] });
  }
  const prisma = c.get("prisma");
  const items = await prisma.inventoryItem.findMany({
    where: { merchantId: user.merchantId },
    orderBy: { createdAt: "desc" },
  });
  return c.json({
    items: items.map((item) => ({
      ...item,
      unitPrice: item.unitPrice.toFixed(2),
    })),
  });
});

merchantRoutes.post("/inventory", async (c) => {
  const user = c.get("authUser")!;
  if (!user.merchantId) {
    return c.json({ error: "Merchant profile required." }, 400);
  }
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  const sku = typeof body?.sku === "string" ? body.sku.trim().toUpperCase() : "";
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const description =
    typeof body?.description === "string" && body.description.trim()
      ? body.description.trim().slice(0, 300)
      : null;
  const unitPrice = Number(body?.unitPrice);
  const stockRaw = Number(body?.stockQuantity ?? 0);
  const stockQuantity = Number.isFinite(stockRaw) ? Math.round(stockRaw) : -1;

  if (!sku || sku.length > 40 || !name || name.length > 120 || !Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > 999_999_999 || !Number.isSafeInteger(stockQuantity) || stockQuantity < 0 || stockQuantity > 1_000_000) {
    return c.json({ error: "SKU (1–40 chars), name (1–120 chars), unitPrice (0–999999999), and stockQuantity (0–1000000 whole units) are required." }, 400);
  }

  const prisma = c.get("prisma");
  const item = await prisma.inventoryItem.create({
    data: {
      merchantId: user.merchantId,
      sku: sku.slice(0, 40),
      name: name.slice(0, 120),
      description,
      unitPrice: new Prisma.Decimal(unitPrice.toFixed(2)),
      stockQuantity,
    },
  });

  return c.json({ item: { ...item, unitPrice: item.unitPrice.toFixed(2) } }, 201);
});

merchantRoutes.patch("/inventory/:id", async (c) => {
  const user = c.get("authUser")!;
  const id = c.req.param("id");
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || !user.merchantId) {
    return c.json({ error: "Invalid request." }, 400);
  }

  const prisma = c.get("prisma");
  const existing = await prisma.inventoryItem.findFirst({
    where: { id, merchantId: user.merchantId },
  });
  if (!existing) {
    return c.json({ error: "Inventory item not found." }, 404);
  }

  if (typeof body.stockQuantity === "number" && (!Number.isSafeInteger(body.stockQuantity) || body.stockQuantity < 0 || body.stockQuantity > 1_000_000)) {
    return c.json({ error: "stockQuantity must be a whole number between 0 and 1000000." }, 400);
  }
  if (typeof body.unitPrice === "number" && (!Number.isFinite(body.unitPrice) || body.unitPrice < 0 || body.unitPrice > 999_999_999)) {
    return c.json({ error: "unitPrice must be between 0 and 999999999." }, 400);
  }
  if (typeof body.name === "string" && (!body.name.trim() || body.name.trim().length > 120)) {
    return c.json({ error: "name must be 1–120 characters." }, 400);
  }
  const updated = await prisma.inventoryItem.update({
    where: { id },
    data: {
      ...(typeof body.name === "string" && body.name.trim()
        ? { name: body.name.trim().slice(0, 120) }
        : {}),
      ...(typeof body.stockQuantity === "number" ? { stockQuantity: body.stockQuantity } : {}),
      ...(typeof body.unitPrice === "number" && body.unitPrice >= 0
        ? { unitPrice: new Prisma.Decimal(body.unitPrice.toFixed(2)) }
        : {}),
      ...(typeof body.isActive === "boolean" ? { isActive: body.isActive } : {}),
    },
  });

  return c.json({ item: { ...updated, unitPrice: updated.unitPrice.toFixed(2) } });
});

merchantRoutes.delete("/inventory/:id", async (c) => {
  const user = c.get("authUser")!;
  const id = c.req.param("id");
  if (!user.merchantId) {
    return c.json({ error: "Merchant profile required." }, 400);
  }
  const prisma = c.get("prisma");
  const existing = await prisma.inventoryItem.findFirst({
    where: { id, merchantId: user.merchantId },
  });
  if (!existing) {
    return c.json({ error: "Inventory item not found." }, 404);
  }
  await prisma.inventoryItem.delete({ where: { id } });
  return c.json({ deleted: true });
});

merchantRoutes.patch("/payments/:paymentId/dispatch", async (c) => {
  const user = c.get("authUser")!;
  const id = c.req.param("paymentId").trim();
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) return c.json({ error: "Invalid JSON payload." }, 400);
  const nextDispatch = body.status === "DISPATCHED" || body.status === "DELIVERED" ? body.status : null;
  if (!nextDispatch) return c.json({ error: 'status must be "DISPATCHED" or "DELIVERED".' }, 400);
  const courierName = typeof body.courierName === "string" ? body.courierName.trim().slice(0, 80) : undefined;
  const trackingNumber = typeof body.trackingNumber === "string" ? body.trackingNumber.trim().slice(0, 80) : undefined;
  const prisma = c.get("prisma");
  const payment = await prisma.payment.findFirst({
    where: { OR: [{ id }, { orderId: id }], ...(user.role === "ADMIN" ? {} : { merchantId: user.merchantId ?? "__none__" }) },
  });
  if (!payment) return c.json({ error: "Payment not found." }, 404);
  const activeBatchItem = await prisma.dispatchBatchItem.findFirst({ where: { paymentId: payment.id, active: true }, select: { id: true } });
  if (activeBatchItem) return c.json({ error: "This order belongs to an active dispatch batch. Update its dispatch status through the batch workflow." }, 409);
  const transitionError = validateDispatchTransition(payment.status, payment.dispatchStatus as DispatchState, nextDispatch);
  if (transitionError) return c.json({ error: transitionError }, 409);
  if (nextDispatch === payment.dispatchStatus) return c.json({ payment: serializePayment({ ...payment, receipts: [] }), unchanged: true });
  const now = new Date();
  let updated;
  try {
    updated = await prisma.$transaction(async (tx) => {
      const claim = await tx.payment.updateMany({
        where: { id: payment.id, status: "VERIFIED", dispatchStatus: payment.dispatchStatus },
        data: {
          dispatchStatus: nextDispatch,
          ...(nextDispatch === "DISPATCHED" ? { dispatchedAt: now } : { deliveredAt: now }),
          ...(courierName ? { courierName } : {}),
          ...(trackingNumber ? { trackingNumber } : {}),
        },
      });
      if (claim.count !== 1) throw new Error("DISPATCH_STATE_RACE");
      const batchItem = await tx.dispatchBatchItem.findFirst({ where: { paymentId: payment.id, active: true }, select: { id: true } });
      if (batchItem) throw new Error("ORDER_IN_ACTIVE_BATCH");
      const result = await tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
      await tx.paymentAuditEvent.create({
        data: {
          paymentId: payment.id,
          actorUserId: user.id,
          event: nextDispatch === "DISPATCHED" ? "ORDER_DISPATCHED" : "ORDER_DELIVERED",
          metadata: { courierName: courierName ?? payment.courierName, trackingNumber: trackingNumber ?? payment.trackingNumber },
        },
      });
      return result;
    });
  } catch (error) {
    if (error instanceof Error && error.message === "DISPATCH_STATE_RACE") {
      return c.json({ error: "Dispatch status changed concurrently. Refresh the order before retrying." }, 409);
    }
    if (error instanceof Error && error.message === "ORDER_IN_ACTIVE_BATCH") {
      return c.json({ error: "This order belongs to an active dispatch batch. Update its dispatch status through the batch workflow." }, 409);
    }
    throw error;
  }
  return c.json({ payment: serializePayment({ ...updated, receipts: [] }) });
});

merchantRoutes.patch("/payments/:paymentId/tracking", async (c) => {
  const user = c.get("authUser")!;
  const id = c.req.param("paymentId").trim();
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) return c.json({ error: "Invalid JSON payload." }, 400);
  const courierName = typeof body.courierName === "string" ? body.courierName.trim().slice(0, 80) : "";
  const trackingNumber = typeof body.trackingNumber === "string" ? body.trackingNumber.trim().slice(0, 80) : "";
  if (!courierName || !trackingNumber) return c.json({ error: "Courier name and tracking number are required." }, 400);
  const prisma = c.get("prisma");
  const payment = await prisma.payment.findFirst({
    where: { OR: [{ id }, { orderId: id }], ...(user.role === "ADMIN" ? {} : { merchantId: user.merchantId ?? "__none__" }) },
  });
  if (!payment) return c.json({ error: "Payment not found." }, 404);
  if (payment.status !== "VERIFIED") return c.json({ error: "Tracking can only be added after payment verification." }, 409);
  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.payment.update({ where: { id: payment.id }, data: { courierName, trackingNumber } });
    await tx.paymentAuditEvent.create({
      data: { paymentId: payment.id, actorUserId: user.id, event: "TRACKING_UPDATED", metadata: { courierName, trackingNumber } },
    });
    return result;
  });
  return c.json({ payment: serializePayment({ ...updated, receipts: [] }) });
});

merchantRoutes.get("/fulfillment/koombiyo.csv", async (c) => {
  const user = c.get("authUser")!;
  const prisma = c.get("prisma");
  const payments = await prisma.payment.findMany({
    where: {
      status: "VERIFIED", buyerName: { not: null }, buyerPhone: { not: null }, buyerAddress: { not: null }, buyerCity: { not: null },
      ...(user.role === "ADMIN" ? {} : { merchantId: user.merchantId ?? "__none__" }),
    },
    orderBy: { createdAt: "asc" }, take: 1000,
  });
  const columns = ["Customer Name", "Phone Number", "Delivery Address", "City", "Postal Code", "Order Number", "Order Description", "Cash on Delivery Amount", "Product Value", "Notes"];
  const csvCell = (value: unknown) => {
    let text = typeof value === "string" ? value : value == null ? "" : JSON.stringify(value);
    if (/^[=+@\\-\\t\\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const rows = payments.map((p) => [
    p.buyerName, p.buyerPhone, p.buyerAddress, p.buyerCity, p.buyerPostalCode, p.orderId,
    p.items, "0.00", p.amount.toFixed(2), "Prepaid bank transfer verified by merchant",
  ]);
  const csv = [columns, ...rows].map((row) => row.map(csvCell).join(",")).join("\\r\\n");
  return c.body(csv, 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="emerchantlk-koombiyo-manifest.csv"', "Cache-Control": "no-store" });
});

merchantRoutes.get("/fulfillment/labels.html", async (c) => {
  const user = c.get("authUser")!;
  const prisma = c.get("prisma");
  const payments = await prisma.payment.findMany({
    where: {
      status: "VERIFIED",
      buyerAddress: { not: null },
      ...(user.role === "ADMIN" ? {} : { merchantId: user.merchantId ?? "__none__" }),
    },
    orderBy: { createdAt: "asc" },
    take: 500,
  });
  const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>\"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\\\"": "&quot;", "'": "&#39;" }[char] ?? char));
  const labels = payments.map((payment) => {
    const itemSummary = Array.isArray(payment.items)
      ? payment.items.map((raw) => {
          if (typeof raw !== "object" || raw === null) return "";
          const item = raw as Record<string, unknown>;
          return `${String(item.name ?? "Item").slice(0, 120)} × ${Math.max(1, Number(item.quantity) || 1)}`;
        }).filter(Boolean).join(", ")
      : "";
    const address = [payment.buyerAddress, payment.buyerCity, payment.buyerPostalCode].filter(Boolean).join(", ");
    return `<section class="label"><header><strong>${escapeHtml(payment.merchantName)}</strong><span>ORDER ${escapeHtml(payment.orderId)}</span></header><h2>${escapeHtml(payment.buyerName ?? "Customer")}</h2><p class="address">${escapeHtml(address)}</p><p class="phone">${escapeHtml(payment.buyerPhone ?? "")}</p><hr><p><b>Items:</b> ${escapeHtml(itemSummary)}</p><p><b>Courier:</b> ${escapeHtml(payment.courierName ?? "")}</p><p><b>Tracking:</b> ${escapeHtml(payment.trackingNumber ?? "")}</p></section>`;
  }).join("\n");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>eMerchantLK Shipping Labels</title><style>@page{size:A4;margin:12mm}body{font-family:Arial,sans-serif;margin:0}.label{height:125mm;box-sizing:border-box;border:1px solid #222;padding:12mm;margin-bottom:8mm;page-break-inside:avoid}.label header{display:flex;justify-content:space-between;border-bottom:2px solid #222;padding-bottom:8px}.label h2{font-size:24pt}.address{font-size:18pt;line-height:1.5}.phone{font-size:15pt}.label p{font-size:12pt}@media print{.label{break-inside:avoid}.label:nth-child(2n){page-break-after:always}}</style></head><body>${labels}<script>window.addEventListener('load',()=>window.print())</script></body></html>`;
  return c.body(html, 200, { "Content-Type": "text/html; charset=utf-8", "Content-Disposition": 'inline; filename="emerchantlk-shipping-labels.html"', "Cache-Control": "no-store" });
});

merchantRoutes.get("/fulfillment/export.csv", async (c) => {
  const user = c.get("authUser")!;
  const prisma = c.get("prisma");
  const payments = await prisma.payment.findMany({
    where: { status: "VERIFIED", ...(user.role === "ADMIN" ? {} : { merchantId: user.merchantId ?? "__none__" }) },
    orderBy: { updatedAt: "asc" }, take: 1000,
  });
  const columns = ["orderId", "merchantName", "amount", "currency", "buyerName", "buyerPhone", "buyerAddress", "buyerCity", "buyerPostalCode", "courierName", "trackingNumber", "dispatchStatus", "dispatchedAt", "deliveredAt", "verifiedAt", "items"];
  const csvCell = (value: unknown) => {
    let text = typeof value === "string" ? value : value == null ? "" : JSON.stringify(value);
    if (/^[=+@\\-\\t\\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const rows = payments.map((p) => [p.orderId, p.merchantName, p.amount.toFixed(2), p.currency, p.buyerName, p.buyerPhone, p.buyerAddress, p.buyerCity, p.buyerPostalCode, p.courierName, p.trackingNumber, p.dispatchStatus, p.dispatchedAt?.toISOString(), p.deliveredAt?.toISOString(), p.updatedAt.toISOString(), p.items]);
  const csv = [columns, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
  return c.body(csv, 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="emerchantlk-fulfillment.csv"', "Cache-Control": "no-store" });
});
