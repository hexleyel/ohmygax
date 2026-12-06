import db from "@/lib/db";
import { todayInManila } from "@/lib/dateOnly";

export function getActiveCashSession(userId: number) {
  return db.cashSession.findFirst({
    where: { user_id: userId, status: "open" },
    orderBy: { opened_at: "desc" },
  });
}

export async function getUserShiftOpenedToday(userId: number, now = new Date()) {
  const { start, end } = manilaDayBounds(now);
  return db.cashSession.findFirst({
    where: { user_id: userId, opened_at: { gte: start, lt: end } },
    orderBy: [{ opened_at: "desc" }, { session_id: "desc" }],
    select: { session_id: true, status: true, opened_at: true, closed_at: true },
  });
}

type StoredXReportSession = {
  session_id: number;
  x_report_generated_at: Date | null;
  x_report_snapshot: unknown;
};

function parseSnapshot(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}

export function manilaDayBounds(now = new Date()) {
  const date = todayInManila(now);
  const start = new Date(`${date}T00:00:00.000+08:00`);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 1);
  return { start, end, date };
}

export async function getUserDailyXReport(userId: number, now = new Date()) {
  const { start, end, date } = manilaDayBounds(now);
  // Use SQL for the recently added columns. This remains compatible with an
  // already-running dev server whose cached Prisma model metadata is stale.
  const rows = await db.$queryRaw<StoredXReportSession[]>`
    SELECT session_id, x_report_generated_at, x_report_snapshot
    FROM cash_sessions
    WHERE user_id = ${userId}
      AND x_report_generated_at >= ${start}
      AND x_report_generated_at < ${end}
    ORDER BY x_report_generated_at DESC
    LIMIT 1
  `;
  const row = rows[0];
  const session = row ? { ...row, x_report_snapshot: parseSnapshot(row.x_report_snapshot) } : null;
  return session ? { date, session } : null;
}

export async function getSessionXReport(sessionId: number) {
  const rows = await db.$queryRaw<StoredXReportSession[]>`
    SELECT session_id, x_report_generated_at, x_report_snapshot
    FROM cash_sessions
    WHERE session_id = ${sessionId}
    LIMIT 1
  `;
  const row = rows[0];
  return row ? { ...row, x_report_snapshot: parseSnapshot(row.x_report_snapshot) } : null;
}

export async function getLatestUserXReport(userId: number) {
  const rows = await db.$queryRaw<StoredXReportSession[]>`
    SELECT session_id, x_report_generated_at, x_report_snapshot
    FROM cash_sessions
    WHERE user_id = ${userId}
      AND x_report_generated_at IS NOT NULL
    ORDER BY x_report_generated_at DESC
    LIMIT 1
  `;
  const row = rows[0];
  return row ? { ...row, x_report_snapshot: parseSnapshot(row.x_report_snapshot) } : null;
}

export async function getLatestShiftXReportStatus(userId: number) {
  const shift = await db.cashSession.findFirst({
    where: { user_id: userId },
    orderBy: [{ opened_at: "desc" }, { session_id: "desc" }],
    select: { session_id: true, status: true, x_report_generated_at: true },
  });
  return {
    sessionId: shift?.session_id ?? null,
    shiftStatus: shift?.status ?? null,
    xReportGenerated: Boolean(shift?.x_report_generated_at),
    xReportGeneratedAt: shift?.x_report_generated_at ?? null,
  };
}

export async function getSameDayCashierLoginContext(userId: number, now = new Date()) {
  const { start, end, date } = manilaDayBounds(now);
  const generatedToday = await getCashierDailyXReport(userId, now);
  if (generatedToday) {
    return {
      requiresAdminPin: true,
      reason: "x_report_generated" as const,
      date,
      sessionId: generatedToday.session.session_id,
    };
  }

  const closedToday = await db.cashSession.findFirst({
    where: { user_id: userId, status: "closed", closed_at: { gte: start, lt: end } },
    orderBy: [{ closed_at: "desc" }, { session_id: "desc" }],
    select: { session_id: true },
  });
  return closedToday
    ? { requiresAdminPin: true, reason: "closed_shift_without_x_report" as const, date, sessionId: closedToday.session_id }
    : { requiresAdminPin: false as const, reason: null, date, sessionId: null };
}

export async function isUserLockedForToday(userId: number, now = new Date()) {
  return Boolean(await getUserDailyXReport(userId, now));
}

/** Backward-compatible aliases for older callers. */
export const getCashierDailyXReport = getUserDailyXReport;
export const isCashierLockedForToday = isUserLockedForToday;
