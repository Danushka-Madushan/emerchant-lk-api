import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDailyAnalyticsSeries,
  sriLankaDateKey,
  sriLankaDayStartUtc,
  summarizeVerifications,
} from "./src/lib/analytics.ts";

const date = (value) => new Date(value);

test("Sri Lanka calendar keys follow the Asia/Colombo day boundary", () => {
  assert.equal(sriLankaDateKey(date("2027-01-01T20:00:00.000Z")), "2027-01-02");
  assert.equal(sriLankaDateKey(date("2027-01-02T18:29:59.000Z")), "2027-01-02");
  assert.equal(sriLankaDateKey(date("2027-01-02T18:30:00.000Z")), "2027-01-03");
});

test("Sri Lanka day boundaries are midnight local time represented in UTC", () => {
  assert.equal(
    sriLankaDayStartUtc(date("2027-01-02T08:00:00.000Z")).toISOString(),
    "2027-01-01T18:30:00.000Z",
  );
  assert.equal(
    sriLankaDayStartUtc(date("2027-01-02T08:00:00.000Z"), 1).toISOString(),
    "2026-12-31T18:30:00.000Z",
  );
});

test("verification summary uses merchant verdict timestamps and decimal-safe formatted totals", () => {
  const createdAt = date("2027-01-02T01:00:00Z");
  const summary = summarizeVerifications([
    { createdAt: date("2027-01-02T02:00:00Z"), payment: { createdAt, amount: "1200.50" } },
    { createdAt: date("2027-01-02T04:00:00Z"), payment: { createdAt, amount: "799.50" } },
    { createdAt: date("2027-01-02T03:00:00Z"), payment: { createdAt, amount: "500.00" } },
  ]);

  assert.deepEqual(summary, {
    verifiedCount: 3,
    verifiedAmount: "2500.00",
    averageVerificationMinutes: 120,
    medianVerificationMinutes: 120,
    conversionTimeSampleCount: 3,
  });
});

test("daily series separates outstanding amounts from verified event amounts", () => {
  const start = date("2027-01-01T18:30:00.000Z");
  const result = buildDailyAnalyticsSeries(
    2,
    start,
    [
      { createdAt: date("2027-01-01T20:00:00Z"), status: "PENDING", amount: "100.25" },
      { createdAt: date("2027-01-02T02:00:00Z"), status: "PROCESSING", amount: "200.50" },
      { createdAt: date("2027-01-02T03:00:00Z"), status: "VERIFIED", amount: "50.00" },
    ],
    [
      { createdAt: date("2027-01-02T20:00:00Z"), payment: { createdAt: date("2027-01-02T03:00:00Z"), amount: "50.00" } },
    ],
  );

  assert.equal(result.length, 2);
  assert.equal(result[0].date, "2027-01-02");
  assert.equal(result[0].pendingAmount, "100.25");
  assert.equal(result[0].processingAmount, "200.50");
  assert.equal(result[0].verifiedAmount, "0.00");
  assert.equal(result[0].verifiedCohortCount, 1);
  assert.equal(result[0].conversionRate, 33.33);
  assert.equal(result[1].date, "2027-01-03");
  assert.equal(result[1].verifiedCount, 1);
  assert.equal(result[1].verifiedAmount, "50.00");
  assert.equal(result[1].verifiedCohortCount, 0);
  assert.equal(result[1].conversionRate, 0);
  assert.equal(result[1].verifiedRevenue, "50.00");
  assert.equal(result[1].averageVerificationMinutes, 1020);
});

test("empty verification periods return zero metrics without NaN values", () => {
  assert.deepEqual(summarizeVerifications([]), {
    verifiedCount: 0,
    verifiedAmount: "0.00",
    averageVerificationMinutes: 0,
    medianVerificationMinutes: 0,
    conversionTimeSampleCount: 0,
  });
});
