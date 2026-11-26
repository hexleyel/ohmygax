import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcrypt";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";

export async function GET(req: NextRequest) {
  try {
    requireAuth(req, "admin");
    const configured = await db.settings.findUnique({ where: { key: "admin_void_pin_hash" }, select: { key: true } });
    return NextResponse.json({ configured: Boolean(configured) });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}

export async function PUT(req: NextRequest) {
  try {
    const admin = requireAuth(req, "admin");
    const body = await req.json().catch(() => null);
    if (!body || typeof body.pin !== "string" || !/^\d{6}$/.test(body.pin)) {
      return NextResponse.json({ error: "PIN must contain exactly 6 digits." }, { status: 400 });
    }
    const hash = await bcrypt.hash(body.pin, 12);
    await db.$transaction([
      db.settings.upsert({ where: { key: "admin_void_pin_hash" }, update: { value: hash }, create: { key: "admin_void_pin_hash", value: hash } }),
      db.settings.upsert({ where: { key: "admin_void_pin_user_id" }, update: { value: String(admin.user_id) }, create: { key: "admin_void_pin_user_id", value: String(admin.user_id) } }),
    ]);
    await writeAuditLog(db, { user: admin, action: "VOID_PIN_UPDATE", module: "Settings", details: "Configured the administrator PIN for POS item void authorization." });
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
