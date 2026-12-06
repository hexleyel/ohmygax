import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { serialize } from "@/lib/serialize";
import { loadSettings } from "@/lib/settings";
import { cylinderCategoryCodes } from "@/lib/categories";
import { normalizePhMobile, PH_MOBILE_HINT } from "@/lib/validation";
import { calculateCartTotals } from "@/lib/calc";
import { isCylinderProduct } from "@/lib/productCategories";
import { stockTierQuantities } from "@/lib/stockTiers";
import { getActiveCashSession, isUserLockedForToday } from "@/lib/cashierShift";

type RouteParams = { params: Promise<{ id: string }> };
type Item = { product_id: number; quantity: number; without_cylinder_qty?: number; withoutCylinderQty?: number; withoutCylinder?: boolean };

export async function PATCH(req: NextRequest, { params }: RouteParams) {
  try {
    const session = requireAuth(req);
    if (await isUserLockedForToday(session.user_id)) {
      return NextResponse.json({ error: "Your shift has ended for today. Delivery operations are locked until tomorrow." }, { status: 403 });
    }
    if (!await getActiveCashSession(session.user_id)) {
      return NextResponse.json({ error: "No active cash shift. Open a shift in Cash Management before processing deliveries." }, { status: 403 });
    }
    const deliveryId = Number((await params).id);
    const body = await req.json();
    if (body.discount_ids !== undefined && !Array.isArray(body.discount_ids)) {
      return NextResponse.json({ error: "Discounts must be submitted as a list." }, { status: 400 });
    }
    const discountIds: number[] = (body.discount_ids ?? []).map(Number);
    if (discountIds.some((id) => !Number.isInteger(id) || id <= 0) || new Set(discountIds).size !== discountIds.length) {
      return NextResponse.json({ error: "Select each valid discount only once." }, { status: 400 });
    }
    const customerId = Number(body.customer_id);
    const address = String(body.address ?? "").trim();
    const notes = String(body.notes ?? "").trim();
    const eta = String(body.eta ?? "");
    const items: Item[] = Array.isArray(body.items)
      ? body.items.map((item: Item) => ({ product_id: Number(item.product_id), quantity: Number(item.quantity), without_cylinder_qty: Number(item.without_cylinder_qty ?? item.withoutCylinderQty ?? (item.withoutCylinder ? item.quantity : 0)) || 0 }))
      : [];
    const paymentMethod = body.payment_method === "gcash" ? "gcash" : "cod";
    const gcashReference = paymentMethod === "gcash" ? String(body.gcash_reference ?? body.gcashReferenceNumber ?? "").trim() : null;
    const rawMobile = paymentMethod === "gcash" ? String(body.gcash_mobile ?? body.gcashMobileNumber ?? "").trim() : "";
    const gcashMobile = paymentMethod === "gcash" ? normalizePhMobile(rawMobile) : null;

    if (!Number.isInteger(deliveryId) || deliveryId <= 0) {
      return NextResponse.json({ error: "Invalid delivery order." }, { status: 400 });
    }
    const deliveryDate = new Date(eta);
    if (!Number.isInteger(customerId) || customerId <= 0 || !address || !/^\d{4}-\d{2}-\d{2}$/.test(eta) || Number.isNaN(deliveryDate.getTime())) {
      return NextResponse.json({ error: "Customer, address, and delivery date are required." }, { status: 400 });
    }
    if (
      items.length === 0 ||
      items.some((item) => !Number.isInteger(item.product_id) || item.product_id <= 0 || !Number.isInteger(item.quantity) || item.quantity <= 0) ||
      new Set(items.map((item) => item.product_id)).size !== items.length
    ) {
      return NextResponse.json({ error: "Add valid items with positive quantities. Products must be unique." }, { status: 400 });
    }
    if (paymentMethod === "gcash" && !gcashReference) {
      return NextResponse.json({ error: "Enter the GCash reference number from the customer's confirmation." }, { status: 400 });
    }
    if (paymentMethod === "gcash" && (!/^\d+$/.test(gcashReference || "") || !/^\d+$/.test(rawMobile))) {
      return NextResponse.json({ error: "GCash mobile and reference numbers must contain digits only." }, { status: 400 });
    }
    if (paymentMethod === "gcash" && !gcashMobile) {
      return NextResponse.json({ error: rawMobile ? `That is not a valid Philippine mobile number. ${PH_MOBILE_HINT}` : "Enter the mobile number the GCash payment came from." }, { status: 400 });
    }

    const existing = await db.delivery.findUnique({ where: { delivery_id: deliveryId } });
    if (!existing) return NextResponse.json({ error: "Delivery order not found." }, { status: 404 });
    if (existing.status !== "pending") {
      return NextResponse.json({ error: "Only pending delivery orders can be edited." }, { status: 409 });
    }

    const [customer, products, settings, cylinderCodes, discounts, activeFees] = await Promise.all([
      db.customer.findUnique({ where: { customer_id: customerId } }),
      db.product.findMany({ where: { product_id: { in: items.map((item) => item.product_id) } } }),
      loadSettings(),
      cylinderCategoryCodes(),
      discountIds.length ? db.discount.findMany({ where: { discount_id: { in: discountIds }, status: "ACTIVE" } }) : Promise.resolve([]),
      db.fee.findMany({ where: { status: "active" } }),
    ]);
    if (discounts.length !== discountIds.length) return NextResponse.json({ error: "A selected discount is no longer active. Refresh the discount list and try again." }, { status: 400 });
    if (!customer) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
    if (products.length !== items.length) {
      return NextResponse.json({ error: "One or more selected products could not be found." }, { status: 400 });
    }

    for (const item of items) {
      const product = products.find((candidate) => candidate.product_id === item.product_id)!;
      const tiers = stockTierQuantities(product);
      if (item.quantity > tiers.oldStock) {
        return NextResponse.json({ error: `${product.name}: Current Stock is ${tiers.oldStock} and Reserve Stock is ${tiers.newStock}. Transfer stock from Reserve Stock into Current Stock via Warehouse Stock Transfer before ordering this quantity.` }, { status: 400 });
      }
    }

    const productMap = new Map(products.map((product) => [product.product_id, product]));
    const lineData = items.map((item) => {
      const product = productMap.get(item.product_id)!;
      const isCylinder = isCylinderProduct(product, cylinderCodes);
      const withoutQty = isCylinder ? Math.min(Math.max(item.without_cylinder_qty || 0, 0), item.quantity) : 0;
      const cylinderFee = Number((settings.cylinderFee * withoutQty).toFixed(2));
      return {
        ...item,
        without_cylinder_qty: withoutQty,
        cylinder_fee: cylinderFee,
        unit_price: Number(product.selling_price),
        lineTotal: item.quantity * Number(product.selling_price) + cylinderFee,
      };
    });
    const orderedDiscounts = discountIds.map((id) => discounts.find((discount) => discount.discount_id === id)!);
    const cartTotals = calculateCartTotals(items.map((item) => ({
      quantity: item.quantity,
      unitPrice: Number(productMap.get(item.product_id)?.selling_price || 0),
      cylinderEligible: isCylinderProduct(productMap.get(item.product_id), cylinderCodes),
    })), {
      vatRate: settings.vatRate,
      cylinderFee: 0,
      catalogDiscounts: orderedDiscounts.map((discount) => ({
        discount_id: discount.discount_id,
        code: discount.code,
        name: discount.name,
        type: discount.type as "PERCENTAGE" | "FIXED",
        value: Number(discount.value),
        threshold_units: discount.threshold_units,
      })),
    });
    if (orderedDiscounts.length > 0 && !items.some((item) => isCylinderProduct(productMap.get(item.product_id), cylinderCodes))) {
      return NextResponse.json({ error: "Discounts apply to LPG items only." }, { status: 400 });
    }
    const subtotal = cartTotals.subtotal;
    const discountAmount = cartTotals.discountAmount;
    const cylinderFees = Number(lineData.reduce((sum, item) => sum + item.cylinder_fee, 0).toFixed(2));
    const deliveryFeeRate = Number.isFinite(settings.deliveryFeePerUnit) ? settings.deliveryFeePerUnit : 15;
    const deliveryFees = Number(lineData.reduce((sum, item) => sum + (isCylinderProduct(productMap.get(item.product_id), cylinderCodes) ? item.quantity * deliveryFeeRate : 0), 0).toFixed(2));
    const lpgUnits = lineData.reduce((sum, item) => sum + (isCylinderProduct(productMap.get(item.product_id), cylinderCodes) ? item.quantity : 0), 0);
    const feeSnapshots = activeFees.map((fee) => ({ fee_id: fee.fee_id, name: fee.name, amount: Number((Number(fee.amount) * (fee.unit_type === "per_lpg_unit" ? lpgUnits : 1)).toFixed(2)), unit_type: fee.unit_type }));
    const customFeeTotal = Number(feeSnapshots.reduce((sum, fee) => sum + fee.amount, 0).toFixed(2));
    const vatAmount = cartTotals.vatAmount;
    const total_amount = Number((subtotal + cylinderFees + deliveryFees + customFeeTotal - discountAmount).toFixed(2));
    if (![subtotal, discountAmount, cylinderFees, deliveryFees, vatAmount, total_amount].every(Number.isFinite)) {
      return NextResponse.json({ error: "Could not calculate a valid delivery total." }, { status: 400 });
    }
    const updated = await db.$transaction(async (tx) => {
      await tx.delivery.update({
        where: { delivery_id: deliveryId },
        data: { customer_id: customerId, address, eta: deliveryDate, notes: notes || null, total_amount, delivery_fee: deliveryFees, discount_amount: discountAmount, payment_method: paymentMethod, gcash_mobile: gcashMobile, gcash_reference: gcashReference },
      });
      await tx.deliveryItem.deleteMany({ where: { delivery_id: deliveryId } });
      await tx.deliveryFee.deleteMany({ where: { delivery_id: deliveryId } });
      await tx.deliveryDiscount.deleteMany({ where: { delivery_id: deliveryId } });
      await tx.deliveryItem.createMany({
        data: lineData.map((item) => ({ delivery_id: deliveryId, product_id: item.product_id, quantity: item.quantity, unit_price: item.unit_price, without_cylinder_qty: item.without_cylinder_qty, cylinder_fee: item.cylinder_fee })),
      });
      if (feeSnapshots.length) await tx.deliveryFee.createMany({ data: feeSnapshots.map((fee) => ({ delivery_id: deliveryId, ...fee })) });
      if (orderedDiscounts.length) {
        await tx.deliveryDiscount.createMany({
          data: orderedDiscounts.map((discount, index) => ({
            delivery_id: deliveryId,
            discount_id: discount.discount_id,
            sequence: index,
            code: discount.code,
            name: discount.name,
            type: discount.type,
            value: Number(discount.value),
            amount: cartTotals.appliedDiscounts[index]?.amount ?? 0,
          })),
        });
      }
      const result = await tx.delivery.findUniqueOrThrow({
        where: { delivery_id: deliveryId },
        include: { customer: true, items: { include: { product: true } }, appliedDiscounts: { orderBy: { sequence: "asc" } }, customFees: true },
      });
      await writeAuditLog(tx, {
        user: session,
        action: "DELIVERY_UPDATE",
        module: "Delivery",
        details: `Updated delivery ${result.reference_no ?? `#${deliveryId}`} for ${customer.name}`,
      });
      return result;
    });

    return NextResponse.json(serialize(updated));
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Delivery update failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed to update delivery." }, { status: 500 });
  }
}
