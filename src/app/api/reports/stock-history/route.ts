import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { serialize } from "@/lib/serialize";

function signedChange(type: string, quantity: number) {
  if (type === "out") return -Math.abs(quantity);
  if (type === "in" || type === "empty_return") return Math.abs(quantity);
  if (type === "adjustment") return quantity < 0 ? quantity : -Math.abs(quantity);
  // Reserve-to-store transfers change stock tier, but not total product stock.
  return 0;
}

export async function GET(req: NextRequest) {
  try {
    requireAuth(req, "admin");
    const params = new URL(req.url).searchParams;
    const from = params.get("from");
    const to = params.get("to");
    const requestedOffset = Number(params.get("tzOffset"));
    const tzOffset = Number.isFinite(requestedOffset) && Math.abs(requestedOffset) <= 840 ? requestedOffset : 0;
    const search = params.get("search")?.trim().toLowerCase() ?? "";
    const logs = await db.inventoryLog.findMany({
      include: { product: true },
      orderBy: [{ created_at: "desc" }, { log_id: "desc" }],
    });

    // Start from today's balance, then reverse every event to calculate each
    // event's resulting stock, including when the selected range is historical.
    const running = new Map<number, number>();
    const history = logs.map((log) => {
      const productId = log.product_id;
      const resultingStock = running.has(productId)
        ? running.get(productId)!
        : log.product.stock_qty;
      const quantityChange = signedChange(log.change_type, log.quantity);
      const movementAction = log.change_type === "out"
        ? (log.ref_type === "delivery" || log.reason?.toLowerCase().startsWith("delivery") ? "Delivery" : "Sale")
        : log.change_type === "in"
          ? "Receiving"
          : log.change_type === "empty_return"
            ? "Empty Return"
            : log.change_type === "adjustment"
              ? "Adjustment"
              : "Transfer";
      running.set(productId, resultingStock - quantityChange);
      return {
        log_id: log.log_id,
        product_id: productId,
        date: log.created_at,
        sku: log.product.sku,
        product: log.product.name,
        movement_type: log.change_type,
        movement_action: movementAction,
        reason: log.reason,
        quantity_change: quantityChange,
        resulting_stock: resultingStock,
        min_stock: log.product.min_stock,
        value: Number((resultingStock * Number(log.product.selling_price)).toFixed(2)),
      };
    });

    const start = from ? new Date(`${from}T00:00:00.000Z`) : null;
    const end = to ? new Date(`${to}T00:00:00.000Z`) : null;
    if (start) start.setUTCMinutes(start.getUTCMinutes() + tzOffset);
    if (end) {
      end.setUTCDate(end.getUTCDate() + 1);
      end.setUTCMinutes(end.getUTCMinutes() + tzOffset);
    }
    const filtered = history.filter((row) => {
      const date = new Date(row.date);
      const matchesRange = (!start || date >= start) && (!end || date < end);
      const matchesSearch = !search || [row.sku, row.product, row.movement_type, row.reason]
        .some((value) => String(value ?? "").toLowerCase().includes(search));
      return matchesRange && matchesSearch;
    });
    return NextResponse.json(serialize(filtered));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
