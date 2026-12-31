import test from "node:test";
import assert from "node:assert/strict";
import { uploadImageToImgbb } from "./src/lib/imgbb.ts";
import { verifyReceiptWithOcr } from "./src/lib/ocr.ts";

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

test("OCR sends server-owned payment context and accepts an object response", async () => {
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
    assert.ok(init?.signal);
    captured = /** @type {FormData} */ (init?.body);
    return Response.json({ receipt_id: "OCR-1", fields: { amount: { value: "1250.00" } } });
  });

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
