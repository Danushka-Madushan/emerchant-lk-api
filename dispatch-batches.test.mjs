import test from "node:test";
import assert from "node:assert/strict";
import { buildDispatchSnapshot, canTransitionDispatchBatch, makeDispatchBatchNumber } from "./src/lib/dispatch-batches.ts";

test("dispatch batch lifecycle permits only forward transitions and cancellation before dispatch", () => {
  assert.equal(canTransitionDispatchBatch("OPEN", "READY"), true);
  assert.equal(canTransitionDispatchBatch("OPEN", "CANCELLED"), true);
  assert.equal(canTransitionDispatchBatch("READY", "DISPATCHED"), true);
  assert.equal(canTransitionDispatchBatch("DISPATCHED", "COMPLETED"), true);
  assert.equal(canTransitionDispatchBatch("COMPLETED", "READY"), false);
  assert.equal(canTransitionDispatchBatch("DISPATCHED", "CANCELLED"), false);
  assert.equal(canTransitionDispatchBatch("UNKNOWN", "READY"), false);
});

test("batch number is date-scoped and uses a unique opaque suffix", () => {
  assert.equal(makeDispatchBatchNumber(new Date("2027-01-01T12:00:00Z"), "a1b2c3"), "DSP-20270101-A1B2C3");
});

test("dispatch snapshot preserves recipient and order values after source payment changes", () => {
  const payment = {
    orderId: "ORD-123",
    buyerName: "Buyer",
    buyerPhone: "+94770000000",
    buyerAddress: "1 Main Street",
    buyerCity: "Colombo",
    buyerPostalCode: "00100",
    courierName: "Courier",
    trackingNumber: "TRACK-1",
    amount: { toFixed: () => "1250.00" },
    currency: "LKR",
    items: [{ name: "Item", quantity: 2 }],
  };
  const snapshot = buildDispatchSnapshot(payment);
  payment.buyerAddress = "Changed address";
  payment.items[0].name = "Changed item";
  assert.equal(snapshot.buyerAddress, "1 Main Street");
  assert.equal(snapshot.items[0].name, "Item");
  assert.equal(snapshot.amount, "1250.00");
});
