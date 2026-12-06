import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth, verifyPosOverrideToken } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { serialize } from "@/lib/serialize";
import { cylinderCategoryCodes } from "@/lib/categories";
import { isCylinderProduct } from "@/lib/productCategories";
import { calculateCartTotals } from "@/lib/calc";
import { loadSettings } from "@/lib/settings";
import { getActiveCashSession, isUserLockedForToday } from "@/lib/cashierShift";
import { stockTierQuantities } from "@/lib/stockTiers";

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
    const discountIds: number[] = Array.isArray(body.discount_ids) ? body.discount_ids.map(Number) : [];
    if (discountIds.some((discountId) => !Number.isInteger(discountId) || discountId <= 0) || new Set(discountIds).size !== discountIds.length) return NextResponse.json({ error: "Select each valid discount only once." }, { status: 400 });
    if (!Number.isInteger(emptyCylindersReturned) || emptyCylindersReturned < 0) {
      return NextResponse.json({ error: "Enter a whole number of returned cylinders (0 or higher)." }, { status: 400 });
    }

    const [cylinderCodes, settings, delivery, discounts] = await Promise.all([
      cylinderCategoryCodes(),
      loadSettings(),
      db.delivery.findUnique({
      where: { delivery_id },
      include: { items: { include: { product: true } }, appliedDiscounts: { orderBy: { sequence: "asc" } }, customFees: true },
      }),
      discountIds.length ? db.discount.findMany({ where: { discount_id: { in: discountIds }, status: "ACTIVE" } }) : Promise.resolve([]),
    ]);
    if (!delivery) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (discounts.length !== discountIds.length) return NextResponse.json({ error: "A selected discount is no longer active. Refresh the discount list and try again." }, { status: 400 });
    if (delivery.status !== "pending") {
      return NextResponse.json({ error: `Delivery cannot be dispatched from status "${delivery.status}"` }, { status: 409 });
    }
    const dispatchItems = delivery.items.map((item) => {
      const submitted = Array.isArray(submittedItems)
        ? submittedItems.find((candidate: any) => Number(candidate?.item_id) === item.id)
        : undefined;
      const quantity = submitted ? Number(submitted.qty) : item.quantity;
      const unitPrice = submitted ? Number(submitted.unitPrice) : Number(item.unit_price ?? item.product.selling_price);
      return { item, quantity, unitPrice, quantityToken: typeof submitted?.quantity_override_token === "string" ? submitted.quantity_override_token : "", priceToken: typeof submitted?.unit_price_override_token === "string" ? submitted.unit_price_override_token : "" };
    });
    if (Array.isArray(submittedItems) && (submittedItems.length !== delivery.items.length || dispatchItems.some(({ item, quantity, unitPrice }) => !submittedItems.some((candidate: any) => Number(candidate?.item_id) === item.id) || !Number.isInteger(quantity) || quantity < 1 || !Number.isFinite(unitPrice) || unitPrice <= 0))) {
      return NextResponse.json({ error: "Each dispatch item needs a positive whole-number quantity and positive unit price." }, { status: 400 });
    }
    const overrideTokens = dispatchItems.flatMap(({ quantityToken, priceToken }) => [quantityToken, priceToken].filter(Boolean));
    let pinOwnerId: number | null = null;
    if (overrideTokens.length) {
      const owner = await db.settings.findUnique({ where: { key: "admin_void_pin_user_id" } });
      pinOwnerId = Number(owner?.value);
      const activeOwner = Number.isInteger(pinOwnerId) && pinOwnerId > 0 ? await db.user.findFirst({ where: { user_id: pinOwnerId, role: "admin", status: "active" }, select: { user_id: true } }) : null;
      if (!activeOwner) return NextResponse.json({ error: "A valid Administrator PIN configuration is required for delivery overrides." }, { status: 403 });
    }
    for (const { item, quantity, unitPrice, quantityToken, priceToken } of dispatchItems) {
      const quantityAuth = quantityToken ? verifyPosOverrideToken(quantityToken) : null;
      const priceAuth = priceToken ? verifyPosOverrideToken(priceToken) : null;
      if (quantityToken && (!quantityAuth || quantityAuth.user_id !== session.user_id || quantityAuth.admin_id !== pinOwnerId || quantityAuth.product_id !== item.product_id || quantityAuth.override_type !== "quantity" || quantityAuth.quantity !== quantity)) return NextResponse.json({ error: `The Administrator quantity authorization for ${item.product.name} is invalid or expired.` }, { status: 403 });
      if (priceToken && (!priceAuth || priceAuth.user_id !== session.user_id || priceAuth.admin_id !== pinOwnerId || priceAuth.product_id !== item.product_id || priceAuth.override_type !== "unit_price" || Math.round(Number(priceAuth.unit_price) * 100) !== Math.round(unitPrice * 100))) return NextResponse.json({ error: `The Administrator price authorization for ${item.product.name} is invalid or expired.` }, { status: 403 });
      if (quantity !== item.quantity && quantity > stockTierQuantities(item.product).oldStock && !quantityAuth) return NextResponse.json({ error: `A 6-digit Administrator PIN is required to dispatch ${quantity} ${item.product.name} when Current Stock is ${stockTierQuantities(item.product).oldStock}.` }, { status: 403 });
      const priceChanged = Math.round(unitPrice * 100) !== Math.round(Number(item.unit_price ?? item.product.selling_price) * 100);
      const priceIsCatalog = Math.round(unitPrice * 100) === Math.round(Number(item.product.selling_price) * 100);
      if (priceChanged && !priceIsCatalog && !priceAuth) return NextResponse.json({ error: `A 6-digit Administrator PIN is required to change the unit price for ${item.product.name}.` }, { status: 403 });
    }
    const dispatchCylinderCount = dispatchItems.reduce((sum, entry) => sum + (isCylinderProduct(entry.item.product, cylinderCodes) ? entry.quantity : 0), 0);
    const maxCylinders = dispatchCylinderCount;
    if (emptyCylindersReturned > maxCylinders) {
      return NextResponse.json({ error: `Returned cylinders cannot exceed the ${maxCylinders} cylinders in this delivery.` }, { status: 400 });
    }
    const subtotal = Number(dispatchItems.reduce((sum, { quantity, unitPrice }) => sum + unitPrice * quantity, 0).toFixed(2));
    const deliveryFeeRate = Number.isFinite(settings.deliveryFeePerUnit) ? settings.deliveryFeePerUnit : 15;
    const deliveryFee = Number(dispatchItems.reduce((sum, entry) => sum + (isCylinderProduct(entry.item.product, cylinderCodes) ? entry.quantity * deliveryFeeRate : 0), 0).toFixed(2));
    const discountTotals = calculateCartTotals(dispatchItems.map(({ item, quantity, unitPrice }) => ({ quantity, unitPrice, cylinderEligible: isCylinderProduct(item.product, cylinderCodes) })), { vatRate: settings.vatRate, cylinderFee: 0, catalogDiscounts: discountIds.map((discountId) => { const discount = discounts.find((entry) => entry.discount_id === discountId)!; return { discount_id: discount.discount_id, code: discount.code, name: discount.name, type: discount.type as "PERCENTAGE" | "FIXED", value: Number(discount.value), threshold_units: discount.threshold_units }; }) });
    if (discountIds.length && !dispatchItems.some(({ item }) => isCylinderProduct(item.product, cylinderCodes))) return NextResponse.json({ error: "Discounts apply to LPG items only." }, { status: 400 });
    const discountAmount = discountTotals.discountAmount;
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
        for (const token of overrideTokens) {
          const authorization = verifyPosOverrideToken(token);
          if (!authorization) throw new Error("An Administrator authorization is invalid or expired.");
          await tx.settings.create({ data: { key: `pos_override_used_${authorization.nonce}`, value: JSON.stringify({ expiresAt: Date.now() + 10 * 60_000 }) } }).catch(() => { throw new Error("This Administrator authorization has already been used. Authorize again."); });
        }
        let remainingReturns = emptyCylindersReturned;
        let remainingUnreturned = Math.max(0, maxCylinders - emptyCylindersReturned);
        await tx.delivery.update({
          where: { delivery_id, status: "pending" },
          data: { status: "in_transit", total_amount: total, delivery_fee: deliveryFee, discount_amount: discountAmount },
        });
        await tx.deliveryDiscount.deleteMany({ where: { delivery_id } });
        if (discounts.length) await tx.deliveryDiscount.createMany({ data: discounts.map((discount, index) => ({ delivery_id, discount_id: discount.discount_id, sequence: index, code: discount.code, name: discount.name, type: discount.type, value: Number(discount.value), amount: discountTotals.appliedDiscounts[index]?.amount ?? 0 })) });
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
    const overrideDescriptions = dispatchItems.flatMap(({ item, quantity, unitPrice, quantityToken, priceToken }) => [
      ...(quantityToken ? [`${item.product.name}: quantity ${quantity} (Current Stock ${stockTierQuantities(item.product).oldStock})`] : []),
      ...(priceToken ? [`${item.product.name}: unit price ${Number(item.unit_price ?? item.product.selling_price).toFixed(2)} to ${unitPrice.toFixed(2)}`] : []),
    ]);
    if (overrideDescriptions.length) await writeAuditLog(db, { user: session, action: "DELIVERY_ADMIN_OVERRIDE_APPLIED", module: "Delivery", details: `Delivery #${delivery_id}; ${overrideDescriptions.join("; ")}` });

    return NextResponse.json(serialize(updated));
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
