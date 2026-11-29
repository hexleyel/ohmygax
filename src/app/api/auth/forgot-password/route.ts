import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcrypt";
import db from "@/lib/db";
import { writeAuditLog } from "@/lib/audit";

const ADMIN_ONLY_MESSAGE =
  "Self-service password reset is only available for Administrator accounts. Please ask an Administrator to reset your password.";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const username = typeof body?.username === "string" ? body.username.trim() : "";
    const pin = typeof body?.pin === "string" ? body.pin : "";
    const newPassword = typeof body?.new_password === "string" ? body.new_password : "";
    const confirmPassword = typeof body?.confirm_password === "string" ? body.confirm_password : "";

    if (!username) return NextResponse.json({ error: "Enter your Administrator username." }, { status: 400 });

    const target = await db.user.findUnique({ where: { username } });
    if (!target || target.role !== "admin") {
      return NextResponse.json({ error: ADMIN_ONLY_MESSAGE }, { status: 403 });
    }

    if (!/^\d{6}$/.test(pin)) {
      return NextResponse.json({ error: "Enter the 6-digit Administrator PIN." }, { status: 400 });
    }
    if (!newPassword || newPassword.length < 8) {
      return NextResponse.json({ error: "New password must be at least 8 characters." }, { status: 400 });
    }
    if (newPassword !== confirmPassword) {
      return NextResponse.json({ error: "New password and confirmation do not match." }, { status: 400 });
    }

    const [pinSetting, pinOwnerSetting] = await Promise.all([
      db.settings.findUnique({ where: { key: "admin_void_pin_hash" } }),
      db.settings.findUnique({ where: { key: "admin_void_pin_user_id" } }),
    ]);
    if (!pinSetting?.value) {
      return NextResponse.json({ error: "No Administrator PIN is configured. Ask an Administrator to configure one in Settings." }, { status: 400 });
    }
    if (!(await bcrypt.compare(pin, pinSetting.value))) {
      return NextResponse.json({ error: "The Administrator PIN is incorrect." }, { status: 403 });
    }

    const pinOwnerId = Number(pinOwnerSetting?.value);
    const pinOwner = Number.isInteger(pinOwnerId) && pinOwnerId > 0
      ? await db.user.findFirst({
          where: { user_id: pinOwnerId, role: "admin", status: "active" },
          select: { user_id: true, username: true, full_name: true, role: true },
        })
      : null;
    if (!pinOwner) {
      return NextResponse.json({ error: "The configured PIN is not associated with an active Administrator. Ask an Administrator to configure it again." }, { status: 400 });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await db.$transaction(async (tx) => {
      await tx.user.update({
        where: { user_id: target.user_id },
        data: { password: hashedPassword, must_change_password: false },
      });
      await writeAuditLog(tx, {
        user: pinOwner,
        action: "ADMIN_PASSWORD_RECOVERY",
        module: "Authentication",
        details: `Recovered password for Administrator ${target.username} (user ID: ${target.user_id}) using the configured Administrator PIN.`,
      });
    });

    return NextResponse.json({ success: true, message: "Administrator password reset successfully." });
  } catch (error) {
    console.error("Administrator password recovery failed:", error);
    return NextResponse.json(
      { error: "Unable to reset the password right now. Please try again or ask an Administrator for help." },
      { status: 500 },
    );
  }
}
