import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { DEFAULT_SETTINGS } from "@/lib/defaultSettings";

export async function GET(req: NextRequest) {
  try {
    requireAuth(req);
    const rows = await db.settings.findMany();
    const settings = {
      ...DEFAULT_SETTINGS,
      ...Object.fromEntries(rows.filter((r) => r.key in DEFAULT_SETTINGS).map((r) => [r.key, r.value])),
    };
    return NextResponse.json(settings);
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Failed to load settings:", error);
    return NextResponse.json({ ...DEFAULT_SETTINGS });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const session = requireAuth(req, "admin");
    const body = await req.json() as Record<string, string>;
    const providedEntries = Object.entries(body).filter(([key]) => key in DEFAULT_SETTINGS);
    if (providedEntries.length !== Object.keys(body).length) {
      return NextResponse.json({ error: "Unknown setting." }, { status: 400 });
    }
    // These legacy values remain readable for existing POS/Delivery calculations,
    // but are managed outside Settings and must not be overwritten here.
    const entries = providedEntries.filter(([key]) => !["bulk_discount_threshold", "bulk_discount_rate", "senior_discount_rate"].includes(key));
    if (entries.some(([key, value]) => key === "vat_rate" && (!Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 100))) {
      return NextResponse.json({ error: "VAT rate must be between 0 and 100%." }, { status: 400 });
    }
    if (entries.some(([key, value]) => key === "cylinder_exchange_fee" && (!Number.isFinite(Number(value)) || Number(value) < 0))) {
      return NextResponse.json({ error: "Cylinder exchange fee must be a non-negative number." }, { status: 400 });
    }
    if (entries.some(([key, value]) => key === "delivery_fee_per_unit" && (!Number.isFinite(Number(value)) || Number(value) < 0))) {
      return NextResponse.json({ error: "Delivery fee must be a non-negative number." }, { status: 400 });
    }

    await db.$transaction(
      entries.map(([key, value]) =>
        db.settings.upsert({
          where: { key },
          update: { value: String(value) },
          create: { key, value: String(value) },
        }),
      ),
    );

    await writeAuditLog(db, {
      user: session,
      action: "SETTINGS_UPDATE",
      module: "Settings",
      details: `Updated settings: ${entries.map(([key]) => key).join(", ")}`,
    });

    const rows = await db.settings.findMany();
    return NextResponse.json({
      ...DEFAULT_SETTINGS,
      ...Object.fromEntries(rows.filter((r) => r.key in DEFAULT_SETTINGS).map((r) => [r.key, r.value])),
    });
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
