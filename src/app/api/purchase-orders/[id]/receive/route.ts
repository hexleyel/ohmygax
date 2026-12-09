import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth, verifyPosOverrideToken, type PosOverrideAuthorization } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { cylinderCategoryCodes } from "@/lib/categories";
import { isCylinderProduct } from "@/lib/productCategories";
import { InsufficientStockError } from "@/lib/errors";
import { serialize } from "@/lib/serialize";
import { stockTierQuantities } from "@/lib/stockTiers";
import { BIN_LOCATION_HINT, isBinLocation, realBinLocation } from "@/lib/binLocations";
import {
  deriveOrderStatus,
  isLineStatus,
  stockDelta,
  validateReceipt,
  type LineStatus,
} from "@/lib/receiving";
import { calculateSellingPrice } from "@/lib/calc";
import { createReserveStockBatch, FifoStockError, reversePurchaseOrderReserveBatches } from "@/lib/stockBatches";
import { isNonNegativeCurrencyAmount } from "@/lib/formValidation";

type RouteParams = { params: Promise<{ id: string }> };

class InactiveWarehouseLocationError extends Error {}

/**
 * Receives one or more purchase order lines in a single atomic operation.
 *
 * Goods arrive per product, not per order — a delivery can bring the 11kg
 * cylinders today and the 22kg ones next week — so each line carries its own
 * status, received quantity and discrepancy note. The order's own status is
 * then derived from its lines.
 *
 * Stock moves by the DELTA between what was already recorded against the line
 * and what is being recorded now, so saving the same line twice never
 * double-counts.
 */
