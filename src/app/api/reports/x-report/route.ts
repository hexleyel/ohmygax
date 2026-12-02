import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireAuth } from "@/lib/auth";
import { buildInterimSalesSummary } from "@/lib/reports";
import { serialize } from "@/lib/serialize";
import db from "@/lib/db";
import { writeAuditLog } from "@/lib/audit";
import { getCashierDailyXReport, getLatestUserXReport, getSessionXReport, manilaDayBounds } from "@/lib/cashierShift";
import { formatDateMDY } from "@/lib/format";

export async function GET(req: NextRequest) {
  try {
    const user = requireAuth(req);
    if (user.role === "admin") {
      const activeSession = await db.cashSession.findFirst({
        where: { user_id: user.user_id, status: "open" },
        orderBy: { opened_at: "desc" },
        include: { user: { select: { full_name: true } } },
      });
      const { start, end } = manilaDayBounds();
      const closedSession = activeSession ? null : await db.cashSession.findFirst({
        where: { user_id: user.user_id, status: "closed", opened_at: { gte: start, lt: end } },
        orderBy: { opened_at: "desc" },
        include: { user: { select: { full_name: true } } },
      });
      const session = activeSession ?? closedSession;
      const [shiftSummary, storeSummary] = await Promise.all([
        buildInterimSalesSummary(session?.session_id ?? 0),
        buildInterimSalesSummary(),
      ]);
      const storedReport = !activeSession && closedSession ? await getSessionXReport(closedSession.session_id) : null;
      if (storedReport?.x_report_snapshot) {
        return NextResponse.json(serialize({
          ...(storedReport.x_report_snapshot as Record<string, unknown>),
          canGenerateZ: storeSummary.canGenerateZ,
          openShift: storeSummary.openShift,
        }));
      }
      return NextResponse.json(serialize({
        ...shiftSummary,
        canGenerateZ: storeSummary.canGenerateZ,
        openShift: storeSummary.openShift,
        cashierName: user.full_name,
        sessionId: session?.session_id ?? null,
        terminal: session ? `#01 · Session #${session.session_id}` : "#01 · No shift",
        canGenerateX: Boolean(closedSession) && !storeSummary.openShift,
        dailyLock: { locked: false, date: formatDateMDY(new Date()) },
      }));
    }

    const lockedReport = await getCashierDailyXReport(user.user_id);
    if (lockedReport?.session.x_report_snapshot) {
      return NextResponse.json(serialize({
        ...(lockedReport.session.x_report_snapshot as Record<string, unknown>),
        dailyLock: { locked: true, date: formatDateMDY(lockedReport.session.x_report_generated_at) },
      }));
    }

    const { start, end } = manilaDayBounds();
    const openSession = await db.cashSession.findFirst({
      where: { user_id: user.user_id, status: "open" },
      orderBy: { opened_at: "desc" },
      include: { user: { select: { full_name: true } } },
    });
    const session = openSession ?? await db.cashSession.findFirst({
      where: { user_id: user.user_id, status: "closed", opened_at: { gte: start, lt: end } },
      orderBy: { opened_at: "desc" },
      include: { user: { select: { full_name: true } } },
    });
    if (!session) {
      const previousReport = await getLatestUserXReport(user.user_id);
      if (previousReport?.x_report_snapshot) {
        return NextResponse.json(serialize({
          ...(previousReport.x_report_snapshot as Record<string, unknown>),
          canGenerateX: false,
          dailyLock: { locked: false, date: formatDateMDY(new Date()) },
        }));
      }
    }
    const summary = await buildInterimSalesSummary(session?.session_id ?? 0);
    return NextResponse.json(serialize({
      ...summary,
      terminal: `#01 · Session #${session?.session_id ?? "—"}`,
      sessionId: session?.session_id ?? null,
      cashierName: session?.user.full_name ?? user.full_name,
      canGenerateX: Boolean(session && !openSession && session.status === "closed"),
      dailyLock: { locked: false, date: formatDateMDY(new Date()) },
    }));
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("X report error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not load X report." },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = requireAuth(req);
    const openSession = await db.cashSession.findFirst({
      where: { ...(user.role === "admin" ? {} : { user_id: user.user_id }), status: "open" },
      orderBy: { opened_at: "desc" },
    });
    if (openSession) {
      return NextResponse.json(
        { error: "Close the active shift in Cash Management before generating the X-Report." },
        { status: 409 },
      );
    }
    if (user.role === "cashier") {
      const existing = await getCashierDailyXReport(user.user_id);
      if (existing?.session.x_report_snapshot) return NextResponse.json(serialize(existing.session.x_report_snapshot));
    }
    const { start, end } = manilaDayBounds();
    const session = await db.cashSession.findFirst({
      where: { user_id: user.user_id, status: "closed", opened_at: { gte: start, lt: end } },
      orderBy: { opened_at: "desc" },
      include: { user: { select: { full_name: true } } },
    });
    if (!session) {
      return NextResponse.json({ error: "There is no closed cash shift available for an X-Report today." }, { status: 409 });
    }

    const now = new Date();
    const dateLabel = formatDateMDY(now);
    const existingSessionReport = await getSessionXReport(session.session_id);
    if (existingSessionReport?.x_report_snapshot) {
      return NextResponse.json(serialize(existingSessionReport.x_report_snapshot));
    }
    const summary = await buildInterimSalesSummary(session.session_id);
    const snapshot = {
      ...summary,
      terminal: `#01 · Session #${session.session_id}`,
      sessionId: session.session_id,
      cashierName: session.user.full_name,
      generatedAt: now.toISOString(),
      dateLabel,
      canGenerateX: false,
      dailyLock: { locked: user.role === "cashier", date: dateLabel },
    };

    const saved = await db.$transaction(async (tx) => {
      const snapshotJson = JSON.stringify(snapshot);
      const updated = await tx.$executeRaw`
        UPDATE cash_sessions
        SET x_report_generated_at = ${now}, x_report_snapshot = ${snapshotJson}
        WHERE session_id = ${session.session_id} AND user_id = ${user.user_id}
          AND status = 'closed' AND x_report_generated_at IS NULL
      `;
      if (updated !== 1) throw new Error("The shift has not been closed or an X-Report was already generated.");
      await writeAuditLog(tx, {
        user,
        action: "X_REPORT",
        module: "X & Z Reports",
        details: `Generated X-Report for closed shift #${session.session_id} on ${dateLabel}.`,
      });
      return snapshot;
    });

    return NextResponse.json(serialize(saved), { status: 201 });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Generate X-Report failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
