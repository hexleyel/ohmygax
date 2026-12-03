import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { serialize } from "@/lib/serialize";
import { cylinderCategoryCodes } from "@/lib/categories";
import { isCylinderProduct } from "@/lib/productCategories";
import { loadSettings } from "@/lib/settings";
import { getActiveCashSession, isCashierLockedForToday } from "@/lib/cashierShift";

type RouteParams = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  try {
    const session = requireAuth(req);
    if (session.role === "cashier" && await isCashierLockedForToday(session.user_id)) {
      return NextResponse.json({ error: "Your shift has ended for today. Delivery operations are locked until tomorrow." }, { status: 403 });
    }
    if (!await getActiveCashSession(session.user_id)) {
      return NextResponse.json({ error: "No active cash shift. Open a shift in Cash Management before processing deliveries." }, { status: 403 });
    }
    const delivery_id = Number(id);
    const body = await req.json().catch(() => ({}));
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
    const maxCylinders = delivery.items.reduce((sum, item) => sum + (isCylinderProduct(item.product, cylinderCodes) ? item.quantity : 0), 0);
    if (emptyCylindersReturned > maxCylinders) {
      return NextResponse.json({ error: `Returned cylinders cannot exceed the ${maxCylinders} cylinders in this delivery.` }, { status: 400 });
    }
    const subtotal = Number(delivery.items.reduce((sum, item) => sum + Number(item.product.selling_price) * item.quantity, 0).toFixed(2));
    const discountAmount = Number(delivery.discount_amount || 0);
    const cylinderFeeRate = Number.isFinite(settings.cylinderFee) ? settings.cylinderFee : 150;
    const cylinderFeeTotal = Number((Math.max(0, maxCylinders - emptyCylindersReturned) * cylinderFeeRate).toFixed(2));
    const deliveryFee = Number(delivery.delivery_fee || 0);
    const customFeeTotal = Number(delivery.customFees.reduce((sum, fee) => sum + Number(fee.amount), 0).toFixed(2));
    const total = Number((subtotal + cylinderFeeTotal + deliveryFee + customFeeTotal - discountAmount).toFixed(2));

    // Only a pending delivery can be dispatched.
    try {
      await db.$transaction(async (tx) => {
        let remainingReturns = emptyCylindersReturned;
        let remainingUnreturned = Math.max(0, maxCylinders - emptyCylindersReturned);
        await tx.delivery.update({
          where: { delivery_id, status: "pending" },
          data: { status: "in_transit", total_amount: total },
        });
        for (const item of delivery.items) {
          const isCylinder = isCylinderProduct(item.product, cylinderCodes);
          const returnedQty = isCylinder ? Math.min(item.quantity, remainingReturns) : 0;
          remainingReturns -= returnedQty;
          const unreturnedQty = isCylinder ? Math.min(item.quantity - returnedQty, remainingUnreturned) : 0;
          remainingUnreturned -= unreturnedQty;
          const itemFee = Number((unreturnedQty * cylinderFeeRate).toFixed(2));
          await tx.deliveryItem.update({
            where: { id: item.id },
            data: { returned_cylinder_qty: returnedQty, cylinder_fee: itemFee },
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
