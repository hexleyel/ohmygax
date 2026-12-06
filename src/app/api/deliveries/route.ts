import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { buildDeliveryRef, buildSalesOrderNo } from "@/lib/reference";
import { serialize } from "@/lib/serialize";
import { loadSettings } from "@/lib/settings";
import { cylinderCategoryCodes } from "@/lib/categories";
import { normalizePhMobile, PH_MOBILE_HINT } from "@/lib/validation";
import { calculateCartTotals } from "@/lib/calc";
import { isCylinderProduct } from "@/lib/productCategories";
import { stockTierQuantities } from "@/lib/stockTiers";
import { isUserLockedForToday } from "@/lib/cashierShift";
import type { Prisma } from "@/generated/prisma/client";

export async function GET(req: NextRequest) {
  try {
    requireAuth(req);
    const deliveries = await db.delivery.findMany({
      include: { customer: true, items: { include: { product: true } }, appliedDiscounts: { orderBy: { sequence: "asc" } }, customFees: true },
      orderBy: [{ created_at: "desc" }, { delivery_id: "desc" }],
    });
    return NextResponse.json(serialize(deliveries));
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Delivery list error:", error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}

type IncomingItem = {
  product_id?: number;
  productId?: number;
  quantity: number;
  without_cylinder_qty?: number;
  withoutCylinderQty?: number;
  withoutCylinderCount?: number;
  withoutCylinder?: boolean | number;
  price?: number;
  unit_price?: number;
};
type Item = { product_id: number; quantity: number; without_cylinder_qty: number; price?: number };

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req);
    if (await isUserLockedForToday(session.user_id)) {
      return NextResponse.json({ success: false, error: "Your shift has ended for today. Delivery operations are locked until tomorrow." }, { status: 403 });
    }
    const shiftClosedMessage = "Cannot create delivery while the shift is closed. Please open a shift first.";
    const openShift = await db.cashSession.findFirst({
      where: { user_id: session.user_id, status: "open" },
      orderBy: { opened_at: "desc" },
    });
    if (!openShift) {
      return NextResponse.json({ success: false, error: shiftClosedMessage }, { status: 400 });
    }

    const body = await req.json();
    if (body.discount_ids !== undefined && !Array.isArray(body.discount_ids)) {
      return NextResponse.json({ success: false, error: "Discounts must be submitted as a list." }, { status: 400 });
    }
    const discountIds: number[] = (body.discount_ids ?? []).map(Number);
    if (discountIds.some((id) => !Number.isInteger(id) || id <= 0) || new Set(discountIds).size !== discountIds.length) {
      return NextResponse.json({ success: false, error: "Select each valid discount only once." }, { status: 400 });
    }
    const items: Item[] = Array.isArray(body.items)
      ? body.items.map((item: IncomingItem) => ({
          product_id: Number(item.product_id ?? item.productId),
          quantity: Number(item.quantity),
          without_cylinder_qty: Number(
            item.without_cylinder_qty ?? item.withoutCylinderQty ?? item.withoutCylinderCount ??
            (typeof item.withoutCylinder === "number" ? item.withoutCylinder : item.withoutCylinder ? item.quantity : 0),
          ) || 0,
          ...((item.price ?? item.unit_price) !== undefined ? { price: Number(item.price ?? item.unit_price) } : {}),
        }))
      : [];
    const requestedCustomerName = String(body.customer_name ?? body.customerName ?? "").trim();
    const customerId = Number(body.customer_id ?? body.customerId);
    const address = String(body.address ?? body.delivery_address ?? body.deliveryAddress ?? "").trim();
    const eta = String(body.eta ?? body.delivery_date ?? body.deliveryDate ?? "");
    const rawPaymentMethod = String(body.payment_method ?? body.mode_of_payment ?? body.modeOfPayment ?? "cod").trim().toLowerCase();
    const paymentMethod = rawPaymentMethod === "gcash" ? "gcash" : rawPaymentMethod === "cod" || rawPaymentMethod === "cash on delivery" ? "cod" : "invalid";
    const gcashReference = paymentMethod === "gcash" ? String(body.gcash_reference ?? body.gcashReferenceNumber ?? "").trim() : null;
    const rawMobile = paymentMethod === "gcash" ? String(body.gcash_mobile ?? body.gcashMobileNumber ?? "").trim() : "";
    const gcashMobile = paymentMethod === "gcash" ? normalizePhMobile(rawMobile) : null;

    if ((!Number.isInteger(customerId) || customerId <= 0) && !requestedCustomerName) {
      return NextResponse.json({ success: false, error: "Select a valid customer." }, { status: 400 });
    }
    if (!address) {
      return NextResponse.json({ success: false, error: "A delivery address is required." }, { status: 400 });
    }
    const etaDate = new Date(eta);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eta) || Number.isNaN(etaDate.getTime()) || etaDate.toISOString().slice(0, 10) !== eta) {
      return NextResponse.json({ success: false, error: "A valid delivery date is required." }, { status: 400 });
    }
    if (paymentMethod === "invalid") {
      return NextResponse.json({ success: false, error: "Mode of payment must be COD or GCash." }, { status: 400 });
    }
    if (
      items.length === 0 ||
      items.some((item) => !Number.isInteger(item.product_id) || item.product_id! <= 0 || !Number.isInteger(item.quantity) || item.quantity <= 0 || (item.price !== undefined && (!Number.isFinite(item.price) || item.price < 0))) ||
      new Set(items.map((item) => item.product_id)).size !== items.length
    ) {
      return NextResponse.json({ success: false, error: "Add valid items with a product and positive quantity. Products must be unique." }, { status: 400 });
    }
    if (paymentMethod === "gcash" && !gcashReference) {
      return NextResponse.json({ success: false, error: "Enter the GCash reference number from the customer's confirmation." }, { status: 400 });
    }
    if (paymentMethod === "gcash" && (!/^\d+$/.test(gcashReference || "") || !/^\d+$/.test(rawMobile))) {
      return NextResponse.json({ success: false, error: "GCash mobile and reference numbers must contain digits only." }, { status: 400 });
    }
    if (paymentMethod === "gcash" && !gcashMobile) {
      return NextResponse.json({ success: false, error: rawMobile ? `That is not a valid Philippine mobile number. ${PH_MOBILE_HINT}` : "Enter the mobile number the GCash payment came from." }, { status: 400 });
    }

    const [products, settings, cylinderCodes, customer, discounts, activeFees] = await Promise.all([
      db.product.findMany({ where: { product_id: { in: items.map((item) => item.product_id) } } }),
      loadSettings(),
      cylinderCategoryCodes(),
      Number.isInteger(customerId) && customerId > 0
        ? db.customer.findUnique({ where: { customer_id: customerId } })
        : db.customer.findFirst({ where: { name: requestedCustomerName } }),
      discountIds.length ? db.discount.findMany({ where: { discount_id: { in: discountIds }, status: "ACTIVE" } }) : Promise.resolve([]),
      db.fee.findMany({ where: { status: "active" } }),
    ]);
    if (discounts.length !== discountIds.length) return NextResponse.json({ success: false, error: "A selected discount is no longer active. Refresh the discount list and try again." }, { status: 400 });
    if (!customer) return NextResponse.json({ success: false, error: "Customer not found." }, { status: 400 });
    const resolvedCustomerId = customer.customer_id;
    if (requestedCustomerName && requestedCustomerName.toLowerCase() !== customer.name.trim().toLowerCase()) {
      return NextResponse.json({ success: false, error: "The selected customer name does not match the customer record." }, { status: 400 });
    }
    if (products.length !== items.length) return NextResponse.json({ success: false, error: "One or more selected products could not be found." }, { status: 400 });
    for (const item of items) {
      const product = products.find((candidate) => candidate.product_id === item.product_id)!;
      const currentStock = stockTierQuantities(product).oldStock;
      if (item.quantity > currentStock) {
        const reserveStock = stockTierQuantities(product).newStock;
        return NextResponse.json({ success: false, error: `${product.name}: Current Stock is ${currentStock} and Reserve Stock is ${reserveStock}. Transfer stock from Reserve Stock into Current Stock via Warehouse Stock Transfer before ordering this quantity.` }, { status: 400 });
      }
    }
    const priceMap = new Map(products.map((product) => [product.product_id, Number(product.selling_price)]));
    const productMap = new Map(products.map((product) => [product.product_id, product]));
    const lineData = items.map((item) => {
      const product = productMap.get(item.product_id)!;
      const isCylinder = isCylinderProduct(product, cylinderCodes);
      const withoutQty = item.without_cylinder_qty || 0;
      if (!Number.isInteger(withoutQty) || withoutQty < 0 || withoutQty > item.quantity || (!isCylinder && withoutQty > 0)) {
        throw new Error(`Invalid without-cylinder quantity for ${product.name}.`);
      }
      if (product.stock_qty < item.quantity) {
        throw new Error(`Insufficient stock for selected item: ${product.name}. Available quantity: ${product.stock_qty}.`);
      }
      if (item.price !== undefined && Number(item.price) !== Number(product.selling_price)) {
        throw new Error(`The price for ${product.name} has changed. Refresh the order and try again.`);
      }
      const cylinderFeeRate = Number.isFinite(settings.cylinderFee) ? settings.cylinderFee : 150;
      const cylinderFee = Number((cylinderFeeRate * withoutQty).toFixed(2));
      return {
        product_id: item.product_id,
        quantity: item.quantity,
        without_cylinder_qty: withoutQty,
        cylinder_fee: cylinderFee,
        lineTotal: item.quantity * (priceMap.get(item.product_id) || 0) + cylinderFee,
      };
    });
    const orderedDiscounts = discountIds.map((id) => discounts.find((discount) => discount.discount_id === id)!);
    const cartTotals = calculateCartTotals(items.map((item) => ({
      quantity: item.quantity,
      unitPrice: priceMap.get(item.product_id) || 0,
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
      return NextResponse.json({ success: false, error: "Discounts apply to LPG items only." }, { status: 400 });
    }
    const subtotal = cartTotals.subtotal;
    const discountAmount = cartTotals.discountAmount;
    const cylinderFees = Number(lineData.reduce((sum, line) => sum + line.cylinder_fee, 0).toFixed(2));
    const deliveryFeeRate = Number.isFinite(settings.deliveryFeePerUnit) ? settings.deliveryFeePerUnit : 15;
    const deliveryFees = Number(lineData.reduce((sum, line) => sum + (isCylinderProduct(productMap.get(line.product_id), cylinderCodes) ? line.quantity * deliveryFeeRate : 0), 0).toFixed(2));
    const lpgUnits = lineData.reduce((sum, line) => sum + (isCylinderProduct(productMap.get(line.product_id), cylinderCodes) ? line.quantity : 0), 0);
    const feeSnapshots = activeFees.map((fee) => ({ fee_id: fee.fee_id, name: fee.name, amount: Number((Number(fee.amount) * (fee.unit_type === "per_lpg_unit" ? lpgUnits : 1)).toFixed(2)), unit_type: fee.unit_type }));
    const customFeeTotal = Number(feeSnapshots.reduce((sum, fee) => sum + fee.amount, 0).toFixed(2));
    const vatAmount = cartTotals.vatAmount;
    const total_amount = Number((subtotal + cylinderFees + deliveryFees + customFeeTotal - discountAmount).toFixed(2));
    if (![subtotal, discountAmount, cylinderFees, deliveryFees, vatAmount, total_amount].every(Number.isFinite)) {
      return NextResponse.json({ success: false, error: "Could not calculate a valid delivery total." }, { status: 400 });
    }

    const withRefs = await db.$transaction(async (tx) => {
      const currentShift = await tx.cashSession.findFirst({
        where: { user_id: session.user_id, status: "open" },
        orderBy: { opened_at: "desc" },
      });
      if (!currentShift) throw new Error(shiftClosedMessage);

      const deliveryItemCreates: Prisma.DeliveryItemCreateWithoutDeliveryInput[] = lineData.map((item) => ({
        product: { connect: { product_id: item.product_id } },
        quantity: item.quantity,
        unit_price: Number(priceMap.get(item.product_id) ?? 0),
        without_cylinder_qty: item.without_cylinder_qty,
        cylinder_fee: item.cylinder_fee,
      }));

      const delivery = await tx.delivery.create({
        data: {
          customer: { connect: { customer_id: resolvedCustomerId } },
          address,
          status: "pending",
          eta: etaDate,
          notes: body.notes || null,
          payment_method: paymentMethod,
          delivery_fee: deliveryFees,
          discount_amount: discountAmount,
          gcash_mobile: gcashMobile,
          gcash_reference: gcashReference,
          session: { connect: { session_id: currentShift.session_id } },
          total_amount,
          items: { create: deliveryItemCreates },
          appliedDiscounts: {
            create: orderedDiscounts.map((discount, index) => ({
              discount: { connect: { discount_id: discount.discount_id } },
              sequence: index,
              code: discount.code,
              name: discount.name,
              type: discount.type,
              value: Number(discount.value),
              amount: cartTotals.appliedDiscounts[index]?.amount ?? 0,
            })),
          },
          customFees: { create: feeSnapshots },
        },
        include: { customer: true, items: { include: { product: true } }, appliedDiscounts: { orderBy: { sequence: "asc" } } },
      });

      // Both numbers derive from the delivery id so they stay unique and sequential.
      const referenceNo = buildDeliveryRef(delivery.delivery_id, delivery.created_at);
      const salesOrderNo = buildSalesOrderNo(delivery.delivery_id, delivery.created_at);
      const result = await tx.delivery.update({
        where: { delivery_id: delivery.delivery_id },
        data: { reference_no: referenceNo, sales_order_no: salesOrderNo },
        include: { customer: true, items: { include: { product: true } }, appliedDiscounts: { orderBy: { sequence: "asc" } } },
      });

      await writeAuditLog(tx, {
        user: session,
        action: "DELIVERY_CREATE",
        module: "Delivery",
        details: `Created delivery ${referenceNo} for ${delivery.customer.name}`,
      });
      return result;
    });

    return NextResponse.json({ success: true, order: serialize(withRefs) }, { status: 201 });
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Delivery creation error:", error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    );
  }
}
