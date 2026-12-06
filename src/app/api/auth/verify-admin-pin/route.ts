import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcrypt";
import db from "@/lib/db";
import { AuthError, requireAuth, signPosDiscountOverrideToken, signPosOverrideToken, type PosOverrideType } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";

const MAX_ATTEMPTS = 3;
const LOCKOUT_MS = 60_000;

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req);
    const body = await req.json().catch(() => null);
    const pin = typeof body?.pin === "string" ? body.pin : "";
    const productId = Number(body?.product_id);
    const overrideType = body?.override_type as PosOverrideType;
    const discountId = Number(body?.discount_id);
    const discountAmount = Number(body?.amount);

    if (!/^\d{6}$/.test(pin)) {
      return NextResponse.json({ error: "Enter the 6-digit Administrator PIN." }, { status: 400 });
    }
    const discountOverride = body?.override_type === "discount";
    if (discountOverride ? (!Number.isInteger(discountId) || discountId <= 0 || !Number.isFinite(discountAmount) || discountAmount < 0 || discountAmount > 9_999_999_999.99 || Math.abs(discountAmount * 100 - Math.round(discountAmount * 100)) > 1e-7) : (!Number.isInteger(productId) || productId <= 0 || (overrideType !== "quantity" && overrideType !== "unit_price"))) {
      return NextResponse.json({ error: "Invalid POS override request." }, { status: 400 });
    }

    const quantity = Number(body?.quantity);
    const unitPrice = Number(body?.unit_price);
    if (overrideType === "quantity" && (!Number.isInteger(quantity) || quantity < 1 || quantity > 2_147_483_647)) {
      return NextResponse.json({ error: "Quantity must be a positive whole number." }, { status: 400 });
    }
    if (overrideType === "unit_price" && (!Number.isFinite(unitPrice) || unitPrice <= 0 || unitPrice > 9_999_999_999.99 || Math.abs(unitPrice - Math.round(unitPrice * 100) / 100) > 1e-8)) {
      return NextResponse.json({ error: "Unit price must be a positive amount with no more than two decimal places." }, { status: 400 });
    }

    const lockKey = `pos_void_pin_lock_${session.user_id}`;
    const now = Date.now();
    const storedState = await db.settings.findUnique({ where: { key: lockKey } });
    let state = { count: 0, lockedUntil: 0 };
    if (storedState) {
      try {
        const parsed = JSON.parse(storedState.value);
        if (Number.isInteger(parsed.count) && Number.isFinite(parsed.lockedUntil)) state = parsed;
      } catch {
        // Reset malformed lock state.
      }
    }
    if (state.lockedUntil > now) {
      return NextResponse.json({ error: "Too many incorrect PIN attempts. Try again in one minute." }, { status: 429 });
    }

    const [pinSetting, ownerSetting, product, discount] = await Promise.all([
      db.settings.findUnique({ where: { key: "admin_void_pin_hash" } }),
      db.settings.findUnique({ where: { key: "admin_void_pin_user_id" } }),
      discountOverride ? Promise.resolve(null) : db.product.findFirst({ where: { product_id: productId, status: "active" }, select: { product_id: true, name: true, sku: true, old_stock_qty: true, selling_price: true } }),
      discountOverride ? db.discount.findFirst({ where: { discount_id: discountId, status: "ACTIVE" }, select: { discount_id: true, name: true, code: true } }) : Promise.resolve(null),
    ]);
    const ownerId = Number(ownerSetting?.value);
    const admin = Number.isInteger(ownerId) && ownerId > 0
      ? await db.user.findFirst({
          where: { user_id: ownerId, role: "admin", status: "active" },
          select: { user_id: true, username: true, full_name: true, role: true },
        })
      : null;
    if (!pinSetting?.value || !admin) {
      return NextResponse.json({ error: "No active Administrator PIN is configured. Configure the PIN in Settings." }, { status: 409 });
    }
    const pinValid = Boolean(pinSetting?.value && admin && await bcrypt.compare(pin, pinSetting.value));

    if (!pinValid || !admin || (discountOverride ? !discount : !product)) {
      if (pinValid && (discountOverride ? !discount : !product)) {
        return NextResponse.json({ error: discountOverride ? "Discount not found or inactive." : "Product not found or inactive." }, { status: 404 });
      }
      const nextCount = state.count + 1;
      const nextState = {
        count: nextCount >= MAX_ATTEMPTS ? 0 : nextCount,
        lockedUntil: nextCount >= MAX_ATTEMPTS ? now + LOCKOUT_MS : 0,
      };
      await db.settings.upsert({ where: { key: lockKey }, update: { value: JSON.stringify(nextState) }, create: { key: lockKey, value: JSON.stringify(nextState) } });
      return NextResponse.json({ error: "Invalid 6-digit Administrator PIN." }, { status: 403 });
    }

    await db.settings.deleteMany({ where: { key: lockKey } });
    if (discountOverride && discount) {
      const nonce = randomUUID();
      const authorization = signPosDiscountOverrideToken({ user_id: session.user_id, admin_id: admin.user_id, discount_id: discount.discount_id, amount: Number(discountAmount.toFixed(2)), nonce });
      await writeAuditLog(db, {
        user: admin,
        action: "POS_DISCOUNT_OVERRIDE_AUTHORIZED",
        module: "Point of Sale",
        details: `${admin.full_name} authorized discount ${discount.code} amount ₱${discountAmount.toFixed(2)} for ${session.full_name} (user ID: ${session.user_id}).`,
      });
      return NextResponse.json({ authorization });
    }
    if (!product || !admin) return NextResponse.json({ error: "Product not found or inactive." }, { status: 404 });
    const usedOverrideSettings = await db.settings.findMany({ where: { key: { startsWith: "pos_override_used_" } }, select: { key: true, value: true } });
    const expiredOverrideKeys = usedOverrideSettings.flatMap((setting) => {
      try {
        const parsed = JSON.parse(setting.value);
        return Number(parsed.expiresAt) <= now ? [setting.key] : [];
      } catch {
        return [setting.key];
      }
    });
    if (expiredOverrideKeys.length) await db.settings.deleteMany({ where: { key: { in: expiredOverrideKeys } } });

    const authorization = signPosOverrideToken({
      user_id: session.user_id,
      admin_id: admin.user_id,
      product_id: product.product_id,
      override_type: overrideType,
      ...(overrideType === "quantity" ? { quantity } : { unit_price: Number(unitPrice.toFixed(2)) }),
      nonce: randomUUID(),
    });

    const details = overrideType === "quantity"
      ? `${session.full_name} authorized quantity ${quantity} for ${product.name} (${product.sku}); available old stock: ${product.old_stock_qty}.`
      : `${session.full_name} authorized unit price ₱${unitPrice.toFixed(2)} for ${product.name} (${product.sku}); catalog price: ₱${Number(product.selling_price).toFixed(2)}.`;
    await writeAuditLog(db, {
      user: admin,
      action: overrideType === "quantity" ? "POS_QUANTITY_OVERRIDE_AUTHORIZED" : "POS_UNIT_PRICE_OVERRIDE_AUTHORIZED",
      module: "Point of Sale",
      details: `${details} Requested by ${session.full_name} (user ID: ${session.user_id}).`,
    });

    return NextResponse.json({ authorization });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("POS admin PIN verification failed:", error);
    return NextResponse.json({ error: "Unable to verify Administrator PIN." }, { status: 500 });
  }
}
