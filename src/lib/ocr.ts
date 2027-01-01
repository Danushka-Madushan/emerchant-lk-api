export interface ReceiptOcrRequest {
  image: Blob;
  filename: string;
  orderId: string;
  expectedAmount: string;
  expectedAccount: string;
  buyerPhone?: string | null;
}

export type OcrFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * Calls the private OCR service. OCR is advisory: unavailable, non-2xx, malformed,
 * or timed-out responses return null so the merchant can still review the receipt.
 */
export interface BuyerTrustSnapshot {
  score: number;
  flaggedCount: number;
  verifiedCount: number;
  lowTrustWarning: boolean;
  warningBanner: string | null;
}

/**
 * Queries the OCR service's global buyer-trust store. This is advisory data only;
 * lookup failures return null and must never prevent checkout creation.
 */
export async function lookupBuyerTrust(
  apiUrl: string | undefined,
  phone: string | null | undefined,
  fetcher: OcrFetch = fetch,
  timeoutMs = 2_500,
  apiKey?: string,
): Promise<BuyerTrustSnapshot | null> {
  const base = apiUrl?.trim().replace(/\/+$/, "") ?? "";
  const normalizedInput = phone?.trim() ?? "";
  if (!base || !normalizedInput) return null;

  try {
    const response = await fetcher(
      `${base}/buyers/${encodeURIComponent(normalizedInput)}/trust`,
      {
        method: "GET",
        headers: { Accept: "application/json", ...(apiKey ? { "X-OCR-API-Key": apiKey } : {}) },
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!response.ok) return null;

    const payload: unknown = await response.json().catch(() => null);
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
    const data = payload as Record<string, unknown>;
    const score = data.trust_score;
    const flaggedCount = data.flagged_count;
    const verifiedCount = data.verified_count;
    const lowTrustWarning = data.low_trust_warning;
    if (
      typeof score !== "number" || !Number.isInteger(score) || score < 0 || score > 100 ||
      typeof flaggedCount !== "number" || !Number.isSafeInteger(flaggedCount) || flaggedCount < 0 ||
      typeof verifiedCount !== "number" || !Number.isSafeInteger(verifiedCount) || verifiedCount < 0 ||
      typeof lowTrustWarning !== "boolean"
    ) return null;

    return {
      score,
      flaggedCount,
      verifiedCount,
      lowTrustWarning,
      warningBanner: typeof data.warning_banner === "string" ? data.warning_banner.trim().slice(0, 240) || null : null,
    };
  } catch {
    return null;
  }
}

export async function verifyReceiptWithOcr(
  apiUrl: string,
  receipt: ReceiptOcrRequest,
  fetcher: OcrFetch = fetch,
  timeoutMs = 20_000,
  apiKey?: string,
): Promise<Record<string, unknown> | null> {
  const base = apiUrl.trim().replace(/\/+$/, "");
  if (!base) return null;

  const form = new FormData();
  form.append("file", receipt.image, receipt.filename || "receipt.png");
  form.append("order_id", receipt.orderId);
  form.append("expected_amount", receipt.expectedAmount);
  form.append("expected_account", receipt.expectedAccount);
  if (receipt.buyerPhone) form.append("buyer_phone", receipt.buyerPhone);

  try {
    const response = await fetcher(`${base}/verify-receipt`, {
      method: "POST",
      ...(apiKey ? { headers: { "X-OCR-API-Key": apiKey } } : {}),
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const payload: unknown = await response.json().catch(() => null);
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
    return payload as Record<string, unknown>;
  } catch {
    return null;
  }
}
