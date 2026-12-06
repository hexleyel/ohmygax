import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { serialize } from "@/lib/serialize";
import { writeAuditLog } from "@/lib/audit";
import { isLettersAndSpaces } from "@/lib/formValidation";

type Params = { params: Promise<{ id: string }> };
export async function GET(req: NextRequest, { params }: Params) {
  try {
    requireAuth(req);
    const row = await db.discount.findUnique({ where: { discount_id: Number((await params).id) } });
    return row ? NextResponse.json(serialize(row)) : NextResponse.json({ error: "Discount not found." }, { status: 404 });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Failed to load discount." }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: Params) {
  try {
    const session = requireAuth(req, "admin");
    const id = Number((await params).id);
    const body = await req.json();
    const existing = await db.discount.findUnique({ where: { discount_id: id } });
    if (!existing) return NextResponse.json({ error: "Discount not found." }, { status: 404 });
    const code = body.code === undefined ? existing.code : String(body.code).trim().toUpperCase();
    if (code.length > 4) return NextResponse.json({ error: "Discount code must be 4 characters or fewer." }, { status: 400 });
    const nameSource = body.name === undefined ? existing.name : body.name;
    const name = String(nameSource).trim();
    const type = body.type === undefined ? existing.type : String(body.type).trim().toUpperCase();
    const value = body.value === undefined ? Number(existing.value) : Number(body.value);
    const threshold_units = body.threshold_units === undefined ? existing.threshold_units : body.threshold_units === null || body.threshold_units === "" ? null : Number(body.threshold_units);
    const status = body.status === undefined ? existing.status : String(body.status).trim().toUpperCase();
    if (!/^[A-Z0-9_-]{1,20}$/.test(code)) return NextResponse.json({ error: "Code must contain 1–20 letters, numbers, hyphens, or underscores." }, { status: 400 });
    if (!name) return NextResponse.json({ error: "Discount name is required." }, { status: 400 });
    if (!isLettersAndSpaces(nameSource)) return NextResponse.json({ error: "Discount name must contain letters only." }, { status: 400 });
    if (type !== "PERCENTAGE" && type !== "FIXED") return NextResponse.json({ error: "Type must be PERCENTAGE or FIXED." }, { status: 400 });
    if (!Number.isFinite(value) || value <= 0 || (type === "PERCENTAGE" && value > 100)) return NextResponse.json({ error: "Enter a valid discount value." }, { status: 400 });
    if (threshold_units !== null && (!Number.isInteger(threshold_units) || threshold_units <= 0)) return NextResponse.json({ error: "Discount threshold must be a positive whole number of units." }, { status: 400 });
    if (status !== "ACTIVE" && status !== "ARCHIVED") return NextResponse.json({ error: "Status must be ACTIVE or ARCHIVED." }, { status: 400 });
    const duplicate = await db.discount.findFirst({ where: { code, discount_id: { not: id } }, select: { discount_id: true } });
    if (duplicate) return NextResponse.json({ error: `Discount code ${code} already exists.` }, { status: 409 });
    const row = await db.discount.update({ where: { discount_id: id }, data: { code, name, type, value, status, threshold_units } });
    const action = status !== existing.status
      ? status === "ARCHIVED" ? "DISCOUNT_ARCHIVE" : "DISCOUNT_RESTORE"
      : "DISCOUNT_UPDATE";
    await writeAuditLog(db, { user: session, action, module: "Discounts", details: `${action === "DISCOUNT_ARCHIVE" ? "Archived" : action === "DISCOUNT_RESTORE" ? "Restored" : "Updated"} discount ${row.code} (${row.name}).` });
    return NextResponse.json(serialize(row));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Discount update error:", error);
    return NextResponse.json({ error: "Failed to update discount." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, context: Params) { return setStatus(req, context, "ARCHIVED"); }
export async function PUT(req: NextRequest, context: Params) { return setStatus(req, context, "ACTIVE"); }
async function setStatus(req: NextRequest, { params }: Params, status: string) {
  try {
    const session = requireAuth(req, "admin");
    const discount_id = Number((await params).id);
    const row = await db.discount.update({ where: { discount_id }, data: { status } });
    await writeAuditLog(db, { user: session, action: status === "ARCHIVED" ? "DISCOUNT_ARCHIVE" : "DISCOUNT_RESTORE", module: "Discounts", details: `${status === "ARCHIVED" ? "Archived" : "Restored"} discount ${row.code}.` });
    return NextResponse.json(serialize(row));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Discount not found." }, { status: 404 });
  }
}
