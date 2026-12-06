import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { serialize } from "@/lib/serialize";
import { normalizeBinLocation } from "@/lib/binLocations";
type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  try {
    requireAuth(req);
    const rack = await db.warehouseLocation.findUnique({ where: { location_id: Number((await params).id) } });
    return rack ? NextResponse.json(serialize(rack)) : NextResponse.json({ error: "Rack location not found." }, { status: 404 });
  } catch (error) { if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status }); return NextResponse.json({ error: "Failed to load rack location." }, { status: 500 }); }
}

export async function PATCH(req: NextRequest, { params }: Params) {
  try {
    const session = requireAuth(req, "admin");
    const location_id = Number((await params).id);
    const body = await req.json();
    const existing = await db.warehouseLocation.findUnique({ where: { location_id } });
    if (!existing) return NextResponse.json({ error: "Rack location not found." }, { status: 404 });
    const code = body.code === undefined ? existing.code : normalizeBinLocation(body.code);
    const name = code ?? "";
    const zone = body.zone === undefined ? existing.zone : String(body.zone).trim() || null;
    const capacity = body.capacity === undefined ? existing.capacity : body.capacity === "" || body.capacity == null ? null : Number(body.capacity);
    const location_type = body.location_type === undefined ? existing.location_type : String(body.location_type).trim().toUpperCase();
    if (!code || code.length > 80) return NextResponse.json({ error: "Enter a rack code." }, { status: 400 });
    if (code !== existing.code) {
      const duplicate = await db.warehouseLocation.findUnique({ where: { code } });
      if (duplicate) return NextResponse.json({ error: "That rack code already exists." }, { status: 409 });
    }
    if ((capacity !== null && !Number.isInteger(capacity)) || (capacity !== null && capacity < 1)) return NextResponse.json({ error: "Capacity must be a positive whole number." }, { status: 400 });
    if (location_type !== "RACK" && location_type !== "SHELF") return NextResponse.json({ error: "Location type must be RACK or SHELF." }, { status: 400 });
    const rack = await db.warehouseLocation.update({ where: { location_id }, data: { code, name, zone, capacity, location_type } });
    await writeAuditLog(db, { user: session, action: "RACK_UPDATE", module: "File Maintenance", details: `Updated storage location ${rack.code}.` });
    return NextResponse.json(serialize(rack));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Rack update error:", error);
    return NextResponse.json({ error: "Failed to update rack location." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: Params) {
  try {
    const session = requireAuth(req, "admin");
    const location_id = Number((await params).id);
    const rack = await db.warehouseLocation.findUnique({ where: { location_id } });
    if (!rack) return NextResponse.json({ error: "Rack location not found." }, { status: 404 });
    const assigned = await db.product.findFirst({ where: { location: rack.code, status: "active" }, select: { name: true } });
    if (assigned) return NextResponse.json({ error: `Cannot archive ${rack.code} while it is assigned to ${assigned.name}.` }, { status: 409 });
    const updated = await db.warehouseLocation.update({ where: { location_id }, data: { status: "archived", archived_at: new Date() } });
    await writeAuditLog(db, { user: session, action: "RACK_ARCHIVE", module: "File Maintenance", details: `Archived rack location ${rack.code}.` });
    return NextResponse.json(serialize(updated));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Rack archive error:", error);
    return NextResponse.json({ error: "Failed to archive rack location." }, { status: 500 });
  }
}

export async function PUT(req: NextRequest, { params }: Params) {
  try {
    const session = requireAuth(req, "admin");
    const location_id = Number((await params).id);
    const updated = await db.warehouseLocation.update({ where: { location_id }, data: { status: "active", archived_at: null } });
    await writeAuditLog(db, { user: session, action: "RACK_RESTORE", module: "File Maintenance", details: `Restored rack location ${updated.code}.` });
    return NextResponse.json(serialize(updated));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Archived rack location not found." }, { status: 404 });
  }
}
