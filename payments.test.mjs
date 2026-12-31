import test from "node:test";
import assert from "node:assert/strict";
import { buildPaymentLink, sanitizeItems, validateDispatchTransition, normalizeRiskReportInput, calculateMerchantRiskProfile, normalizePhoneDigits, normalizeBankReference, isBeneficiaryAccountMismatch, isRateLimitAllowed } from "./src/lib/payments.ts";

test("payment link trims trailing slashes and URL-encodes payment id", () => {
  assert.equal(buildPaymentLink("https://pay.example///", "pay id/123"), "https://pay.example/slip_upload/pay%20id%2F123");
});

test("payment link uses local fallback when portal URL is blank", () => {
  assert.equal(buildPaymentLink("", "abc"), "http://localhost:5173/slip_upload/abc");
});

test("item sanitizer normalizes SKU, defaults quantity/price and rounds to cents", () => {
  assert.deepEqual(sanitizeItems([{ sku: " abc-1 ", name: "  Widget  ", unitPrice: 12.345 }]), [{ sku: "ABC-1", name: "Widget", quantity: 1, unitPrice: 12.35 }]);
});

test("item sanitizer rejects invalid quantity and non-finite or negative prices", () => {
  assert.deepEqual(sanitizeItems([
    { name: "zero", quantity: 0, unitPrice: 1 },
    { name: "fraction", quantity: 1.5, unitPrice: 1 },
    { name: "negative", quantity: 1, unitPrice: -1 },
    { name: "infinite", quantity: 1, unitPrice: Infinity },
  ]), []);
});

test("item sanitizer caps name length, SKU length and accepted line count", () => {
  const items = Array.from({ length: 51 }, () => ({ sku: "x".repeat(50), name: "n".repeat(130), quantity: 1, unitPrice: 1 }));
  const cleaned = sanitizeItems(items);
  assert.equal(cleaned.length, 50);
  assert.equal(cleaned[0].name.length, 120);
  assert.equal(cleaned[0].sku?.length, 40);
});

test("item sanitizer ignores malformed entries and empty names", () => {
  assert.deepEqual(sanitizeItems([null, "text", {}, { name: "  " }, { name: "valid" }]), [{ name: "valid", quantity: 1, unitPrice: 0 }]);
});

test("dispatch requires payment verification first", () => {
  assert.equal(validateDispatchTransition("PROCESSING", "NOT_DISPATCHED", "DISPATCHED"), "Fulfillment can only start after payment verification.");
  assert.equal(validateDispatchTransition("VERIFIED", "NOT_DISPATCHED", "DISPATCHED"), null);
});

test("dispatch cannot mark delivered before dispatch or rewind completed status", () => {
  assert.equal(validateDispatchTransition("VERIFIED", "NOT_DISPATCHED", "DELIVERED"), "Mark the order DISPATCHED before marking it DELIVERED.");
  assert.equal(validateDispatchTransition("VERIFIED", "DELIVERED", "DISPATCHED"), "Delivered orders cannot transition back to an earlier dispatch state.");
  assert.equal(validateDispatchTransition("VERIFIED", "DISPATCHED", "DELIVERED"), null);
});

test("dispatch same-state request is idempotent", () => {
  assert.equal(validateDispatchTransition("VERIFIED", "DISPATCHED", "DISPATCHED"), null);
});

test("risk report input accepts known categories and bounds free text", () => {
  const result = normalizeRiskReportInput("DELIVERY_ISSUE", `  ${"x".repeat(700)}  `);
  assert.equal(result?.category, "DELIVERY_ISSUE");
  assert.equal(result?.details?.length, 500);
  assert.equal(normalizeRiskReportInput("UNSAFE_CATEGORY", "hello"), null);
  assert.deepEqual(normalizeRiskReportInput("OTHER", "  "), { category: "OTHER", details: null });
});

test("merchant risk profile avoids scoring empty history and caps penalties", () => {
  assert.equal(calculateMerchantRiskProfile(0, 0, 0, 0).level, "INSUFFICIENT_DATA");
  const profile = calculateMerchantRiskProfile(10, 6, 4, 20);
  assert.equal(profile.rejectionPenalty, 12);
  assert.equal(profile.reportPenalty, 40);
  assert.equal(profile.score, 48);
  assert.equal(profile.level, "HIGH");
});

test("phone digit normalization strips formatting and punctuation", () => {
  assert.equal(normalizePhoneDigits("+94 (77) 123-4567"), "94771234567");
  assert.equal(normalizePhoneDigits("077-123 4567"), "0771234567");
  assert.equal(normalizePhoneDigits(null), "");
});

test("OCR bank references normalize whitespace and case consistently", () => {
  assert.equal(normalizeBankReference("  ab 12\tcd  "), "AB12CD");
});

test("OCR beneficiary account mismatch catches different-length extraction and ignores short OCR", () => {
  assert.equal(isBeneficiaryAccountMismatch("123456789012", "1234567890"), true);
  assert.equal(isBeneficiaryAccountMismatch("12345", "1234567890"), false);
  assert.equal(isBeneficiaryAccountMismatch("1234567890", "1234567890"), false);
});

test("public rate limit allows requests only when configured binding reports success", async () => {
  assert.equal(await isRateLimitAllowed(undefined, "127.0.0.1"), true, "local tests without bindings stay usable");
  let capturedKey;
  assert.equal(await isRateLimitAllowed({ limit: async ({ key }) => { capturedKey = key; return { success: true }; } }, "192.0.2.1"), true);
  assert.equal(capturedKey, "192.0.2.1");
  assert.equal(await isRateLimitAllowed({ limit: async () => ({ success: false }) }, "192.0.2.1"), false);
});
