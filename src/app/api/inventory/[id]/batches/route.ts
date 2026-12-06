import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { serialize } from "@/lib/serialize";
import { stockTierQuantities } from "@/lib/stockTiers";

type RouteParams = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: RouteParams) {
  try {
    requireAuth(req);
    const productId = Number((await params).id);
    if (!Number.isInteger(productId) || productId < 1) {
      return NextResponse.json({ error: "Invalid product." }, { status: 400 });
    }

    const product = await db.product.findUnique({
      where: { product_id: productId },
      select: {
        product_id: true,
        name: true,
        location: true,
        stock_qty: true,
        new_stock_qty: true,
        old_stock_qty: true,
        created_at: true,
        last_restocked_at: true,
        base_price: true,
        selling_price: true,
      },
    });
    if (!product) return NextResponse.json({ error: "Product not found." }, { status: 404 });

    const batches = await db.productStockBatch.findMany({
      where: { product_id: productId, reserve_qty: { gt: 0 } },
      orderBy: [{ received_at: "asc" }, { batch_id: "asc" }],
      include: {
        purchaseOrderItem: {
          select: {
            purchaseOrder: {
              select: {
                po_id: true,
                reference_no: true,
                supplier: { select: { name: true } },
              },
            },
          },
        },
      },
    });

    const reserveStock = stockTierQuantities(product).newStock;
    const batchRows = batches.map((batch) => ({
        batch_id: batch.batch_id,
        date: batch.received_at,
        po_number: batch.purchaseOrderItem?.purchaseOrder.reference_no || (batch.purchaseOrderItem ? `PO-${batch.purchaseOrderItem.purchaseOrder.po_id}` : null),
        supplier: batch.purchaseOrderItem?.purchaseOrder.supplier.name ?? null,
        quantity: batch.reserve_qty,
        unit_cost: batch.base_price,
        selling_price: batch.selling_price,
        unassigned: !batch.purchase_order_item_id,
      })).sort((a, b) => Number(b.unassigned) - Number(a.unassigned) || new Date(a.date).getTime() - new Date(b.date).getTime() || Number(a.batch_id) - Number(b.batch_id));
    const recordedReserve = batchRows.reduce((sum, batch) => sum + batch.quantity, 0);
    const unassignedReserve = Math.max(0, reserveStock - recordedReserve);
    const queue = unassignedReserve > 0
      ? [{
          batch_id: "unassigned-reserve",
          date: null,
          po_number: null,
          supplier: null,
          quantity: unassignedReserve,
          // This quantity has no source batch, so its historical cost and
          // selling price are unknown. Do not substitute current product prices.
          unit_cost: null,
          selling_price: null,
          unassigned: true,
        }, ...batchRows]
      : batchRows;

    return NextResponse.json(serialize({
      product: { product_id: product.product_id, name: product.name, location: product.location },
      reserve_stock: reserveStock,
      queued_total: queue.reduce((sum, batch) => sum + batch.quantity, 0),
      batches: queue,
    }));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("WAREHOUSE_BATCH_LIST_ERROR:", error);
    return NextResponse.json({ error: "Unable to load stock batches." }, { status: 500 });
  }
}
