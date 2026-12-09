import type { UserRole } from "@prisma/client";
import type { MiddlewareHandler } from "hono";
import { verifyJwt } from "../lib/auth";
import type { AppEnv } from "../types";

export function requireAuth(allowedRoles?: UserRole[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const authHeader = c.req.header("Authorization") ?? "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token) {
      return c.json({ error: "Authentication required." }, 401);
    }

    const secret = c.env.JWT_SECRET;
    if (!secret) {
      return c.json({ error: "JWT_SECRET is not configured." }, 500);
    }

    const payload = await verifyJwt(token, secret);
    if (!payload) {
      return c.json({ error: "Invalid or expired session token." }, 401);
    }

    if (allowedRoles && !allowedRoles.includes(payload.role)) {
      return c.json({ error: "Insufficient permissions." }, 403);
    }

    const prisma = c.get("prisma");
    const dbUser = await prisma.user.findUnique({
      where: { id: payload.sub },
      include: { merchant: true },
    });

    if (!dbUser || dbUser.status !== "ACTIVE") {
      return c.json({ error: "Account is inactive or suspended." }, 403);
    }
    if (dbUser.role === "MERCHANT" && dbUser.merchant && dbUser.merchant.status !== "ACTIVE") {
      return c.json({ error: "Merchant account is suspended." }, 403);
    }

    c.set("authUser", {
      id: dbUser.id,
      email: dbUser.email,
      role: dbUser.role,
      merchantId: dbUser.merchantId,
    });

    await next();
  };
}
