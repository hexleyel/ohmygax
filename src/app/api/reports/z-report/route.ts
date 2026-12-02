import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { buildInterimSalesSummary } from "@/lib/reports";
import { serialize } from "@/lib/serialize";

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req);
    if (session.role !== "admin") {
      return NextResponse.json({ error: "Only administrators can generate Z-Reports." }, { status: 403 });
    }
    const summary = await buildInterimSalesSummary();

    // Only an actively open cash drawer needs to be closed before the report.
    if (summary.openShift) {
      return NextResponse.json(
        {
          error: `Cash shift #${summary.openShift.sessionId} for ${summary.openShift.userName} is still open. Close it and enter the actual cash counted in Cash Management before generating a Z-Report.`,
        },
        { status: 400 },
      );
    }

    const now = new Date();
    const nowIso = now.toISOString();

    // Persist the Z-Report as a permanent record so it can be reviewed later.
    await db.zReport.create({
      data: {
        user_id: session.user_id,
        generated_at: now,
        since: new Date(summary.since),
        transaction_count: summary.transactionCount,
        total_sales: summary.totalSales,
        total_vat: summary.totalVat,
        cash_sales: summary.cashSales,
        gcash_sales: summary.gcashSales,
        ...(summary.cashDenominations !== null
          ? { cash_denominations: summary.cashDenominations as Exclude<typeof summary.cashDenominations, null> }
          : {}),
      },
    });

    await db.settings.upsert({
      where: { key: "last_z_report_at" },
      update: { value: nowIso },
      create: { key: "last_z_report_at", value: nowIso },
    });

    await writeAuditLog(db, {
      user: session,
      action: "Z_REPORT",
      module: "X & Z Reports",
      details: `Generated Z report — ${summary.transactionCount} transactions, ₱${summary.totalSales.toFixed(2)} total`,
    });

    return NextResponse.json(serialize({ ...summary, generatedAt: nowIso }));
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Z-Report generation failed:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to generate Z-Report." },
      { status: 500 },
    );
  }
}
