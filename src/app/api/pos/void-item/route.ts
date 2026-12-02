import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcrypt";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { getActiveCashSession, isCashierLockedForToday } from "@/lib/cashierShift";

const MAX_ATTEMPTS = 3;
const LOCKOUT_MS = 60_000;

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req);
    if (session.role === "cashier" && await isCashierLockedForToday(session.user_id)) {
      return NextResponse.json({ error: "Your shift has ended for today. Item voids are locked until tomorrow." }, { status: 403 });
    }
    if (!await getActiveCashSession(session.user_id)) {
      return NextResponse.json({ error: "No active cash shift. Open a shift in Cash Management before voiding items." }, { status: 403 });
    }
    const body = await req.json().catch(() => null);
    const product_id = Number(body?.product_id);
    const quantity = Number(body?.quantity);
    if (!Number.isInteger(product_id) || product_id <= 0 || !Number.isInteger(quantity) || quantity <= 0) {
      return NextResponse.json({ error: "Invalid item details." }, { status: 400 });
    }

    let authorizer = session;
    if (session.role !== "admin") {
      const now = Date.now();
      const lockKey = `pos_void_pin_lock_${session.user_id}`;
      const storedState = await db.settings.findUnique({ where: { key: lockKey } });
      let state = { count: 0, lockedUntil: 0 };
      if (storedState) {
        try {
          const parsed = JSON.parse(storedState.value);
          if (Number.isInteger(parsed.count) && Number.isFinite(parsed.lockedUntil)) state = parsed;
        } catch {
          // Ignore malformed lockout state and start a fresh counter.
        }
      }
      if (state.lockedUntil > now) {
        return NextResponse.json({ error: "Too many incorrect PIN attempts. Try again in one minute." }, { status: 429 });
      }

      const [pinHash, adminId] = await Promise.all([
        db.settings.findUnique({ where: { key: "admin_void_pin_hash" } }),
        db.settings.findUnique({ where: { key: "admin_void_pin_user_id" } }),
      ]);
      const pinValid = Boolean(body?.pin && /^\d{6}$/.test(body.pin) && pinHash && await bcrypt.compare(body.pin, pinHash.value));
      const admin = pinValid && adminId
        ? await db.user.findFirst({ where: { user_id: Number(adminId.value), role: "admin", status: "active" }, select: { user_id: true, username: true, full_name: true, role: true } })
        : null;
      if (!pinValid || !admin) {
        const nextCount = state.count + 1;
        const nextState = {
          count: nextCount >= MAX_ATTEMPTS ? 0 : nextCount,
          lockedUntil: nextCount >= MAX_ATTEMPTS ? now + LOCKOUT_MS : 0,
        };
        await db.settings.upsert({ where: { key: lockKey }, update: { value: JSON.stringify(nextState) }, create: { key: lockKey, value: JSON.stringify(nextState) } });
        return NextResponse.json({ error: "Invalid 6-digit PIN. Authorization failed." }, { status: 403 });
      }
      await db.settings.deleteMany({ where: { key: lockKey } });
      authorizer = admin;
    }

    const product = await db.product.findUnique({
      where: { product_id },
      select: { name: true, sku: true, selling_price: true },
    });
    if (!product) return NextResponse.json({ error: "Product not found" }, { status: 404 });

    const lineValue = Number(product.selling_price) * quantity;
    await writeAuditLog(db, {
      user: session,
      action: "ITEM_VOID",
      module: "Point of Sale",
      details: `Voided ${quantity} × ${product.name} (${product.sku}) from cart — ₱${lineValue.toFixed(2)}. Cashier ID: ${session.user_id}; authorized by ${authorizer.full_name} (admin ID: ${authorizer.user_id})`,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("POS void authorization failed:", error);
    return NextResponse.json({ error: "Could not authorize item void." }, { status: 500 });
  }
}
