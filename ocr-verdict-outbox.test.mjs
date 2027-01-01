import test from "node:test";
import assert from "node:assert/strict";
import { dispatchOcrVerdictOutbox } from "./src/lib/ocr-verdict-outbox.ts";

function makeOutboxRow(overrides = {}) {
  return {
    id: "outbox-1",
    receiptSubmissionId: "receipt-db-1",
    ocrReceiptId: "ocr-receipt-1",
    buyerPhone: "+94771234567",
    verdict: "rejected_fraud",
    status: "PENDING",
    attempts: 0,
    nextAttemptAt: new Date(Date.now() - 1_000),
    lockedAt: null,
    deliveredAt: null,
    lastError: null,
    createdAt: new Date(Date.now() - 2_000),
    ...overrides,
  };
}

function makePrisma(row, { allowClaim = true } = {}) {
  return {
    row,
    ocrVerdictOutbox: {
      async findMany({ where, take }) {
        const matchesId = !where.id || row.id === where.id;
        const due = row.nextAttemptAt <= where.nextAttemptAt.lte;
        const leaseCutoff = where.OR[1].lockedAt.lt;
        const unlocked = row.lockedAt === null || row.lockedAt < leaseCutoff;
        return row.status === where.status && matchesId && due && unlocked ? [row].slice(0, take) : [];
      },
      async updateMany({ where, data }) {
        if (!allowClaim) return { count: 0 };
        if (row.id !== where.id || row.status !== where.status) return { count: 0 };
        if (where.nextAttemptAt && row.nextAttemptAt > where.nextAttemptAt.lte) return { count: 0 };
        if (where.OR) {
          const leaseCutoff = where.OR[1].lockedAt.lt;
          const unlocked = row.lockedAt === null || row.lockedAt < leaseCutoff;
          if (data.lockedAt && !unlocked) return { count: 0 };
        }
        if (where.lockedAt && row.lockedAt?.getTime() !== where.lockedAt.getTime()) return { count: 0 };

        if (data.lockedAt !== undefined) row.lockedAt = data.lockedAt;
        if (data.status !== undefined) row.status = data.status;
        if (data.attempts?.increment) row.attempts += data.attempts.increment;
        if (data.deliveredAt !== undefined) row.deliveredAt = data.deliveredAt;
        if (data.nextAttemptAt !== undefined) row.nextAttemptAt = data.nextAttemptAt;
        if (data.lastError !== undefined) row.lastError = data.lastError;
        return { count: 1 };
      },
    },
  };
}

test("outbox delivers a verdict with the internal key and marks it delivered exactly once", async () => {
  const prisma = makePrisma(makeOutboxRow());
  let calls = 0;
  const fetcher = async (url, init) => {
    calls += 1;
    assert.equal(String(url), "https://ocr.example/receipts/ocr-receipt-1/verdict");
    assert.equal(init.method, "POST");
    assert.equal(init.headers["X-OCR-API-Key"], "shared-secret");
    assert.equal(new URLSearchParams(init.body).get("verdict"), "rejected_fraud");
    assert.equal(new URLSearchParams(init.body).get("buyer_phone"), "+94771234567");
    return Response.json({ receipt_id: "ocr-receipt-1", already_applied: false });
  };

  const first = await dispatchOcrVerdictOutbox(
    prisma,
    { OCR_API_URL: "https://ocr.example/", OCR_INTERNAL_API_KEY: "shared-secret" },
    { limit: 1 },
    fetcher,
  );
  assert.equal(first.claimed, 1);
  assert.equal(first.delivered, 1);
  assert.equal(prisma.row.status, "DELIVERED");
  assert.equal(prisma.row.attempts, 1);
  assert.equal(prisma.row.lockedAt, null);
  assert.ok(prisma.row.deliveredAt instanceof Date);

  const second = await dispatchOcrVerdictOutbox(
    prisma,
    { OCR_API_URL: "https://ocr.example", OCR_INTERNAL_API_KEY: "shared-secret" },
    { limit: 1 },
    fetcher,
  );
  assert.equal(second.claimed, 0);
  assert.equal(calls, 1);
});

test("outbox retains failed delivery and schedules a retry without losing the verdict", async () => {
  const prisma = makePrisma(makeOutboxRow());
  const now = new Date();
  const result = await dispatchOcrVerdictOutbox(
    prisma,
    { OCR_API_URL: "https://ocr.example", OCR_INTERNAL_API_KEY: "shared-secret" },
    { now, limit: 1 },
    async () => new Response("temporary outage", { status: 503 }),
  );

  assert.equal(result.claimed, 1);
  assert.equal(result.delivered, 0);
  assert.equal(result.deferred, 1);
  assert.equal(prisma.row.status, "PENDING");
  assert.equal(prisma.row.attempts, 1);
  assert.equal(prisma.row.lockedAt, null);
  assert.match(prisma.row.lastError, /HTTP 503/);
  assert.ok(prisma.row.nextAttemptAt > now);
});

test("outbox fails closed and retries when the OCR key is not configured", async () => {
  const prisma = makePrisma(makeOutboxRow());
  let called = false;
  const result = await dispatchOcrVerdictOutbox(
    prisma,
    { OCR_API_URL: "https://ocr.example", OCR_INTERNAL_API_KEY: "" },
    { limit: 1 },
    async () => {
      called = true;
      return Response.json({});
    },
  );

  assert.equal(called, false);
  assert.equal(result.deferred, 1);
  assert.equal(prisma.row.status, "PENDING");
  assert.match(prisma.row.lastError, /OCR_INTERNAL_API_KEY/);
});

test("outbox skips an event already leased by another worker", async () => {
  const row = makeOutboxRow({ lockedAt: new Date() });
  const prisma = makePrisma(row, { allowClaim: false });
  let called = false;
  const result = await dispatchOcrVerdictOutbox(
    prisma,
    { OCR_API_URL: "https://ocr.example", OCR_INTERNAL_API_KEY: "shared-secret" },
    { limit: 1 },
    async () => {
      called = true;
      return Response.json({});
    },
  );

  assert.equal(result.claimed, 0);
  assert.equal(called, false);
});
