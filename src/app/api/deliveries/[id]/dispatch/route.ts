import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { serialize } from "@/lib/serialize";
import { cylinderCategoryCodes } from "@/lib/categories";
import { isCylinderProduct } from "@/lib/productCategories";
import { stockTierQuantities } from "@/lib/stockTiers";
import { loadSettings } from "@/lib/settings";
import { getActiveCashSession, isUserLockedForToday } from "@/lib/cashierShift";

type RouteParams = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  try {
    const session = requireAuth(req);
    if (await isUserLockedForToday(session.user_id)) {
      return NextResponse.json({ error: "Your shift has ended for today. Delivery operations are locked until tomorrow." }, { status: 403 });
    }
    if (!await getActiveCashSession(session.user_id)) {
      return NextResponse.json({ error: "No active cash shift. Open a shift in Cash Management before processing deliveries." }, { status: 403 });
    }
    const delivery_id = Number(id);
    const body = await req.json().catch(() => ({}));
    const submittedItems = body.items;
    const emptyCylindersReturned = Number(body.empty_cylinders_returned);
    if (!Number.isInteger(emptyCylindersReturned) || emptyCylindersReturned < 0) {
      return NextResponse.json({ error: "Enter a whole number of returned cylinders (0 or higher)." }, { status: 400 });
    }

    const [cylinderCodes, settings, delivery] = await Promise.all([
      cylinderCategoryCodes(),
      loadSettings(),
      db.delivery.findUnique({
      where: { delivery_id },
      include: { items: { include: { product: true } }, appliedDiscounts: { orderBy: { sequence: "asc" } }, customFees: true },
      }),
    ]);
    if (!delivery) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (delivery.status !== "pending") {
      return NextResponse.json({ error: `Delivery cannot be dispatched from status "${delivery.status}"` }, { status: 409 });
    }
    const dispatchItems = delivery.items.map((item) => {
      const submitted = Array.isArray(submittedItems)
        ? submittedItems.find((candidate: any) => Number(candidate?.item_id) === item.id)
        : undefined;
      const quantity = submitted ? Number(submitted.qty) : item.quantity;
      const unitPrice = submitted ? Number(submitted.unitPrice) : Number(item.unit_price ?? item.product.selling_price);
      return { item, quantity, unitPrice };
    });
    if (Array.isArray(submittedItems) && (submittedItems.length !== delivery.items.length || dispatchItems.some(({ item, quantity, unitPrice }) => !submittedItems.some((candidate: any) => Number(candidate?.item_id) === item.id) || !Number.isInteger(quantity) || quantity < 1 || !Number.isFinite(unitPrice) || unitPrice < 0))) {
      return NextResponse.json({ error: "Each dispatch item needs a positive whole-number quantity and non-negative unit price." }, { status: 400 });
    }
    for (const { item, quantity } of dispatchItems) {
      const tiers = stockTierQuantities(item.product);
      if (quantity > tiers.oldStock) {
        return NextResponse.json({ error: `${item.product.name}: Current Stock is ${tiers.oldStock} and Reserve Stock is ${tiers.newStock}. Transfer stock from Reserve Stock into Current Stock via Warehouse Stock Transfer before dispatching this quantity.` }, { status: 400 });
      }
    }
    const dispatchCylinderCount = dispatchItems.reduce((sum, entry) => sum + (isCylinderProduct(entry.item.product, cylinderCodes) ? entry.quantity : 0), 0);
    const maxCylinders = dispatchCylinderCount;
    if (emptyCylindersReturned > maxCylinders) {
      return NextResponse.json({ error: `Returned cylinders cannot exceed the ${maxCylinders} cylinders in this delivery.` }, { status: 400 });
    }
    const subtotal = Number(dispatchItems.reduce((sum, { quantity, unitPrice }) => sum + unitPrice * quantity, 0).toFixed(2));
    const deliveryFeeRate = Number.isFinite(settings.deliveryFeePerUnit) ? settings.deliveryFeePerUnit : 15;
    const deliveryFee = Number(dispatchItems.reduce((sum, entry) => sum + (isCylinderProduct(entry.item.product, cylinderCodes) ? entry.quantity * deliveryFeeRate : 0), 0).toFixed(2));
    const discountAmount = Number(delivery.discount_amount || 0);
    const cylinderFeeRate = Number.isFinite(settings.cylinderFee) ? settings.cylinderFee : 150;
    const cylinderFeeTotal = Number((Math.max(0, maxCylinders - emptyCylindersReturned) * cylinderFeeRate).toFixed(2));
    const originalLpgUnits = delivery.items.reduce((sum, item) => sum + (isCylinderProduct(item.product, cylinderCodes) ? item.quantity : 0), 0);
    const customFees = delivery.customFees.map((fee) => ({
      fee,
      amount: Number((Number(fee.amount) * (fee.unit_type === "per_lpg_unit" && originalLpgUnits > 0 ? dispatchCylinderCount / originalLpgUnits : 1)).toFixed(2)),
    }));
    const customFeeTotal = Number(customFees.reduce((sum, fee) => sum + fee.amount, 0).toFixed(2));
    const total = Number((subtotal + cylinderFeeTotal + deliveryFee + customFeeTotal - discountAmount).toFixed(2));

    // Only a pending delivery can be dispatched.
    try {
      await db.$transaction(async (tx) => {
        let remainingReturns = emptyCylindersReturned;
        let remainingUnreturned = Math.max(0, maxCylinders - emptyCylindersReturned);
        await tx.delivery.update({
          where: { delivery_id, status: "pending" },
          data: { status: "in_transit", total_amount: total, delivery_fee: deliveryFee },
        });
        for (const { fee, amount } of customFees) {
          await tx.deliveryFee.update({ where: { id: fee.id }, data: { amount } });
        }
        for (const { item, quantity, unitPrice } of dispatchItems) {
          const isCylinder = isCylinderProduct(item.product, cylinderCodes);
          const returnedQty = isCylinder ? Math.min(quantity, remainingReturns) : 0;
          remainingReturns -= returnedQty;
          const unreturnedQty = isCylinder ? Math.min(quantity - returnedQty, remainingUnreturned) : 0;
          remainingUnreturned -= unreturnedQty;
          const itemFee = Number((unreturnedQty * cylinderFeeRate).toFixed(2));
          await tx.deliveryItem.update({
            where: { id: item.id },
            data: { quantity, unit_price: unitPrice, returned_cylinder_qty: returnedQty, cylinder_fee: itemFee },
          });
        }
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2025"
      ) {
        const existing = await db.delivery.findUnique({ where: { delivery_id } });
        if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
        return NextResponse.json(
          { error: `Delivery cannot be dispatched from status "${existing.status}"` },
          { status: 409 },
        );
      }
      throw error;
    }

    const updated = await db.delivery.findUniqueOrThrow({
      where: { delivery_id },
      include: { customer: true, items: { include: { product: true } }, appliedDiscounts: { orderBy: { sequence: "asc" } }, customFees: true },
    });

    await writeAuditLog(db, {
      user: session,
      action: "DELIVERY_DISPATCH",
      module: "Delivery",
      details: `Dispatched delivery #${delivery_id} to ${updated.customer.name}`,
    });

    return NextResponse.json(serialize(updated));
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
