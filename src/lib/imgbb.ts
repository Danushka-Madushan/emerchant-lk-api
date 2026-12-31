export interface ImgbbUploadResult {
  url: string;
  displayUrl: string;
  thumbUrl: string | null;
  deleteUrl: string | null;
}

interface ImgbbApiResponse {
  success?: boolean;
  data?: {
    url?: string;
    display_url?: string;
    delete_url?: string;
    thumb?: { url?: string };
  };
  error?: { message?: string };
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export async function uploadImageToImgbb(
  image: Blob,
  apiKey: string | undefined,
  filename = "receipt.png",
  fetcher: FetchLike = fetch,
  timeoutMs = 15_000
): Promise<ImgbbUploadResult> {
  const trimmed = apiKey?.trim();
  if (!trimmed) {
    throw new Error("IMGBB_API_KEY is not configured in emerchant-lk-api.");
  }

  const body = new FormData();
  body.append("image", image, filename);

  let response: Response;
  try {
    response = await fetcher(
      `https://api.imgbb.com/1/upload?key=${encodeURIComponent(trimmed)}`,
      { method: "POST", body, signal: AbortSignal.timeout(timeoutMs) }
    );
  } catch (error) {
    const reason = error instanceof Error && error.name === "TimeoutError" ? "timed out" : "could not be reached";
    throw new Error(`ImgBB upload ${reason}. Please retry the receipt upload.`);
  }

  const payload = (await response.json().catch(() => null)) as ImgbbApiResponse | null;
  const data = payload?.data;
  let imageUrl: URL | null = null;
  try {
    if (data?.url) imageUrl = new URL(data.url);
  } catch {}
  if (!response.ok || !payload?.success || !data?.url || !imageUrl || imageUrl.protocol !== "https:") {
    throw new Error(
      payload?.error?.message ?? `ImgBB upload failed with HTTP ${response.status}`
    );
  }

  return {
    url: data.url,
    displayUrl: data.display_url ?? data.url,
    thumbUrl: data.thumb?.url ?? null,
    deleteUrl: data.delete_url ?? null,
  };
}
