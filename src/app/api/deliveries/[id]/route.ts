import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth, verifyPosDiscountOverrideToken, verifyPosOverrideToken } from "@/lib/auth";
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
type Item = { product_id: number; quantity: number; price?: number; without_cylinder_qty?: number; withoutCylinderQty?: number; withoutCylinder?: boolean; quantity_override_token?: string; unit_price_override_token?: string };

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
    const discountAmountOverrides = body.discount_amount_overrides && typeof body.discount_amount_overrides === "object" && !Array.isArray(body.discount_amount_overrides)
      ? Object.fromEntries(Object.entries(body.discount_amount_overrides).map(([id, amount]) => [Number(id), Number(amount)])) as Record<number, number>
      : {};
    const customerId = Number(body.customer_id);
    const address = String(body.address ?? "").trim();
    const notes = String(body.notes ?? "").trim();
    const eta = String(body.eta ?? "");
    const items: Item[] = Array.isArray(body.items)
      ? body.items.map((item: Item) => ({ product_id: Number(item.product_id), quantity: Number(item.quantity), ...(item.price !== undefined ? { price: Number(item.price) } : {}), without_cylinder_qty: Number(item.without_cylinder_qty ?? item.withoutCylinderQty ?? (item.withoutCylinder ? item.quantity : 0)) || 0, quantity_override_token: item.quantity_override_token, unit_price_override_token: item.unit_price_override_token }))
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

    const existing = await db.delivery.findUnique({ where: { delivery_id: deliveryId }, include: { appliedDiscounts: true, items: true } });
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

    const productMap = new Map(products.map((product) => [product.product_id, product]));
    const quantityTokens = new Set<string>();
    const productOverrideTokens = items.flatMap((item) => [item.quantity_override_token, item.unit_price_override_token].filter((token): token is string => Boolean(token)));
    let pinOwnerId: number | null = null;
    if (productOverrideTokens.length) {
      const owner = await db.settings.findUnique({ where: { key: "admin_void_pin_user_id" } });
      pinOwnerId = Number(owner?.value);
      const activeOwner = Number.isInteger(pinOwnerId) && pinOwnerId > 0 ? await db.user.findFirst({ where: { user_id: pinOwnerId, role: "admin", status: "active" }, select: { user_id: true } }) : null;
      if (!activeOwner) return NextResponse.json({ error: "A valid Administrator PIN configuration is required for stock overrides." }, { status: 403 });
    }
    for (const item of items) {
      const product = productMap.get(item.product_id)!;
      const available = stockTierQuantities(product).oldStock;
      const token = item.quantity_override_token;
      const authorization = token ? verifyPosOverrideToken(token) : null;
      if (token && (!authorization || authorization.user_id !== session.user_id || authorization.admin_id !== pinOwnerId || authorization.product_id !== item.product_id || authorization.override_type !== "quantity" || authorization.quantity !== item.quantity)) return NextResponse.json({ error: `The Administrator quantity authorization for ${product.name} is invalid or expired.` }, { status: 403 });
      const previousQuantity = existing.items.find((entry) => entry.product_id === item.product_id)?.quantity;
      if (item.quantity !== previousQuantity && item.quantity > available && !authorization) return NextResponse.json({ error: `A 6-digit Administrator PIN is required to order ${item.quantity} ${product.name}; Current Stock is ${available}.` }, { status: 403 });
      if (authorization && token) quantityTokens.add(token);
      const price = Number(item.price ?? product.selling_price);
      const priceToken = item.unit_price_override_token;
      const priceAuthorization = priceToken ? verifyPosOverrideToken(priceToken) : null;
      const catalogPrice = Number(product.selling_price);
      const priceChanged = Math.round(price * 100) !== Math.round(catalogPrice * 100);
      const previousPrice = Number(existing.items.find((entry) => entry.product_id === item.product_id)?.unit_price ?? catalogPrice);
      const preservingExistingOverride = priceChanged && Math.round(price * 100) === Math.round(previousPrice * 100);
      const priceAuthorizationValid = Boolean(priceAuthorization && priceAuthorization.user_id === session.user_id && priceAuthorization.admin_id === pinOwnerId && priceAuthorization.product_id === item.product_id && priceAuthorization.override_type === "unit_price" && Math.round(Number(priceAuthorization.unit_price) * 100) === Math.round(price * 100));
      if (!Number.isFinite(price) || price < 0 || (priceChanged && price <= 0) || Math.round(price * 100) !== price * 100) return NextResponse.json({ error: `Enter a valid unit price for ${product.name}.` }, { status: 400 });
      if (priceToken && !priceAuthorizationValid) return NextResponse.json({ error: `The Administrator price authorization for ${product.name} is invalid or expired.` }, { status: 403 });
      if (priceChanged && !priceToken && !preservingExistingOverride) return NextResponse.json({ error: `A valid 6-digit Administrator PIN authorization is required to change the price for ${product.name}.` }, { status: 403 });
      if (priceAuthorization && priceToken) quantityTokens.add(priceToken);
      item.price = price;
    }
    const lineData = items.map((item) => {
      const product = productMap.get(item.product_id)!;
      const isCylinder = isCylinderProduct(product, cylinderCodes);
      const withoutQty = isCylinder ? Math.min(Math.max(item.without_cylinder_qty || 0, 0), item.quantity) : 0;
      const cylinderFee = Number((settings.cylinderFee * withoutQty).toFixed(2));
      return {
        ...item,
        without_cylinder_qty: withoutQty,
        cylinder_fee: cylinderFee,
        unit_price: Number(item.price ?? product.selling_price),
        lineTotal: item.quantity * Number(item.price ?? product.selling_price) + cylinderFee,
      };
    });
    const orderedDiscounts = discountIds.map((id) => discounts.find((discount) => discount.discount_id === id)!);
    const cartTotals = calculateCartTotals(items.map((item) => ({
      quantity: item.quantity,
      unitPrice: Number(item.price ?? productMap.get(item.product_id)?.selling_price ?? 0),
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
      discountAmountOverrides,
    });
    if (orderedDiscounts.length > 0 && !items.some((item) => isCylinderProduct(productMap.get(item.product_id), cylinderCodes))) {
      return NextResponse.json({ error: "Discounts apply to LPG items only." }, { status: 400 });
    }
    const subtotal = cartTotals.subtotal;
    const discountAmount = cartTotals.discountAmount;
    const discountAuthorizations = body.discount_authorizations && typeof body.discount_authorizations === "object" && !Array.isArray(body.discount_authorizations) ? body.discount_authorizations as Record<string, string> : {};
    const previousDiscountIds = new Set(existing.appliedDiscounts.map((discount) => discount.discount_id).filter((id): id is number => id !== null));
    const discountTokens = new Set<string>();
    for (const discount of orderedDiscounts.filter((entry) => !previousDiscountIds.has(entry.discount_id))) {
      const token = discountAuthorizations[String(discount.discount_id)];
      const authorization = typeof token === "string" ? verifyPosDiscountOverrideToken(token) : null;
      const amount = cartTotals.appliedDiscounts.find((entry) => entry.discount_id === discount.discount_id)?.amount ?? 0;
      if (!Number.isFinite(discountAmountOverrides[discount.discount_id]) || discountAmountOverrides[discount.discount_id] < 0 || !authorization || authorization.user_id !== session.user_id || authorization.discount_id !== discount.discount_id || Math.round(authorization.amount * 100) !== Math.round(discountAmountOverrides[discount.discount_id] * 100) || Math.round(authorization.amount * 100) !== Math.round(amount * 100)) return NextResponse.json({ error: `A valid 6-digit Administrator PIN authorization is required to apply ${discount.name}.` }, { status: 403 });
      discountTokens.add(token);
    }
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
      for (const token of [...quantityTokens, ...discountTokens]) {
        const authorization = verifyPosOverrideToken(token) || verifyPosDiscountOverrideToken(token);
        if (!authorization) throw new Error("An Administrator authorization is invalid or expired.");
        await tx.settings.create({ data: { key: `pos_override_used_${authorization.nonce}`, value: JSON.stringify({ expiresAt: Date.now() + 10 * 60_000 }) } }).catch(() => { throw new Error("This Administrator authorization has already been used. Authorize again."); });
      }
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
      const priceOverrides = items.flatMap((item) => item.unit_price_override_token ? [`${productMap.get(item.product_id)?.name ?? item.product_id}: unit price ₱${Number(item.price).toFixed(2)} (catalog ₱${Number(productMap.get(item.product_id)?.selling_price ?? 0).toFixed(2)})`] : []);
      if (priceOverrides.length) await writeAuditLog(tx, { user: session, action: "DELIVERY_ADMIN_OVERRIDE_APPLIED", module: "Delivery", details: `Delivery #${deliveryId}; ${priceOverrides.join("; ")}` });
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
