import { NextResponse } from "next/server";
import { getLatestShiftXReportStatus } from "@/lib/cashierShift";
import { X_REPORT_MUTATION_LOCK_MESSAGE } from "@/lib/xReportLock";

export async function rejectMutationAfterXReport(userId: number) {
  const { xReportGenerated } = await getLatestShiftXReportStatus(userId);
  return xReportGenerated
    ? NextResponse.json({ error: X_REPORT_MUTATION_LOCK_MESSAGE }, { status: 409 })
    : null;
}
