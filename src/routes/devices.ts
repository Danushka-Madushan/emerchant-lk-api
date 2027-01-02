import { createHash } from "node:crypto";
import { Hono } from "hono";
import { requireAuth } from "../middleware/auth";
import type { AppEnv } from "../types";

export const deviceRoutes = new Hono<AppEnv>();
deviceRoutes.use("*", requireAuth(["MERCHANT"]));

deviceRoutes.post("/", async (c) => {
  const user = c.get("authUser")!;
  if (!user.merchantId) return c.json({ error: "Merchant profile required." }, 400);
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  const token = typeof body?.token === "string" ? body.token.trim() : "";
  const platform = typeof body?.platform === "string" ? body.platform.toUpperCase() : "";
  const deviceLabel = typeof body?.deviceLabel === "string" ? body.deviceLabel.trim().slice(0, 80) : null;
  if (token.length < 40 || token.length > 4096 || !["ANDROID", "IOS"].includes(platform)) {
    return c.json({ error: "A valid FCM token and platform (ANDROID or IOS) are required." }, 400);
  }
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const prisma = c.get("prisma");
  const existing = await prisma.merchantDeviceToken.findUnique({ where: { tokenHash }, select: { id: true, userId: true } });
  if (existing && existing.userId !== user.id) {
    return c.json({ error: "This device token is already registered to another merchant user. Revoke it from that account before transferring the device." }, 409);
  }
  const device = await prisma.merchantDeviceToken.upsert({
    where: { tokenHash },
    create: { userId: user.id, platform, token, tokenHash, deviceLabel, active: true, lastSeenAt: new Date() },
    update: { userId: user.id, platform, token, deviceLabel, active: true, lastSeenAt: new Date() },
    select: { id: true, platform: true, active: true, lastSeenAt: true },
  });
  return c.json({ device }, 200);
});

deviceRoutes.delete("/:deviceId", async (c) => {
  const user = c.get("authUser")!;
  const deviceId = c.req.param("deviceId");
  const result = await c.get("prisma").merchantDeviceToken.updateMany({
    where: { id: deviceId, userId: user.id, active: true },
    data: { active: false },
  });
  return result.count ? c.json({ revoked: true }) : c.json({ error: "Device token not found." }, 404);
});

deviceRoutes.get("/notifications", async (c) => {
  const user = c.get("authUser")!;
  if (!user.merchantId) return c.json({ notifications: [] });
  const page = Math.max(1, Math.min(10000, Number(c.req.query("page")) || 1));
  const pageSize = Math.max(1, Math.min(50, Number(c.req.query("pageSize")) || 20));
  const prisma = c.get("prisma");
  const where = { merchantId: user.merchantId };
  const [total, notifications] = await Promise.all([
    prisma.merchantNotification.count({ where }),
    prisma.merchantNotification.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: { id: true, type: true, title: true, body: true, target: true, status: true, attempts: true, deliveredAt: true, createdAt: true },
    }),
  ]);
  return c.json({ notifications, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
});
