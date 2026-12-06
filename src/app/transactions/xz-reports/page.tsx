"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { generateXReport, generateZReport, getXReport, getZReport } from "@/utils/api-services/reportService";
import ConfirmDialog from "@/components/ConfirmDialog";
import { useSession } from "@/context/SessionContext";
import { formatDateTimeMDY } from "@/lib/format";

type Summary = {
  terminal: string;
  since: string;
  transactionCount: number;
  totalSales: number;
  grossSales: number;
  netSales: number;
  posSales: number;
  deliverySales: number;
  totalVat: number;
  cashSales: number;
  gcashSales: number;
  beginningBalance: number;
  expectedCashOnHand: number;
  actualCashCounted: number | null;
  cashDenominations: Record<string, number> | null;
  shiftStatus: string | null;
  canGenerateZ: boolean;
  openShift?: { sessionId: number; userName: string; openedAt: string } | null;
  generatedAt?: string;
  cashierName?: string;
  sessionId?: number | null;
  dateLabel?: string;
  canGenerateX?: boolean;
  dailyLock?: { locked: boolean; date: string };
};

export default function XZReportsPage() {
  const { user, loading: sessionLoading, logout } = useSession();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [zResult, setZResult] = useState<Summary | null>(null);
  const [zStatus, setZStatus] = useState<{ canGenerateZ: boolean; zReportGenerated: boolean; xReportCount: number; openShift?: Summary["openShift"] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [generatingX, setGeneratingX] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmXOpen, setConfirmXOpen] = useState(false);
  const [cashierSignature, setCashierSignature] = useState("");
  const [error, setError] = useState("");
  const printLogoutStarted = useRef(false);

  async function load() {
    setLoading(true);
    setError("");
    try {
      setSummary(await getXReport());
    } catch (err) {
      setSummary(null);
      setError(err instanceof Error ? err.message : "Failed to load X report");
    } finally {
      setLoading(false);
    }
  }

  async function refreshSummary() {
    try {
      setSummary(await getXReport());
    } catch {
      // Keep the last known summary visible; generation is still protected by the API.
    }
  }

  async function refreshZ() {
    if (user?.role !== "admin") return;
    try {
      const result = await getZReport();
      setZStatus(result);
      setZResult(result.zReportGenerated ? result as Summary : null);
    } catch {
      // The Z endpoint independently enforces administrator access.
    }
  }

  useEffect(() => {
    void load();
    void refreshZ();
    const refresh = () => { void refreshSummary(); void refreshZ(); };
    const timer = window.setInterval(refresh, 5000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [user?.role]);

  useEffect(() => {
    const defaultSignature = summary?.cashierName || (user?.role === "admin" ? user.full_name : "");
    if (!cashierSignature && defaultSignature) setCashierSignature(defaultSignature);
  }, [summary?.cashierName, user?.role, user?.full_name]);

  async function handleGenerateZ() {
    setGenerating(true);
    setError("");
    try {
      const result = await generateZReport();
      setZResult(result);
      setZStatus((current) => ({ canGenerateZ: false, zReportGenerated: true, xReportCount: current?.xReportCount ?? 0, openShift: null }));
      setConfirmOpen(false);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to generate Z report");
      setConfirmOpen(false);
      void refreshZ();
    } finally {
      setGenerating(false);
    }
  }

  async function handleGenerateX() {
    if (summary?.shiftStatus?.toLowerCase() === "open" || (isAdmin && Boolean(summary?.openShift))) {
      setError("Close the active shift in Cash Management before generating the X-Report.");
      setConfirmXOpen(false);
      return;
    }
    setGeneratingX(true);
    setError("");
    try {
      setSummary(await generateXReport());
      const cashierName = user?.full_name?.trim() || user?.username?.trim() || "";
      setCashierSignature(cashierName);
      setConfirmXOpen(false);
      await refreshSummary();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to generate X-Report");
      setConfirmXOpen(false);
    } finally {
      setGeneratingX(false);
    }
  }

  function printXReport() {
    document.body.dataset.printReport = "x";
    const shouldLogoutAfterPrint = isCashier && Boolean(summary?.generatedAt) && Boolean(summary?.dailyLock?.locked);
    if (!shouldLogoutAfterPrint) {
      const cleanup = () => { delete document.body.dataset.printReport; window.removeEventListener("afterprint", cleanup); };
      window.addEventListener("afterprint", cleanup);
      window.print();
      return;
    }
    if (printLogoutStarted.current) return;

    printLogoutStarted.current = true;
    let completed = false;
    let fallbackTimer: number | undefined;
    const finishPrint = () => {
      if (completed) return;
      completed = true;
      window.removeEventListener("afterprint", finishPrint);
      delete document.body.dataset.printReport;
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
      void logout();
    };

    window.addEventListener("afterprint", finishPrint);
    requestAnimationFrame(() => {
      try {
        window.print();
      } finally {
        // Most browsers block in print() until the dialog closes. Start the
        // fallback only after it returns so we never dismiss the dialog early.
        if (!completed) fallbackTimer = window.setTimeout(finishPrint, 15_000);
      }
    });
  }

  function printZReport() {
    document.body.dataset.printReport = "z";
    const cleanup = () => { delete document.body.dataset.printReport; window.removeEventListener("afterprint", cleanup); };
    window.addEventListener("afterprint", cleanup);
    window.print();
  }

  const isAdmin = user?.role === "admin";
  const isCashier = user?.role === "cashier";
  const xReportLocked = Boolean(summary?.dailyLock?.locked);
  const xReportGenerated = Boolean(summary?.generatedAt);
  const xReportShiftOpen = summary?.shiftStatus?.toLowerCase() === "open" || (isAdmin && Boolean(summary?.openShift));
  const canGenerate = isAdmin && Boolean(zStatus?.canGenerateZ);

  return (
    <div className="min-h-screen bg-slate-50 p-6 text-slate-900">
      <div className="mb-6">
        <p className="text-sm uppercase tracking-[0.3em] text-blue-600">Transactions</p>
        <h1 className="text-3xl font-semibold uppercase">X &amp; Z Reports</h1>
      </div>

      {error ? (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      ) : null}

      {loading || sessionLoading ? (
        <p className="text-slate-500">Loading…</p>
      ) : (
        <div className="grid gap-6 md:grid-cols-2">
          {/* ---------------- X REPORT ---------------- */}
          <div className="rounded-2xl border border-[#e2e8f0] bg-white p-5">
            <div className="mb-4 flex items-center justify-between">
              <p className="text-sm font-semibold uppercase tracking-wide text-slate-600">
                X Report
              </p>
              <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase text-sky-700">
                {xReportGenerated ? "Final" : "Interim"}
              </span>
            </div>
            <div id="x-report-print" className="rounded-lg bg-white">
              <div className="print-only mb-3 text-center">
                <p className="text-lg font-bold uppercase">OHMYGAS — X Report</p>
                <p className="text-xs">Island Gas LPG Store · Kalibo, Aklan</p>
                {summary?.generatedAt ? <p className="mt-1 text-xs">{formatDateTimeMDY(summary.generatedAt)} · Session #{summary.sessionId}</p> : null}
              </div>
              {summary?.cashierName ? <p className="mb-1 text-xs text-slate-500">Cashier: {summary.cashierName}</p> : null}
              {summary?.generatedAt ? <p className="mb-3 text-xs text-slate-500">Generated: {formatDateTimeMDY(summary.generatedAt)} · Session #{summary.sessionId}</p> : null}
              <SummaryTable summary={summary} />
              {xReportGenerated ? (
                <div className="mt-6 border-t border-slate-200 pt-4">
                  <div className="no-print mb-4 flex flex-wrap items-end gap-3">
                    <label className="min-w-56 flex-1 text-xs font-semibold text-slate-600">Cashier Signature (full name)
                      <input value={cashierSignature} onChange={(event) => setCashierSignature(event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm font-normal" placeholder="Type your name to sign" />
                    </label>
                    <button type="button" disabled={!cashierSignature.trim()} onClick={printXReport} className="rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">Sign &amp; Print</button>
                  </div>
                  <p className="text-sm text-slate-700">Typed signature: <span className="font-semibold">{cashierSignature || "____________________________"}</span></p>
                  <div className="signature-lines mt-10 grid grid-cols-2 gap-10 text-center text-xs text-slate-600">
                    <div className="border-t border-slate-500 pt-2">Cashier Signature</div>
                    <div className="border-t border-slate-500 pt-2">Received / Verified By (Admin/Supervisor) / Date</div>
                  </div>
                </div>
              ) : null}
            </div>
            {(isCashier || isAdmin) ? (
              <button type="button" onClick={() => setConfirmXOpen(true)} disabled={generatingX || loading || xReportShiftOpen || !summary?.canGenerateX || xReportLocked || xReportGenerated} className="no-print mt-4 w-full rounded-lg bg-blue-600 px-4 py-2.5 font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
                {xReportLocked || xReportGenerated ? "X-Report Already Generated Today" : generatingX ? "Generating…" : "Generate X Report"}
              </button>
            ) : null}
            {(isCashier || isAdmin) && !xReportGenerated && !xReportLocked && summary ? (
              <div className="no-print mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                {xReportShiftOpen
                  ? <>The cash shift is still open. Close the shift and count/submit cash in <Link href="/transactions/cash-management" className="font-semibold underline">Cash Management</Link> before generating the X-Report.</>
                  : summary.canGenerateX
                    ? "The shift is closed. You can now generate the X-Report remittance slip."
                    : <>No closed shift is available for an X-Report today. Close the shift and count/submit cash in <Link href="/transactions/cash-management" className="font-semibold underline">Cash Management</Link> first.</>}
              </div>
            ) : null}
            {(isCashier || isAdmin) && xReportLocked ? <p className="no-print mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">You have already generated your X-Report for {summary?.dailyLock?.date}. Transactions and shifts are locked until tomorrow.</p> : null}
          </div>

          {/* ---------------- Z REPORT ---------------- */}
          {isAdmin ? <div className="rounded-2xl border border-[#e2e8f0] bg-white p-5">
            <div className="mb-4 flex items-center justify-between">
              <p className="text-sm font-semibold uppercase tracking-wide text-slate-600">
                Z Report
              </p>
              <span className="rounded-full bg-blue-600/15 px-2 py-0.5 text-[10px] font-semibold uppercase text-blue-700">
                End of Day
              </span>
            </div>
            {zResult ? (
              <div id="z-report-print" className="rounded-lg bg-white">
                <div className="mb-3 hidden text-center print:block">
                  <p className="text-sm font-semibold uppercase">OHMYGAS — Z Report</p>
                  <p className="text-xs">Island Gas LPG Store · Kalibo, Aklan</p>
                </div>
                {zResult.generatedAt ? <p className="print-only mb-1 text-center text-xs">{formatDateTimeMDY(zResult.generatedAt)} · Session #{zResult.sessionId}</p> : null}
                {zResult.cashierName ? <p className="mb-1 text-xs text-slate-500">Cashier: {zResult.cashierName}</p> : null}
                <SummaryTable summary={zResult} />
                <div className="signature-lines mt-10 grid grid-cols-1 gap-10 text-center text-xs text-slate-600">
                  <div className="border-t border-slate-500 pt-2">Received / Verified By (Admin/Supervisor) / Date</div>
                </div>
                <div className="no-print mt-4 flex flex-wrap items-end gap-3">
                  <button type="button" onClick={printZReport} className="rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white">Sign &amp; Print</button>
                </div>
              </div>
            ) : (
              <p className="mb-4 text-sm text-slate-500">Not generated yet.</p>
            )}

            {zStatus?.zReportGenerated && !zResult ? <div className="mb-3 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">Z-Report has already been generated for today.</div> : null}
            {!zStatus?.zReportGenerated && (zStatus?.xReportCount ?? 0) === 0 ? <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">At least one X-Report (Cashier or Admin) must be generated today before generating the Z-Report.</div> : null}

            {zStatus?.openShift && !zResult ? (
              <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                Active shift #{zStatus.openShift?.sessionId} for {zStatus.openShift?.userName} is still open. Close it and enter the actual cash counted in{" "}
                <Link href="/transactions/cash-management" className="font-semibold underline">
                  Cash Management
                </Link>{" "}
                before generating the Z-Report.
              </div>
            ) : null}

            {!zResult && !zStatus?.zReportGenerated ? <p className="mb-3 text-xs text-red-600">This locks in the combined totals from all X-Reports generated today.</p> : null}

            <div className="no-print flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmOpen(true)}
                disabled={generating || !canGenerate || zStatus?.zReportGenerated || user?.role !== "admin"}
                className="flex-1 rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {zStatus?.zReportGenerated ? "Z-Report Already Generated Today" : generating ? "Generating…" : "Generate Z Report"}
              </button>
            </div>

          </div> : null}
        </div>
      )}

      <ConfirmDialog
        open={confirmOpen}
        title="Generate Z report?"
        message="This locks in the combined totals from all X-Reports generated today. It cannot be undone."
        confirmLabel="Yes, generate"
        cancelLabel="Go back"
        tone="danger"
        busy={generating}
        onConfirm={handleGenerateZ}
        onCancel={() => setConfirmOpen(false)}
      />
      <ConfirmDialog
        open={confirmXOpen}
        title="Generate X-Report remittance slip?"
        message="The shift must be closed and cash counted in Cash Management before the X-Report remittance slip can be generated."
        confirmLabel="Generate X-Report"
        cancelLabel="Continue Shift"
        busy={generatingX}
        onConfirm={handleGenerateX}
        onCancel={() => setConfirmXOpen(false)}
      />
      <style jsx global>{`
        @page xzReport { size: A4 portrait; margin: 12mm; }
        @media print {
          body * { visibility: hidden !important; }
          body[data-print-report="x"] #x-report-print,
          body[data-print-report="x"] #x-report-print *,
          body[data-print-report="z"] #z-report-print,
          body[data-print-report="z"] #z-report-print * { visibility: visible !important; }
          #x-report-print, #z-report-print {
            page: xzReport !important;
            display: block !important;
            position: fixed !important;
            inset: 0 !important;
            width: 100% !important;
            height: auto !important;
            margin: 0 !important;
            padding: 0 !important;
            overflow: visible !important;
            border: 0 !important;
            border-radius: 0 !important;
            box-shadow: none !important;
            background: #fff !important;
            color: #111 !important;
            font: 10pt/1.35 Arial, Helvetica, sans-serif !important;
          }
          #x-report-print *, #z-report-print * { color: #111 !important; }
          #x-report-print .print-only, #z-report-print .print-only { display: block !important; }
          #z-report-print .hidden { display: block !important; }
          #x-report-print .space-y-2 > :not(:first-child),
          #z-report-print .space-y-2 > :not(:first-child) { margin-top: 2mm !important; }
          #x-report-print .border-dashed, #z-report-print .border-dashed { border-color: #555 !important; }
          #x-report-print .signature-lines, #z-report-print .signature-lines,
          #x-report-print > div, #z-report-print > div { break-inside: avoid !important; page-break-inside: avoid !important; }
          #x-report-print span, #z-report-print span { overflow-wrap: anywhere; }
          .no-print { display: none !important; }
        }
      `}</style>
    </div>
  );
}

function SummaryTable({ summary }: { summary: Summary | null }) {
  if (!summary) return null;
  return (
    <div className="space-y-2 text-sm">
      <Row label="Terminal" value={summary.terminal} />
      <Row label="Beginning Balance" value={`₱${summary.beginningBalance.toFixed(2)}`} />
      <Row label="Transactions" value={String(summary.transactionCount)} />
      <Row label="POS Sales" value={`₱${summary.posSales.toFixed(2)}`} />
      <Row label="Delivery Sales" value={`₱${summary.deliverySales.toFixed(2)}`} />
      <Row label="Total Combined Sales" value={`₱${summary.totalSales.toFixed(2)}`} bold />
      <Row label="Cash Sales" value={`₱${summary.cashSales.toFixed(2)}`} />
      <Row label="GCash Sales" value={`₱${summary.gcashSales.toFixed(2)}`} />
      {summary.cashDenominations ? <Row label="Cash Denominations" value={Object.entries(summary.cashDenominations).filter(([, quantity]) => Number(quantity) > 0).map(([denomination, quantity]) => `${denomination} - ${quantity}`).join(", ") || "No cash denominations recorded"} /> : null}
      <Row label="Total VAT" value={`₱${summary.totalVat.toFixed(2)}`} />
      <Row label="Gross Sales" value={`₱${summary.grossSales.toFixed(2)}`} />
      <Row label="Net Sales (excl. VAT)" value={`₱${summary.netSales.toFixed(2)}`} />
      <div className="border-t border-dashed border-[#e2e8f0] pt-2">
        <Row
          label="Expected Cash on Hand"
          value={`₱${summary.expectedCashOnHand.toFixed(2)}`}
          hint="Beginning balance + this session’s cash POS sales and completed delivery collections; excludes GCash."
        />
        {summary.actualCashCounted !== null ? (
          <Row label="Actual Cash Counted" value={`₱${summary.actualCashCounted.toFixed(2)}`} />
        ) : null}
      </div>
    </div>
  );
}

function Row({
  label,
  value,
  bold,
  hint,
}: {
  label: string;
  value: string;
  bold?: boolean;
  hint?: string;
}) {
  return (
    <div
      className={`flex justify-between ${
        bold ? "text-base font-semibold text-blue-600" : "text-slate-500"
      }`}
    >
      <span>
        {label}
        {hint ? <span className="block text-[10px] text-slate-400">{hint}</span> : null}
      </span>
      <span>{value}</span>
    </div>
  );
}
