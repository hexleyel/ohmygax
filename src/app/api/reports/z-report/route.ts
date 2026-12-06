import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { manilaDayBounds } from "@/lib/cashierShift";
import { serialize } from "@/lib/serialize";

type ReportSnapshot = Record<string, any>;

function parseSnapshot(value: unknown): ReportSnapshot | null {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value as ReportSnapshot : null;
}

function dailyReportKey(date: string) { return `z_report_daily_${date}`; }

async function loadTodayZReport(start: Date, end: Date, date: string) {
  const saved = await db.settings.findUnique({ where: { key: dailyReportKey(date) } });
  const snapshot = parseSnapshot(saved?.value);
  if (snapshot) return snapshot;

  // Support Z-Reports created before daily snapshots were added.
  const legacy = await db.zReport.findFirst({ where: { generated_at: { gte: start, lt: end } }, orderBy: { generated_at: "desc" } });
  if (!legacy) return null;
  const totalSales = Number(legacy.total_sales);
  const totalVat = Number(legacy.total_vat);
  const cashSales = Number(legacy.cash_sales);
  const gcashSales = Number(legacy.gcash_sales);
  return {
    terminal: "#01 · Store-wide",
    since: legacy.since.toISOString(),
    transactionCount: legacy.transaction_count,
    totalSales,
    grossSales: totalSales,
    netSales: Number((totalSales - totalVat).toFixed(2)),
    posSales: totalSales,
    deliverySales: 0,
    totalVat,
    cashSales,
    gcashSales,
    beginningBalance: 0,
    expectedCashOnHand: cashSales,
    actualCashCounted: null,
    cashDenominations: legacy.cash_denominations,
    shiftStatus: "closed",
    cashierName: "Store-wide",
    generatedAt: legacy.generated_at.toISOString(),
    sessionId: null,
    zReportGenerated: true,
  };
}

async function buildTodayXReportAggregate(start: Date, end: Date, date: string) {
  const rows = await db.cashSession.findMany({
    where: { x_report_generated_at: { gte: start, lt: end } },
    select: { x_report_snapshot: true },
  });
  const reports = rows.map((row) => parseSnapshot(row.x_report_snapshot)).filter((row): row is ReportSnapshot => Boolean(row));
  const sum = (key: string) => reports.reduce((total, report) => total + Number(report[key] ?? 0), 0);
  const denominations: Record<string, number> = {};
  for (const report of reports) {
    const counts = report.cashDenominations;
    if (!counts || typeof counts !== "object") continue;
    for (const [denomination, quantity] of Object.entries(counts)) {
      denominations[denomination] = (denominations[denomination] ?? 0) + Number(quantity ?? 0);
    }
  }
  const totalSales = sum("totalSales");
  const totalVat = sum("totalVat");
  const cashSales = sum("cashSales");
  const gcashSales = sum("gcashSales");
  const actualCounts = reports.map((report) => report.actualCashCounted).filter((value) => value !== null && value !== undefined);
  return {
    terminal: "#01 · Store-wide",
    since: start.toISOString(),
    transactionCount: sum("transactionCount"),
    totalSales,
    grossSales: sum("grossSales") || totalSales,
    netSales: sum("netSales") || Number((totalSales - totalVat).toFixed(2)),
    posSales: sum("posSales"),
    deliverySales: sum("deliverySales"),
    totalVat,
    cashSales,
    gcashSales,
    beginningBalance: sum("beginningBalance"),
    expectedCashOnHand: sum("expectedCashOnHand"),
    actualCashCounted: actualCounts.length ? actualCounts.reduce((total, value) => total + Number(value), 0) : null,
    cashDenominations: Object.keys(denominations).length ? denominations : null,
    shiftStatus: "closed",
    cashierName: "Store-wide",
    generatedAt: new Date().toISOString(),
    dateLabel: date,
    sessionId: null,
    zReportGenerated: false,
  };
}

export async function GET(req: NextRequest) {
  try {
    const session = requireAuth(req);
    if (session.role !== "admin") return NextResponse.json({ error: "Only administrators can view Z-Reports." }, { status: 403 });
    const { start, end, date } = manilaDayBounds();
    const [zReport, xReports, openShift] = await Promise.all([
      loadTodayZReport(start, end, date),
      db.cashSession.count({ where: { x_report_generated_at: { gte: start, lt: end } } }),
      db.cashSession.findFirst({ where: { status: "open" }, include: { user: { select: { full_name: true } } }, orderBy: { opened_at: "desc" } }),
    ]);
    return NextResponse.json(serialize({
      ...(zReport ?? {}),
      zReportGenerated: Boolean(zReport),
      canGenerateZ: !zReport && xReports > 0 && !openShift,
      xReportCount: xReports,
      openShift: openShift ? { sessionId: openShift.session_id, userName: openShift.user.full_name, openedAt: openShift.opened_at } : null,
      dateLabel: date,
    }));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Z-Report status failed:", error);
    return NextResponse.json({ error: "Could not load today's Z-Report." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req);
    if (session.role !== "admin") return NextResponse.json({ error: "Only administrators can generate Z-Reports." }, { status: 403 });
    const { start, end, date } = manilaDayBounds();
    const existing = await loadTodayZReport(start, end, date);
    if (existing) return NextResponse.json({ error: "Z-Report has already been generated for today.", report: existing }, { status: 409 });

    const xReportCount = await db.cashSession.count({ where: { x_report_generated_at: { gte: start, lt: end } } });
    if (xReportCount === 0) {
      return NextResponse.json({ error: "At least one X-Report (Cashier or Admin) must be generated today before generating the Z-Report." }, { status: 400 });
    }
    const openShift = await db.cashSession.findFirst({ where: { status: "open" }, include: { user: { select: { full_name: true } } }, orderBy: { opened_at: "desc" } });
    if (openShift) {
      return NextResponse.json({ error: `Cash shift #${openShift.session_id} for ${openShift.user.full_name} is still open. Close it before generating a Z-Report.` }, { status: 400 });
    }

    const report = await buildTodayXReportAggregate(start, end, date);
    report.generatedAt = new Date().toISOString();
    report.zReportGenerated = true;

    try {
      await db.$transaction(async (tx) => {
        // The unique settings key acts as a store-wide daily mutex.
        await tx.settings.create({ data: { key: dailyReportKey(date), value: JSON.stringify(report) } });
        await tx.zReport.create({
          data: {
            user_id: session.user_id,
            generated_at: new Date(report.generatedAt),
            since: start,
            transaction_count: report.transactionCount,
            total_sales: report.totalSales,
            total_vat: report.totalVat,
            cash_sales: report.cashSales,
            gcash_sales: report.gcashSales,
            cash_denominations: report.cashDenominations ?? undefined,
          },
        });
        await tx.settings.upsert({
          where: { key: "last_z_report_at" },
          update: { value: report.generatedAt },
          create: { key: "last_z_report_at", value: report.generatedAt },
        });
        await writeAuditLog(tx, {
          user: session,
          action: "Z_REPORT",
          module: "X & Z Reports",
          details: `Generated store-wide Z report for ${date} — ${report.transactionCount} transactions, ₱${report.totalSales.toFixed(2)} total`,
        });
      });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
        const alreadySaved = await loadTodayZReport(start, end, date);
        return NextResponse.json({ error: "Z-Report has already been generated for today.", report: alreadySaved }, { status: 409 });
      }
      throw error;
    }
    return NextResponse.json(serialize(report), { status: 201 });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Z-Report generation failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed to generate Z-Report." }, { status: 500 });
  }
}
