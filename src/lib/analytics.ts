const SRI_LANKA_OFFSET_MS = 330 * 60 * 1000;

export type AmountLike = number | string | { toString(): string };

export interface VerificationAuditRecord {
  createdAt: Date;
  payment: {
    amount: AmountLike;
    createdAt: Date;
  };
}

export interface PaymentAnalyticsRecord {
  amount: AmountLike;
  status: string;
  createdAt: Date;
}

function amountNumber(value: AmountLike): number {
  const amount = Number(value.toString());
  return Number.isFinite(amount) ? amount : 0;
}

function money(value: number): string {
  return (Math.round((value + Number.EPSILON) * 100) / 100).toFixed(2);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

/** Returns the UTC instant corresponding to midnight in Asia/Colombo. */
export function sriLankaDayStartUtc(reference: Date, daysAgo = 0): Date {
  const localClock = new Date(reference.getTime() + SRI_LANKA_OFFSET_MS);
  localClock.setUTCHours(0, 0, 0, 0);
  localClock.setUTCDate(localClock.getUTCDate() - daysAgo);
  return new Date(localClock.getTime() - SRI_LANKA_OFFSET_MS);
}

/** Formats a timestamp as a calendar date in Asia/Colombo, independent of Worker UTC. */
export function sriLankaDateKey(value: Date): string {
  return new Date(value.getTime() + SRI_LANKA_OFFSET_MS).toISOString().slice(0, 10);
}

export function summarizeVerifications(events: VerificationAuditRecord[]) {
  const elapsedMinutes = events
    .map((event) => (event.createdAt.getTime() - event.payment.createdAt.getTime()) / 60_000)
    .filter((minutes) => Number.isFinite(minutes) && minutes >= 0);
  const verifiedAmount = events.reduce((sum, event) => sum + amountNumber(event.payment.amount), 0);

  return {
    verifiedCount: events.length,
    verifiedAmount: money(verifiedAmount),
    averageVerificationMinutes: elapsedMinutes.length
      ? Number((elapsedMinutes.reduce((sum, value) => sum + value, 0) / elapsedMinutes.length).toFixed(2))
      : 0,
    medianVerificationMinutes: Number(median(elapsedMinutes).toFixed(2)),
    conversionTimeSampleCount: elapsedMinutes.length,
  };
}

export function buildDailyAnalyticsSeries(
  days: number,
  startUtc: Date,
  payments: PaymentAnalyticsRecord[],
  verifications: VerificationAuditRecord[],
) {
  const series = new Map<string, {
    linksCreated: number;
    verifiedCount: number;
    verifiedCohortCount: number;
    pendingCount: number;
    processingCount: number;
    pendingAmount: number;
    processingAmount: number;
    verifiedAmount: number;
    verificationMinutes: number[];
  }>();

  for (let offset = 0; offset < days; offset += 1) {
    const localMidnight = new Date(startUtc.getTime() + offset * 86_400_000 + SRI_LANKA_OFFSET_MS);
    const key = localMidnight.toISOString().slice(0, 10);
    series.set(key, {
      linksCreated: 0,
      verifiedCount: 0,
      verifiedCohortCount: 0,
      pendingCount: 0,
      processingCount: 0,
      pendingAmount: 0,
      processingAmount: 0,
      verifiedAmount: 0,
      verificationMinutes: [],
    });
  }

  for (const payment of payments) {
    const day = series.get(sriLankaDateKey(payment.createdAt));
    if (!day) continue;
    day.linksCreated += 1;
    if (payment.status === "VERIFIED") {
      day.verifiedCohortCount += 1;
    } else if (payment.status === "PENDING") {
      day.pendingCount += 1;
      day.pendingAmount += amountNumber(payment.amount);
    } else if (payment.status === "PROCESSING") {
      day.processingCount += 1;
      day.processingAmount += amountNumber(payment.amount);
    }
  }

  for (const event of verifications) {
    const day = series.get(sriLankaDateKey(event.createdAt));
    if (!day) continue;
    day.verifiedCount += 1;
    day.verifiedAmount += amountNumber(event.payment.amount);
    const elapsed = (event.createdAt.getTime() - event.payment.createdAt.getTime()) / 60_000;
    if (Number.isFinite(elapsed) && elapsed >= 0) day.verificationMinutes.push(elapsed);
  }

  return [...series.entries()].map(([date, values]) => {
    const verificationMinutes = values.verificationMinutes;
    const averageVerificationMinutes = verificationMinutes.length
      ? Number((verificationMinutes.reduce((sum, value) => sum + value, 0) / verificationMinutes.length).toFixed(2))
      : 0;
    const medianVerificationMinutes = Number(median(verificationMinutes).toFixed(2));
    const verifiedAmount = money(values.verifiedAmount);

    return {
      date,
      linksCreated: values.linksCreated,
      verifiedCount: values.verifiedCount,
      verifiedCohortCount: values.verifiedCohortCount,
      pendingCount: values.pendingCount,
      processingCount: values.processingCount,
      pendingAmount: money(values.pendingAmount),
      processingAmount: money(values.processingAmount),
      verifiedAmount,
      // Retain the established field name for existing integrations.
      verifiedRevenue: verifiedAmount,
      conversionRate: values.linksCreated
        ? Number((values.verifiedCohortCount / values.linksCreated * 100).toFixed(2))
        : 0,
      averageVerificationMinutes,
      medianVerificationMinutes,
    };
  });
}
