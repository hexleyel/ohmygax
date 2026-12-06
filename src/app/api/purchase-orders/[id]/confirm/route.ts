import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { serialize } from "@/lib/serialize";
import { purchaseOrderLineKey } from "@/lib/purchaseOrderLineKey";
import { rejectMutationAfterXReport } from "@/lib/shiftMutationGuard";
import { calculateSellingPrice } from "@/lib/calc";
import { isNonNegativeCurrencyAmount } from "@/lib/formValidation";

type RouteParams = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const session = requireAuth(req, "admin");
    const lockResponse = await rejectMutationAfterXReport(session.user_id);
    if (lockResponse) return lockResponse;
    const poId = Number(id);
    const order = await db.purchaseOrder.findUnique({
      where: { po_id: poId },
      include: { items: true },
    });
    if (!order) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (order.status !== "issued") {
      return NextResponse.json(
        { error: "Only issued purchase orders can be confirmed." },
        { status: 409 },
      );
    }

    const body = await req.json().catch(() => ({}));
    const requestedItems = body?.items;
    if (!Array.isArray(requestedItems) || requestedItems.length < 1) {
      return NextResponse.json({ error: "Keep at least one valid purchase order item." }, { status: 400 });
    }

    const submittedItems: { item_id: number | null; product_id: number; quantity: number; unit_cost: number }[] = [];
    const existingItemIds = new Set<number>();
    const submittedProductIds = new Set<number>();
    for (const item of requestedItems) {
      const itemId = Number(item?.item_id);
      const productId = Number(item?.product_id);
      const quantity = Number(item?.quantity);
      const unitCost = isNonNegativeCurrencyAmount(item?.unit_cost) ? Number(item.unit_cost) : Number.NaN;
      const isExistingItem = Number.isInteger(itemId) && itemId > 0;
      if ((isExistingItem && (!order.items.some((existing) => existing.id === itemId) || existingItemIds.has(itemId))) || !Number.isInteger(productId) || productId < 1 || !Number.isInteger(quantity) || quantity < 1 || !Number.isFinite(unitCost) || unitCost < 0 || submittedProductIds.has(productId)) {
        return NextResponse.json({ error: "Each item needs a product, positive whole-number quantity, and valid unit price." }, { status: 400 });
      }
      if (isExistingItem) existingItemIds.add(itemId);
      submittedProductIds.add(productId);
      submittedItems.push({ item_id: isExistingItem ? itemId : null, product_id: productId, quantity, unit_cost: unitCost });
    }
    const productIds = [...submittedProductIds];
    const activeProducts = await db.product.findMany({ where: { product_id: { in: productIds }, status: "active" }, select: { product_id: true, name: true, category: true, uom: true, margin_pct: true } });
    if (activeProducts.length !== productIds.length) {
      return NextResponse.json({ error: "One or more selected products are no longer active." }, { status: 400 });
    }
    const productById = new Map(activeProducts.map((product) => [product.product_id, product]));
    const lineKeys = submittedItems.map((item) => purchaseOrderLineKey(productById.get(item.product_id)!));
    if (new Set(lineKeys).size !== lineKeys.length) {
      return NextResponse.json(
        { error: "The same product and UOM / size cannot appear on more than one line. Increase its quantity instead." },
        { status: 400 },
      );
    }

    const linkedProducts = await db.productSupplier.findMany({
      where: { supplier_id: order.supplier_id, product_id: { in: productIds } },
      select: { product_id: true },
    });
    if (linkedProducts.length !== productIds.length) {
      return NextResponse.json({ error: "Choose active products linked to this supplier." }, { status: 400 });
    }

    const totalAmount = submittedItems.reduce((sum, item) => sum + item.quantity * item.unit_cost, 0);

    const updatedOrder = await db.$transaction(async (tx) => {
      for (const item of order.items) {
        const submitted = submittedItems.find((line) => line.item_id === item.id);
        if (!submitted) continue;
        await tx.purchaseOrderItem.update({
          where: { id: item.id },
          data: {
            product: { connect: { product_id: submitted.product_id } },
            quantity: submitted.quantity,
            unit_cost: submitted.unit_cost,
            confirmed_base_price: submitted.unit_cost,
            confirmed_selling_price: calculateSellingPrice(submitted.unit_cost, Number(productById.get(submitted.product_id)!.margin_pct)),
          },
        });
      }
      const removedIds = order.items.filter((item) => !existingItemIds.has(item.id)).map((item) => item.id);
      if (removedIds.length) {
        await tx.purchaseOrderItem.deleteMany({ where: { id: { in: removedIds }, po_id: poId } });
      }
      const newItems = submittedItems.filter((item) => item.item_id === null);
      if (newItems.length) {
        await tx.purchaseOrderItem.createMany({
          data: newItems.map(({ product_id, quantity, unit_cost }) => ({
            po_id: poId,
            product_id,
            quantity,
            unit_cost,
            confirmed_base_price: unit_cost,
            confirmed_selling_price: calculateSellingPrice(unit_cost, Number(productById.get(product_id)!.margin_pct)),
          })),
        });
      }
      return tx.purchaseOrder.update({
        where: { po_id: poId },
        data: { status: "pending", total_amount: totalAmount },
        include: { supplier: true, items: { include: { product: true } } },
      });
    });

    await writeAuditLog(db, {
      user: session,
      action: "PO_CONFIRM",
      module: "Purchase Orders",
      details: `Confirmed ${order.reference_no || `PO #${order.po_id}`}`,
    });

    return NextResponse.json(serialize({
      ...updatedOrder,
      items: updatedOrder.items.map((item) => ({
        ...item,
        expected_total: item.quantity * Number(item.unit_cost),
      })),
    }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof AuthError) {
      return NextResponse.json({ error: message }, { status: error.status });
    }
    console.error("CONFIRM_PURCHASE_ORDER_ERROR:", error);
    return NextResponse.json(
      { error: message || "Failed to confirm purchase order." },
      { status: 500 },
    );
  }
}
