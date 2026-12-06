import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { serialize } from "@/lib/serialize";
import { writeAuditLog } from "@/lib/audit";
import { randomUUID } from "node:crypto";

export async function GET(req: NextRequest) {
  try {
    requireAuth(req);
    const status = new URL(req.url).searchParams.get("status") ?? "ACTIVE";
    return NextResponse.json(serialize(await db.stockAdjustmentReason.findMany({ where: status === "ALL" ? undefined : { status: status.toUpperCase() }, orderBy: { name: "asc" } })));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Failed to load stock adjustment reasons." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req, "admin");
    const body = await req.json();
    const name = String(body.reason ?? body.name ?? "").trim();
    const code = String(body.code ?? `RSN-${randomUUID().replace(/-/g, "").slice(0, 16)}`).trim().toUpperCase();
    const description = typeof body.description === "string" ? body.description.trim() || null : null;
    const direction = String(body.direction ?? "BOTH").trim().toUpperCase();
    if (!/^[A-Z0-9_-]{1,20}$/.test(code)) return NextResponse.json({ error: "Code must contain 1–20 letters, numbers, hyphens, or underscores." }, { status: 400 });
    if (!name) return NextResponse.json({ error: "Reason name is required." }, { status: 400 });
    if (!["BOTH", "IN", "OUT"].includes(direction)) return NextResponse.json({ error: "Direction must be BOTH, IN, or OUT." }, { status: 400 });
    const duplicate = await db.stockAdjustmentReason.findUnique({ where: { code } });
    if (duplicate) return NextResponse.json({ error: `Reason code ${code} already exists.` }, { status: 409 });
    const row = await db.stockAdjustmentReason.create({ data: { code, name, description, direction } });
    try {
      await writeAuditLog(db, { user: session, action: "ADJUSTMENT_REASON_CREATE", module: "Stock Adjustment Reasons", details: `Created stock adjustment reason ${row.code} (${row.name}).` });
    } catch (auditError) {
      console.error("Adjustment reason audit log failed:", auditError);
    }
    return NextResponse.json(serialize(row), { status: 201 });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Adjustment reason create error:", error);
    return NextResponse.json({ error: error instanceof Error ? `Failed to create stock adjustment reason: ${error.message}` : "Failed to create stock adjustment reason." }, { status: 500 });
  }
}
