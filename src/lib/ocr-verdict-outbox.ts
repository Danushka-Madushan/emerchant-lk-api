import type { PrismaClient } from "@prisma/client";
import type { Bindings } from "../types";

type OutboxFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface OcrVerdictOutboxResult {
  id: string;
  delivered: boolean;
  response?: unknown;
  error?: string;
}

export interface DispatchOcrVerdictOutboxSummary {
  claimed: number;
  delivered: number;
  deferred: number;
  results: OcrVerdictOutboxResult[];
}

/**
 * Claims due OCR-verdict outbox events with a short lease, then delivers them.
 * The database verdict and outbox row are written together by the caller. A
 * failed delivery is retained with exponential backoff for the next Cron run.
 */
export async function dispatchOcrVerdictOutbox(
  prisma: PrismaClient,
  env: Pick<Bindings, "OCR_API_URL" | "OCR_INTERNAL_API_KEY">,
  options: { onlyId?: string; limit?: number; now?: Date } = {},
  fetcher: OutboxFetch = fetch,
): Promise<DispatchOcrVerdictOutboxSummary> {
  const now = options.now ?? new Date();
  const leaseCutoff = new Date(now.getTime() - 2 * 60 * 1000);
  const candidates = await prisma.ocrVerdictOutbox.findMany({
    where: {
      ...(options.onlyId ? { id: options.onlyId } : {}),
      status: "PENDING",
      nextAttemptAt: { lte: now },
      OR: [{ lockedAt: null }, { lockedAt: { lt: leaseCutoff } }],
    },
    orderBy: { createdAt: "asc" },
    take: Math.max(1, Math.min(100, options.limit ?? 50)),
  });

  const summary: DispatchOcrVerdictOutboxSummary = {
    claimed: 0,
    delivered: 0,
    deferred: 0,
    results: [],
  };

  for (const entry of candidates) {
    // Start the lease when this specific event is claimed, not at batch start.
    const claimedAt = new Date();
    const claimed = await prisma.ocrVerdictOutbox.updateMany({
      where: {
        id: entry.id,
        status: "PENDING",
        nextAttemptAt: { lte: now },
        OR: [{ lockedAt: null }, { lockedAt: { lt: leaseCutoff } }],
      },
      data: { lockedAt: claimedAt },
    });
    if (claimed.count !== 1) continue;

    summary.claimed += 1;
    let responsePayload: unknown = null;
    let failure: string | null = null;

    try {
      const base = env.OCR_API_URL?.trim().replace(/\/+$/, "") ?? "";
      const apiKey = env.OCR_INTERNAL_API_KEY?.trim() ?? "";
      if (!base) throw new Error("OCR_API_URL is not configured.");
      if (!apiKey) throw new Error("OCR_INTERNAL_API_KEY is not configured.");

      const form = new URLSearchParams({ verdict: entry.verdict });
      if (entry.buyerPhone) form.set("buyer_phone", entry.buyerPhone);

      const response = await fetcher(
        `${base}/receipts/${encodeURIComponent(entry.ocrReceiptId)}/verdict`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
            "X-OCR-API-Key": apiKey,
          },
          body: form.toString(),
          signal: AbortSignal.timeout(5_000),
        },
      );
      if (!response.ok) throw new Error(`OCR API returned HTTP ${response.status}.`);
      responsePayload = await response.json().catch(() => null);

      await prisma.ocrVerdictOutbox.updateMany({
        where: { id: entry.id, status: "PENDING", lockedAt: claimedAt },
        data: {
          status: "DELIVERED",
          attempts: { increment: 1 },
          lockedAt: null,
          deliveredAt: new Date(),
          lastError: null,
        },
      });
      summary.delivered += 1;
      summary.results.push({ id: entry.id, delivered: true, response: responsePayload });
      continue;
    } catch (error) {
      failure = error instanceof Error ? error.message.slice(0, 240) : "OCR verdict delivery failed.";
    }

    const delayMs = Math.min(60 * 60 * 1000, 15_000 * (2 ** Math.min(entry.attempts, 8)));
    const nextAttemptAt = new Date(Date.now() + delayMs);
    await prisma.ocrVerdictOutbox.updateMany({
      where: { id: entry.id, status: "PENDING", lockedAt: claimedAt },
      data: {
        attempts: { increment: 1 },
        lockedAt: null,
        nextAttemptAt,
        lastError: failure,
      },
    });
    summary.deferred += 1;
    summary.results.push({ id: entry.id, delivered: false, error: failure ?? "OCR verdict delivery failed." });
  }

  return summary;
}
