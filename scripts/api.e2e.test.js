import { describe, expect, it } from "vitest";


import { apiRequest } from "./api-client.js";

const baseUrl = (process.env.API_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");
const adminEmail = process.env.ADMIN_EMAIL || "admin@emerchantlk.app";
const adminPassword = process.env.ADMIN_PASSWORD || "ChangeMe123!";
const merchantPassword = process.env.MERCHANT_TEST_PASSWORD || "ChangeMe123!";
const hasWorkflowCredentials = Boolean(adminEmail && adminPassword && merchantPassword);
const workflowIt = it.skipIf(!hasWorkflowCredentials);
const runId = `vitest-${Date.now()}`;

// Tokens are captured once at login and automatically attached to protected routes.
const state = { tokens: {} };
const tokenFrom = (response) =>
  response?.token ?? response?.accessToken ?? response?.data?.token ?? response?.data?.accessToken;

async function req(path, options = {}) {
  const { auth, token, ...requestOptions } = options;
  const role = auth ?? (
    path.startsWith("/api/admin/") ? "admin" :
    path.startsWith("/api/merchant/") ? "merchant" : undefined
  );
  const authToken = token ?? (role ? state.tokens[role] : undefined);
  if (role && !authToken) throw new Error(`Missing ${role} auth token for ${path}. Login must succeed first.`);
  return apiRequest(baseUrl, path, { ...requestOptions, token: authToken });
}

async function login(role, email, password) {
  const response = await req("/api/auth/login", {
    method: "POST",
    body: { email, password },
  });
  const token = tokenFrom(response);
  expect(token, `Login response did not contain a token for ${role}`).toBeTruthy();
  expect(response.user?.role, `Login returned the wrong role for ${role}`).toBe(role.toUpperCase());
  state.tokens[role] = token;
  return response.user;
}

const applicationBody = (email, businessName) => ({
  businessName,
  contactName: "Vitest Test Contact",
  email,
  phone: "+94771234567",
  bankName: "Test Bank",
  accountNumber: "1234567890",
  accountHolder: businessName,
  plan: "STARTER",
  notes: "Automated Vitest API endpoint coverage",
});

describe("eMerchantLK API — 36 endpoint requests", () => {
  it("01 health", async () => {
    expect(await req("/health")).toBeTruthy();
  });

  workflowIt("02 submit applications for approval and rejection", async () => {
    const approvedEmail = `${runId}-approved@example.test`;
    const rejectedEmail = `${runId}-rejected@example.test`;
    const approved = await req("/api/public/applications", {
      method: "POST",
      body: applicationBody(approvedEmail, "Vitest Approved Store"),
    });
    const rejected = await req("/api/public/applications", {
      method: "POST",
      body: applicationBody(rejectedEmail, "Vitest Rejected Store"),
    });
    state.applicationId = (approved.application || approved.data?.application || approved).id;
    state.rejectedApplicationId = (rejected.application || rejected.data?.application || rejected).id;
    state.merchantEmail = approvedEmail;
    expect(state.applicationId).toBeTruthy();
    expect(state.rejectedApplicationId).toBeTruthy();
  });

  workflowIt("03 admin login — capture and retain admin JWT", async () => {
    expect(adminEmail, "Set ADMIN_EMAIL before running API tests").not.toBe("");
    expect(adminPassword, "Set ADMIN_PASSWORD before running API tests").not.toBe("");
    expect(merchantPassword, "Set MERCHANT_TEST_PASSWORD before running API tests").not.toBe("");
    const user = await login("admin", adminEmail, adminPassword);
    expect(user?.id).toBeTruthy();
  });

  workflowIt("04 admin overview — automatically uses admin JWT", async () => {
    const result = await req("/api/admin/overview");
    expect(result.overview).toBeTruthy();
  });

  workflowIt("05 list pending applications — automatically uses admin JWT", async () => {
    const result = await req("/api/admin/applications?status=PENDING");
    expect(Array.isArray(result.applications)).toBe(true);
  });

  workflowIt("06 approve application — automatically uses admin JWT", async () => {
    const result = await req(`/api/admin/applications/${state.applicationId}/approve`, {
      method: "POST",
      body: { password: merchantPassword },
    });
    expect(result).toBeTruthy();
  });

  workflowIt("07 merchant login — capture and retain merchant JWT", async () => {
    const user = await login("merchant", state.merchantEmail, merchantPassword);
    expect(user?.id).toBeTruthy();
    state.merchantId = user.id;
  });

  workflowIt("08 current user — explicitly uses merchant JWT", async () => {
    const result = await req("/api/auth/me", { auth: "merchant" });
    expect(result.user || result.id || result.email).toBeTruthy();
  });

  workflowIt("09 reject second application — automatically uses admin JWT", async () => {
    expect(await req(`/api/admin/applications/${state.rejectedApplicationId}/reject`, {
      method: "POST",
      body: {},
    })).toBeTruthy();
  });

  workflowIt("10 list merchants — automatically uses admin JWT", async () => {
    const result = await req("/api/admin/merchants");
    expect(Array.isArray(result.merchants)).toBe(true);
  });

  workflowIt("11 create merchant — automatically uses admin JWT", async () => {
    const result = await req("/api/admin/merchants", {
      method: "POST",
      body: {
        ...applicationBody(`${runId}-admin@example.test`, "Vitest Admin Created Store"),
        password: merchantPassword,
      },
    });
    state.adminCreatedMerchantId = (result.merchant || result).id;
    expect(state.adminCreatedMerchantId).toBeTruthy();
  });

  workflowIt("12 update merchant — automatically uses admin JWT", async () => {
    const result = await req(`/api/admin/merchants/${state.adminCreatedMerchantId}`, {
      method: "PATCH",
      body: { status: "ACTIVE", plan: "GROWTH" },
    });
    expect(result.merchant?.id || result.id).toBeTruthy();
  });

  workflowIt("13 merchant risk profile — automatically uses admin JWT", async () => {
    const result = await req(`/api/admin/merchants/${state.adminCreatedMerchantId}/risk-profile`);
    expect(result.riskProfile).toBeTruthy();
  });

  workflowIt("14 list risk reports — automatically uses admin JWT", async () => {
    const result = await req("/api/admin/risk-reports?status=OPEN");
    expect(result).toBeTruthy();
  });

  workflowIt("15 list payments — automatically uses merchant JWT", async () => {
    const result = await req("/api/merchant/payments?page=1&pageSize=20");
    expect(Array.isArray(result.payments)).toBe(true);
  });

  workflowIt("16 create checkout payment — automatically uses merchant JWT", async () => {
    const result = await req("/api/merchant/payments", {
      method: "POST",
      body: {
        orderId: `VITEST-${runId}`,
        amount: "2500.00",
        currency: "LKR",
        items: [{ name: "Vitest Test Item", quantity: 1, unitPrice: 2500 }],
        merchantName: "Vitest Approved Store",
        bankName: "Test Bank",
        accountNumber: "1234567890",
        accountHolder: "Vitest Approved Store",
        buyerName: "Vitest Buyer",
        buyerPhone: "+94771234567",
        buyerAddress: "10 Test Street",
        buyerCity: "Colombo",
      },
    });
    const payment = result.payment || result.data?.payment || result;
    state.paymentId = payment.id || result.paymentId;
    expect(state.paymentId).toBeTruthy();
  });

  workflowIt("17 public payment lookup — no authentication required", async () => {
    const result = await req(`/api/public/payments/${state.paymentId}`);
    expect(result.payment || result.id).toBeTruthy();
  });

  workflowIt("18 receipt upload validation — public endpoint", async () => {
    const form = new FormData();
    form.append("image", new Blob(["not an image"], { type: "text/plain" }), "vitest.txt");
    await req(`/api/public/payments/${state.paymentId}/receipt`, {
      method: "POST",
      body: form,
      expectedStatus: 415,
    });
  });

  workflowIt("19 submit buyer concern — public endpoint", async () => {
    const result = await req(`/api/public/payments/${state.paymentId}/report`, {
      method: "POST",
      body: { category: "OTHER", details: "Vitest endpoint coverage report." },
    });
    state.riskReportId = result.report?.id;
    expect(state.riskReportId).toBeTruthy();
  });

  workflowIt("20 review risk report — automatically uses admin JWT", async () => {
    const result = await req(`/api/admin/risk-reports/${state.riskReportId}`, {
      method: "PATCH",
      body: { status: "REVIEWED" },
    });
    expect(result.report || result).toBeTruthy();
  });

  workflowIt("21 approved receipt verdict state guard — automatically uses merchant JWT", async () => {
    await req(`/api/merchant/payments/${state.paymentId}/verdict`, {
      method: "POST",
      body: { verdict: "approved" },
      expectedStatus: 409,
    });
  });

  workflowIt("22 rejected receipt verdict state guard — automatically uses merchant JWT", async () => {
    await req(`/api/merchant/payments/${state.paymentId}/verdict`, {
      method: "POST",
      body: { verdict: "rejected_fraud" },
      expectedStatus: 409,
    });
  });

  workflowIt("23 payment audit — automatically uses merchant JWT", async () => {
    const result = await req(`/api/merchant/payments/${state.paymentId}/audit`);
    expect(result).toBeTruthy();
  });

  workflowIt("24 recoverable payments — automatically uses merchant JWT", async () => {
    const result = await req("/api/merchant/payments/recoverable");
    expect(Array.isArray(result.payments)).toBe(true);
  });

  workflowIt("25 merchant analytics — automatically uses merchant JWT", async () => {
    expect(await req("/api/merchant/analytics")).toBeTruthy();
  });

  workflowIt("26 daily analytics — automatically uses merchant JWT", async () => {
    expect(await req("/api/merchant/analytics/daily?days=30")).toBeTruthy();
  });

  workflowIt("27 tracking state guard — automatically uses merchant JWT", async () => {
    await req(`/api/merchant/payments/${state.paymentId}/tracking`, {
      method: "PATCH",
      body: { courierName: "Local Express", trackingNumber: runId },
      expectedStatus: 409,
    });
  });

  workflowIt("28 dispatch state guard — automatically uses merchant JWT", async () => {
    await req(`/api/merchant/payments/${state.paymentId}/dispatch`, {
      method: "PATCH",
      body: { status: "DISPATCHED" },
      expectedStatus: 409,
    });
  });

  workflowIt("29 delivery state guard — automatically uses merchant JWT", async () => {
    await req(`/api/merchant/payments/${state.paymentId}/dispatch`, {
      method: "PATCH",
      body: { status: "DELIVERED" },
      expectedStatus: 409,
    });
  });

  workflowIt("30 fulfillment CSV export — automatically uses merchant JWT", async () => {
    expect(await req("/api/merchant/fulfillment/export.csv")).toBeTruthy();
  });

  workflowIt("31 Koombiyo CSV export — automatically uses merchant JWT", async () => {
    expect(await req("/api/merchant/fulfillment/koombiyo.csv")).toBeTruthy();
  });

  workflowIt("32 shipping labels HTML export — automatically uses merchant JWT", async () => {
    expect(await req("/api/merchant/fulfillment/labels.html")).toBeTruthy();
  });

  workflowIt("33 list inventory — automatically uses merchant JWT", async () => {
    const result = await req("/api/merchant/inventory");
    expect(Array.isArray(result.items)).toBe(true);
  });

  workflowIt("34 create inventory item — automatically uses merchant JWT", async () => {
    const result = await req("/api/merchant/inventory", {
      method: "POST",
      body: {
        sku: runId.slice(0, 40).toUpperCase(),
        name: "Vitest Stock Item",
        description: "Integration test item",
        unitPrice: 500,
        stockQuantity: 25,
      },
    });
    state.inventoryId = result.item?.id;
    expect(state.inventoryId).toBeTruthy();
  });

  workflowIt("35 update inventory item — automatically uses merchant JWT", async () => {
    const result = await req(`/api/merchant/inventory/${state.inventoryId}`, {
      method: "PATCH",
      body: { name: "Updated Vitest Item", stockQuantity: 20, unitPrice: 550, isActive: true },
    });
    expect(result.item?.id || result.id).toBeTruthy();
  });

  workflowIt("36 delete inventory item — automatically uses merchant JWT", async () => {
    const result = await req(`/api/merchant/inventory/${state.inventoryId}`, {
      method: "DELETE",
    });
    expect(result.deleted).toBe(true);
  });
});
