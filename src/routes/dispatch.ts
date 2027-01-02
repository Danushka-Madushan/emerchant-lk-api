import type { Prisma } from "@prisma/client";
import { randomHex } from "../lib/auth";
import { buildDispatchSnapshot, canTransitionDispatchBatch, makeDispatchBatchNumber } from "../lib/dispatch-batches";
import { Hono } from "hono";
import { requireAuth } from "../middleware/auth";
import type { AppEnv } from "../types";

export const dispatchRoutes = new Hono<AppEnv>();
dispatchRoutes.use("*", requireAuth(["MERCHANT", "ADMIN"]));

function scope(user: { role: string; merchantId: string | null }) {
  return user.role === "ADMIN" ? {} : { merchantId: user.merchantId ?? "__none__" };
}

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

dispatchRoutes.get("/", async (c) => {
  const user = c.get("authUser")!;
  const page = Math.max(1, Math.min(10000, Number(c.req.query("page")) || 1));
  const pageSize = Math.max(1, Math.min(50, Number(c.req.query("pageSize")) || 20));
  const where = scope(user);
  const prisma = c.get("prisma");
  const [total, batches] = await Promise.all([
    prisma.dispatchBatch.count({ where }),
    prisma.dispatchBatch.findMany({
      where,
      include: { _count: { select: { items: true } } },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  return c.json({ batches, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
});

dispatchRoutes.post("/", async (c) => {
  const user = c.get("authUser")!;
  if (!user.merchantId) return c.json({ error: "A merchant account is required to create a dispatch batch." }, 400);
  const merchantId = user.merchantId;
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  const paymentIds = Array.isArray(body?.paymentIds) ? [...new Set(body.paymentIds.filter((id): id is string => typeof id === "string").map((id) => id.trim()).filter(Boolean))] : [];
  if (paymentIds.length < 1 || paymentIds.length > 100) return c.json({ error: "Select between 1 and 100 verified orders." }, 400);
  const notes = typeof body?.notes === "string" ? body.notes.trim().slice(0, 500) || null : null;
  const prisma = c.get("prisma");
  try {
    const batch = await prisma.$transaction(async (tx) => {
      const paymentLock = await tx.payment.updateMany({
        where: { id: { in: paymentIds }, merchantId, status: "VERIFIED", dispatchStatus: "NOT_DISPATCHED" },
        data: { updatedAt: new Date() },
      });
      if (paymentLock.count !== paymentIds.length) throw new Error("BATCH_ORDERS_INVALID");
      const payments = await tx.payment.findMany({
        where: { id: { in: paymentIds }, merchantId: user.merchantId, status: "VERIFIED", dispatchStatus: "NOT_DISPATCHED" },
        orderBy: { createdAt: "asc" },
      });
      if (payments.length !== paymentIds.length) throw new Error("BATCH_ORDERS_INVALID");
      const existing = await tx.dispatchBatchItem.findMany({
        where: { paymentId: { in: paymentIds }, active: true },
        select: { paymentId: true },
      });
      if (existing.length) throw new Error("BATCH_ORDERS_ASSIGNED");
      const batchNumber = makeDispatchBatchNumber(new Date(), randomHex(3));
      const created = await tx.dispatchBatch.create({ data: { merchantId, batchNumber, notes } });
      for (const payment of payments) {
        const qrValue = `EMLK:${randomHex(16)}`;
        const snapshot = buildDispatchSnapshot(payment);
        await tx.dispatchBatchItem.create({ data: { batchId: created.id, paymentId: payment.id, snapshot: snapshot as Prisma.InputJsonValue, qrValue } });
      }
      await tx.dispatchBatchEvent.create({ data: { batchId: created.id, actorUserId: user.id, event: "BATCH_CREATED", metadata: { orderCount: payments.length } } });
      return tx.dispatchBatch.findUniqueOrThrow({ where: { id: created.id }, include: { items: true } });
    });
    return c.json({ batch }, 201);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "BATCH_ORDERS_INVALID") return c.json({ error: "Every selected order must belong to this merchant, be verified and not already dispatched." }, 409);
    if (message === "BATCH_ORDERS_ASSIGNED" || (typeof error === "object" && error !== null && "code" in error && error.code === "P2002")) return c.json({ error: "One or more orders already belong to an active dispatch batch." }, 409);
    throw error;
  }
});

dispatchRoutes.get("/:batchId", async (c) => {
  const user = c.get("authUser")!;
  const batch = await c.get("prisma").dispatchBatch.findFirst({
    where: { id: c.req.param("batchId"), ...scope(user) },
    include: { items: { orderBy: { createdAt: "asc" } }, events: { orderBy: { createdAt: "desc" }, take: 100 } },
  });
  return batch ? c.json({ batch }) : c.json({ error: "Dispatch batch not found." }, 404);
});

dispatchRoutes.patch("/:batchId/status", async (c) => {
  const user = c.get("authUser")!;
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  const next = body?.status;
  if (!["READY", "DISPATCHED", "COMPLETED", "CANCELLED"].includes(String(next))) return c.json({ error: "Unsupported batch status." }, 400);
  const prisma = c.get("prisma");
  try {
    const updated = await prisma.$transaction(async (tx) => {
      const batch = await tx.dispatchBatch.findFirst({ where: { id: c.req.param("batchId"), ...scope(user) }, include: { items: true } });
      if (!batch) throw new Error("BATCH_NOT_FOUND");
      if (!canTransitionDispatchBatch(batch.status, String(next))) throw new Error("BATCH_TRANSITION_INVALID");
      if (batch.items.length === 0) throw new Error("BATCH_EMPTY");
      const now = new Date();
      const changed = await tx.dispatchBatch.updateMany({
        where: { id: batch.id, status: batch.status },
        data: { status: String(next), ...(next === "CANCELLED" || next === "COMPLETED" ? { closedAt: now } : {}), ...(next === "DISPATCHED" ? { dispatchedAt: now } : {}) },
      });
      if (changed.count !== 1) throw new Error("BATCH_TRANSITION_INVALID");
      if (next === "CANCELLED" || next === "COMPLETED") {
        await tx.dispatchBatchItem.updateMany({ where: { batchId: batch.id, active: true }, data: { active: false } });
      }
      if (next === "DISPATCHED" || next === "COMPLETED") {
        const paymentUpdate = await tx.payment.updateMany({
          where: { id: { in: batch.items.map((item) => item.paymentId) }, merchantId: batch.merchantId, ...(next === "DISPATCHED" ? { dispatchStatus: "NOT_DISPATCHED" } : { dispatchStatus: "DISPATCHED" }) },
          data: next === "DISPATCHED" ? { dispatchStatus: "DISPATCHED", dispatchedAt: now } : { dispatchStatus: "DELIVERED", deliveredAt: now },
        });
        if (paymentUpdate.count !== batch.items.length) throw new Error("BATCH_TRANSITION_INVALID");
      }
      await tx.dispatchBatchEvent.create({ data: { batchId: batch.id, actorUserId: user.id, event: `BATCH_${next}`, metadata: { itemCount: batch.items.length } } });
      return tx.dispatchBatch.findUniqueOrThrow({ where: { id: batch.id }, include: { items: true } });
    });
    return c.json({ batch: updated });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "BATCH_NOT_FOUND") return c.json({ error: "Dispatch batch not found." }, 404);
    if (message === "BATCH_EMPTY") return c.json({ error: "An empty batch cannot change status." }, 409);
    if (message === "BATCH_TRANSITION_INVALID") return c.json({ error: "That dispatch batch status transition is not allowed." }, 409);
    throw error;
  }
});

dispatchRoutes.get("/:batchId/manifest.csv", async (c) => {
  const user = c.get("authUser")!;
  const batch = await c.get("prisma").dispatchBatch.findFirst({ where: { id: c.req.param("batchId"), ...scope(user) }, include: { items: { orderBy: { createdAt: "asc" } } } });
  if (!batch) return c.json({ error: "Dispatch batch not found." }, 404);
  const rows: string[][] = [["Batch", "Order ID", "Recipient", "Phone", "Address", "City", "Postal Code", "Courier", "Tracking", "Amount", "Currency", "Scan Code"]];
  const cell = (value: unknown) => typeof value === "string" ? value : value == null ? "" : String(value);
  for (const item of batch.items) {
    const s = item.snapshot as Record<string, unknown>;
    rows.push([batch.batchNumber, cell(s.orderId), cell(s.buyerName), cell(s.buyerPhone), cell(s.buyerAddress), cell(s.buyerCity), cell(s.buyerPostalCode), cell(s.courierName), cell(s.trackingNumber), cell(s.amount), cell(s.currency), item.qrValue]);
  }
  const csv = "\uFEFF" + rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
  await c.get("prisma").dispatchBatchEvent.create({ data: { batchId: batch.id, actorUserId: user.id, event: "MANIFEST_EXPORTED", metadata: { format: "CSV", itemCount: batch.items.length } } });
  c.header("Content-Type", "text/csv; charset=utf-8");
  c.header("Content-Disposition", `attachment; filename="${batch.batchNumber.toLowerCase()}-manifest.csv"`);
  return c.body(csv);
});

dispatchRoutes.get("/:batchId/labels.html", async (c) => {
  const user = c.get("authUser")!;
  const batch = await c.get("prisma").dispatchBatch.findFirst({ where: { id: c.req.param("batchId"), ...scope(user) }, include: { items: { orderBy: { createdAt: "asc" } } } });
  if (!batch) return c.json({ error: "Dispatch batch not found." }, 404);
  const esc = (value: unknown) => String(value ?? "").replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);
  const cards = batch.items.map((item) => {
    const s = item.snapshot as Record<string, unknown>;
    return `<article class="label"><header><b>eMerchantLK</b><span>${esc(batch.batchNumber)}</span></header><h2>${esc(s.buyerName || "Customer")}</h2><p>${esc(s.buyerAddress)}<br>${esc(s.buyerCity)} ${esc(s.buyerPostalCode)}</p><p class="phone">${esc(s.buyerPhone)}</p><div class="order">ORDER ${esc(s.orderId)}</div><div class="qr-wrap"><img class="qr" src="https://quickchart.io/qr?text=${encodeURIComponent(item.qrValue)}&size=180" alt="Order scan QR code"><div class="code">${esc(item.qrValue)}</div></div><small>Scan code · ${esc(s.courierName || "Courier")}</small></article>`;
  }).join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(batch.batchNumber)} labels</title><style>@page{size:A4;margin:10mm}*{box-sizing:border-box}body{font:12px Arial;color:#10243a;margin:0}.sheet{display:grid;grid-template-columns:1fr 1fr;gap:8mm}.label{height:82mm;border:1px solid #9aa9b8;padding:6mm;break-inside:avoid;position:relative}.label header{display:flex;justify-content:space-between;border-bottom:1px solid #d6dee7;padding-bottom:3mm}.label h2{font-size:17px;margin:5mm 0 2mm}.label p{line-height:1.5;margin:2mm 0}.phone{font-weight:bold}.order{margin-top:4mm;font-weight:bold}.qr-wrap{display:flex;align-items:center;gap:4mm;margin-top:3mm}.qr{width:28mm;height:28mm;object-fit:contain}.code{font:700 9px monospace;letter-spacing:.3px;border:1px dashed #64748b;padding:2mm;overflow-wrap:anywhere}.qr-wrap .code{flex:1}small{color:#526579}@media print{.label{break-inside:avoid}}</style></head><body><main class="sheet">${cards}</main><script>window.addEventListener('load',()=>window.print())</script></body></html>`;
  await c.get("prisma").dispatchBatchEvent.create({ data: { batchId: batch.id, actorUserId: user.id, event: "LABELS_EXPORTED", metadata: { format: "PRINT_HTML", itemCount: batch.items.length } } });
  c.header("Content-Type", "text/html; charset=utf-8");
  return c.body(html);
});
