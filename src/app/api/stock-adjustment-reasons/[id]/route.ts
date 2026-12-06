import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { serialize } from "@/lib/serialize";
import { writeAuditLog } from "@/lib/audit";
import { randomUUID } from "node:crypto";
type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  try {
    requireAuth(req);
    const row = await db.stockAdjustmentReason.findUnique({ where: { reason_id: Number((await params).id) } });
    return row ? NextResponse.json(serialize(row)) : NextResponse.json({ error: "Reason not found." }, { status: 404 });
  } catch (error) { if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status }); return NextResponse.json({ error: "Failed to load reason." }, { status: 500 }); }
}

export async function PATCH(req: NextRequest, { params }: Params) {
  try {
    const session = requireAuth(req, "admin");
    const id = Number((await params).id);
    const body = await req.json();
    const existing = await db.stockAdjustmentReason.findUnique({ where: { reason_id: id } });
    if (!existing) return NextResponse.json({ error: "Reason not found." }, { status: 404 });
    const name = body.reason === undefined && body.name === undefined ? existing.name : String(body.reason ?? body.name).trim();
    const code = body.code === undefined ? existing.code || `RSN-${randomUUID().replace(/-/g, "").slice(0, 16)}` : String(body.code).trim().toUpperCase();
    const description = body.description === undefined ? existing.description : String(body.description).trim() || null;
    const direction = body.direction === undefined ? existing.direction || "BOTH" : String(body.direction).trim().toUpperCase();
    const status = body.status === undefined ? existing.status : String(body.status).trim().toUpperCase();
    if (!/^[A-Z0-9_-]{1,20}$/.test(code)) return NextResponse.json({ error: "Code must contain 1–20 letters, numbers, hyphens, or underscores." }, { status: 400 });
    if (!name) return NextResponse.json({ error: "Reason name is required." }, { status: 400 });
    if (!["BOTH", "IN", "OUT"].includes(direction)) return NextResponse.json({ error: "Direction must be BOTH, IN, or OUT." }, { status: 400 });
    if (!["ACTIVE", "ARCHIVED"].includes(status)) return NextResponse.json({ error: "Status must be ACTIVE or ARCHIVED." }, { status: 400 });
    const duplicate = await db.stockAdjustmentReason.findFirst({ where: { code, reason_id: { not: id } }, select: { reason_id: true } });
    if (duplicate) return NextResponse.json({ error: `Reason code ${code} already exists.` }, { status: 409 });
    const row = await db.stockAdjustmentReason.update({ where: { reason_id: id }, data: { code, name, description, direction, status } });
    const action = status !== existing.status
      ? status === "ARCHIVED" ? "ADJUSTMENT_REASON_ARCHIVE" : "ADJUSTMENT_REASON_RESTORE"
      : "ADJUSTMENT_REASON_UPDATE";
    try {
      await writeAuditLog(db, { user: session, action, module: "Stock Adjustment Reasons", details: `${action === "ADJUSTMENT_REASON_ARCHIVE" ? "Archived" : action === "ADJUSTMENT_REASON_RESTORE" ? "Restored" : "Updated"} stock adjustment reason ${row.code} (${row.name}).` });
    } catch (auditError) {
      console.error("Adjustment reason audit log failed:", auditError);
    }
    return NextResponse.json(serialize(row));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Adjustment reason update error:", error);
    return NextResponse.json({ error: "Failed to update reason." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, context: Params) { return setStatus(req, context, "ARCHIVED"); }
export async function PUT(req: NextRequest, context: Params) { return setStatus(req, context, "ACTIVE"); }
async function setStatus(req: NextRequest, { params }: Params, status: string) {
  try {
    const session = requireAuth(req, "admin");
    const reason_id = Number((await params).id);
    const row = await db.stockAdjustmentReason.update({ where: { reason_id }, data: { status } });
    await writeAuditLog(db, { user: session, action: status === "ARCHIVED" ? "ADJUSTMENT_REASON_ARCHIVE" : "ADJUSTMENT_REASON_RESTORE", module: "Stock Adjustment Reasons", details: `${status === "ARCHIVED" ? "Archived" : "Restored"} reason ${row.code}.` });
    return NextResponse.json(serialize(row));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Stock adjustment reason not found." }, { status: 404 });
  }
}
