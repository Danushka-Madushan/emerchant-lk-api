import test from "node:test";
import assert from "node:assert/strict";
import { buildPaymentLink, sanitizeItems } from "./src/lib/payments.ts";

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
