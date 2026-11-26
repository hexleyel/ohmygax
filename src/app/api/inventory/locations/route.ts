import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { DuplicateBinLocationError } from "@/lib/errors";
import { BIN_LOCATION_HINT, isBinLocation, normalizeBinLocation } from "@/lib/binLocations";

export async function GET(req: NextRequest) {
  try {
    requireAuth(req, "admin");
    const { searchParams } = new URL(req.url);
    if (searchParams.get("archived") === "1") {
      const archivedLocations = await db.$queryRaw<{ code: string; location_type: string; archived_at: Date | null }[]>`
        SELECT code, location_type, archived_at
        FROM warehouse_locations
        WHERE status = 'archived'
        ORDER BY archived_at DESC, code ASC
      `;
      return NextResponse.json(archivedLocations);
    }
    if (searchParams.get("empty") === "1") {
      const [savedLocations, assignedProducts] = await Promise.all([
        db.$queryRaw<{ code: string }[]>`SELECT code FROM warehouse_locations WHERE status = 'active' ORDER BY code ASC`,
        db.product.findMany({ where: { location: { not: null } }, select: { location: true }, distinct: ["location"] }),
      ]);
      const occupied = new Set(assignedProducts.map((product) => product.location).filter((location): location is string => Boolean(location)));
      return NextResponse.json(savedLocations.map((location) => location.code).filter((code) => !occupied.has(code)));
    }
    const [rows, savedLocations] = await Promise.all([db.product.findMany({
      where: { status: "active", location: { not: null } },
      select: { location: true },
      distinct: ["location"],
      orderBy: { location: "asc" },
    }), db.$queryRaw<{ code: string }[]>`SELECT code FROM warehouse_locations WHERE status = 'active' ORDER BY code ASC`]);
    return NextResponse.json(Array.from(new Set([
      ...rows.map((row) => row.location).filter((location): location is string => Boolean(location)),
      ...savedLocations.map((location) => location.code),
    ])).sort((a, b) => a.localeCompare(b)));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Warehouse locations error:", error);
    return NextResponse.json({ error: "Failed to load warehouse locations." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req, "admin");
    const body = await req.json();
    const location = normalizeBinLocation(body.location);
    const locationType = String(body.location_type ?? "").trim().toUpperCase();
    if (locationType !== "RACK" && locationType !== "SHELF") {
      return NextResponse.json({ error: "Location type must be Rack or Shelf." }, { status: 400 });
    }
    if (!location || location.length > 80 || !isBinLocation(location)) {
      return NextResponse.json({ error: BIN_LOCATION_HINT }, { status: 400 });
    }
    const [existingProduct, existingLocation] = await Promise.all([
      db.product.findFirst({ where: { location, status: "active" }, select: { name: true } }),
      db.$queryRaw<{ code: string }[]>`SELECT code FROM warehouse_locations WHERE code = ${location} LIMIT 1`,
    ]);
    if (existingProduct) throw new DuplicateBinLocationError(location, existingProduct.name);
    if (existingLocation.length) return NextResponse.json({ error: "That storage location already exists." }, { status: 409 });
    await db.$executeRaw`INSERT INTO warehouse_locations (code, location_type) VALUES (${location}, ${locationType})`;

    await writeAuditLog(db, {
      user: session,
      action: "WAREHOUSE_LOCATION_CREATE",
      module: "Warehouse",
      details: `Created empty ${locationType.toLowerCase()} storage location ${location}.`,
    });
    return NextResponse.json({ success: true, location }, { status: 201 });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof DuplicateBinLocationError) return NextResponse.json({ error: error.message }, { status: 409 });
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      return NextResponse.json({ error: "That storage location already exists." }, { status: 409 });
    }
    console.error("Warehouse location creation error:", error);
    return NextResponse.json({ error: "Failed to save warehouse location." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const session = requireAuth(req, "admin");
    const body = await req.json();
    const location = normalizeBinLocation(body.code);
    if (!location) return NextResponse.json({ error: "Select a storage location to archive." }, { status: 400 });

    const occupied = await db.product.findFirst({
      where: { location, status: "active" },
      select: { name: true },
    });
    if (occupied) {
      return NextResponse.json({ error: `Cannot archive ${location} while it is assigned to ${occupied.name}.` }, { status: 409 });
    }
    const updated = await db.$executeRaw`UPDATE warehouse_locations SET status = 'archived', archived_at = CURRENT_TIMESTAMP(3) WHERE code = ${location} AND status = 'active'`;
    if (!updated) return NextResponse.json({ error: "Storage location was not found or is already archived." }, { status: 404 });

    await writeAuditLog(db, {
      user: session,
      action: "WAREHOUSE_LOCATION_ARCHIVE",
      module: "Warehouse",
      details: `Archived empty storage location ${location}.`,
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Warehouse location archive error:", error);
    return NextResponse.json({ error: "Failed to archive storage location." }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const session = requireAuth(req, "admin");
    const body = await req.json();
    const location = normalizeBinLocation(body.code);
    if (!location) return NextResponse.json({ error: "Select an archived storage location to restore." }, { status: 400 });

    const updated = await db.$executeRaw`UPDATE warehouse_locations SET status = 'active', archived_at = NULL WHERE code = ${location} AND status = 'archived'`;
    if (!updated) return NextResponse.json({ error: "Archived location was not found." }, { status: 404 });
    await writeAuditLog(db, {
      user: session,
      action: "WAREHOUSE_LOCATION_RESTORE",
      module: "Warehouse",
      details: `Restored storage location ${location}.`,
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Warehouse location restore error:", error);
    return NextResponse.json({ error: "Failed to restore storage location." }, { status: 500 });
  }
}
