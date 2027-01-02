import { Hono } from "hono";
import { cors } from "hono/cors";
import { createPrismaClient } from "./lib/prisma";
import { dispatchOcrVerdictOutbox } from "./lib/ocr-verdict-outbox";
import { dispatchMerchantNotifications } from "./lib/merchant-notifications";
import { deviceRoutes } from "./routes/devices";
import { dispatchRoutes } from "./routes/dispatch";
import { adminRoutes } from "./routes/admin";
import { authRoutes } from "./routes/auth";
import { merchantRoutes } from "./routes/merchant";
import { publicRoutes } from "./routes/public";
import type { AppEnv, Bindings } from "./types";

const app = new Hono<AppEnv>();

app.use("*", async (c, next) => {
  const rawOrigins =
    c.env.CORS_ALLOWED_ORIGINS ??
    [
      "https://emerchantlk.app",
      "https://portal.emerchantlk.app",
      "https://payments.emerchantlk.app",
      "http://localhost:5173",
      "http://localhost:5174",
      "http://localhost:5175",
    ].join(",");
  const allowed = rawOrigins
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const middleware = cors({
    origin: (origin) => {
      if (!origin) return allowed[0] ?? "*";
      if (allowed.includes("*") || allowed.includes(origin)) return origin;
      return allowed[0] ?? "";
    },
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    maxAge: 86400,
  });

  return middleware(c, next);
});

app.use("/api/*", async (c, next) => {
  const prisma = createPrismaClient(c.env.DATABASE_URL);
  c.set("prisma", prisma);
  try {
    await next();
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
});

app.get("/health", (c) =>
  c.json({
    ok: true,
    service: "emerchant-lk-api",
    runtime: "cloudflare-workers-hono",
  })
);

app.route("/api/auth", authRoutes);
app.route("/api/public", publicRoutes);
app.route("/api/merchant", merchantRoutes);
app.route("/api/merchant/devices", deviceRoutes);
app.route("/api/merchant/dispatch-batches", dispatchRoutes);
app.route("/api/admin", adminRoutes);

// Backwards-compatible public aliases for receipt-portal
app.route("/api", publicRoutes);

app.onError((err, c) => {
  console.error("Unhandled API error:", err);
  return c.json({ error: err.message || "Internal server error." }, 500);
});

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Bindings, _ctx: ExecutionContext) {
    const prisma = createPrismaClient(env.DATABASE_URL);
    try {
      try {
        const sync = await dispatchOcrVerdictOutbox(prisma, env, { limit: 50 });
        if (sync.claimed > 0) {
          console.log(`OCR verdict outbox: claimed=${sync.claimed}, delivered=${sync.delivered}, deferred=${sync.deferred}`);
        }
      } catch (error) {
        console.error("OCR verdict outbox processing failed:", error instanceof Error ? error.message : "unknown error");
      }

      try {
        const notifications = await dispatchMerchantNotifications(prisma, env, { limit: 50 });
        if (notifications.processed > 0) console.log(`Merchant notifications: processed=${notifications.processed}, delivered=${notifications.results.filter((item) => item.delivered).length}`);
      } catch (error) {
        console.error("Merchant notification delivery failed:", error instanceof Error ? error.message : "unknown error");
      }

      const now = new Date();
      const expiredCount = await prisma.$transaction(async (tx) => {
        const expiredPayments = await tx.payment.findMany({
          where: { status: "PENDING", stockHoldExpiresAt: { not: null, lt: now }, receipts: { none: {} } },
          select: { id: true }, take: 500,
        });
        for (const payment of expiredPayments) {
          // Claim the expiry transition first; receipt uploads or another cron
          // may have changed this payment since the initial candidate query.
          const expired = await tx.payment.updateMany({
            where: { id: payment.id, status: "PENDING", stockHoldExpiresAt: { not: null, lt: now }, receipts: { none: {} } },
            data: { status: "REJECTED" },
          });
          if (expired.count !== 1) continue;
          await tx.paymentAuditEvent.create({
            data: {
              paymentId: payment.id,
              event: "PAYMENT_LINK_EXPIRED",
              fromStatus: "PENDING",
              toStatus: "REJECTED",
              metadata: { reason: "receipt_not_submitted_before_stock_hold_expiry" },
            },
          });
          const held = await tx.inventoryReservation.findMany({ where: { paymentId: payment.id, status: "HELD" } });
          for (const reservation of held) {
            const released = await tx.inventoryReservation.updateMany({ where: { id: reservation.id, status: "HELD" }, data: { status: "RELEASED", releasedAt: now } });
            if (released.count === 1) {
              await tx.inventoryItem.update({ where: { id: reservation.inventoryItemId }, data: { stockQuantity: { increment: reservation.quantity } } });
              await tx.paymentAuditEvent.create({ data: { paymentId: payment.id, event: "INVENTORY_STOCK_RELEASED", metadata: { inventoryItemId: reservation.inventoryItemId, quantity: reservation.quantity, reason: "PAYMENT_LINK_EXPIRY" } } });
            }
          }

        }
        return expiredPayments.length;
      });
      console.log(`Expired ${expiredCount} unsubmitted payment links and released held inventory.`);
    } finally {
      await prisma.$disconnect().catch(() => {});
    }
  },
};
