import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { serialize } from "@/lib/serialize";
import { purchaseOrderLineKey } from "@/lib/purchaseOrderLineKey";
import { rejectMutationAfterXReport } from "@/lib/shiftMutationGuard";

type RouteParams = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: RouteParams) {
  try {
    const session = requireAuth(req);
    const lockResponse = await rejectMutationAfterXReport(session.user_id);
    if (lockResponse) return lockResponse;
    const poId = Number((await params).id);
    if (!Number.isInteger(poId) || poId < 1) return NextResponse.json({ error: "Invalid purchase order." }, { status: 400 });
    const order = await db.purchaseOrder.findUnique({ where: { po_id: poId }, include: { items: true } });
    if (!order) return NextResponse.json({ error: "Purchase order not found." }, { status: 404 });
    if (order.status !== "issued") return NextResponse.json({ error: "Only issued purchase orders can be edited." }, { status: 409 });

    const body = await req.json().catch(() => ({}));
    if (!Array.isArray(body.items) || body.items.length === 0) return NextResponse.json({ error: "At least one line item is required." }, { status: 400 });
    const items: { item_id: number | null; product_id: number; quantity: number; unit_cost: number; expected_total: number }[] = [];
    const itemIds = new Set<number>();
    const productIds = new Set<number>();
    for (const raw of body.items) {
      const itemId = raw?.item_id == null ? null : Number(raw.item_id);
      const productId = Number(raw?.product_id);
      const quantity = Number(raw?.quantity);
      if ((itemId !== null && (!Number.isInteger(itemId) || !order.items.some((item) => item.id === itemId) || itemIds.has(itemId))) || !Number.isInteger(productId) || productId < 1 || !Number.isInteger(quantity) || quantity < 1 || productIds.has(productId)) {
        return NextResponse.json({ error: "Each line needs a valid product and positive whole-number quantity. Duplicate products are not allowed." }, { status: 400 });
      }
      if (itemId !== null) itemIds.add(itemId);
      productIds.add(productId);
      const submittedCost = raw?.unit_cost == null || raw.unit_cost === "" ? Number.NaN : Number(raw.unit_cost);
      if (Number.isFinite(submittedCost) && submittedCost < 0) return NextResponse.json({ error: "Unit cost cannot be negative." }, { status: 400 });
      items.push({ item_id: itemId, product_id: productId, quantity, unit_cost: submittedCost, expected_total: 0 });
    }
    const products = await db.product.findMany({ where: { product_id: { in: [...productIds] }, status: "active" }, select: { product_id: true, name: true, category: true, uom: true, base_price: true } });
    if (products.length !== productIds.size) return NextResponse.json({ error: "One or more selected products are no longer active." }, { status: 400 });
    const productById = new Map(products.map((product) => [product.product_id, product]));
    for (const item of items) {
      const product = productById.get(item.product_id)!;
      const existingLine = item.item_id === null ? null : order.items.find((line) => line.id === item.item_id);
      const catalogPrice = Number(product.base_price);
      item.unit_cost = Number.isFinite(item.unit_cost)
        ? item.unit_cost
        : existingLine?.product_id === item.product_id
          ? Number(existingLine.unit_cost)
          : catalogPrice;
      item.expected_total = item.quantity * item.unit_cost;
      if (!Number.isFinite(item.unit_cost) || item.unit_cost < 0) {
        return NextResponse.json({ error: "The selected product does not have a valid unit price." }, { status: 400 });
      }
    }
    const lineKeys = items.map((item) => purchaseOrderLineKey(productById.get(item.product_id)!));
    if (new Set(lineKeys).size !== lineKeys.length) return NextResponse.json({ error: "The same product and UOM / size cannot appear on more than one line." }, { status: 400 });
    const linked = await db.productSupplier.findMany({ where: { supplier_id: order.supplier_id, product_id: { in: [...productIds] } }, select: { product_id: true } });
    if (linked.length !== productIds.size) return NextResponse.json({ error: "Choose active products linked to this supplier." }, { status: 400 });
    const total = items.reduce((sum, item) => sum + item.expected_total, 0);

    const updated = await db.$transaction(async (tx) => {
      const guarded = await tx.purchaseOrder.updateMany({ where: { po_id: poId, status: "issued" }, data: { total_amount: total } });
      if (!guarded.count) throw new Error("PO_STATUS_CHANGED");
      for (const item of items) {
        if (item.item_id === null) continue;
        await tx.purchaseOrderItem.update({ where: { id: item.item_id }, data: { product_id: item.product_id, quantity: item.quantity, unit_cost: item.unit_cost, expected_total: item.expected_total } });
      }
      const removed = order.items.filter((item) => !itemIds.has(item.id)).map((item) => item.id);
      if (removed.length) await tx.purchaseOrderItem.deleteMany({ where: { po_id: poId, id: { in: removed } } });
      const additions = items.filter((item) => item.item_id === null);
      if (additions.length) await tx.purchaseOrderItem.createMany({ data: additions.map((item) => ({ po_id: poId, product_id: item.product_id, quantity: item.quantity, unit_cost: item.unit_cost, expected_total: item.expected_total })) });
      await writeAuditLog(tx, { user: session, action: "PO_UPDATE", module: "Purchase Orders", details: `Updated ${order.reference_no || `PO #${poId}`} (${items.length} line items; total ₱${total.toFixed(2)})` });
      return tx.purchaseOrder.findUniqueOrThrow({ where: { po_id: poId }, include: { supplier: true, items: { include: { product: true } }, createdBy: { select: { full_name: true, role: true } } } });
    });
    return NextResponse.json(serialize(updated));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof Error && error.message === "PO_STATUS_CHANGED") return NextResponse.json({ error: "This purchase order is no longer issued and cannot be edited." }, { status: 409 });
    console.error("UPDATE_PURCHASE_ORDER_ERROR:", error);
    return NextResponse.json({ error: "Unable to update purchase order." }, { status: 500 });
  }
}
