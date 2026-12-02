import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { BIN_LOCATION_HINT, isBinLocation, normalizeBinLocation } from "@/lib/binLocations";
import { serialize } from "@/lib/serialize";

export async function GET(req: NextRequest) {
  try {
    requireAuth(req);
    const status = new URL(req.url).searchParams.get("status")?.toUpperCase() ?? "ACTIVE";
    const where = status === "ALL" ? undefined : { status: status.toLowerCase() };
    return NextResponse.json(serialize(await db.warehouseLocation.findMany({ where, orderBy: { code: "asc" } })));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Rack list error:", error);
    return NextResponse.json({ error: "Failed to load rack locations." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req, "admin");
    const body = await req.json();
    const code = normalizeBinLocation(body.code);
    const name = String(body.name ?? "").trim();
    const zone = typeof body.zone === "string" ? body.zone.trim() || null : null;
    const capacity = body.capacity === "" || body.capacity == null ? null : Number(body.capacity);
    const locationType = String(body.location_type ?? "RACK").trim().toUpperCase();
    if (!code || code.length > 80 || !isBinLocation(code)) return NextResponse.json({ error: BIN_LOCATION_HINT }, { status: 400 });
    if (!name) return NextResponse.json({ error: "Rack name is required." }, { status: 400 });
    if ((capacity !== null && !Number.isInteger(capacity)) || (capacity !== null && capacity < 1)) return NextResponse.json({ error: "Capacity must be a positive whole number." }, { status: 400 });
    if (locationType !== "RACK" && locationType !== "SHELF") return NextResponse.json({ error: "Location type must be RACK or SHELF." }, { status: 400 });
    const duplicate = await db.warehouseLocation.findUnique({ where: { code } });
    if (duplicate) return NextResponse.json({ error: "That rack code already exists." }, { status: 409 });
    const rack = await db.warehouseLocation.create({ data: { code, name, zone, capacity, location_type: locationType } });
    await writeAuditLog(db, { user: session, action: "RACK_CREATE", module: "File Maintenance", details: `Created ${locationType.toLowerCase()} ${code} (${name}).` });
    return NextResponse.json(serialize(rack), { status: 201 });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Rack create error:", error);
    return NextResponse.json({ error: "Failed to create rack location." }, { status: 500 });
  }
}
