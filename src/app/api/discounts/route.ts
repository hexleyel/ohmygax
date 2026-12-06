import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { serialize } from "@/lib/serialize";
import { writeAuditLog } from "@/lib/audit";
import { isLettersAndSpaces } from "@/lib/formValidation";

export async function GET(req: NextRequest) {
  try {
    requireAuth(req);
    const status = new URL(req.url).searchParams.get("status") ?? "ACTIVE";
    return NextResponse.json(serialize(await db.discount.findMany({
      where: status === "ALL" ? undefined : { status: status.toUpperCase() },
      orderBy: { name: "asc" },
    })));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Discount list error:", error);
    return NextResponse.json({ error: "Failed to load discounts." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req, "admin");
    const body = await req.json();
    const code = String(body.code ?? "").trim().toUpperCase();
    if (code.length > 4) return NextResponse.json({ error: "Discount code must be 4 characters or fewer." }, { status: 400 });
    const name = String(body.name ?? "").trim();
    const type = String(body.type ?? "").trim().toUpperCase();
    const value = Number(body.value);
    const threshold_units = body.threshold_units === undefined || body.threshold_units === null || body.threshold_units === "" ? null : Number(body.threshold_units);
    if (!/^[A-Z0-9_-]{1,20}$/.test(code)) return NextResponse.json({ error: "Code must contain 1–20 letters, numbers, hyphens, or underscores." }, { status: 400 });
    if (!name) return NextResponse.json({ error: "Discount name is required." }, { status: 400 });
    if (!isLettersAndSpaces(body.name)) return NextResponse.json({ error: "Discount name must contain letters only." }, { status: 400 });
    if (type !== "PERCENTAGE" && type !== "FIXED") return NextResponse.json({ error: "Type must be PERCENTAGE or FIXED." }, { status: 400 });
    if (!Number.isFinite(value) || value <= 0 || (type === "PERCENTAGE" && value > 100)) return NextResponse.json({ error: type === "PERCENTAGE" ? "Percentage must be greater than 0 and no more than 100." : "Fixed discount must be greater than 0." }, { status: 400 });
    if (threshold_units !== null && (!Number.isInteger(threshold_units) || threshold_units <= 0)) return NextResponse.json({ error: "Discount threshold must be a positive whole number of units." }, { status: 400 });
    const existing = await db.discount.findUnique({ where: { code } });
    if (existing) return NextResponse.json({ error: `Discount code ${code} already exists.` }, { status: 409 });
    const row = await db.discount.create({ data: { code, name, type, value, threshold_units } });
    await writeAuditLog(db, { user: session, action: "DISCOUNT_CREATE", module: "File Maintenance", details: `Created discount ${row.code} (${row.name}).` });
    return NextResponse.json(serialize(row), { status: 201 });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Discount create error:", error);
    return NextResponse.json({ error: "Failed to create discount." }, { status: 500 });
  }
}
