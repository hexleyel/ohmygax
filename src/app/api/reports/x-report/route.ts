import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireAuth } from "@/lib/auth";
import { buildClosedShiftsXSummary, buildInterimSalesSummary } from "@/lib/reports";
import { serialize } from "@/lib/serialize";
import db from "@/lib/db";
import { writeAuditLog } from "@/lib/audit";
import { getUserDailyXReport, manilaDayBounds } from "@/lib/cashierShift";
import { formatDateMDY } from "@/lib/format";

export async function GET(req: NextRequest) {
  try {
    const user = requireAuth(req);
    const todayReport = await getUserDailyXReport(user.user_id);
    if (todayReport?.session.x_report_snapshot) {
      return NextResponse.json(serialize({
        ...(todayReport.session.x_report_snapshot as Record<string, unknown>),
        canGenerateX: false,
        dailyLock: { locked: true, date: formatDateMDY(todayReport.session.x_report_generated_at) },
      }));
    }

    const { start, end } = manilaDayBounds();
    const openSession = await db.cashSession.findFirst({
      where: { user_id: user.user_id, status: "open" },
      orderBy: { opened_at: "desc" },
      include: { user: { select: { full_name: true } } },
    });
    const closedSession = openSession ? null : await db.cashSession.findFirst({
      where: { user_id: user.user_id, status: "closed", closed_at: { gte: start, lt: end } },
      orderBy: { closed_at: "desc" },
      include: { user: { select: { full_name: true } } },
    });
    const selectedSession = openSession ?? closedSession;
    const summary = closedSession
      ? await buildClosedShiftsXSummary(user.user_id, start, end)
      : await buildInterimSalesSummary(openSession?.session_id ?? 0);
    return NextResponse.json(serialize({
      ...summary,
      terminal: closedSession ? summary.terminal : `#01 · Session #${selectedSession?.session_id ?? "—"}`,
      sessionId: selectedSession?.session_id ?? null,
      cashierName: selectedSession?.user.full_name ?? user.full_name,
      shiftStatus: selectedSession?.status ?? null,
      canGenerateX: Boolean(closedSession),
      dailyLock: { locked: false, date: formatDateMDY(new Date()) },
    }));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("X report error:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load X report." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = requireAuth(req);
    const { start, end, date } = manilaDayBounds();
    if (await getUserDailyXReport(user.user_id)) {
      return NextResponse.json({ error: "You have already generated your X-Report for today." }, { status: 409 });
    }

    const openSession = await db.cashSession.findFirst({
      where: { user_id: user.user_id, status: "open" },
      orderBy: { opened_at: "desc" },
    });
    if (openSession) {
      return NextResponse.json({ error: "Close the active shift in Cash Management before generating the X-Report." }, { status: 409 });
    }
    const session = await db.cashSession.findFirst({
      where: { user_id: user.user_id, status: "closed", closed_at: { gte: start, lt: end } },
      orderBy: { closed_at: "desc" },
      include: { user: { select: { full_name: true } } },
    });
    if (!session) {
      return NextResponse.json({ error: "There is no closed cash shift available for an X-Report today." }, { status: 409 });
    }

    const now = new Date();
    const dateLabel = formatDateMDY(now);
    const summary = await buildClosedShiftsXSummary(user.user_id, start, end);
    const snapshot = {
      ...summary,
      terminal: summary.terminal,
      sessionId: session.session_id,
      cashierName: session.user.full_name,
      generatedAt: now.toISOString(),
      dateLabel,
      canGenerateX: false,
      dailyLock: { locked: true, date: dateLabel },
    };

    const saved = await db.$transaction(async (tx) => {
      // Lock the account row so concurrent requests cannot generate two reports
      // for separate shifts belonging to the same account and business day.
      await tx.$queryRaw`SELECT user_id FROM users WHERE user_id = ${user.user_id} FOR UPDATE`;
      const alreadyGenerated = await tx.cashSession.findFirst({
        where: { user_id: user.user_id, x_report_generated_at: { gte: start, lt: end } },
        select: { session_id: true },
      });
      if (alreadyGenerated) throw new Error("You have already generated your X-Report for today.");
      const updated = await tx.$executeRaw`
        UPDATE cash_sessions
        SET x_report_generated_at = ${now}, x_report_snapshot = ${JSON.stringify(snapshot)}
        WHERE session_id = ${session.session_id} AND user_id = ${user.user_id}
          AND status = 'closed' AND x_report_generated_at IS NULL
      `;
      if (updated !== 1) throw new Error("The shift has not been closed or an X-Report was already generated.");
      await writeAuditLog(tx, {
        user,
        action: "X_REPORT",
        module: "X & Z Reports",
        details: `Generated X-Report for closed shift #${session.session_id} on ${date}.`,
      });
      return snapshot;
    });

    return NextResponse.json(serialize(saved), { status: 201 });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof Error && error.message === "You have already generated your X-Report for today.") {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    console.error("Generate X-Report failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
