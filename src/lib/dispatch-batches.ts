export type DispatchBatchStatus = "OPEN" | "READY" | "DISPATCHED" | "COMPLETED" | "CANCELLED";

const transitions: Record<DispatchBatchStatus, DispatchBatchStatus[]> = {
  OPEN: ["READY", "CANCELLED"],
  READY: ["DISPATCHED", "CANCELLED"],
  DISPATCHED: ["COMPLETED"],
  COMPLETED: [],
  CANCELLED: [],
};

export function canTransitionDispatchBatch(from: string, to: string): boolean {
  return (transitions[from as DispatchBatchStatus] ?? []).includes(to as DispatchBatchStatus);
}

export function makeDispatchBatchNumber(date: Date, suffix: string): string {
  return `DSP-${date.toISOString().slice(0, 10).replace(/-/g, "")}-${suffix.toUpperCase()}`;
}

export function buildDispatchSnapshot(payment: {
  orderId: string;
  buyerName: string | null;
  buyerPhone: string | null;
  buyerAddress: string | null;
  buyerCity: string | null;
  buyerPostalCode: string | null;
  courierName: string | null;
  trackingNumber: string | null;
  amount: { toFixed(digits: number): string };
  currency: string;
  items: unknown;
}) {
  const items = payment.items == null ? null : JSON.parse(JSON.stringify(payment.items)) as unknown;
  return {
    orderId: payment.orderId,
    buyerName: payment.buyerName,
    buyerPhone: payment.buyerPhone,
    buyerAddress: payment.buyerAddress,
    buyerCity: payment.buyerCity,
    buyerPostalCode: payment.buyerPostalCode,
    courierName: payment.courierName,
    trackingNumber: payment.trackingNumber,
    amount: payment.amount.toFixed(2),
    currency: payment.currency,
    items,
  };
}
