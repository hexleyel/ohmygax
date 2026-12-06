import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { FifoStockError, reconcileMissingProductStockBatches } from "@/lib/stockBatches";

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req, "admin");
    const products = await db.product.findMany({
      select: { product_id: true, name: true, sku: true },
      orderBy: { product_id: "asc" },
    });
    let reserveLayersAdded = 0;
    let currentLayersAdded = 0;
    const mismatches: { product_id: number; name: string; error: string; diagnostics?: Record<string, number | string> }[] = [];

    for (const product of products) {
      try {
        const result = await db.$transaction(async (tx) => {
          const current = await tx.product.findUnique({ where: { product_id: product.product_id } });
          if (!current) return null;
          const reconciled = await reconcileMissingProductStockBatches(tx, current);
          if (reconciled.reserveMissing > 0 || reconciled.activeMissing > 0) {
            await writeAuditLog(tx, {
              user: session,
              action: "FIFO_STOCK_RECONCILED",
              module: "Inventory",
              details: `${current.name} (${current.sku}): backfilled ${reconciled.reserveMissing} Reserve and ${reconciled.activeMissing} Current Stock units as opening FIFO layer(s) at current product prices.`,
            });
          }
          return reconciled;
        }, { isolationLevel: "Serializable" });
        if (result) {
          reserveLayersAdded += result.reserveMissing;
          currentLayersAdded += result.activeMissing;
        }
      } catch (error) {
        if (error instanceof FifoStockError) {
          mismatches.push({ product_id: product.product_id, name: product.name, error: error.message, diagnostics: error.diagnostics });
          continue;
        }
        throw error;
      }
    }

    return NextResponse.json({
      success: mismatches.length === 0,
      productsScanned: products.length,
      reserveLayersAdded,
      currentLayersAdded,
      mismatches,
    });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("FIFO stock reconciliation failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "FIFO stock reconciliation failed." }, { status: 500 });
  }
}
