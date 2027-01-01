import test from "node:test";
import assert from "node:assert/strict";
import { uploadImageToImgbb } from "./src/lib/imgbb.ts";
import { lookupBuyerTrust, verifyReceiptWithOcr } from "./src/lib/ocr.ts";
import { normalizeBuyerTrustSnapshot } from "./src/lib/payments.ts";

const receipt = new Blob(["fake receipt bytes"], { type: "image/png" });

test("ImgBB upload sends multipart image and accepts a successful HTTPS response", async () => {
  let requestedUrl = "";
  let requestedImage;
  const result = await uploadImageToImgbb(receipt, "test-key", "receipt.png", async (url, init) => {
    requestedUrl = String(url);
    requestedImage = /** @type {FormData} */ (init?.body).get("image");
    assert.equal(init?.method, "POST");
    assert.ok(init?.signal);
    return Response.json({
      success: true,
      data: {
        url: "https://i.ibb.co/example/receipt.png",
        display_url: "https://i.ibb.co/example/receipt.png",
        delete_url: "https://ibb.co/delete/example",
        thumb: { url: "https://i.ibb.co/example/thumb.png" },
      },
    });
  });

  assert.match(requestedUrl, /api\.imgbb\.com\/1\/upload\?key=test-key/);
  assert.equal(requestedImage instanceof Blob, true);
  assert.equal(result.url, "https://i.ibb.co/example/receipt.png");
  assert.equal(result.thumbUrl, "https://i.ibb.co/example/thumb.png");
});

test("ImgBB rejects non-success, malformed and non-HTTPS response URLs", async () => {
  await assert.rejects(
    uploadImageToImgbb(receipt, "key", "receipt.png", async () => Response.json({ success: false }, { status: 400 })),
    /ImgBB upload failed/,
  );
  await assert.rejects(
    uploadImageToImgbb(receipt, "key", "receipt.png", async () => Response.json({ success: true, data: { url: "http://insecure.example/image.png" } })),
    /ImgBB upload failed/,
  );
  await assert.rejects(
    uploadImageToImgbb(receipt, undefined),
    /IMGBB_API_KEY is not configured/,
  );
});

test("ImgBB network failure and timeout are returned as safe retryable errors", async () => {
  await assert.rejects(
    uploadImageToImgbb(receipt, "key", "receipt.png", async () => { throw new Error("socket details"); }),
    /ImgBB upload could not be reached/,
  );
  await assert.rejects(
    uploadImageToImgbb(receipt, "key", "receipt.png", async () => { throw new DOMException("deadline", "TimeoutError"); }),
    /ImgBB upload timed out/,
  );
});

test("OCR sends server-owned payment context and the internal key", async () => {
  let captured;
  const result = await verifyReceiptWithOcr("https://ocr.example/", {
    image: receipt,
    filename: "proof.png",
    orderId: "ORDER-1",
    expectedAmount: "1250.00",
    expectedAccount: "1234567890",
    buyerPhone: "+94771234567",
  }, async (url, init) => {
    assert.equal(String(url), "https://ocr.example/verify-receipt");
    assert.equal(init?.method, "POST");
    assert.equal(init?.headers?.["X-OCR-API-Key"], "test-secret");
    assert.ok(init?.signal);
    captured = /** @type {FormData} */ (init?.body);
    return Response.json({ receipt_id: "OCR-1", fields: { amount: { value: "1250.00" } } });
  }, 20_000, "test-secret");

  assert.equal(captured.get("order_id"), "ORDER-1");
  assert.equal(captured.get("expected_amount"), "1250.00");
  assert.equal(captured.get("expected_account"), "1234567890");
  assert.equal(captured.get("buyer_phone"), "+94771234567");
  assert.equal(result?.receipt_id, "OCR-1");
});

