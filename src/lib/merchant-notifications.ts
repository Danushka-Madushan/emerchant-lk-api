import type { PrismaClient } from "@prisma/client";
import type { Bindings } from "../types";

type NotificationResult = { id: string; delivered: boolean; attempted: number; error?: string };
let cachedAccessToken: { value: string; expiresAt: number } | null = null;

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function encodeJson(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

function pemToBytes(pem: string): Uint8Array {
  const normalized = pem.replace(/\\n/g, "\n");
  const body = normalized.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const binary = atob(body);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

let pendingAccessToken: Promise<string> | null = null;

async function getFcmAccessToken(env: Bindings): Promise<string> {
  if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 60_000) return cachedAccessToken.value;
  if (!pendingAccessToken) {
    pendingAccessToken = (async () => {
      if (!env.FCM_PROJECT_ID || !env.FCM_CLIENT_EMAIL || !env.FCM_PRIVATE_KEY) {
        throw new Error("FCM service-account configuration is incomplete.");
      }
      const now = Math.floor(Date.now() / 1000);
      const unsigned = `${encodeJson({ alg: "RS256", typ: "JWT" })}.${encodeJson({
        iss: env.FCM_CLIENT_EMAIL,
        scope: "https://www.googleapis.com/auth/firebase.messaging",
        aud: "https://oauth2.googleapis.com/token",
        iat: now,
        exp: now + 3600,
      })}`;
      const rawKey = pemToBytes(env.FCM_PRIVATE_KEY);
      const keyData = new ArrayBuffer(rawKey.byteLength);
      new Uint8Array(keyData).set(rawKey);
      const key = await crypto.subtle.importKey("pkcs8", keyData, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
      const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
      const assertion = `${unsigned}.${base64Url(new Uint8Array(signature))}`;
      const response = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error(`FCM OAuth token request failed (HTTP ${response.status}).`);
      const payload = await response.json() as { access_token?: string; expires_in?: number };
      if (!payload.access_token) throw new Error("FCM OAuth response did not include an access token.");
      cachedAccessToken = { value: payload.access_token, expiresAt: Date.now() + Math.max(60, payload.expires_in ?? 3600) * 1000 };
      return payload.access_token;
    })();
  }
  try {
    return await pendingAccessToken;
  } finally {
    pendingAccessToken = null;
  }
}

async function sendFcm(env: Bindings, token: string, notification: { title: string; body: string; target: string }): Promise<"sent" | "invalid"> {
  const accessToken = await getFcmAccessToken(env);
  const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(env.FCM_PROJECT_ID!)}/messages:send`, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({
      message: {
        token,
        notification: { title: notification.title, body: notification.body },
        data: { type: "RECEIPT_SUBMITTED", target: notification.target },
        android: { priority: "high" },
        apns: { payload: { aps: { sound: "default" } } },
      },
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (response.ok) return "sent";
  const detail = await response.text().catch(() => "");
  if (response.status === 404 || /UNREGISTERED/.test(detail)) return "invalid";
  throw new Error(`FCM delivery failed (HTTP ${response.status}): ${detail.slice(0, 160)}`);
}

export async function dispatchMerchantNotifications(
  prisma: PrismaClient,
  env: Bindings,
  options: { limit?: number; onlyId?: string; now?: Date } = {},
): Promise<{ processed: number; results: NotificationResult[] }> {
  const now = options.now ?? new Date();
  const limit = Math.max(1, Math.min(50, options.limit ?? 25));
  const due = await prisma.merchantNotification.findMany({
    where: {
      status: "QUEUED",
      nextAttemptAt: { lte: now },
      OR: [{ lockedAt: null }, { lockedAt: { lt: new Date(now.getTime() - 2 * 60_000) } }],
      ...(options.onlyId ? { id: options.onlyId } : {}),
    },
    orderBy: { createdAt: "asc" },
    take: limit,
  });
  const results: NotificationResult[] = [];
  for (const event of due) {
    const claimedAt = new Date();
    const claim = await prisma.merchantNotification.updateMany({
      where: { id: event.id, status: "QUEUED", OR: [{ lockedAt: null }, { lockedAt: { lt: new Date(claimedAt.getTime() - 2 * 60_000) } }] },
      data: { lockedAt: claimedAt },
    });
    if (claim.count !== 1) continue;
    try {
      const tokens = await prisma.merchantDeviceToken.findMany({
        where: { active: true, user: { status: "ACTIVE", role: "MERCHANT", merchantId: event.merchantId } },
        select: { id: true, token: true, tokenHash: true },
        take: 500,
      });
      const deliveredHashes = new Set(Array.isArray(event.deliveredTokenHashes) ? event.deliveredTokenHashes.filter((value): value is string => typeof value === "string") : []);
      const pendingDevices = tokens.filter((device) => !deliveredHashes.has(device.tokenHash));
      let firstFailure: Error | null = null;
      for (let offset = 0; offset < pendingDevices.length; offset += 50) {
        const group = pendingDevices.slice(offset, offset + 50);
        const outcomes = await Promise.all(group.map(async (device) => {
          try {
            return { device, result: await sendFcm(env, device.token, { title: event.title, body: event.body, target: event.target }), error: null as Error | null };
          } catch (error) {
            return { device, result: null, error: error instanceof Error ? error : new Error("Unknown FCM delivery failure.") };
          }
        }));
        for (const outcome of outcomes) {
          if (outcome.error) {
            if (/UNREGISTERED/.test(outcome.error.message)) await prisma.merchantDeviceToken.update({ where: { id: outcome.device.id }, data: { active: false } });
            else firstFailure ??= outcome.error;
          } else if (outcome.result === "invalid") {
            await prisma.merchantDeviceToken.update({ where: { id: outcome.device.id }, data: { active: false } });
          } else {
            deliveredHashes.add(outcome.device.tokenHash);
          }
        }
        if (deliveredHashes.size > 0) {
          await prisma.merchantNotification.update({ where: { id: event.id }, data: { deliveredTokenHashes: [...deliveredHashes] } });
        }
      }
      if (firstFailure) throw firstFailure;
      if (tokens.length === 0) {
        await prisma.merchantNotification.update({ where: { id: event.id }, data: { status: "NO_DEVICES", attempts: { increment: 1 }, lockedAt: null, lastError: "No active merchant device tokens were registered." } });
        results.push({ id: event.id, delivered: false, attempted: 0, error: "No active devices are registered." });
        continue;
      }
      if (deliveredHashes.size === 0) throw new Error("No registered device accepted the notification.");
      await prisma.merchantNotification.update({ where: { id: event.id }, data: { status: "DELIVERED", deliveredAt: new Date(), attempts: { increment: 1 }, lockedAt: null, lastError: null } });
      results.push({ id: event.id, delivered: true, attempted: tokens.length });
    } catch (error) {
      const attempts = event.attempts + 1;
      const terminal = attempts >= 8;
      const delayMs = Math.min(6 * 60 * 60_000, 30_000 * 2 ** Math.min(attempts - 1, 10));
      await prisma.merchantNotification.update({
        where: { id: event.id },
        data: { status: terminal ? "FAILED" : "QUEUED", attempts, lockedAt: null, nextAttemptAt: new Date(Date.now() + delayMs), lastError: error instanceof Error ? error.message.slice(0, 300) : "Unknown FCM delivery failure." },
      });
      results.push({ id: event.id, delivered: false, attempted: 0, error: terminal ? "Retry limit reached." : "Delivery will be retried." });
    }
  }
  return { processed: results.length, results };
}
