import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { serialize } from "@/lib/serialize";
import { stockTierQuantities, type StockTier } from "@/lib/stockTiers";
import { createReserveStockBatch } from "@/lib/stockBatches";

type RouteParams = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  try {
    const session = requireAuth(req, "admin");
    const body = await req.json();
    const product_id = Number(id);
    const bodyProductId = body.productId === undefined ? product_id : Number(body.productId);
    const quantity = Math.abs(Number(body.adjustmentQuantity ?? body.adjustment ?? body.delta));
    const mode = String(body.mode ?? "DEDUCT").trim().toUpperCase();
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    const rawStockType = body.stockTier ?? body.stock_type ?? body.tier;
    const normalizedStockType = typeof rawStockType === "string" ? rawStockType.toLowerCase() : "";
    const stockType = normalizedStockType === "new" || normalizedStockType === "old"
      ? normalizedStockType as StockTier
      : null;

    if (
      !Number.isInteger(product_id) ||
      product_id <= 0 ||
      bodyProductId !== product_id ||
      !Number.isInteger(quantity) ||
      quantity <= 0 ||
      !["ADD", "DEDUCT"].includes(mode) ||
      !stockType ||
      !reason
    ) {
      return NextResponse.json(
        { error: "A matching product ID, stock tier, positive whole-number quantity, adjustment mode, and reason are required." },
        { status: 400 },
      );
    }

    const updated = await db.$transaction(async (tx) => {
      const product = await tx.product.findUnique({ where: { product_id } });
      if (!product) throw new Error("Product not found");

      const tiers = stockTierQuantities(product);
      const delta = mode === "ADD" ? quantity : -quantity;
      const nextNew = tiers.newStock + (stockType === "new" ? delta : 0);
      const nextOld = tiers.oldStock + (stockType === "old" ? delta : 0);
      const stockUpdate = await tx.product.updateMany({
        where: { product_id, stock_qty: product.stock_qty },
        data: {
          stock_qty: { increment: delta },
          new_stock_qty: nextNew,
          old_stock_qty: nextOld,
        },
      });

      if (stockUpdate.count === 0) {
        throw new Error("Product stock changed during adjustment. Refresh and try again.");
      }

      if (mode === "ADD" && stockType === "new") {
        const reserveBatches = await tx.productStockBatch.findMany({
          where: { product_id, reserve_qty: { gt: 0 } },
          orderBy: [{ received_at: "asc" }, { batch_id: "asc" }],
          select: { batch_id: true, purchase_order_item_id: true, received_at: true },
        });
        reserveBatches.sort((a, b) => Number(b.purchase_order_item_id === null) - Number(a.purchase_order_item_id === null) || a.received_at.getTime() - b.received_at.getTime() || a.batch_id - b.batch_id);
        const firstBatch = reserveBatches[0];
        if (firstBatch) {
          const batchUpdate = await tx.productStockBatch.updateMany({
            where: { batch_id: firstBatch.batch_id, reserve_qty: { gt: 0 } },
            data: { reserve_qty: { increment: quantity } },
          });
          if (batchUpdate.count === 0) throw new Error("The first Reserve Stock batch changed during adjustment. Refresh and try again.");
        } else {
          await createReserveStockBatch(tx, {
            productId: product_id,
            purchaseOrderItemId: null,
            quantity,
            basePrice: Number(product.base_price),
            sellingPrice: Number(product.selling_price),
          });
        }
      }

      const updatedProduct = await tx.product.findUniqueOrThrow({ where: { product_id } });
      const tierLabel = stockType === "new" ? "New Stocks" : "Old Stocks";

      await tx.inventoryLog.create({
        data: {
          product_id,
          change_type: "adjustment",
          quantity: delta,
          // InventoryLog.reason is VARCHAR(255). Keep the tier prefix intact
          // while ensuring a long optional note cannot reject the stock write.
          reason: `${tierLabel}${reason ? `: ${reason}` : ""}`.slice(0, 255),
        },
      });

      return updatedProduct;
    }, { isolationLevel: "Serializable" });

    // Audit history is supplementary. A missing/stale user relation in the
    // audit table must not roll back a successful inventory update and log.
    try {
      await writeAuditLog(db, {
        user: session,
        action: "STOCK_ADJUST",
        module: "Stock Adjustment",
        details: `${mode === "ADD" ? "+" : "-"}${quantity} ${mode === "ADD" ? "added to" : "deducted from"} ${stockType === "new" ? "New Stocks" : "Old Stocks"} - ${updated.name}${reason ? ` - ${reason}` : ""}`,
      });
    } catch (auditError) {
      console.error("Stock adjustment audit log failed:", auditError);
    }

    return NextResponse.json(
      { success: true, message: "Adjustment saved successfully", product: serialize(updated) },
      { status: 200 },
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Stock adjustment failed:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
