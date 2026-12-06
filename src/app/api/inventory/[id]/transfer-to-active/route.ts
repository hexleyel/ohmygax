import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { serialize } from "@/lib/serialize";
import { stockTierQuantities } from "@/lib/stockTiers";
import { calculateMarginPct } from "@/lib/calc";
import { reconcileActiveBatchesToStock, reconcileMissingReserveBatchesToStock, syncPendingBatchPrice } from "@/lib/stockBatches";

type RouteParams = { params: Promise<{ id: string }> };

class PendingMarginError extends Error {}
class PriceMixError extends Error {}

export async function POST(req: NextRequest, { params }: RouteParams) {
  try {
    const session = requireAuth(req, "admin");
    const { id } = await params;
    const productId = Number(id);
    const body = await req.json();
    const quantity = Number(body.quantity);

    if (!Number.isInteger(productId) || productId <= 0 || !Number.isInteger(quantity) || quantity <= 0) {
      return NextResponse.json({ error: "A product and positive whole-number quantity are required." }, { status: 400 });
    }

    const product = await db.$transaction(async (tx) => {
      const current = await tx.product.findUnique({ where: { product_id: productId } });
      if (!current) throw new Error("Product not found.");
      const tiers = stockTierQuantities(current);
      const reconciliation = await reconcileActiveBatchesToStock(tx, current, tiers.oldStock);
      if (reconciliation) {
        await writeAuditLog(tx, {
          user: session,
          action: "FIFO_STOCK_RECONCILED",
          module: "Warehouse",
          details: `${current.name} (${current.sku}): Current Stock ${reconciliation.activeStockQty}, FIFO layers ${reconciliation.previousBatchQty}; ${reconciliation.method} adjustment ${reconciliation.adjustment} before transfer.`,
        });
      }
      const reserveReconciliation = await reconcileMissingReserveBatchesToStock(tx, current);
      if (reserveReconciliation.missing > 0) {
        await writeAuditLog(tx, {
          user: session,
          action: "FIFO_STOCK_RECONCILED",
          module: "Warehouse",
          details: `${current.name} (${current.sku}): created an opening Reserve FIFO layer for ${reserveReconciliation.missing} unbatched units at current product prices before transfer.`,
        });
      }
      if (quantity > tiers.newStock) {
        throw new Error(`Only ${tiers.newStock} units are available in Reserve Qty.`);
      }

      const reserveBatches = await tx.productStockBatch.findMany({
        where: { product_id: productId, reserve_qty: { gt: 0 } },
        orderBy: [{ received_at: "asc" }, { batch_id: "asc" }],
        select: { batch_id: true, purchase_order_item_id: true, received_at: true, reserve_qty: true, base_price: true, selling_price: true },
      });
      reserveBatches.sort((a, b) => Number(b.purchase_order_item_id === null) - Number(a.purchase_order_item_id === null) || a.received_at.getTime() - b.received_at.getTime() || a.batch_id - b.batch_id);
      const batch = reserveBatches[0] ?? null;
      if (!batch) {
        throw new PriceMixError("Reserve Stock has no price layer recorded. Reconcile its receipt history before transferring it.");
      }
      const nextBasePrice = Number(batch.base_price);
      const nextSellingPrice = Number(batch.selling_price);
      if (quantity > batch.reserve_qty) {
        throw new PriceMixError(`This Reserve Stock price layer has ${batch.reserve_qty} units. Transfer that quantity first, then transfer the next price layer separately.`);
      }
      const priceDiffers = Number(current.base_price) !== nextBasePrice || Number(current.selling_price) !== nextSellingPrice;
      if (tiers.oldStock > 0 && priceDiffers) {
        throw new PriceMixError("Current Stock has a different price. Sell it before transferring this batch.");
      }
      if (nextBasePrice <= 0 || nextSellingPrice <= 0) {
        throw new PendingMarginError("Set a valid price for this Reserve Stock batch before releasing it for sale.");
      }
      const activateBatchPrice = tiers.oldStock === 0 && priceDiffers;
      const nextMargin = activateBatchPrice ? calculateMarginPct(nextBasePrice, nextSellingPrice) : Number(current.margin_pct);
      const batchUpdate = await tx.productStockBatch.updateMany({
        where: { batch_id: batch.batch_id, reserve_qty: { gte: quantity } },
        data: { reserve_qty: { decrement: quantity }, transferred_qty: { increment: quantity } },
      });
      if (batchUpdate.count === 0) throw new PriceMixError("Reserve Stock changed while transferring. Refresh and try again.");
      const update = await tx.product.updateMany({
        where: {
          product_id: productId,
          stock_qty: current.stock_qty,
          new_stock_qty: current.new_stock_qty,
          old_stock_qty: current.old_stock_qty,
        },
        data: {
          new_stock_qty: tiers.newStock - quantity,
          old_stock_qty: tiers.oldStock + quantity,
          ...(activateBatchPrice ? { base_price: nextBasePrice, selling_price: nextSellingPrice, margin_pct: nextMargin ?? 0 } : {}),
        },
      });
      if (update.count === 0) throw new Error("Stock changed while confirming. Refresh and try again.");
      await syncPendingBatchPrice(tx, productId);

      if (activateBatchPrice) {
        await tx.priceHistory.create({
          data: {
            product_id: productId,
            changed_by_id: session.user_id,
            previous_base_price: current.base_price,
            new_base_price: nextBasePrice,
            previous_margin_pct: current.margin_pct,
            new_margin_pct: nextMargin ?? 0,
            previous_selling_price: current.selling_price,
            new_selling_price: nextSellingPrice,
          },
        });
      }

      await tx.inventoryLog.create({
        data: {
          product_id: productId,
          change_type: "transfer",
          quantity,
          reason: "Warehouse to Store: Reserve Stock to In Stock",
        },
      });

      await writeAuditLog(tx, {
        user: session,
        action: "STOCK_TRANSFER_TO_STORE",
        module: "Warehouse",
        details: `Transferred ${quantity} units of ${current.name} from Reserve Stock to Current Stock at ${current.location ?? "UNASSIGNED"}.`,
      });

      return tx.product.findUniqueOrThrow({ where: { product_id: productId } });
    });

    return NextResponse.json({ success: true, product: serialize(product) });
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof PendingMarginError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof PriceMixError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    console.error("Reserve to active stock transfer failed:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to transfer stock." },
      { status: 500 },
    );
  }
}
