import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { ConflictError, DuplicateBinLocationError } from "@/lib/errors";
import { BIN_LOCATION_HINT, isBinLocation, normalizeBinLocation } from "@/lib/binLocations";
import { serialize } from "@/lib/serialize";
import { calculateMarginPct, calculateSellingPrice } from "@/lib/calc";
import { applyCategoryProductPrefix } from "@/lib/reference";
<<<<<<< HEAD
import { setPriceForUnpricedLegacyReserve, syncPendingBatchPrice } from "@/lib/stockBatches";
=======
import { setPriceForUnpricedLegacyReserve } from "@/lib/stockBatches";
>>>>>>> 0f1251a (Tumagos ang mga trentahin)

type RouteParams = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  try {
    requireAuth(req);
    const product = await db.product.findUnique({
      where: { product_id: Number(id) },
    });
    if (!product) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(serialize(product));
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}

export async function PUT(req: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  try {
    const session = requireAuth(req, "admin");
    const body = await req.json();
    const product_id = Number(id);

    const existing = await db.product.findUnique({ where: { product_id } });
    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const category = body.category ?? existing.category;
    const selectedCategory = await db.category.findUnique({ where: { code: String(category) } });
    if (!selectedCategory) return NextResponse.json({ error: "Select a valid category." }, { status: 400 });
    const sku = applyCategoryProductPrefix(selectedCategory.prefixCode, existing.sku, existing.product_id);
    const location = body.location === undefined ? existing.location : normalizeBinLocation(body.location);
    const status = body.status ?? existing.status;
    if (location && location.length > 80) {
      return NextResponse.json({ error: "Bin location must be 80 characters or fewer." }, { status: 400 });
    }
    if (body.location !== undefined && location && !isBinLocation(location)) {
      return NextResponse.json({ error: BIN_LOCATION_HINT }, { status: 400 });
    }
    if (status === "active" && !location) {
      return NextResponse.json({ error: "Active products must have a bin location." }, { status: 400 });
    }

    const base_price =
      body.base_price !== undefined ? Number(body.base_price) : Number(existing.base_price);
    const storedMargin = Number(existing.margin_pct);
    const vatSetting = body.base_price !== undefined || body.selling_price !== undefined || body.margin_pct !== undefined
      ? await db.settings.findUnique({ where: { key: "vat_rate" }, select: { value: true } })
      : null;
    const vatRate = Number(vatSetting?.value ?? 12);
    const margin_pct = body.margin_pct !== undefined
      ? Number(body.margin_pct)
      : body.selling_price !== undefined
        ? calculateMarginPct(base_price, Number(body.selling_price), vatRate) ?? 0
        : storedMargin;
    const selling_price = body.margin_pct !== undefined
      ? calculateSellingPrice(base_price, margin_pct, vatRate)
      : body.selling_price !== undefined
        ? Number(body.selling_price)
        : body.base_price !== undefined
          ? calculateSellingPrice(base_price, storedMargin, vatRate)
          : Number(existing.selling_price);
    const changingPricing = body.base_price !== undefined || body.selling_price !== undefined || body.margin_pct !== undefined;
    if (!Number.isFinite(base_price) || base_price < 0 || !Number.isFinite(margin_pct) || !Number.isFinite(selling_price) || selling_price < 0) {
      return NextResponse.json({ error: "Base price, margin, and selling price must be valid amounts." }, { status: 400 });
    }
    if (changingPricing && selling_price <= 0) {
      return NextResponse.json({ error: "Enter a selling price above ₱0.00 before saving product pricing." }, { status: 400 });
    }
<<<<<<< HEAD
=======
    const priceActuallyChanges =
      Number(existing.base_price) !== base_price ||
      Number(existing.margin_pct) !== margin_pct ||
      Number(existing.selling_price) !== selling_price;
    let currentFifoLayerCount = 0;
    let newlyPricedReserveLayerCount = 0;
>>>>>>> 0f1251a (Tumagos ang mga trentahin)
    const updated = await db.$transaction(async (tx) => {
      if (status === "active" && location) {
        if (body.location !== undefined && location !== existing.location) {
          const activeLocation = await tx.$queryRaw<{ code: string }[]>`
            SELECT code FROM warehouse_locations
            WHERE code = ${location} AND status = 'active'
            LIMIT 1
          `;
          if (activeLocation.length === 0) {
            throw new ConflictError("Choose an active, empty storage location.");
          }
        }
        const occupied = await tx.product.findFirst({
          where: { location, product_id: { not: product_id } },
          select: { name: true },
        });
        if (occupied) throw new DuplicateBinLocationError(location, occupied.name);
      }

      const next = await tx.product.update({
        where: { product_id },
        data: {
          sku,
          name: body.name ?? existing.name,
          category,
          uom: body.uom ?? existing.uom,
          base_price,
          margin_pct,
          selling_price,
          min_stock: body.min_stock !== undefined ? Number(body.min_stock) : existing.min_stock,
          max_stock: body.max_stock !== undefined ? Number(body.max_stock) : existing.max_stock,
          location,
          status,
        },
      });
      if (changingPricing) {
        // Current Stock remains FIFO tracked by its existing batches, but an
        // administrator price edit applies the new selling price to all stock
        // already released for sale. Reserve batches retain their receipt
        // prices for later transfers.
        if (priceActuallyChanges) {
          const updatedLayers = await tx.productStockBatch.updateMany({
            where: { product_id, transferred_qty: { gt: 0 } },
            data: { base_price: Number(next.base_price), selling_price: Number(next.selling_price) },
          });
          currentFifoLayerCount = updatedLayers.count;
        }
        // A newly received product is intentionally marked Pending until its
        // first margin is set. Once that pricing is saved, apply the margin
        // and active VAT rate to the received reserve layers while retaining
        // each layer's actual received unit cost.
        if (Number(existing.selling_price) <= 0 && Number(next.selling_price) > 0) {
          const reserveLayers = await tx.productStockBatch.findMany({
            where: { product_id, reserve_qty: { gt: 0 } },
            select: { batch_id: true, base_price: true },
          });
          for (const layer of reserveLayers) {
            await tx.productStockBatch.update({
              where: { batch_id: layer.batch_id },
              data: { selling_price: calculateSellingPrice(Number(layer.base_price), margin_pct, vatRate) },
            });
          }
          newlyPricedReserveLayerCount = reserveLayers.length;
        }
        await setPriceForUnpricedLegacyReserve(
          tx,
          product_id,
          Number(next.base_price),
          Number(next.selling_price),
        );
        const reserveBatches = await tx.productStockBatch.findMany({
          where: { product_id, reserve_qty: { gt: 0 } },
          select: { batch_id: true, base_price: true },
        });
        for (const batch of reserveBatches) {
          await tx.productStockBatch.update({
            where: { batch_id: batch.batch_id },
            data: {
              selling_price: calculateSellingPrice(Number(batch.base_price), Number(next.margin_pct), vatRate),
            },
          });
        }
        await syncPendingBatchPrice(tx, product_id);
      }
      if (
        Number(existing.base_price) !== Number(next.base_price) ||
        Number(existing.margin_pct) !== Number(next.margin_pct) ||
        Number(existing.selling_price) !== Number(next.selling_price)
      ) {
        await tx.priceHistory.create({
          data: {
            product_id,
            changed_by_id: session.user_id,
            changed_by_role: session.role,
            source: "Price Management",
            context: [
              currentFifoLayerCount > 0 ? `Current FIFO stock layers updated: ${currentFifoLayerCount}` : "",
              newlyPricedReserveLayerCount > 0 ? `Received reserve layers priced: ${newlyPricedReserveLayerCount}` : "",
            ].filter(Boolean).join("; ") || "Administrator product price update",
            previous_base_price: existing.base_price,
            new_base_price: next.base_price,
            previous_margin_pct: existing.margin_pct,
            new_margin_pct: next.margin_pct,
            previous_selling_price: existing.selling_price,
            new_selling_price: next.selling_price,
          },
        });
      }
      return next;
    }, { isolationLevel: "Serializable" });

    // Price moves are logged distinctly from ordinary edits, with the before
    // and after figures, since pricing is what the audit trail is mostly for.
    const baseChanged = Number(existing.base_price) !== Number(updated.base_price);
    const marginChanged = Number(existing.margin_pct) !== Number(updated.margin_pct);
    const sellingChanged =
      Number(existing.selling_price) !== Number(updated.selling_price);
    const restored = existing.status === "archived" && updated.status === "active";

    let action = "PRODUCT_UPDATE";
    let module = "Products";
    let details = `Updated product ${updated.sku} — ${updated.name}`;

    if (baseChanged || marginChanged || sellingChanged) {
      action = "PRICE_UPDATE";
      module = "Price Management";
      details = `Updated ${updated.name} price: Cost ₱${Number(existing.base_price).toFixed(2)} → ₱${Number(updated.base_price).toFixed(2)}, Margin ${Number(existing.margin_pct).toFixed(2)}% → ${Number(updated.margin_pct).toFixed(2)}%, Selling Price ₱${Number(existing.selling_price).toFixed(2)} → ₱${Number(updated.selling_price).toFixed(2)}. ${currentFifoLayerCount > 0 ? `Updated ${currentFifoLayerCount} current FIFO layer${currentFifoLayerCount === 1 ? "" : "s"}. ` : ""}${newlyPricedReserveLayerCount > 0 ? `Applied margin and VAT to ${newlyPricedReserveLayerCount} received reserve layer${newlyPricedReserveLayerCount === 1 ? "" : "s"}. ` : ""}By ${session.full_name} (Administrator).`;
    } else if (restored) {
      action = "PRODUCT_RESTORE";
      details = `Restored product ${updated.sku} - ${updated.name}`;
    } else if (existing.status !== updated.status) {
      action = "PRODUCT_STATUS_CHANGE";
      details = `${updated.sku} - ${updated.name}: ${existing.status} -> ${updated.status}`;
    }

    await writeAuditLog(db, {
      user: session,
      action,
      module,
      details,
    });

    return NextResponse.json(serialize(updated));
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof DuplicateBinLocationError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof ConflictError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      return NextResponse.json({ error: "The category prefix would create a duplicate product code." }, { status: 409 });
    }
    throw error;
  }
}

/** Archive (soft delete) — status flips to "archived", row is never destroyed. */
export async function DELETE(req: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  try {
    const session = requireAuth(req, "admin");
    const product_id = Number(id);

    const updated = await db.product.update({
      where: { product_id },
      data: { status: "archived" },
    });

    await writeAuditLog(db, {
      user: session,
      action: "PRODUCT_ARCHIVE",
      module: "Products",
      details: `Archived product ${updated.sku} — ${updated.name}`,
    });

    return NextResponse.json({ success: true, product: serialize(updated) });
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
