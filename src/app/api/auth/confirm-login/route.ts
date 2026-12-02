import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcrypt";
import db from "@/lib/db";
import {
  clearLoginConfirmationCookie,
  createSessionCookie,
  getLoginConfirmationFromRequest,
  signJwt,
} from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { formatSystemDateTime } from "@/lib/date-time";
import { getSameDayCashierLoginContext } from "@/lib/cashierShift";

const MAX_RELOGIN_PIN_ATTEMPTS = 3;
const RELOGIN_PIN_LOCKOUT_MS = 60_000;

function sameDayPinRequiredResponse(context: Awaited<ReturnType<typeof getSameDayCashierLoginContext>>, error: string, status = 403) {
  return NextResponse.json({
    success: false,
    error,
    same_day_pin_required: true,
    same_day_reason: context.reason,
    store_date: context.date,
    shift_id: context.sessionId,
  }, { status });
}

export async function POST(req: NextRequest) {
  const pending = getLoginConfirmationFromRequest(req);
  if (!pending) return NextResponse.json({ success: false, error: "Login confirmation expired. Please sign in again." }, { status: 401 });

  const user = await db.user.findUnique({ where: { user_id: pending.user_id } });
  if (!user || user.status !== "active") {
    const response = NextResponse.json({ success: false, error: "Account is inactive. Please contact an administrator." }, { status: 403 });
    response.headers.set("Set-Cookie", clearLoginConfirmationCookie());
    return response;
  }

  const parsedBody = await req.json().catch(() => ({}));
  const body = parsedBody && typeof parsedBody === "object" && !Array.isArray(parsedBody)
    ? parsedBody as Record<string, unknown>
    : {};
  const loginAt = typeof body.loginAt === "string" ? new Date(body.loginAt) : new Date(NaN);
  if (!Number.isFinite(loginAt.getTime())) {
    return NextResponse.json({ success: false, error: "A valid system date and time is required." }, { status: 400 });
  }

  if (user.role === "cashier") {
    const sameDayContext = await getSameDayCashierLoginContext(user.user_id);
    if (sameDayContext.requiresAdminPin) {
      const pin = typeof body.admin_pin === "string" ? body.admin_pin : "";
      if (!pin) {
        return sameDayPinRequiredResponse(
          sameDayContext,
          "An Administrator PIN is required to sign in again during the same store day.",
        );
      }
      if (!/^\d{6}$/.test(pin)) {
        return sameDayPinRequiredResponse(sameDayContext, "Enter the 6-digit Administrator PIN.", 400);
      }

      const lockKey = `cashier_relogin_pin_lock_${user.user_id}`;
      const nowMs = Date.now();
      const storedLock = await db.settings.findUnique({ where: { key: lockKey } });
      let attempts = { count: 0, lockedUntil: 0 };
      if (storedLock) {
        try {
          const parsed = JSON.parse(storedLock.value);
          if (Number.isInteger(parsed.count) && Number.isFinite(parsed.lockedUntil)) attempts = parsed;
        } catch {
          // Ignore malformed attempt state and start with a clean counter.
        }
      }
      if (attempts.lockedUntil > nowMs) {
        return sameDayPinRequiredResponse(sameDayContext, "Too many incorrect PIN attempts. Try again in one minute.", 429);
      }

      const [pinSetting, ownerSetting] = await Promise.all([
        db.settings.findUnique({ where: { key: "admin_void_pin_hash" } }),
        db.settings.findUnique({ where: { key: "admin_void_pin_user_id" } }),
      ]);
      const pinOwnerId = Number(ownerSetting?.value);
      const pinOwner = pinSetting?.value && Number.isInteger(pinOwnerId) && pinOwnerId > 0
        ? await db.user.findFirst({
            where: { user_id: pinOwnerId, role: "admin", status: "active" },
            select: { user_id: true, username: true, full_name: true, role: true },
          })
        : null;
      if (!pinSetting?.value || !pinOwner) {
        return sameDayPinRequiredResponse(
          sameDayContext,
          "No active Administrator PIN is configured. Ask an Administrator to configure the 6-digit PIN in Settings.",
          409,
        );
      }

      if (!(await bcrypt.compare(pin, pinSetting.value))) {
        const count = attempts.count + 1;
        const nextAttempts = {
          count: count >= MAX_RELOGIN_PIN_ATTEMPTS ? 0 : count,
          lockedUntil: count >= MAX_RELOGIN_PIN_ATTEMPTS ? nowMs + RELOGIN_PIN_LOCKOUT_MS : 0,
        };
        await db.settings.upsert({
          where: { key: lockKey },
          update: { value: JSON.stringify(nextAttempts) },
          create: { key: lockKey, value: JSON.stringify(nextAttempts) },
        });
        return sameDayPinRequiredResponse(sameDayContext, "Invalid 6-digit Administrator PIN.");
      }

      await db.settings.deleteMany({ where: { key: lockKey } });
      const xReportStatus = sameDayContext.reason === "x_report_generated"
        ? "X Report already generated"
        : "shift closed without generating an X Report";
      await writeAuditLog(db, {
        user: pinOwner,
        action: "CASHIER_SAME_DAY_LOGIN_OVERRIDE",
        module: "Authentication",
        details: `Authorized same-day re-login for cashier ${user.full_name} (user ID: ${user.user_id}) on ${sameDayContext.date}, shift #${sameDayContext.sessionId}: ${xReportStatus}.`,
      });
    }
  }

  const sessionUser = {
    user_id: user.user_id,
    username: user.username,
    full_name: user.full_name,
    role: user.role,
    must_change_password: user.must_change_password,
    loginAt: loginAt.toISOString(),
  };
  const token = signJwt(sessionUser);
  const formatted = formatSystemDateTime(loginAt);

  await writeAuditLog(db, {
    user: sessionUser,
    action: "LOGIN",
    module: "Authentication",
    details: `User ${user.full_name} (${user.role.toUpperCase()}) logged in and confirmed system date/time: ${formatted}`,
  });

  const response = NextResponse.json({ success: true, role: user.role, must_change_password: user.must_change_password, loginAt: loginAt.toISOString() });
  response.headers.append("Set-Cookie", createSessionCookie(token));
  response.headers.append("Set-Cookie", clearLoginConfirmationCookie());
  return response;
}
