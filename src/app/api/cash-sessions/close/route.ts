import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { serialize } from "@/lib/serialize";

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req);
    const body = await req.json();
    const rawDenominations = body.cash_denominations;
    if (!rawDenominations || typeof rawDenominations !== "object" || Array.isArray(rawDenominations)) {
      return NextResponse.json({ error: "Cash denomination counts are required." }, { status: 400 });
    }
    const allowedDenominations = ["1000", "500", "200", "100", "50", "20", "10", "5", "1", "0.01"];
    if (Object.keys(rawDenominations).some((denomination) => !allowedDenominations.includes(denomination))) {
      return NextResponse.json({ error: "An unsupported cash denomination was provided." }, { status: 400 });
    }
    const cash_denominations: Record<string, number> = Object.fromEntries(
      allowedDenominations.map((denomination) => [denomination, Number(rawDenominations[denomination] ?? 0)]),
    );
    if (Object.values(cash_denominations).some((quantity) => !Number.isInteger(quantity) || quantity < 0)) {
      return NextResponse.json({ error: "Cash denomination quantities must be non-negative whole numbers." }, { status: 400 });
    }
    const countedCents = allowedDenominations.reduce(
      (total, denomination) => total + Math.round(Number(denomination) * 100) * cash_denominations[denomination],
      0,
    );

    const openSession = await db.cashSession.findFirst({
      where: { user_id: session.user_id, status: "open" },
    });
    if (!openSession) {
      return NextResponse.json({ error: "No open shift found" }, { status: 400 });
    }

    const closed = await db.cashSession.update({
      where: { session_id: openSession.session_id },
      data: {
        status: "closed",
        closed_at: new Date(),
        actual_cash_counted: countedCents / 100,
        cash_denominations,
      },
    });

    // The Z report (not this route) closes the reporting window — otherwise
    // the Z generated after this close would report zero transactions.

    try {
      await writeAuditLog(db, {
        user: session,
        action: "CASH_SESSION_CLOSE",
        module: "Cash Management",
        details: `Closed shift #${closed.session_id} with counted cash ₱${closed.actual_cash_counted}`,
      });
    } catch (auditError) {
      // The shift and denomination counts are already persisted. Keep that
      // successful close successful even if its supplementary audit entry fails.
      console.error("Cash session close audit log failed:", auditError);
    }

    return NextResponse.json(serialize(closed));
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Cash session close failed:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to close cash shift." },
      { status: 500 },
    );
  }
}
