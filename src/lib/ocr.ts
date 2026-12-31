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
export async function verifyReceiptWithOcr(
  apiUrl: string,
  receipt: ReceiptOcrRequest,
  fetcher: OcrFetch = fetch,
  timeoutMs = 20_000,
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
