import type { PrismaClient, UserRole } from "@prisma/client";

export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Bindings {
  DATABASE_URL: string;
  PUBLIC_LOOKUP_LIMITER?: RateLimitBinding;
  RECEIPT_UPLOAD_LIMITER?: RateLimitBinding;
  JWT_SECRET: string;
  IMGBB_API_KEY?: string;
  OCR_API_URL?: string;
  OCR_INTERNAL_API_KEY?: string;
  FCM_PROJECT_ID?: string;
  FCM_CLIENT_EMAIL?: string;
  FCM_PRIVATE_KEY?: string;
  RECEIPT_PORTAL_URL?: string;
  CORS_ALLOWED_ORIGINS?: string;
  ADMIN_BOOTSTRAP_EMAIL?: string;
  ADMIN_BOOTSTRAP_PASSWORD?: string;
  TASK_SECRET?: string;
}

export interface AuthUser {
  id: string;
  email: string;
  role: UserRole;
  merchantId: string | null;
}

export interface Variables {
  prisma: PrismaClient;
  authUser?: AuthUser;
}

export type AppEnv = {
  Bindings: Bindings;
  Variables: Variables;
};
