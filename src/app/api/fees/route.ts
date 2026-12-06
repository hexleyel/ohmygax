import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { isNonNegativeDecimal } from "@/lib/formValidation";

export async function GET(req: NextRequest) {
  try {
    const session = requireAuth(req);
    const includeArchived = session.role === "admin" && req.nextUrl.searchParams.get("archived") === "1";
    const fees = await db.fee.findMany({
      where: includeArchived ? undefined : { status: "active" },
      orderBy: [{ status: "asc" }, { name: "asc" }, { fee_id: "asc" }],
    });
    return NextResponse.json(fees);
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Fee list error:", error);
    return NextResponse.json({ error: "Could not load fees." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req, "admin");
    const body = await req.json();
    const name = String(body.name ?? "").trim();
    const amountIsValid = isNonNegativeDecimal(body.amount);
    const amount = amountIsValid ? Number(body.amount) : Number.NaN;
    const unitType = String(body.unit_type ?? "");
    const status = body.status === "archived" ? "archived" : "active";
    if (!name || name.length > 120) return NextResponse.json({ error: "Enter a fee name up to 120 characters." }, { status: 400 });
    if (!amountIsValid || !Number.isFinite(amount) || amount < 0 || amount > 9_999_999_999.99) return NextResponse.json({ error: "Fee amount must be a valid non-negative amount." }, { status: 400 });
    if (unitType !== "flat" && unitType !== "per_lpg_unit") return NextResponse.json({ error: "Choose flat or per LPG unit." }, { status: 400 });
    const fee = await db.fee.create({ data: { name, amount, unit_type: unitType, status, archived_at: status === "archived" ? new Date() : null } });
    await writeAuditLog(db, { user: session, action: "FEE_CREATE", module: "Fee Maintenance", details: `Created fee ${fee.name} (₱${amount.toFixed(2)} ${unitType === "flat" ? "flat" : "per LPG unit"}).` });
    return NextResponse.json(fee, { status: 201 });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Fee create error:", error);
    return NextResponse.json({ error: "Could not create fee." }, { status: 500 });
  }
}
