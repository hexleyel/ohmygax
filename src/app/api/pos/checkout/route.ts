import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth, verifyPosDiscountOverrideToken, verifyPosOverrideToken, type PosOverrideAuthorization } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { calculateCartTotals, type CartLine } from "@/lib/calc";
import { InsufficientStockError } from "@/lib/errors";
import { stockTierQuantities } from "@/lib/stockTiers";
import { buildReceiptNo } from "@/lib/reference";
import { normalizePhMobile, PH_MOBILE_HINT } from "@/lib/validation";
import { loadSettings } from "@/lib/settings";
import { serialize } from "@/lib/serialize";
import { cylinderCategoryCodes } from "@/lib/categories";
import { isCylinderProduct } from "@/lib/productCategories";
import { getActiveCashSession, isUserLockedForToday } from "@/lib/cashierShift";
import { consumeActiveBatchesFIFO, FifoStockError, reconcileActiveBatchesToStock } from "@/lib/stockBatches";

type CartItem = {
  product_id: number;
  quantity: number;
  unit_price?: number;
  quantity_override_token?: string;
  unit_price_override_token?: string;
  without_cylinder_qty?: number;
  returned_cylinder_qty?: number;
};

class PosOverrideRejectedError extends Error {}

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req);
    if (await isUserLockedForToday(session.user_id)) {
      return NextResponse.json({ error: "You have already generated your X-Report for today. Checkout is locked until tomorrow." }, { status: 403 });
    }
    const openSession = await getActiveCashSession(session.user_id);
    if (!openSession) {
      return NextResponse.json({ error: "No active cash shift. Open a shift in Cash Management before checkout." }, { status: 403 });
    }
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Checkout request must contain a valid JSON object." }, { status: 400 });
    }
    const items: CartItem[] = Array.isArray(body.items) ? body.items : [];
    if (body.payment_method !== "cash" && body.payment_method !== "gcash") {
      return NextResponse.json({ error: "Choose Cash or GCash as the payment method." }, { status: 400 });
    }
    const paymentMethod: string = body.payment_method;
    const submittedDiscountIds = body.discount_ids === undefined
      ? body.discount_id == null || body.discount_id === "" ? [] : [body.discount_id]
      : body.discount_ids;
    if (!Array.isArray(submittedDiscountIds)) return NextResponse.json({ error: "Discounts must be submitted as a list." }, { status: 400 });
    const selectedDiscountIds = submittedDiscountIds.map(Number);
    if (selectedDiscountIds.some((id) => !Number.isInteger(id) || id <= 0) || new Set(selectedDiscountIds).size !== selectedDiscountIds.length) {
      return NextResponse.json({ error: "Select each valid discount only once." }, { status: 400 });
    }
    const submittedDiscountOverrides = Array.isArray(body.discount_overrides) ? body.discount_overrides : [];
    const discountOverrideById = new Map<number, number>();
    const discountOverrideTokens = new Map<number, { token: string; nonce: string }>();
    const submittedDiscountAmounts = new Map<number, { amount: number; enabled: boolean }>();
    for (const entry of submittedDiscountOverrides) {
      if (!entry || typeof entry !== "object" || !selectedDiscountIds.includes(Number(entry.discount_id))) {
        return NextResponse.json({ error: "Discount override does not match a selected discount." }, { status: 400 });
      }
      const discountId = Number(entry.discount_id);
      if (submittedDiscountAmounts.has(discountId) || typeof entry.enabled !== "boolean") {
        return NextResponse.json({ error: "Submit each discount authorization once." }, { status: 400 });
      }
      const amount = Number(entry.amount);
      if (!Number.isFinite(amount) || amount < 0 || amount > 9_999_999_999.99 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-7) {
        return NextResponse.json({ error: "Discount amounts must be non-negative amounts with up to two decimal places." }, { status: 400 });
      }
      const token = typeof entry.authorization === "string" ? entry.authorization : "";
      const authorization = token ? verifyPosDiscountOverrideToken(token) : null;
      if (!authorization || authorization.user_id !== session.user_id || authorization.discount_id !== discountId || Math.round(authorization.amount * 100) !== Math.round(amount * 100)) {
        return NextResponse.json({ error: "A valid 6-digit Administrator PIN authorization is required to apply each discount." }, { status: 403 });
      }
      submittedDiscountAmounts.set(discountId, { amount, enabled: entry.enabled });
      discountOverrideTokens.set(discountId, { token, nonce: authorization.nonce });
      if (entry.enabled) discountOverrideById.set(discountId, amount);
    }
    if (submittedDiscountAmounts.size !== selectedDiscountIds.length) {
      return NextResponse.json({ error: "A valid 6-digit Administrator PIN authorization is required to apply each discount." }, { status: 403 });
    }
    const cashReceived = body.cash_received !== undefined ? Number(body.cash_received) : null;

    if (paymentMethod === "cash" && (cashReceived === null || !Number.isFinite(cashReceived) || cashReceived < 0)) {
      return NextResponse.json({ error: "Enter a valid cash received amount." }, { status: 400 });
    }

    if (items.length === 0) {
      return NextResponse.json({ error: "Cart is empty" }, { status: 400 });
    }

    for (const item of items) {
      if (!Number.isInteger(Number(item.product_id)) || Number(item.product_id) <= 0 || !Number.isInteger(item.quantity) || item.quantity <= 0 || item.quantity > 2_147_483_647) {
        return NextResponse.json(
          { error: `Invalid item details for product ${item.product_id}` },
          { status: 400 },
        );
      }
    }

    if (new Set(items.map((item) => Number(item.product_id))).size !== items.length) {
      return NextResponse.json({ error: "Each product can only appear once in the order." }, { status: 400 });
    }

    const productIds = items.map((i) => Number(i.product_id));
    const products = await db.product.findMany({
      where: { product_id: { in: productIds }, status: "active" },
    });
    const productMap = new Map(products.map((p) => [p.product_id, p]));
    const overrideAuthorizations = new Map<number, { quantity?: PosOverrideAuthorization; unitPrice?: PosOverrideAuthorization }>();
    const overrideTokensToConsume = new Set<string>();
    const effectiveUnitPrices = new Map<number, number>();
    const authorizationTokens = items.flatMap((item) => [item.quantity_override_token, item.unit_price_override_token].filter((token): token is string => typeof token === "string" && token.length > 0));
    let pinOwnerId: number | null = null;
    if (authorizationTokens.length) {
      const ownerSetting = await db.settings.findUnique({ where: { key: "admin_void_pin_user_id" } });
      pinOwnerId = Number(ownerSetting?.value);
      if (!Number.isInteger(pinOwnerId) || pinOwnerId <= 0) {
        return NextResponse.json({ error: "The configured Administrator PIN is no longer available. Ask an Administrator to configure it again." }, { status: 403 });
      }
      const activePinOwner = await db.user.findFirst({ where: { user_id: pinOwnerId, role: "admin", status: "active" }, select: { user_id: true } });
      if (!activePinOwner) {
        return NextResponse.json({ error: "The configured PIN is not associated with an active Administrator." }, { status: 403 });
      }
    }

    function readAuthorization(token: unknown, item: CartItem, overrideType: "quantity" | "unit_price", expectedValue: number) {
      if (typeof token !== "string" || !token) return null;
      const authorization = verifyPosOverrideToken(token);
      const valueMatches = overrideType === "quantity"
        ? authorization?.quantity === expectedValue
        : authorization?.unit_price !== undefined && Math.round(authorization.unit_price * 100) === Math.round(expectedValue * 100);
      if (
        !authorization ||
        authorization.user_id !== session.user_id ||
        authorization.admin_id !== pinOwnerId ||
        authorization.product_id !== Number(item.product_id) ||
        authorization.override_type !== overrideType ||
        !valueMatches
      ) return null;
      overrideTokensToConsume.add(token);
      return authorization;
    }

    for (const item of items) {
      const product = productMap.get(Number(item.product_id));
      if (!product) {
        return NextResponse.json(
          { error: `Product ${item.product_id} not found` },
          { status: 400 },
        );
      }
      if (Number(product.base_price) <= 0 || Number(product.selling_price) <= 0) {
        return NextResponse.json(
          { error: `${product.name} has Pending pricing. Please set the price margin in Price Management before selling.` },
          { status: 400 },
        );
      }
      const catalogPrice = Number(product.selling_price);
      const submittedPrice = item.unit_price === undefined ? catalogPrice : Number(item.unit_price);
      if (!Number.isFinite(submittedPrice) || submittedPrice <= 0 || submittedPrice > 9_999_999_999.99 || Math.abs(submittedPrice - Math.round(submittedPrice * 100) / 100) > 1e-8) {
        return NextResponse.json({ error: `Invalid unit price for ${product.name}.` }, { status: 400 });
      }
      const priceDiffers = Math.round(submittedPrice * 100) !== Math.round(catalogPrice * 100);
      const priceAuthorization = item.unit_price_override_token
        ? readAuthorization(item.unit_price_override_token, item, "unit_price", submittedPrice)
        : null;
      if (item.unit_price_override_token && !priceAuthorization) {
        return NextResponse.json({ error: `The Administrator price authorization for ${product.name} is invalid or expired.` }, { status: 403 });
      }
      if (priceDiffers && !priceAuthorization) {
        return NextResponse.json({ error: `An Administrator PIN is required to change the unit price for ${product.name}.` }, { status: 403 });
      }
      effectiveUnitPrices.set(product.product_id, submittedPrice);

      const availableOldStock = stockTierQuantities(product).oldStock;
      const quantityAuthorization = item.quantity_override_token
        ? readAuthorization(item.quantity_override_token, item, "quantity", item.quantity)
        : null;
      if (item.quantity_override_token && !quantityAuthorization) {
        return NextResponse.json({ error: `The Administrator quantity authorization for ${product.name} is invalid or expired.` }, { status: 403 });
      }
      if (availableOldStock < item.quantity && !quantityAuthorization) {
        return NextResponse.json(
          { error: `Insufficient Old Stocks for ${product.name}. Transfer New Stocks to Old Stocks before checkout.` },
          { status: 400 },
        );
      }
      overrideAuthorizations.set(product.product_id, {
        ...(quantityAuthorization ? { quantity: quantityAuthorization } : {}),
        ...(priceAuthorization ? { unitPrice: priceAuthorization } : {}),
      });
    }

    const [settings, cylinderCodes, selectedDiscounts] = await Promise.all([
      loadSettings(),
      cylinderCategoryCodes(),
      selectedDiscountIds.length ? db.discount.findMany({ where: { discount_id: { in: selectedDiscountIds }, status: "ACTIVE" } }) : Promise.resolve([]),
    ]);
    if (selectedDiscounts.length !== selectedDiscountIds.length) {
      return NextResponse.json({ error: "A selected discount is no longer active. Refresh the discount list and try again." }, { status: 400 });
    }
    const selectedDiscountById = new Map(selectedDiscounts.map((discount) => [discount.discount_id, discount]));
    const orderedDiscounts = selectedDiscountIds.map((id) => selectedDiscountById.get(id)!);

    for (const item of items) {
      const returnedQty = Number(item.returned_cylinder_qty ?? 0);
      const product = productMap.get(Number(item.product_id))!;
      if (!Number.isInteger(returnedQty) || returnedQty < 0 || returnedQty > item.quantity || (returnedQty > 0 && !isCylinderProduct(product, cylinderCodes))) {
        return NextResponse.json({ error: `Invalid returned-cylinder quantity for ${product.name}.` }, { status: 400 });
      }
    }

    const lines: CartLine[] = items.map((item) => {
      const product = productMap.get(Number(item.product_id))!;
      return {
        quantity: item.quantity,
        unitPrice: effectiveUnitPrices.get(product.product_id) ?? Number(product.selling_price),
        returnedCylinderQty: Number(item.returned_cylinder_qty ?? 0),
        cylinderEligible: isCylinderProduct(product, cylinderCodes),
      };
    });
    if (orderedDiscounts.length > 0 && !lines.some((line) => line.cylinderEligible)) {
      return NextResponse.json({ error: "Discounts apply to LPG items only." }, { status: 400 });
    }

    const totalSettings = {
      vatRate: settings.vatRate,
      cylinderFee: settings.cylinderFee,
      catalogDiscounts: orderedDiscounts.map((discount) => ({
        discount_id: discount.discount_id,
        code: discount.code,
        name: discount.name,
        type: discount.type as "PERCENTAGE" | "FIXED",
        value: Number(discount.value),
        threshold_units: discount.threshold_units,
      })),
    };
    const defaultTotals = calculateCartTotals(lines, totalSettings);
    const lpgDiscountableBase = lines.reduce((sum, line) => sum + (line.cylinderEligible ? line.quantity * line.unitPrice : 0), 0);
    const lpgUnitCount = lines.reduce((sum, line) => sum + (line.cylinderEligible ? line.quantity : 0), 0);
    let remainingEligibleBase = lpgDiscountableBase;
    for (const discount of orderedDiscounts) {
      const defaultDiscount = defaultTotals.appliedDiscounts.find((line) => line.discount_id === discount.discount_id);
      const amount = discountOverrideById.get(discount.discount_id) ?? defaultDiscount?.amount ?? 0;
      const submitted = submittedDiscountAmounts.get(discount.discount_id);
      if (!submitted || (!submitted.enabled && Math.round(submitted.amount * 100) !== Math.round(Number(defaultDiscount?.amount ?? 0) * 100))) {
        return NextResponse.json({ error: "The applied discount amount does not match its authorized amount." }, { status: 400 });
      }
      const thresholdMet = !discount.threshold_units || lpgUnitCount >= discount.threshold_units;
      if (amount > remainingEligibleBase || (!thresholdMet && amount > 0)) {
        return NextResponse.json({ error: "An override discount amount cannot exceed its eligible LPG discountable amount." }, { status: 400 });
      }
      remainingEligibleBase = Math.max(0, remainingEligibleBase - amount);
    }
    const totals = calculateCartTotals(lines, { ...totalSettings, discountAmountOverrides: Object.fromEntries(discountOverrideById) });

    const changeAmount =
      paymentMethod === "cash" && cashReceived !== null
        ? Number((cashReceived - totals.total).toFixed(2))
        : null;

    // The GCash reference and sender's number come off the customer's own
    // confirmation, so they are captured at the till rather than generated —
    // an invented number would not reconcile against the GCash statement.
    const gcashReference =
      paymentMethod === "gcash" ? String(body.gcash_reference ?? "").trim() : null;
    const rawMobile =
      paymentMethod === "gcash" ? String(body.gcash_mobile ?? "").trim() : "";
    // Stored in the canonical 09XXXXXXXXX form regardless of how it was typed.
    const gcashMobile = paymentMethod === "gcash" ? normalizePhMobile(rawMobile) : null;

    if (paymentMethod === "gcash") {
      if (!gcashReference) {
        return NextResponse.json(
          { error: "Enter the GCash reference number from the customer's confirmation." },
          { status: 400 },
        );
      }
      if (!rawMobile) {
        return NextResponse.json(
          { error: "Enter the mobile number the GCash payment came from." },
          { status: 400 },
        );
      }
      if (!gcashMobile) {
        return NextResponse.json(
          { error: `That is not a valid Philippine mobile number. ${PH_MOBILE_HINT}` },
          { status: 400 },
        );
      }
    }

    // Cash must at least cover the total; a short payment would otherwise be
    // recorded as a completed sale with negative change.
    if (paymentMethod === "cash" && (cashReceived === null || cashReceived < totals.total)) {
      return NextResponse.json(
        { error: "Cash received is less than the total due." },
        { status: 400 },
      );
    }

    // Tie the sale to the cashier's open shift so Cash Management and the
    // X/Z reports can report on exactly that session.
    // A shift MUST be open — reject the sale if none exists so that no
    // transaction ever lands with a null session_id and goes unaccounted.
    const result = await db.$transaction(async (tx) => {
      const currentSession = await tx.cashSession.findFirst({
        where: { session_id: openSession.session_id, user_id: session.user_id, status: "open" },
      });
      if (!currentSession) throw new Error("The active shift has ended. Checkout is locked until a new shift is available.");

      for (const token of overrideTokensToConsume) {
        const authorization = verifyPosOverrideToken(token);
        if (!authorization) throw new PosOverrideRejectedError("An Administrator override authorization is invalid or expired.");
        try {
          await tx.settings.create({
            data: {
              key: `pos_override_used_${authorization.nonce}`,
              value: JSON.stringify({ expiresAt: Date.now() + 10 * 60_000 }),
            },
          });
        } catch {
          throw new PosOverrideRejectedError("This Administrator override has already been used. Authorize it again.");
        }
      }

      for (const { nonce } of discountOverrideTokens.values()) {
        try {
          await tx.settings.create({
            data: {
              key: `pos_override_used_${nonce}`,
              value: JSON.stringify({ expiresAt: Date.now() + 10 * 60_000 }),
            },
          });
        } catch {
          throw new PosOverrideRejectedError("This Administrator discount authorization has already been used. Authorize it again.");
        }
      }

      const transaction = await tx.transaction.create({
        data: {
          user_id: session.user_id,
          subtotal: totals.subtotal,
          discount_amount: totals.discountAmount,
          cylinder_fee: totals.cylinderFee,
          vat_amount: totals.vatAmount,
          total_amount: totals.total,
          payment_method: paymentMethod,
          cash_received: cashReceived,
          change_amount: changeAmount,
          gcash_reference: gcashReference,
          gcash_mobile: gcashMobile,
          session_id: openSession.session_id,
          discount_id: orderedDiscounts[0]?.discount_id ?? null,
        },
      });

      if (orderedDiscounts.length) {
        for (const discount of orderedDiscounts) {
          const amount = totals.appliedDiscounts.find((line) => line.discount_id === discount.discount_id)?.amount ?? 0;
          await tx.$executeRaw`
            INSERT INTO transaction_discounts (transaction_id, discount_id, amount)
            VALUES (${transaction.transaction_id}, ${discount.discount_id}, ${amount})
          `;
        }
      }

      // Receipt number is derived from the transaction id, so it is unique
      // and sequential without needing a separate counter.
      const referenceNo = buildReceiptNo(
        transaction.transaction_id,
        transaction.transaction_date,
      );
      await tx.transaction.update({
        where: { transaction_id: transaction.transaction_id },
        data: { reference_no: referenceNo },
      });
      transaction.reference_no = referenceNo;

      for (const item of items) {
        const product = productMap.get(Number(item.product_id))!;
        const isCylinder = isCylinderProduct(product, cylinderCodes);
        const exchangedQty = isCylinder
          ? Math.min(Math.max(Number(item.returned_cylinder_qty) || 0, 0), item.quantity)
          : 0;
        const price = effectiveUnitPrices.get(product.product_id) ?? Number(product.selling_price);
        const lineSubtotal = Number((price * item.quantity).toFixed(2));
        const withoutQty = isCylinder ? item.quantity - exchangedQty : 0;
        await tx.transactionDetail.create({
          data: {
            transaction_id: transaction.transaction_id,
            product_id: product.product_id,
            quantity: item.quantity,
            price,
            subtotal: lineSubtotal,
            without_cylinder: withoutQty > 0,
            without_cylinder_qty: withoutQty,
          },
        });

        // Sell only from Old Stocks. Match both tier fields and total stock in
        // the update predicate so a concurrent sale or warehouse transfer
        // cannot consume the same available units twice.
        const currentStock = await tx.product.findUniqueOrThrow({ where: { product_id: product.product_id } });
        const priceAuthorization = overrideAuthorizations.get(product.product_id)?.unitPrice;
        if (priceAuthorization && Math.round(price * 100) !== Math.round(Number(currentStock.selling_price) * 100)) {
          await tx.priceHistory.create({
            data: {
              product_id: product.product_id,
              changed_by_id: session.user_id,
              changed_by_role: session.role,
              authorized_by_id: priceAuthorization.admin_id,
              source: "POS Override",
              context: `Transaction #${transaction.transaction_id}`,
              previous_base_price: currentStock.base_price,
              new_base_price: currentStock.base_price,
              previous_margin_pct: currentStock.margin_pct,
              new_margin_pct: currentStock.margin_pct,
              previous_selling_price: currentStock.selling_price,
              new_selling_price: price,
            },
          });
        }
        const tiers = stockTierQuantities(currentStock);
        const quantityAuthorization = overrideAuthorizations.get(product.product_id)?.quantity;
        if (tiers.oldStock < item.quantity && !quantityAuthorization) {
          throw new FifoStockError(`Insufficient In Stock for ${product.name}. Transfer Reserve Stock before checkout.`);
        }
        if (quantityAuthorization) {
          // An Administrator authorized selling beyond Current Stock. Consume
          // only the positive Current Stock quantity represented by FIFO layers;
          // the product tier itself is allowed to cross below zero.
          let remainingBatchQty = Math.min(item.quantity, Math.max(0, tiers.oldStock));
          const batches = await tx.productStockBatch.findMany({
            where: { product_id: product.product_id, transferred_qty: { gt: 0 } },
            orderBy: [{ received_at: "asc" }, { batch_id: "asc" }],
            select: { batch_id: true, transferred_qty: true },
          });
          for (const batch of batches) {
            if (remainingBatchQty <= 0) break;
            const take = Math.min(remainingBatchQty, batch.transferred_qty);
            const consumed = await tx.productStockBatch.updateMany({
              where: { batch_id: batch.batch_id, transferred_qty: { gte: take } },
              data: { transferred_qty: { decrement: take } },
            });
            if (consumed.count === 0) throw new FifoStockError("Stock batch changed during FIFO deduction. Refresh and try again.");
            remainingBatchQty -= take;
          }
        } else {
          const batchReconciliation = await reconcileActiveBatchesToStock(tx, currentStock, tiers.oldStock);
          if (batchReconciliation) {
            await writeAuditLog(tx, {
              user: session,
              action: "FIFO_STOCK_RECONCILED",
              module: "Point of Sale",
              details: `${product.name} (${product.sku}): Current Stock ${batchReconciliation.activeStockQty}, FIFO layers ${batchReconciliation.previousBatchQty}; ${batchReconciliation.method} adjustment ${batchReconciliation.adjustment} before sale.`,
            });
          }
          await consumeActiveBatchesFIFO(tx, product.product_id, item.quantity);
        }
        const nextTiers = {
          newStock: tiers.newStock,
          oldStock: tiers.oldStock - item.quantity,
        };
        const stockUpdate = await tx.product.updateMany({
          where: {
            product_id: product.product_id,
            stock_qty: currentStock.stock_qty,
            new_stock_qty: currentStock.new_stock_qty,
            old_stock_qty: currentStock.old_stock_qty,
          },
          data: {
            stock_qty: { decrement: item.quantity },
            new_stock_qty: nextTiers.newStock,
            old_stock_qty: nextTiers.oldStock,
            ...(isCylinder
              ? {
                  full_qty: { decrement: item.quantity },
                  ...(exchangedQty > 0
                    ? { empty_qty: { increment: exchangedQty } }
                    : {}),
                }
              : {}),
          },
        });

        if (stockUpdate.count === 0) {
          throw new InsufficientStockError(product.name);
        }

        await tx.inventoryLog.create({
          data: {
            product_id: product.product_id,
            change_type: "out",
            quantity: item.quantity,
            reason: "POS sale",
            ref_type: "transaction",
            ref_id: transaction.transaction_id,
          },
        });

        // Distinct log entry for the physical empty cylinder handed back on
        // exchange, so reporting can tell "empty returns" apart from "PO
        // restocking" — both previously only showed up as change_type "in".
        if (exchangedQty > 0) {
          await tx.inventoryLog.create({
            data: {
              product_id: product.product_id,
              change_type: "empty_return",
              quantity: exchangedQty,
              reason: "Cylinder exchange — empty returned",
              ref_type: "transaction",
              ref_id: transaction.transaction_id,
            },
          });
        }
      }

      const overrideDetails = items.flatMap((item) => {
        const product = productMap.get(Number(item.product_id))!;
        const authorization = overrideAuthorizations.get(product.product_id);
        const descriptions: string[] = [];
        if (authorization?.quantity) {
          descriptions.push(`quantity ${item.quantity}, available old stock ${stockTierQuantities(product).oldStock}, admin ID ${authorization.quantity.admin_id}`);
        }
        const unitPrice = effectiveUnitPrices.get(product.product_id) ?? Number(product.selling_price);
        if (authorization?.unitPrice && Math.round(unitPrice * 100) !== Math.round(Number(product.selling_price) * 100)) {
          descriptions.push(`unit price ${Number(product.selling_price).toFixed(2)} to ${unitPrice.toFixed(2)}, admin ID ${authorization.unitPrice.admin_id}`);
        }
        return descriptions.length ? [`${product.name} (${product.sku}): ${descriptions.join(", ")}`] : [];
      });

      await writeAuditLog(tx, {
        user: session,
        action: "SALE",
        module: "Point of Sale",
        details: `Transaction #${transaction.transaction_id} — ₱${totals.total.toFixed(2)} via ${paymentMethod.toUpperCase()}${totals.appliedDiscounts.length ? `; discounts ${totals.appliedDiscounts.map((discount) => `${discount.code} (${discount.amount.toFixed(2)})`).join(", ")}` : ""}`,
      });

      if (overrideDetails.length) {
        await writeAuditLog(tx, {
          user: session,
          action: "POS_ADMIN_OVERRIDE_APPLIED",
          module: "Point of Sale",
          details: `Transaction #${transaction.transaction_id}; ${overrideDetails.join("; ")}`,
        });
      }

      const discountOverrideDetails = orderedDiscounts.flatMap((discount) => {
        if (!discountOverrideById.has(discount.discount_id)) return [];
        const applied = totals.appliedDiscounts.find((line) => line.discount_id === discount.discount_id);
        const standard = defaultTotals.appliedDiscounts.find((line) => line.discount_id === discount.discount_id);
        return [`${discount.code}: default ${Number(standard?.amount ?? 0).toFixed(2)}, applied ${Number(applied?.amount ?? 0).toFixed(2)}`];
      });
      if (discountOverrideDetails.length) {
        await writeAuditLog(tx, {
          user: session,
          action: "POS_DISCOUNT_OVERRIDE_APPLIED",
          module: "Point of Sale",
          details: `Transaction #${transaction.transaction_id}; ${discountOverrideDetails.join("; ")}`,
        });
      }

      return transaction;
    });

    return NextResponse.json(
      serialize({
        transaction: result,
        totals,
        change_amount: changeAmount,
      }),
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof InsufficientStockError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof FifoStockError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof PosOverrideRejectedError) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    console.error("POS_CHECKOUT_ERROR:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) || "An unexpected checkout error occurred." },
      { status: 500 },
    );
  }
}
