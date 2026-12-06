import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { isNonNegativeDecimal } from "@/lib/formValidation";

type RouteParams = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: RouteParams) {
  try {
    const session = requireAuth(req, "admin");
    const { id } = await params;
    const feeId = Number(id);
    const body = await req.json();
    const status = body.status === "archived" ? "archived" : body.status === "active" ? "active" : "";
    if (!Number.isInteger(feeId) || feeId <= 0) return NextResponse.json({ error: "Choose a valid fee." }, { status: 400 });
    const existing = await db.fee.findUnique({ where: { fee_id: feeId } });
    if (!existing) return NextResponse.json({ error: "Fee not found." }, { status: 404 });
    const updatingStatus = Boolean(status);
    const name = String(body.name ?? existing.name).trim();
    const amountSource = body.amount === undefined ? Number(existing.amount) : body.amount;
    const amountIsValid = isNonNegativeDecimal(amountSource);
    const amount = amountIsValid ? Number(amountSource) : Number.NaN;
    const unitType = String(body.unit_type ?? existing.unit_type);
    if (!name || name.length > 120 || !amountIsValid || !Number.isFinite(amount) || amount < 0 || amount > 9_999_999_999.99 || (unitType !== "flat" && unitType !== "per_lpg_unit")) {
      return NextResponse.json({ error: "Enter a valid fee name, amount, and unit." }, { status: 400 });
    }
    const fee = await db.fee.update({ where: { fee_id: feeId }, data: updatingStatus
      ? { status, archived_at: status === "archived" ? new Date() : null }
      : { name, amount, unit_type: unitType } });
    await writeAuditLog(db, { user: session, action: updatingStatus ? (status === "archived" ? "FEE_ARCHIVE" : "FEE_RESTORE") : "FEE_UPDATE", module: "Fee Maintenance", details: updatingStatus ? `${status === "archived" ? "Archived" : "Restored"} fee ${fee.name}.` : `Updated fee ${fee.name} (₱${amount.toFixed(2)} ${unitType}).` });
    return NextResponse.json(fee);
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Fee status update error:", error);
    return NextResponse.json({ error: "Could not update fee status." }, { status: 500 });
  }
}