test("OCR treats non-2xx, malformed JSON, arrays and network failures as unavailable", async () => {
  const args = { image: receipt, filename: "proof.png", orderId: "ORDER-1", expectedAmount: "1.00", expectedAccount: "123456" };
  assert.equal(await verifyReceiptWithOcr("https://ocr.example", args, async () => new Response("unavailable", { status: 503 })), null);
  assert.equal(await verifyReceiptWithOcr("https://ocr.example", args, async () => new Response("{bad json", { status: 200 })), null);
  assert.equal(await verifyReceiptWithOcr("https://ocr.example", args, async () => Response.json([])), null);
  assert.equal(await verifyReceiptWithOcr("https://ocr.example", args, async () => { throw new Error("offline"); }), null);
  assert.equal(await verifyReceiptWithOcr(" ", args), null);
});

test("buyer trust lookup queries the server-side OCR trust endpoint and normalizes its response", async () => {
  let requestedUrl = "";
  let requestedInit;
  const result = await lookupBuyerTrust("https://ocr.example/", "+94 77 123 4567", async (url, init) => {
    requestedUrl = String(url);
    requestedInit = init;
    return Response.json({
      phone: "+94771234567",
      trust_score: 55,
      flagged_count: 1,
      verified_count: 3,
      low_trust_warning: true,
      warning_banner: "Warning: low buyer trust.",
    });
  }, 2_500, "test-secret");

  assert.equal(requestedUrl, "https://ocr.example/buyers/%2B94%2077%20123%204567/trust");
  assert.equal(requestedInit?.method, "GET");
  assert.equal(requestedInit?.headers?.Accept, "application/json");
  assert.equal(requestedInit?.headers?.["X-OCR-API-Key"], "test-secret");
  assert.ok(requestedInit?.signal);
  assert.deepEqual(result, {
    score: 55,
    flaggedCount: 1,
    verifiedCount: 3,
    lowTrustWarning: true,
    warningBanner: "Warning: low buyer trust.",
  });
});

test("buyer trust lookup treats missing configuration, invalid payloads and service failures as unavailable", async () => {
  let called = false;
  const fetcher = async () => {
    called = true;
    return Response.json({});
  };

  assert.equal(await lookupBuyerTrust(undefined, "+94771234567", fetcher), null);
  assert.equal(await lookupBuyerTrust("https://ocr.example", null, fetcher), null);
  assert.equal(called, false);
  assert.equal(await lookupBuyerTrust("https://ocr.example", "+94771234567", async () => new Response("down", { status: 503 })), null);
  assert.equal(await lookupBuyerTrust("https://ocr.example", "+94771234567", async () => new Response("{bad", { status: 200 })), null);
  assert.equal(await lookupBuyerTrust("https://ocr.example", "+94771234567", async () => Response.json({
    trust_score: 150,
    flagged_count: 0,
    verified_count: 0,
    low_trust_warning: false,
  })), null);
  assert.equal(await lookupBuyerTrust("https://ocr.example", "+94771234567", async () => { throw new Error("offline"); }), null);
  assert.equal(await lookupBuyerTrust("https://ocr.example", "+94771234567", async () => { throw new DOMException("deadline", "TimeoutError"); }), null);

  const newBuyer = await lookupBuyerTrust("https://ocr.example", "+94771234567", async () => Response.json({
    phone: "+94771234567", trust_score: 100, flagged_count: 0, verified_count: 0,
    low_trust_warning: false, warning_banner: null,
  }));
  assert.deepEqual(newBuyer, {
    score: 100, flaggedCount: 0, verifiedCount: 0, lowTrustWarning: false, warningBanner: null,
  });
});

test("buyer trust snapshot parser validates OCR fields and excludes the phone number", () => {
  assert.deepEqual(normalizeBuyerTrustSnapshot({
    phone: "+94771234567",
    trust_score: 42,
    flagged_count: 2,
    verified_count: 4,
    low_trust_warning: true,
    warning_banner: "Low trust",
  }), {
    score: 42,
    flaggedCount: 2,
    verifiedCount: 4,
    lowTrustWarning: true,
    warningBanner: "Low trust",
  });
  assert.equal(normalizeBuyerTrustSnapshot({ trust_score: 101, flagged_count: 0, verified_count: 0, low_trust_warning: false }), null);
});
