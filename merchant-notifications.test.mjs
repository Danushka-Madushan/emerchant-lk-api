import test from "node:test";
import assert from "node:assert/strict";
import { dispatchMerchantNotifications } from "./src/lib/merchant-notifications.ts";

function makeNotification(overrides = {}) {
  return {
    id: "notification-1",
    merchantId: "merchant-1",
    paymentId: "payment-1",
    receiptId: "receipt-1",
    type: "RECEIPT_SUBMITTED",
    title: "New receipt submitted",
    body: "A buyer submitted a bank slip for order ORD-1.",
    target: "/dashboard?payment=payment-1",
    status: "QUEUED",
    attempts: 0,
    nextAttemptAt: new Date(Date.now() - 1000),
    lockedAt: null,
    createdAt: new Date(Date.now() - 2000),
    ...overrides,
  };
}

function makePrisma(event, devices = []) {
  const prisma = {
    event,
    devices,
    merchantNotification: {
      async findMany({ where, take }) {
        const due = event.status === where.status
          && event.nextAttemptAt <= where.nextAttemptAt.lte
          && (event.lockedAt === null || event.lockedAt < where.OR[1].lockedAt.lt)
          && (!where.id || event.id === where.id);
        return due ? [event].slice(0, take) : [];
      },
      async updateMany({ where, data }) {
        if (event.id !== where.id || event.status !== where.status) return { count: 0 };
        if (event.lockedAt && event.lockedAt >= where.OR[1].lockedAt.lt) return { count: 0 };
        event.lockedAt = data.lockedAt;
        return { count: 1 };
      },
      async update({ data }) {
        for (const [key, value] of Object.entries(data)) {
          if (key === "attempts" && value?.increment) event.attempts += value.increment;
          else event[key] = value;
        }
        return event;
      },
    },
    merchantDeviceToken: {
      async findMany() { return devices; },
      async update({ where, data }) {
        const device = devices.find((item) => item.id === where.id);
        if (device) Object.assign(device, data);
        return device;
      },
    },
  };
  return prisma;
}

test("receipt notification with no registered devices is marked NO_DEVICES, not delivered", async () => {
  const event = makeNotification();
  const prisma = makePrisma(event);
  const result = await dispatchMerchantNotifications(prisma, {}, { limit: 1 });
  assert.equal(result.processed, 1);
  assert.equal(result.results[0].delivered, false);
  assert.equal(event.status, "NO_DEVICES");
  assert.equal(event.deliveredAt, undefined);
  assert.equal(event.lockedAt, null);
});

test("FCM configuration failure keeps the notification queued with exponential retry", async () => {
  const event = makeNotification();
  const prisma = makePrisma(event, [{ id: "device-1", token: "private-fcm-token" }]);
  const now = new Date();
  const result = await dispatchMerchantNotifications(prisma, {}, { limit: 1, now });
  assert.equal(result.processed, 1);
  assert.equal(event.status, "QUEUED");
  assert.equal(event.attempts, 1);
  assert.ok(event.nextAttemptAt > now);
  assert.equal(event.lockedAt, null);
  assert.doesNotMatch(event.lastError, /private-fcm-token/);
});

test("leased notification is not claimed twice", async () => {
  const event = makeNotification({ lockedAt: new Date(Date.now() - 10_000) });
  const prisma = makePrisma(event, []);
  const result = await dispatchMerchantNotifications(prisma, {}, { limit: 1 });
  assert.equal(result.processed, 0);
  assert.equal(event.status, "QUEUED");
});

test("a device acknowledged on a prior attempt is not sent again", async () => {
  const event = makeNotification({ deliveredTokenHashes: ["device-hash"] });
  const prisma = makePrisma(event, [{ id: "device-1", token: "token", tokenHash: "device-hash" }]);
  const result = await dispatchMerchantNotifications(prisma, {}, { limit: 1 });
  assert.equal(result.results[0].delivered, true);
  assert.equal(event.status, "DELIVERED");
  assert.deepEqual(event.deliveredTokenHashes, ["device-hash"]);
});
