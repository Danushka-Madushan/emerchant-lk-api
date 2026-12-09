import { Hono } from "hono";
import { generateTempPassword, hashPassword } from "../lib/auth";
import { requireAuth } from "../middleware/auth";
import type { AppEnv } from "../types";

export const adminRoutes = new Hono<AppEnv>();

adminRoutes.use("*", requireAuth(["ADMIN"]));

adminRoutes.get("/overview", async (c) => {
  const prisma = c.get("prisma");
  const [totalMerchants, activeMerchants, pendingApplications, totalPayments, totalReceipts] =
    await Promise.all([
      prisma.merchant.count(),
      prisma.merchant.count({ where: { status: "ACTIVE" } }),
      prisma.merchantApplication.count({ where: { status: "PENDING" } }),
      prisma.payment.count(),
      prisma.receiptSubmission.count(),
    ]);

  return c.json({
    overview: {
      totalMerchants,
      activeMerchants,
      pendingApplications,
      totalPayments,
      totalReceipts,
    },
  });
});

adminRoutes.get("/applications", async (c) => {
  const status = c.req.query("status");
  const prisma = c.get("prisma");
  const applications = await prisma.merchantApplication.findMany({
    where:
      status === "PENDING" || status === "APPROVED" || status === "REJECTED"
        ? { status }
        : undefined,
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  return c.json({ applications });
});

adminRoutes.post("/applications/:id/approve", async (c) => {
  const admin = c.get("authUser")!;
  const id = c.req.param("id");
  const body = await c.req
    .json<{ password?: unknown }>()
    .catch((): { password?: unknown } => ({}));
  const prisma = c.get("prisma");

  const app = await prisma.merchantApplication.findUnique({ where: { id } });
  if (!app) {
    return c.json({ error: "Application not found." }, 404);
  }
  if (app.status !== "PENDING") {
    return c.json({ error: `Application is already ${app.status}.` }, 409);
  }

  const existingUser = await prisma.user.findUnique({ where: { email: app.email } });
  if (existingUser) {
    return c.json({ error: "A user with this email already exists." }, 409);
  }

  const rawPassword =
    typeof body.password === "string" && body.password.trim().length >= 8
      ? body.password.trim()
      : generateTempPassword(12);
  const passwordHash = await hashPassword(rawPassword);

  const result = await prisma.$transaction(async (tx) => {
    const merchant = await tx.merchant.create({
      data: {
        businessName: app.businessName,
        contactName: app.contactName,
        email: app.email,
        phone: app.phone,
        bankName: app.bankName,
        accountNumber: app.accountNumber,
        accountHolder: app.accountHolder,
        plan: app.plan,
        status: "ACTIVE",
      },
    });

    const user = await tx.user.create({
      data: {
        email: app.email,
        passwordHash,
        role: "MERCHANT",
        status: "ACTIVE",
        merchantId: merchant.id,
      },
    });

    const updatedApp = await tx.merchantApplication.update({
      where: { id: app.id },
      data: {
        status: "APPROVED",
        reviewedAt: new Date(),
        reviewedBy: admin.email,
      },
    });

    return { merchant, user: { id: user.id, email: user.email, role: user.role }, application: updatedApp };
  });

  return c.json({
    ...result,
    issuedPassword: rawPassword,
  });
});

adminRoutes.post("/applications/:id/reject", async (c) => {
  const admin = c.get("authUser")!;
  const id = c.req.param("id");
  const prisma = c.get("prisma");

  const app = await prisma.merchantApplication.findUnique({ where: { id } });
  if (!app) {
    return c.json({ error: "Application not found." }, 404);
  }

  const updated = await prisma.merchantApplication.update({
    where: { id },
    data: {
      status: "REJECTED",
      reviewedAt: new Date(),
      reviewedBy: admin.email,
    },
  });

  return c.json({ application: updated });
});

adminRoutes.get("/merchants", async (c) => {
  const prisma = c.get("prisma");
  const merchants = await prisma.merchant.findMany({
    include: {
      _count: { select: { payments: true, inventoryItems: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return c.json({ merchants });
});

adminRoutes.post("/merchants", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    return c.json({ error: "Invalid JSON payload." }, 400);
  }

  const businessName = typeof body.businessName === "string" ? body.businessName.trim() : "";
  const contactName = typeof body.contactName === "string" ? body.contactName.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const phone = typeof body.phone === "string" ? body.phone.trim() : null;
  const bankName = typeof body.bankName === "string" ? body.bankName.trim() : "";
  const accountNumber = typeof body.accountNumber === "string" ? body.accountNumber.trim() : "";
  const accountHolder =
    typeof body.accountHolder === "string" && body.accountHolder.trim()
      ? body.accountHolder.trim()
      : null;
  const rawPlan = typeof body.plan === "string" ? body.plan.toUpperCase() : "STARTER";
  const plan = rawPlan === "GROWTH" || rawPlan === "ENTERPRISE" ? rawPlan : "STARTER";

  if (!businessName || !contactName || !email || !bankName || !accountNumber) {
    return c.json(
      { error: "businessName, contactName, email, bankName, and accountNumber are required." },
      400
    );
  }

  const prisma = c.get("prisma");
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return c.json({ error: "A user with this email already exists." }, 409);
  }

  const rawPassword =
    typeof body.password === "string" && body.password.trim().length >= 8
      ? body.password.trim()
      : generateTempPassword(12);
  const passwordHash = await hashPassword(rawPassword);

  const created = await prisma.$transaction(async (tx) => {
    const merchant = await tx.merchant.create({
      data: {
        businessName,
        contactName,
        email,
        phone,
        bankName,
        accountNumber,
        accountHolder,
        plan,
        status: "ACTIVE",
      },
    });
    const user = await tx.user.create({
      data: {
        email,
        passwordHash,
        role: "MERCHANT",
        status: "ACTIVE",
        merchantId: merchant.id,
      },
    });
    return { merchant, user: { id: user.id, email: user.email, role: user.role } };
  });

  return c.json({ ...created, issuedPassword: rawPassword }, 201);
});

adminRoutes.patch("/merchants/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    return c.json({ error: "Invalid JSON payload." }, 400);
  }

  const prisma = c.get("prisma");
  const existing = await prisma.merchant.findUnique({ where: { id } });
  if (!existing) {
    return c.json({ error: "Merchant not found." }, 404);
  }

  const nextStatus =
    body.status === "ACTIVE" || body.status === "SUSPENDED" ? body.status : undefined;
  const nextPlan =
    body.plan === "STARTER" || body.plan === "GROWTH" || body.plan === "ENTERPRISE"
      ? body.plan
      : undefined;

  const updated = await prisma.$transaction(async (tx) => {
    const merchant = await tx.merchant.update({
      where: { id },
      data: {
        ...(nextStatus ? { status: nextStatus } : {}),
        ...(nextPlan ? { plan: nextPlan } : {}),
      },
    });

    if (nextStatus) {
      await tx.user.updateMany({
        where: { merchantId: id },
        data: { status: nextStatus },
      });
    }

    return merchant;
  });

  return c.json({ merchant: updated });
});
