import { Hono } from "hono";
import { hashPassword, signJwt, verifyPassword } from "../lib/auth";
import { requireAuth } from "../middleware/auth";
import type { AppEnv } from "../types";

export const authRoutes = new Hono<AppEnv>();

authRoutes.post("/login", async (c) => {
  const body = await c.req.json<{ email?: unknown; password?: unknown }>().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!email || !password) {
    return c.json({ error: "Email and password are required." }, 400);
  }

  const secret = c.env.JWT_SECRET;
  if (!secret) {
    return c.json({ error: "JWT_SECRET is not configured." }, 500);
  }

  const prisma = c.get("prisma");

  // Optional one-time admin bootstrap if no ADMIN user exists yet
  const bootstrapEmail = c.env.ADMIN_BOOTSTRAP_EMAIL?.trim().toLowerCase();
  const bootstrapPass = c.env.ADMIN_BOOTSTRAP_PASSWORD;
  if (bootstrapEmail && bootstrapPass && email === bootstrapEmail && password === bootstrapPass) {
    const adminCount = await prisma.user.count({ where: { role: "ADMIN" } });
    if (adminCount === 0) {
      const passwordHash = await hashPassword(bootstrapPass);
      await prisma.user.create({
        data: {
          email: bootstrapEmail,
          passwordHash,
          role: "ADMIN",
          status: "ACTIVE",
        },
      });
    }
  }

  const user = await prisma.user.findUnique({
    where: { email },
    include: { merchant: true },
  });

  if (!user) {
    return c.json({ error: "Invalid email or password." }, 401);
  }

  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) {
    return c.json({ error: "Invalid email or password." }, 401);
  }

  if (user.status !== "ACTIVE") {
    return c.json({ error: "Account is suspended." }, 403);
  }
  if (user.role === "MERCHANT" && user.merchant && user.merchant.status !== "ACTIVE") {
    return c.json({ error: "Merchant account is suspended." }, 403);
  }

  const token = await signJwt(
    {
      sub: user.id,
      email: user.email,
      role: user.role,
      merchantId: user.merchantId,
    },
    secret
  );

  return c.json({
    token,
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
      merchantId: user.merchantId,
      merchant: user.merchant
        ? {
            id: user.merchant.id,
            businessName: user.merchant.businessName,
            contactName: user.merchant.contactName,
            bankName: user.merchant.bankName,
            accountNumber: user.merchant.accountNumber,
            accountHolder: user.merchant.accountHolder,
            plan: user.merchant.plan,
            status: user.merchant.status,
          }
        : null,
    },
  });
});

authRoutes.get("/me", requireAuth(), async (c) => {
  const authUser = c.get("authUser")!;
  const prisma = c.get("prisma");
  const user = await prisma.user.findUnique({
    where: { id: authUser.id },
    include: { merchant: true },
  });

  if (!user) {
    return c.json({ error: "User not found." }, 404);
  }

  return c.json({
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
      merchantId: user.merchantId,
      merchant: user.merchant
        ? {
            id: user.merchant.id,
            businessName: user.merchant.businessName,
            contactName: user.merchant.contactName,
            bankName: user.merchant.bankName,
            accountNumber: user.merchant.accountNumber,
            accountHolder: user.merchant.accountHolder,
            plan: user.merchant.plan,
            status: user.merchant.status,
          }
        : null,
    },
  });
});
