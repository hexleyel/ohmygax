import db from "@/lib/db";
import { loadSettings } from "@/lib/settings";

export async function buildInterimSalesSummary(sessionId?: number) {
  const settings = await loadSettings();
  const since = settings.lastZReportAt ? new Date(settings.lastZReportAt) : new Date(0);
  if (!settings.lastZReportAt && sessionId === undefined) {
    since.setHours(0, 0, 0, 0);
  }

  // POS sales are normally tied to a session, but completed deliveries may
  // happen without an open drawer. Include all sales in the reporting window
  // by transaction timestamp so those deliveries remain in X/Z totals.
  const latestSession = sessionId !== undefined
    ? await db.cashSession.findUnique({ where: { session_id: sessionId } })
    : await db.cashSession.findFirst({ orderBy: { opened_at: "desc" } });
  const openShift = sessionId === undefined
    ? await db.cashSession.findFirst({
        where: { status: "open" },
        orderBy: { opened_at: "desc" },
        include: { user: { select: { full_name: true } } },
      })
    : null;
  const transactions = await db.transaction.findMany({
    where: sessionId !== undefined
      ? { voided: false, session_id: sessionId }
      : { voided: false, transaction_date: { gte: since } },
  });
  if (sessionId !== undefined && latestSession) {
    since.setTime(latestSession.opened_at.getTime());
  }

  const totalSales = transactions.reduce((sum, t) => sum + Number(t.total_amount), 0);
  const totalVat = transactions.reduce((sum, t) => sum + Number(t.vat_amount), 0);
  const deliverySales = transactions
    .filter((t) => t.source_delivery_id !== null)
    .reduce((sum, t) => sum + Number(t.total_amount), 0);
  const posSales = totalSales - deliverySales;
  const cashSales = transactions
    .filter((t) => t.payment_method === "cash")
    .reduce((sum, t) => sum + Number(t.total_amount), 0);
  const gcashSales = transactions
    .filter((t) => t.payment_method === "gcash")
    .reduce((sum, t) => sum + Number(t.total_amount), 0);

  // The shift covering this reporting window supplies the opening float, so
  // the X report can show expected cash on hand rather than sales alone.
  const beginningBalance = latestSession ? Number(latestSession.beginning_balance) : 0;
  const actualCashCounted =
    latestSession?.actual_cash_counted !== null && latestSession?.actual_cash_counted !== undefined
      ? Number(latestSession.actual_cash_counted)
      : null;

  return {
    terminal: "#01",
    since: since.toISOString(),
    transactionCount: transactions.length,
    totalSales,
    grossSales: totalSales,
    netSales: Number((totalSales - totalVat).toFixed(2)),
    posSales,
    deliverySales,
    totalVat,
    cashSales,
    gcashSales,
    beginningBalance,
    // Opening float plus cash taken in — what should physically be in the drawer.
    expectedCashOnHand: beginningBalance + cashSales,
    actualCashCounted,
    cashDenominations: latestSession?.cash_denominations ?? null,
    shiftStatus: latestSession?.status ?? null,
    openShift: openShift ? {
      sessionId: openShift.session_id,
      userName: openShift.user.full_name,
      openedAt: openShift.opened_at.toISOString(),
    } : null,
    canGenerateZ: sessionId === undefined && !openShift,
  };
}

/** Build one account's X-Report across all shifts it closed during this business day. */
export async function buildClosedShiftsXSummary(userId: number, start: Date, end: Date) {
  const sessions = await db.cashSession.findMany({
    where: { user_id: userId, status: "closed", closed_at: { gte: start, lt: end } },
    orderBy: { closed_at: "asc" },
  });
  const sessionIds = sessions.map((session) => session.session_id);
  const transactions = sessionIds.length
    ? await db.transaction.findMany({ where: { session_id: { in: sessionIds }, voided: false } })
    : [];
  const totalSales = transactions.reduce((total, transaction) => total + Number(transaction.total_amount), 0);
  const totalVat = transactions.reduce((total, transaction) => total + Number(transaction.vat_amount), 0);
  const deliverySales = transactions.filter((transaction) => transaction.source_delivery_id !== null)
    .reduce((total, transaction) => total + Number(transaction.total_amount), 0);
  const cashSales = transactions.filter((transaction) => transaction.payment_method === "cash")
    .reduce((total, transaction) => total + Number(transaction.total_amount), 0);
  const gcashSales = transactions.filter((transaction) => transaction.payment_method === "gcash")
    .reduce((total, transaction) => total + Number(transaction.total_amount), 0);
  const denominationTotals: Record<string, number> = {};
  for (const shift of sessions) {
    const counts = shift.cash_denominations;
    if (!counts || typeof counts !== "object" || Array.isArray(counts)) continue;
    for (const [denomination, quantity] of Object.entries(counts)) {
      denominationTotals[denomination] = (denominationTotals[denomination] ?? 0) + Number(quantity ?? 0);
    }
  }
  const actualCashCounted = sessions.reduce((total, shift) => total + Number(shift.actual_cash_counted ?? 0), 0);
  const beginningBalance = sessions.reduce((total, shift) => total + Number(shift.beginning_balance), 0);
  return {
    terminal: sessions.length ? `#01 · ${sessions.length} closed shift${sessions.length === 1 ? "" : "s"}` : "#01 · No shift",
    since: sessions[0]?.opened_at.toISOString() ?? start.toISOString(),
    transactionCount: transactions.length,
    totalSales,
    grossSales: totalSales,
    netSales: Number((totalSales - totalVat).toFixed(2)),
    posSales: totalSales - deliverySales,
    deliverySales,
    totalVat,
    cashSales,
    gcashSales,
    beginningBalance,
    expectedCashOnHand: beginningBalance + cashSales,
    actualCashCounted: sessions.some((shift) => shift.actual_cash_counted !== null) ? actualCashCounted : null,
    cashDenominations: Object.keys(denominationTotals).length ? denominationTotals : null,
    shiftStatus: "closed",
    openShift: null,
  };
}
