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

export async function uploadImageToImgbb(
  image: Blob,
  apiKey: string | undefined,
  filename = "receipt.png"
): Promise<ImgbbUploadResult> {
  const trimmed = apiKey?.trim();
  if (!trimmed) {
    throw new Error("IMGBB_API_KEY is not configured in emerchant-lk-api.");
  }

  const body = new FormData();
  body.append("image", image, filename);

  const response = await fetch(
    `https://api.imgbb.com/1/upload?key=${encodeURIComponent(trimmed)}`,
    { method: "POST", body }
  );

  const payload = (await response.json().catch(() => null)) as ImgbbApiResponse | null;
  if (!response.ok || !payload?.success || !payload.data?.url) {
    throw new Error(
      payload?.error?.message ?? `ImgBB upload failed with HTTP ${response.status}`
    );
  }

  return {
    url: payload.data.url,
    displayUrl: payload.data.display_url ?? payload.data.url,
    thumbUrl: payload.data.thumb?.url ?? null,
    deleteUrl: payload.data.delete_url ?? null,
  };
}
