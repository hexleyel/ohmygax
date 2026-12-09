import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { buildProductCode } from "@/lib/reference";
import { serialize } from "@/lib/serialize";
import { stockTierQuantities } from "@/lib/stockTiers";
import { cylinderCategoryCodes } from "@/lib/categories";
import { isCylinderProduct } from "@/lib/productCategories";
import { createReserveStockBatch } from "@/lib/stockBatches";

export async function GET(req: NextRequest) {
  try {
    requireAuth(req);
    const { searchParams } = new URL(req.url);
    const requestedStatus = searchParams.get("status");
    if (requestedStatus !== null && requestedStatus !== "active" && requestedStatus !== "archived") {
      return NextResponse.json({ error: "Invalid product status filter. Use 'active' or 'archived'." }, { status: 400 });
    }
    const showArchived = requestedStatus === "archived";
    // Return the complete matching catalogue; the Products page paginates
    // locally so new or restored rows never push older products out of view.
    const search = (searchParams.get("search") ?? "").trim();
    if (search.length > 200) {
      return NextResponse.json({ error: "Product search must be 200 characters or fewer." }, { status: 400 });
    }
    const matchingCategories = search
      ? await db.category.findMany({
          where: {
            OR: [
              { name: { contains: search } },
              { code: { contains: search } },
            ],
          },
          select: { code: true },
        })
      : [];

    const products = await db.product.findMany({
      where: {
        status: showArchived ? "archived" : "active",
        ...(search
          ? {
              OR: [
                { name: { contains: search } },
                { sku: { contains: search } },
                { category: { contains: search } },
                ...(matchingCategories.length
                  ? [{ category: { in: matchingCategories.map((category) => category.code) } }]
                  : []),
              ],
            }
          : {}),
      },
      orderBy: { name: "asc" },
    });

    // Most recent purchase cost per product, so a new PO line can pre-fill the
    // price that was last actually paid instead of starting at zero.
    //
    // Ordered by the order's own date rather than the row id, because the id
    // only reflects insertion order. A cancelled order was never bought at
    // that price, so it is excluded rather than quoted back as the latest.
    const productIds = products.map((product) => product.product_id);
    const [poItems, reserveBatches, activeBatches, priceHistories, receivedItems, cylinderCodes] = await Promise.all([db.purchaseOrderItem.findMany({
      where: { purchaseOrder: { status: { in: ["pending", "back-order", "received"] } } },
      orderBy: [{ purchaseOrder: { order_date: "desc" } }, { id: "desc" }],
      select: { product_id: true, unit_cost: true },
    }), db.productStockBatch.findMany({
      where: { product_id: { in: productIds }, reserve_qty: { gt: 0 } },
      orderBy: [{ received_at: "asc" }, { batch_id: "asc" }],
      select: { product_id: true, batch_id: true, purchase_order_item_id: true, reserve_qty: true, base_price: true, selling_price: true, received_at: true },
    }), db.productStockBatch.findMany({
      where: { product_id: { in: productIds }, transferred_qty: { gt: 0 }, base_price: { gt: 0 } },
      orderBy: [{ received_at: "asc" }, { batch_id: "asc" }],
      select: { product_id: true, base_price: true },
    }), db.priceHistory.findMany({
      where: { product_id: { in: productIds }, new_base_price: { gt: 0 } },
      orderBy: [{ changed_at: "desc" }, { history_id: "desc" }],
      select: { product_id: true, new_base_price: true },
    }), db.purchaseOrderItem.findMany({
      where: {
        product_id: { in: productIds },
        received_qty: { gt: 0 },
        purchaseOrder: { status: { in: ["pending", "back-order", "received"] } },
      },
      orderBy: [{ received_at: "desc" }, { id: "desc" }],
      select: { product_id: true, unit_cost: true },
    }), cylinderCategoryCodes()]);
    const lastCost = new Map<number, unknown>();
    const oldestReserveBatch = new Map<number, (typeof reserveBatches)[number]>();
    const reserveBatchTotals = new Map<number, number>();
    const currentLayerCost = new Map<number, number>();
    const historyCost = new Map<number, number>();
    const receivedCost = new Map<number, number>();
    for (const item of poItems) {
      if (!lastCost.has(item.product_id)) lastCost.set(item.product_id, item.unit_cost);
    }
    reserveBatches.sort((a, b) => Number(b.purchase_order_item_id === null) - Number(a.purchase_order_item_id === null) || a.received_at.getTime() - b.received_at.getTime() || a.batch_id - b.batch_id);
    for (const batch of reserveBatches) {
      reserveBatchTotals.set(batch.product_id, (reserveBatchTotals.get(batch.product_id) ?? 0) + batch.reserve_qty);
      if (!oldestReserveBatch.has(batch.product_id)) oldestReserveBatch.set(batch.product_id, batch);
    }
    for (const batch of activeBatches) {
      if (!currentLayerCost.has(batch.product_id)) currentLayerCost.set(batch.product_id, Number(batch.base_price));
    }
    for (const history of priceHistories) {
      if (!historyCost.has(history.product_id)) historyCost.set(history.product_id, Number(history.new_base_price));
    }
    for (const item of receivedItems) {
      if (!receivedCost.has(item.product_id)) receivedCost.set(item.product_id, Number(item.unit_cost));
    }

    return NextResponse.json(
      serialize(
        products.map((p) => {
          const tiers = stockTierQuantities(p);
          const storedBasePrice = Number(p.base_price);
          const resolvedBasePrice = storedBasePrice > 0
            ? p.base_price
            : currentLayerCost.get(p.product_id)
              ?? historyCost.get(p.product_id)
              ?? receivedCost.get(p.product_id)
              ?? oldestReserveBatch.get(p.product_id)?.base_price
              ?? p.base_price;
          const missingReserve = Math.max(0, tiers.newStock - (reserveBatchTotals.get(p.product_id) ?? 0));
          const nextReserveBatch = missingReserve > 0 ? {
            product_id: p.product_id,
            batch_id: 0,
            purchase_order_item_id: null,
            reserve_qty: missingReserve,
            base_price: resolvedBasePrice,
            selling_price: p.selling_price,
            received_at: p.created_at,
          } : oldestReserveBatch.get(p.product_id) ?? null;
          return {
            ...p,
            base_price: resolvedBasePrice,
            new_stock_qty: tiers.newStock,
            old_stock_qty: tiers.oldStock,
            last_unit_cost: lastCost.get(p.product_id) ?? null,
            next_reserve_batch: nextReserveBatch,
          };
        }),
      ),
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Product list error:", error);
    return NextResponse.json(
      {
        error: "Unable to load products.",
        ...(process.env.NODE_ENV !== "production" && error instanceof Error ? { detail: error.message } : {}),
      },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req, "admin");
    const body = await req.json();

    const base_price = Number(body.base_price) || 0;
    // Kept as a legacy database field; prices are now entered directly.
    const margin_pct = 0;
    // New products remain unsellable until an admin explicitly saves pricing
    // in Price Management. A zero selling price is the persisted Pending marker.
    const selling_price = 0;
    const initialStock = Number(body.stock_qty) || 0;
    // Products start unassigned. Storage bins are claimed only through
    // Stock Transfer or Purchase Order receipt.
    const requestedUomId = body.uomId ?? body.uom_id;
    let uom = typeof body.uom === "string" ? body.uom.trim() : "";
    if (requestedUomId !== undefined && requestedUomId !== null && requestedUomId !== "") {
      const uomId = Number(requestedUomId);
      if (!Number.isInteger(uomId) || uomId <= 0) {
        return NextResponse.json({ error: "Select a valid unit of measurement." }, { status: 400 });
      }
      const selectedUom = await db.uom.findUnique({ where: { uom_id: uomId } });
      if (!selectedUom) {
        return NextResponse.json({ error: "Selected unit of measurement was not found." }, { status: 400 });
      }
      uom = selectedUom.code;
    }
    const cylinderCodes = await cylinderCategoryCodes();
    const isCylinder = isCylinderProduct({ category: String(body.category ?? "") }, cylinderCodes);
    const selectedCategory = await db.category.findUnique({ where: { code: String(body.category ?? "") } });

    if (!String(body.name ?? "").trim()) {
      return NextResponse.json({ error: "Product name is required." }, { status: 400 });
    }
    if (!String(body.category ?? "").trim()) {
      return NextResponse.json({ error: "Category is required." }, { status: 400 });
    }
    if (!selectedCategory || selectedCategory.status !== "active") {
      return NextResponse.json({ error: "Select a valid active category." }, { status: 400 });
    }
    if (!uom) {
      return NextResponse.json({ error: "Unit of measurement is required." }, { status: 400 });
    }
    // Create the row to obtain its id, then derive its SKU. New products remain
    // unassigned until a real rack is selected through Stock Transfer/receipt.
    const newProduct = await db.$transaction(async (tx) => {
      const created = await tx.product.create({
        data: {
          sku: `TMP-${Date.now()}`,
          name: body.name,
          category: body.category,
          uom,
          base_price,
          margin_pct,
          selling_price,
          stock_qty: initialStock,
          new_stock_qty: initialStock,
          old_stock_qty: 0,
          full_qty: Number(body.full_qty) || 0,
          empty_qty: Number(body.empty_qty) || 0,
          min_stock: Number(body.min_stock) || 0,
          max_stock: Number(body.max_stock) || 0,
          location: null,
          status: "active",
        },
      });

      if (initialStock > 0) {
        await createReserveStockBatch(tx, {
          productId: created.product_id,
          purchaseOrderItemId: null,
          quantity: initialStock,
          basePrice: Number(created.base_price),
          sellingPrice: Number(created.selling_price),
        });
      }

      return tx.product.update({
        where: { product_id: created.product_id },
        data: {
          sku: buildProductCode(body.category, created.product_id, isCylinder, selectedCategory.prefixCode),
          location: null,
        },
      });
    }, { isolationLevel: "Serializable" });

    await writeAuditLog(db, {
      user: session,
      action: "PRODUCT_CREATE",
      module: "Products",
      details: `Created product ${newProduct.sku} — ${newProduct.name}`,
    });

    return NextResponse.json(serialize(newProduct), { status: 201 });
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Product creation error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
