import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { serialize } from "@/lib/serialize";
import { getCashierDailyXReport, getLatestShiftXReportStatus, isCashierLockedForToday } from "@/lib/cashierShift";
import { closeCashSession } from "@/lib/closeCashSession";

export async function GET(req: NextRequest) {
  try {
    const session = requireAuth(req);

    const openSession = await db.cashSession.findFirst({
      where: { user_id: session.user_id, status: "open" },
      orderBy: { opened_at: "desc" },
    });

    const [transactions, dailyReport, latestShiftReport] = await Promise.all([
      openSession
        ? db.transaction.findMany({
            where: { session_id: openSession.session_id, voided: false },
            orderBy: { transaction_date: "desc" },
          })
        : Promise.resolve([]),
      session.role === "cashier" ? getCashierDailyXReport(session.user_id) : Promise.resolve(null),
      getLatestShiftXReportStatus(session.user_id),
    ]);

    return NextResponse.json(serialize({
      session: openSession,
      openSession,
      transactions,
      lockedForToday: Boolean(dailyReport),
      dailyLock: dailyReport ? { date: dailyReport.date, sessionId: dailyReport.session.session_id, report: dailyReport.session.x_report_snapshot } : null,
      ...latestShiftReport,
    }));
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Cash session status load failed:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load cash session.", session: null, openSession: null, transactions: [], lockedForToday: false, dailyLock: null },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req);
    if (session.role === "cashier" && await isCashierLockedForToday(session.user_id)) {
      return NextResponse.json({ error: "Your shift has ended for today. You can view your X-Report; cashier transactions reset tomorrow." }, { status: 403 });
    }
    const body = await req.json();
    const rawBeginningBalance = body?.beginning_balance;
    const beginning_balance =
      rawBeginningBalance == null ||
      (typeof rawBeginningBalance === "string" && rawBeginningBalance.trim() === "")
        ? 0
        : Number(rawBeginningBalance);

    if (!Number.isFinite(beginning_balance) || beginning_balance < 0) {
      return NextResponse.json(
        { error: "Beginning balance must be a valid amount of 0 or more." },
        { status: 400 },
      );
    }

    const existing = await db.cashSession.findFirst({
      where: { user_id: session.user_id, status: "open" },
    });
    if (existing) {
      return NextResponse.json({ error: "A shift is already open" }, { status: 400 });
    }

    const created = await db.cashSession.create({
      data: {
        user_id: session.user_id,
        beginning_balance,
        status: "open",
      },
    });

    return NextResponse.json(serialize(created), { status: 201 });
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Cash session open failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed to open cash shift." }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  return closeCashSession(req);
}