export async function POST(req: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const session = requireAuth(req);
    const po_id = Number(id);
    if (!Number.isInteger(po_id) || po_id < 1) return NextResponse.json({ error: "Invalid purchase order." }, { status: 400 });
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Receipt request must contain a JSON object." }, { status: 400 });
    }

    const submittedLines = Array.isArray(body.items) ? body.items : [body];
    const batchMode = Array.isArray(body.items);
    if (submittedLines.length === 0) return NextResponse.json({ error: "Submit at least one line to receive." }, { status: 400 });

    const order = await db.purchaseOrder.findUnique({
      where: { po_id },
      include: { items: { include: { product: true, warehouseLocation: true } }, supplier: true },
    });
    if (!order) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (order.status === "cancelled") {
      return NextResponse.json(
        { error: "This order was cancelled and can no longer be received." },
        { status: 409 },
      );
    }
    if (order.status !== "pending" && order.status !== "back-order") {
      return NextResponse.json(
        { error: "Only pending or back-order purchase orders can be received." },
        { status: 409 },
      );
    }

    const priorAssignments = await db.purchaseOrderItem.findMany({
      where: {
        product_id: { in: order.items.map((line) => line.product_id) },
        received_qty: { gt: 0 },
        warehouse_location_id: { not: null },
      },
      orderBy: [{ received_at: "desc" }, { id: "desc" }],
      select: { product_id: true, warehouseLocation: { select: { code: true } } },
    });
    const priorInventoryAssignments = await db.inventoryLog.findMany({
      where: {
        product_id: { in: order.items.map((line) => line.product_id) },
        warehouse_location_id: { not: null },
        change_type: "in",
      },
      orderBy: [{ created_at: "desc" }, { log_id: "desc" }],
      select: { product_id: true, warehouseLocation: { select: { code: true } } },
    });
    const priorLocationByProduct = new Map<number, string>();
    for (const assignment of priorAssignments) {
      const location = realBinLocation(assignment.warehouseLocation?.code);
      if (location && !priorLocationByProduct.has(assignment.product_id)) {
        priorLocationByProduct.set(assignment.product_id, location);
      }
    }
    for (const assignment of priorInventoryAssignments) {
      const location = realBinLocation(assignment.warehouseLocation?.code);
      if (location && !priorLocationByProduct.has(assignment.product_id)) {
        priorLocationByProduct.set(assignment.product_id, location);
      }
    }

    const lineIds = new Set<number>();
    const receipts: { line: (typeof order.items)[number]; status: LineStatus; note: string; location?: string; missing_qty: number; damaged_qty: number; excess_qty: number; requestedQty: number; actualQty: number; unitCost: number; quantityAuthorization: PosOverrideAuthorization | null; priceAuthorization: PosOverrideAuthorization | null }[] = [];
    for (const submitted of submittedLines) {
      if (!submitted || typeof submitted !== "object") return NextResponse.json({ error: "Each receipt line must be an object." }, { status: 400 });
      const item_id = Number(submitted.item_id);
      const line = order.items.find((item) => item.id === item_id);
      if (!line || lineIds.has(item_id)) return NextResponse.json({ error: "A submitted line is invalid or duplicated." }, { status: 400 });
      lineIds.add(item_id);
      const submittedStatus = String(submitted.status ?? "complete") as LineStatus;
      const note = String(submitted.note ?? "").trim();
      const locationValue = typeof submitted.location === "string" ? submitted.location.trim().toUpperCase() : "";
      const assignedLocation = realBinLocation(line.product.location, line.warehouseLocation?.code, priorLocationByProduct.get(line.product_id)) ?? "";
      if (assignedLocation && locationValue && locationValue !== assignedLocation) {
        return NextResponse.json({ error: `${line.product.name} is already assigned to ${assignedLocation}; its storage location cannot be changed while receiving.` }, { status: 400 });
      }
      const location = assignedLocation || locationValue || undefined;
      const actualQty = submitted.received_qty === undefined || submitted.received_qty === null
        ? submittedStatus === "complete" ? line.quantity : 0
        : Number(submitted.received_qty);
      const requestedQty = batchMode ? line.received_qty + actualQty : actualQty;
      const status: LineStatus = line.quantity > 0 && requestedQty >= line.quantity ? "complete" : "back-order";
      const unitCost = submitted.unit_cost === undefined
        ? Number(line.unit_cost)
        : isNonNegativeCurrencyAmount(submitted.unit_cost) ? Number(submitted.unit_cost) : Number.NaN;
      const missing_qty = batchMode ? Math.max(0, line.quantity - requestedQty) : Number(submitted.missing_qty ?? 0);
      const damaged_qty = batchMode ? line.damaged_qty + Number(submitted.damaged_qty ?? 0) : Number(submitted.damaged_qty ?? 0);
      const excess_qty = batchMode ? Math.max(0, requestedQty - line.quantity) : Number(submitted.excess_qty ?? 0);
      if (!isLineStatus(status)) return NextResponse.json({ error: `Could not derive receive status for ${line.product.name}.` }, { status: 400 });
      if (location !== undefined && location.length > 80) return NextResponse.json({ error: "Storage location must be 80 characters or fewer." }, { status: 400 });
      if (location && !isBinLocation(location)) return NextResponse.json({ error: BIN_LOCATION_HINT }, { status: 400 });
      if (actualQty > 0 && !location) return NextResponse.json({ error: `Choose a storage location for ${line.product.name}.` }, { status: 400 });
      if (!Number.isFinite(actualQty) || actualQty < 0) return NextResponse.json({ error: "Received quantity must be zero or more." }, { status: 400 });
      if (!Number.isFinite(unitCost) || unitCost < 0) {
        return NextResponse.json({ error: `Enter a valid unit cost for ${line.product.name}.` }, { status: 400 });
      }
      const quantityOverride = actualQty > Math.max(0, line.quantity - line.received_qty);
      const priceOverride = unitCost > Number(line.unit_cost) + 0.000001;
      const readAuthorization = (token: unknown, overrideType: "quantity" | "unit_price", expected: number) => {
        if (typeof token !== "string" || !token) return null;
        const authorization = verifyPosOverrideToken(token);
        const valueMatches = overrideType === "quantity"
          ? authorization?.quantity === expected
          : authorization?.unit_price !== undefined && Math.round(authorization.unit_price * 100) === Math.round(expected * 100);
        if (!authorization || authorization.user_id !== session.user_id || authorization.product_id !== line.product_id || authorization.override_type !== overrideType || !valueMatches) return null;
        return authorization;
      };
      const quantityAuthorization = readAuthorization(submitted.quantity_override_token, "quantity", actualQty);
      const priceAuthorization = readAuthorization(submitted.unit_cost_override_token, "unit_price", unitCost);
      if (session.role === "cashier" && quantityOverride && !quantityAuthorization) {
        return NextResponse.json({ error: `A 6-digit Administrator PIN is required to receive more than the expected quantity for ${line.product.name}.` }, { status: 403 });
      }
      if (session.role === "cashier" && priceOverride && !priceAuthorization) {
        return NextResponse.json({ error: `A 6-digit Administrator PIN is required to increase the unit cost for ${line.product.name}.` }, { status: 403 });
      }
      if (quantityAuthorization || priceAuthorization) {
        const pinSetting = await db.settings.findUnique({ where: { key: "admin_void_pin_user_id" } });
        const activeAdminId = Number(pinSetting?.value);
        const activeAdmin = Number.isInteger(activeAdminId) && activeAdminId > 0
          ? await db.user.findFirst({ where: { user_id: activeAdminId, role: "admin", status: "active" }, select: { user_id: true } })
          : null;
        if (!activeAdmin || [quantityAuthorization, priceAuthorization].some((authorization) => authorization && authorization.admin_id !== activeAdmin.user_id)) {
          return NextResponse.json({ error: "The Administrator PIN authorization is invalid or expired." }, { status: 403 });
        }
      }
      const problem = validateReceipt({ orderedQty: line.quantity, receivedQty: requestedQty, missingQty: missing_qty, damagedQty: damaged_qty, excessQty: excess_qty, status, note });
      if (problem) return NextResponse.json({ error: `${line.product.name}: ${problem}` }, { status: 400 });
      if (status === "complete" && requestedQty < line.quantity) return NextResponse.json({ error: `${line.product.name}: choose Back Order while any ordered quantity remains outstanding.` }, { status: 400 });
      receipts.push({ line, status, note, location, missing_qty, damaged_qty, excess_qty, requestedQty, actualQty, unitCost, quantityAuthorization, priceAuthorization });
    }
    if (batchMode) {
      const receivableIds = order.items
        .filter((line) => !["complete", "completed", "received"].includes(String(line.receive_status || "").toLowerCase()))
        .map((line) => line.id);
      if (receivableIds.some((lineId) => !lineIds.has(lineId))) {
        return NextResponse.json({ error: "Submit every pending or back-order line for this purchase order." }, { status: 400 });
      }
    }

    const updated = await db.$transaction(async (tx) => {
      for (const receipt of receipts) {
      const { line, status, note, location, missing_qty, damaged_qty, excess_qty, requestedQty, actualQty, unitCost, quantityAuthorization, priceAuthorization } = receipt;
      const delta = stockDelta(
        { receivedQty: requestedQty, damagedQty: damaged_qty },
        { receivedQty: line.received_qty, damagedQty: line.damaged_qty },
      );
      const currentStock = await tx.product.findUniqueOrThrow({
        where: { product_id: line.product_id },
      });
      const previousUnitCost = Number(line.unit_cost);
      const currentMargin = Number(currentStock.margin_pct);
      const productBasePrice = Number(currentStock.base_price);
      const initializeProductCost = actualQty > 0 && productBasePrice <= 0 && unitCost > 0;
      const productPricingPending = Number(currentStock.selling_price) <= 0;
      const previousHistoryCost = initializeProductCost ? productBasePrice : previousUnitCost;
      const previousSellingPrice = initializeProductCost
        ? Number(currentStock.selling_price)
        : calculateSellingPrice(previousUnitCost, currentMargin);
      const receivedSellingPrice = initializeProductCost
        ? Number(currentStock.selling_price)
        : calculateSellingPrice(unitCost, currentMargin);
      const unitCostChanged = Math.round(previousUnitCost * 100) !== Math.round(unitCost * 100);
      const poReference = order.reference_no ?? `PO #${po_id}`;

      if (unitCostChanged || initializeProductCost) {
        await tx.priceHistory.create({
          data: {
            product_id: line.product_id,
            changed_by_id: session.user_id,
            changed_by_role: session.role,
            authorized_by_id: priceAuthorization?.admin_id ?? null,
            source: "Receive Orders",
            context: poReference,
            previous_base_price: previousHistoryCost,
            new_base_price: unitCost,
            previous_margin_pct: currentMargin,
            new_margin_pct: currentMargin,
            previous_selling_price: previousSellingPrice,
            new_selling_price: receivedSellingPrice,
          },
        });
        await writeAuditLog(tx, {
          user: session,
          action: "PRICE_UPDATE",
          module: "Receive Orders",
          details: `Updated received price for ${poReference} · ${line.product.name}: Unit Cost ₱${previousHistoryCost.toFixed(2)} → ₱${unitCost.toFixed(2)}, Margin ${currentMargin.toFixed(2)}% → ${currentMargin.toFixed(2)}%, Selling Price ₱${previousSellingPrice.toFixed(2)} → ₱${receivedSellingPrice.toFixed(2)}${initializeProductCost ? " (catalog cost initialized from receipt; pricing remains pending)" : ""} by ${session.full_name} (${session.role === "admin" ? "Admin" : "Cashier"})${priceAuthorization ? `; authorized by Admin user ID ${priceAuthorization.admin_id}` : ""}.`,
        });
      }

      const quantityOverride = actualQty > Math.max(0, line.quantity - line.received_qty);
      const priceOverride = unitCost > previousUnitCost + 0.000001;
      if (quantityOverride || priceOverride) {
        const authorizerIds = [...new Set([quantityAuthorization?.admin_id, priceAuthorization?.admin_id].filter((value): value is number => Boolean(value)))];
        const authorizers = authorizerIds.length
          ? await tx.user.findMany({ where: { user_id: { in: authorizerIds } }, select: { user_id: true, full_name: true } })
          : [];
        const authorizerNames = authorizers.map((authorizer) => authorizer.full_name).join(", ");
        await writeAuditLog(tx, {
          user: session,
          action: "PO_RECEIVE_OVERRIDE",
          module: "Receive Orders",
          details: `${poReference} · ${line.product.name}: ${quantityOverride ? `quantity expected ${Math.max(0, line.quantity - line.received_qty)}, actual ${actualQty}` : "quantity within expected amount"}; ${priceOverride ? `unit cost expected ₱${previousUnitCost.toFixed(2)}, actual ₱${unitCost.toFixed(2)}` : `unit cost ₱${unitCost.toFixed(2)} (no increase)`}. Received by ${session.full_name} (${session.role === "admin" ? "Admin" : "Cashier"})${authorizerNames ? `; PIN authorized by ${authorizerNames} (Admin)` : "; Admin override by acting administrator"}.`,
        });
      }

      let warehouseLocationId: number | null = null;
      if (location && requestedQty > line.received_qty) {
        const alreadyAssignedHere = Boolean(realBinLocation(line.product.location, line.warehouseLocation?.code, priorLocationByProduct.get(line.product_id)));
        const locations = await tx.$queryRaw<{ location_id: number; status: string }[]>`
          SELECT location_id, status FROM warehouse_locations WHERE code = ${location} LIMIT 1 FOR UPDATE
        `;
        const warehouseLocation = locations[0];
        if (warehouseLocation?.status !== undefined && warehouseLocation.status !== "active") {
          throw new InactiveWarehouseLocationError(`Storage location ${location} is archived.`);
        }
        if (!warehouseLocation && !alreadyAssignedHere) {
          throw new InactiveWarehouseLocationError(`Storage location ${location} does not exist. Create an empty rack in Stock Transfer before receiving this product.`);
        }
        warehouseLocationId = warehouseLocation
          ? Number(warehouseLocation.location_id)
          : line.warehouseLocation?.code === location ? line.warehouse_location_id : null;
        const alreadyAssignedProduct = await tx.product.findFirst({
          where: { location, status: "active", product_id: { not: line.product_id } },
          select: { name: true },
        });
        if (alreadyAssignedProduct) {
          throw new InactiveWarehouseLocationError(`Storage location ${location} is already assigned to ${alreadyAssignedProduct.name}. Choose an empty rack.`);
        }
      }
      const priorLocationId = line.warehouse_location_id;
      const previouslyReceivedStock = Math.max(0, line.received_qty - line.damaged_qty);
      if (
        warehouseLocationId !== null &&
        priorLocationId !== null &&
        warehouseLocationId !== priorLocationId &&
        previouslyReceivedStock > 0
      ) {
        await tx.inventoryLog.create({
          data: {
            product_id: line.product_id,
            warehouse_location_id: priorLocationId,
            change_type: "out",
            quantity: previouslyReceivedStock,
            reason: `Moved receipt from ${order.reference_no ?? `PO #${po_id}`} to ${location}`,
            ref_type: "purchase_order",
            ref_id: po_id,
          },
        });
        await tx.inventoryLog.create({
          data: {
            product_id: line.product_id,
            warehouse_location_id: warehouseLocationId,
            change_type: "in",
            quantity: previouslyReceivedStock,
            reason: `Moved receipt from ${order.reference_no ?? `PO #${po_id}`} to ${location}`,
            ref_type: "purchase_order",
            ref_id: po_id,
          },
        });
      }
      if (delta !== 0) {
        const cylinderCodes = await cylinderCategoryCodes(tx);
        const isCylinder = isCylinderProduct(line.product, cylinderCodes);
        const tiers = stockTierQuantities(currentStock);
        if (delta < 0) {
          if (tiers.newStock < -delta) {
            throw new FifoStockError("This receipt has already been transferred out of Reserve Stock and cannot be reduced. Reverse the transfer first.");
          }
          await reversePurchaseOrderReserveBatches(tx, line.id, -delta);
        }
        const nextTiers = { newStock: tiers.newStock + delta, oldStock: tiers.oldStock };
        if (currentStock.stock_qty + delta < 0) {
          throw new InsufficientStockError(line.product.name);
        }

        const stockUpdate = await tx.product.updateMany({
          where: { product_id: line.product_id, stock_qty: currentStock.stock_qty },
          data: {
            stock_qty: { increment: delta },
            new_stock_qty: nextTiers.newStock,
            old_stock_qty: nextTiers.oldStock,
            ...(delta > 0 ? { last_restocked_at: new Date() } : {}),
            ...(delta > 0 && location ? { location } : {}),
            ...(isCylinder ? { full_qty: { increment: delta } } : {}),
          },
        });
        if (stockUpdate.count === 0) {
          throw new InsufficientStockError(line.product.name);
        }
        if (delta > 0) {
          await createReserveStockBatch(tx, {
            productId: line.product_id,
            purchaseOrderItemId: line.id,
            quantity: delta,
            basePrice: unitCost,
            sellingPrice: productPricingPending ? 0 : calculateSellingPrice(unitCost, Number(currentStock.margin_pct)),
            receivedAt: new Date(),
          });
        }

        await tx.inventoryLog.create({
          data: {
            product_id: line.product_id,
            warehouse_location_id: warehouseLocationId ?? priorLocationId,
            change_type: delta > 0 ? "in" : "adjustment",
            quantity: Math.abs(delta),
            reason:
              `${delta > 0 ? "Received" : "Corrected"} on ${order.reference_no ?? `PO #${po_id}`}` +
              `${location ? ` at ${location}` : ""}` +
              `${damaged_qty ? ` (${damaged_qty} damaged, not stocked)` : ""}` +
              `${note ? ` — ${note}` : ""}`,
            ref_type: "purchase_order",
            ref_id: po_id,
          },
        });
      }

      if (initializeProductCost) {
        await tx.product.update({
          where: { product_id: line.product_id },
          data: { base_price: unitCost },
        });
      }

      if (location && requestedQty > line.received_qty && !realBinLocation(line.product.location)) {
        await tx.product.update({ where: { product_id: line.product_id }, data: { location } });
      }

      await tx.purchaseOrderItem.update({
        where: { id: line.id },
        data: {
          received_qty: requestedQty,
          unit_cost: unitCost,
          missing_qty,
          damaged_qty,
          excess_qty,
          receive_status: status,
          receive_note: note || null,
          received_at: status === "pending" ? null : new Date(),
          warehouse_location_id: warehouseLocationId ?? priorLocationId,
        },
      });
      const discrepancy = [
        missing_qty ? `${missing_qty} missing` : null,
        damaged_qty ? `${damaged_qty} damaged` : null,
        excess_qty ? `${excess_qty} excess` : null,
      ]
        .filter(Boolean)
        .join(", ");

      await writeAuditLog(tx, {
        user: session,
        action: status === "back-order" ? "PO_RECEIVE_BACK_ORDER" : "PO_RECEIVE_LINE",
        module: "Receive Orders",
        details:
          `${order.reference_no ?? `PO #${po_id}`} · ${line.product.name} — ` +
          `${status} (${requestedQty}/${line.quantity})` +
          `${discrepancy ? ` · ${discrepancy}` : ""}${note ? ` · ${note}` : ""}`,
      });
      }

      // Derive the order status only after every submitted line has been saved.
      const lines = await tx.purchaseOrderItem.findMany({ where: { po_id } });
      const totalAmount = lines.reduce((sum, item) => sum + Number(item.quantity) * Number(item.unit_cost), 0);
      const orderStatus = deriveOrderStatus(lines);
      const allComplete = orderStatus === "received";
      const result = await tx.purchaseOrder.update({
        where: { po_id },
        data: { status: orderStatus, total_amount: totalAmount, received_at: allComplete ? new Date() : null },
        include: {
          supplier: true,
          items: { include: { product: true } },
          createdBy: { select: { full_name: true, role: true } },
        },
      });

      return result;
    }, { isolationLevel: "Serializable" });

    return NextResponse.json(serialize(updated));
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof InactiveWarehouseLocationError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof FifoStockError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    console.error("RECEIVE_PURCHASE_ORDER_ERROR:", error);
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json(
      { error: message || "An unknown error occurred while saving the receipt." },
      { status: error instanceof InsufficientStockError ? 409 : 500 },
    );
  }
}
