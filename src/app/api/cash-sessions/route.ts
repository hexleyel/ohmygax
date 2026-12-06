import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { serialize } from "@/lib/serialize";
import { getUserDailyXReport, getLatestShiftXReportStatus, getUserShiftOpenedToday, isUserLockedForToday, manilaDayBounds } from "@/lib/cashierShift";
import { closeCashSession } from "@/lib/closeCashSession";

export async function GET(req: NextRequest) {
  try {
    const session = requireAuth(req);

    const openSession = await db.cashSession.findFirst({
      where: { user_id: session.user_id, status: "open" },
      orderBy: { opened_at: "desc" },
    });

    const [transactions, dailyReport, latestShiftReport, shiftOpenedToday] = await Promise.all([
      openSession
        ? db.transaction.findMany({
            where: { session_id: openSession.session_id, voided: false },
            orderBy: { transaction_date: "desc" },
          })
        : Promise.resolve([]),
      getUserDailyXReport(session.user_id),
      getLatestShiftXReportStatus(session.user_id),
      getUserShiftOpenedToday(session.user_id),
    ]);

    return NextResponse.json(serialize({
      session: openSession,
      openSession,
      transactions,
      lockedForToday: Boolean(dailyReport),
      dailyLock: dailyReport ? { date: dailyReport.date, sessionId: dailyReport.session.session_id, report: dailyReport.session.x_report_snapshot } : null,
      shiftOpenedToday: Boolean(shiftOpenedToday),
      todayShift: shiftOpenedToday,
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
    if (await isUserLockedForToday(session.user_id)) {
      return NextResponse.json({ error: "You have already generated your X-Report for today. Shifts and transactions are locked until tomorrow." }, { status: 403 });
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

    const { start, end } = manilaDayBounds();
    const result = await db.$transaction(async (tx) => {
      // Serialize shift creation per user so two simultaneous requests cannot
      // create two shifts for the same business day.
      await tx.$queryRaw`SELECT user_id FROM users WHERE user_id = ${session.user_id} FOR UPDATE`;
      const openedToday = await tx.cashSession.findFirst({
        where: { user_id: session.user_id, opened_at: { gte: start, lt: end } },
        select: { session_id: true },
      });
      if (openedToday) return { error: "A shift has already been opened today. Only one shift may be opened per business day." };

      const existing = await tx.cashSession.findFirst({ where: { user_id: session.user_id, status: "open" }, select: { session_id: true } });
      if (existing) return { error: "A shift is already open" };

      const created = await tx.cashSession.create({
        data: { user_id: session.user_id, beginning_balance, status: "open" },
      });
      return { created };
    });
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: 409 });

    return NextResponse.json(serialize(result.created), { status: 201 });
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
