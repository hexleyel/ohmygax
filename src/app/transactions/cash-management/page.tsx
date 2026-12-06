"use client";

import { useEffect, useState } from "react";
import CurrencyInput from "@/components/CurrencyInput";
import { useRouter } from "next/navigation";
import { useSession } from "@/context/SessionContext";
import Link from "next/link";
import { formatDateMDY, formatDateTimeMDY } from "@/lib/format";
import ConfirmDialog from "@/components/ConfirmDialog";
import {
  closeCashSession,
  getCashSessionStatus,
  openCashSession,
} from "@/utils/api-services/cashSessionService";

type CashSession = {
  session_id: number;
  beginning_balance: number;
  opened_at: string;
  status: string;
};

type Transaction = {
  transaction_id: number;
  payment_method: string;
  total_amount: number;
  cash_received: number | null;
  change_amount: number | null;
};
type DailyLock = { date: string; sessionId: number; report: Record<string, unknown> | null } | null;

const CASH_DENOMINATIONS = [1000, 500, 200, 100, 50, 20, 10, 5, 1, 0.01];
type DenominationCounts = Record<number, string>;

function emptyDenominations(): DenominationCounts {
  return Object.fromEntries(CASH_DENOMINATIONS.map((denomination) => [denomination, ""]));
}

function denominationTotal(counts: DenominationCounts) {
  const totalCents = CASH_DENOMINATIONS.reduce(
    (cents, denomination) => cents + Math.round(denomination * 100) * (Number(counts[denomination]) || 0),
    0,
  );
  return totalCents / 100;
}

function hasValidDenominationEntry(counts: DenominationCounts) {
  const enteredQuantities = CASH_DENOMINATIONS
    .map((denomination) => counts[denomination].trim())
    .filter((quantity) => quantity !== "");
  return enteredQuantities.length > 0 && enteredQuantities.every(
    (quantity) => Number.isInteger(Number(quantity)) && Number(quantity) >= 0,
  );
}

function pesoMoney(value: number) {
  return new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value || 0));
}

function DenominationCounter({
  counts,
  onChange,
}: {
  counts: DenominationCounts;
  onChange: (denomination: number, quantity: string) => void;
}) {
  return (
    <div className="grid w-full grid-cols-3 gap-3">
      {CASH_DENOMINATIONS.map((denomination) => (
        <label key={denomination} className="rounded-lg border border-[#e2e8f0] p-3">
          <span className="mb-1 block text-sm font-semibold">₱{denomination}</span>
          <span className="sr-only">Quantity of ₱{denomination} notes or coins</span>
          <input
            type="number"
            min="0"
            step="1"
            inputMode="numeric"
            placeholder="Qty"
            aria-label={`Quantity of ₱${denomination} notes or coins`}
            className="no-spinner w-full rounded-lg border border-[#e2e8f0] bg-[#f1f5f9] px-3 py-2"
            value={counts[denomination]}
            onChange={(event) => {
              const value = event.target.value;
              onChange(denomination, value === "" ? "" : String(Math.max(0, Math.floor(Number(value) || 0))));
            }}
          />
          <span className="mt-2 block text-xs font-medium tabular-nums text-slate-500">
            Sub-Total: {pesoMoney(Math.round(denomination * 100) * (Number(counts[denomination]) || 0) / 100)}
          </span>
        </label>
      ))}
    </div>
  );
}

export default function CashManagementPage() {
  const { user } = useSession();
  const router = useRouter();
  const [openSession, setOpenSession] = useState<CashSession | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [dailyLock, setDailyLock] = useState<DailyLock>(null);
  const [shiftOpenedToday, setShiftOpenedToday] = useState(false);
  const [beginningBalanceInput, setBeginningBalanceInput] = useState("3000.00");
  const [countedDenominations, setCountedDenominations] = useState<DenominationCounts>(emptyDenominations);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [closing, setClosing] = useState(false);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const data = await getCashSessionStatus();
      setOpenSession((data.openSession ?? data.session ?? null) as CashSession | null);
      setTransactions(Array.isArray(data.transactions) ? data.transactions as Transaction[] : []);
      setDailyLock((data.dailyLock ?? null) as DailyLock);
      setShiftOpenedToday(Boolean(data.shiftOpenedToday));
    } catch (err) {
      setOpenSession(null);
      setTransactions([]);
      setDailyLock(null);
      setShiftOpenedToday(false);
      setError(err instanceof Error ? err.message : "Failed to load cash session.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function handleOpen(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setConfirmOpen(true);
  }

  async function confirmOpenShift() {
    setError("");
    setOpening(true);
    try {
      await openCashSession(Number(beginningBalanceInput));
      setBeginningBalanceInput("3000.00");
      setConfirmOpen(false);
      await load();
      if (user?.role?.toLowerCase() === "cashier") {
        router.push("/transactions/pos");
        router.refresh();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to open shift");
      setConfirmOpen(false);
    } finally {
      setOpening(false);
    }
  }

  async function handleClose(e: React.FormEvent) {
    e.preventDefault();
    if (!hasValidDenominationEntry(countedDenominations)) {
      setError("Enter a whole-number quantity for at least one denomination. Blank fields count as 0.");
      return;
    }
    setError("");
    setConfirmClose(true);
  }

  async function confirmCloseShift() {
    if (!hasValidDenominationEntry(countedDenominations)) {
      setError("Enter a whole-number quantity for at least one denomination. Blank fields count as 0.");
      setConfirmClose(false);
      return;
    }
    setError("");
    setClosing(true);
    try {
      await closeCashSession(
        denominationTotal(countedDenominations),
        Object.fromEntries(CASH_DENOMINATIONS.map((denomination) => [denomination.toString(), Number(countedDenominations[denomination]) || 0])),
      );
      setCountedDenominations(emptyDenominations());
      setConfirmClose(false);
      router.replace("/transactions/xz-reports");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to close shift");
      setConfirmClose(false);
    } finally {
      setClosing(false);
    }
  }

  const totalAmount = transactions.reduce((sum, t) => sum + Number(t.total_amount), 0);
  const totalCashReceived = transactions.reduce(
    (sum, t) => sum + Number(t.cash_received || 0),
    0,
  );
  const cashSales = transactions.reduce(
    (sum, transaction) => sum + (transaction.payment_method === "cash" ? Number(transaction.total_amount) : 0),
    0,
  );
  const beginningBalance = Number(openSession?.beginning_balance || 0);
  const expectedCash = Math.round((beginningBalance + cashSales) * 100) / 100;
  const actualCashCounted = denominationTotal(countedDenominations);
  const variance = Math.round((actualCashCounted - expectedCash) * 100) / 100;
  const varianceText = variance < 0
    ? `-${pesoMoney(Math.abs(variance))}`
    : `${variance > 0 ? "+" : ""}${pesoMoney(variance)}`;
  const sessionDateTime = openSession?.opened_at
    ? formatDateTimeMDY(openSession.opened_at)
    : formatDateTimeMDY(new Date());

  function printSummary() {
    const printNode = document.getElementById("cash-session-print");
    if (!printNode?.isConnected) return;
    requestAnimationFrame(() => window.print());
  }

  return (
    <>
    <div className="min-h-screen bg-slate-50 p-6 text-slate-900 print:hidden">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm uppercase tracking-[0.3em] text-blue-600">Transactions</p>
          <h1 className="text-3xl font-semibold uppercase">Cash Management</h1>
          <p className="mt-1 text-sm text-slate-500">
            SESSION: {formatDateMDY(new Date())} · {user?.full_name}
          </p>
        </div>
        <span
          className={`rounded-full px-3 py-1 text-xs font-semibold uppercase ${
            openSession
              ? "bg-emerald-500/15 text-emerald-700"
              : "bg-slate-500/15 text-slate-500"
          }`}
        >
          {openSession ? "Shift Open" : "Shift Closed"}
        </span>
      </div>

      {loading ? (
        <p className="text-slate-500">Loading…</p>
      ) : (
        <>
          <div className="mb-6 rounded-2xl border border-[#e2e8f0] bg-[#ffffff] p-5">
            {dailyLock ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-900">
                <p className="font-semibold">You have already generated your X-Report for today ({formatDateMDY(dailyLock.date)}).</p>
                <p className="mt-1 text-sm">Your shifts and transactions are locked until tomorrow. Your X-Report remains available to view, sign, and print.</p>
                <Link href="/transactions/xz-reports" className="mt-3 inline-flex rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">View X-Report</Link>
              </div>
            ) : openSession ? (
              <form onSubmit={handleClose} className="space-y-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-xl bg-slate-50 p-3">
                    <p className="text-xs font-medium text-slate-500">Expected Cash</p>
                    <p className="mt-1 text-lg font-bold tabular-nums text-slate-900">{pesoMoney(expectedCash)}</p>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3">
                    <p className="text-xs font-medium text-slate-500">Actual Cash Counted</p>
                    <p className="mt-1 text-lg font-bold tabular-nums text-slate-900">{pesoMoney(actualCashCounted)}</p>
                  </div>
                  <div className={`rounded-xl p-3 ${Math.abs(variance) < 0.005 ? "bg-emerald-50" : "bg-amber-50"}`}>
                    <p className="text-xs font-medium text-slate-500">Variance</p>
                    <p className={`mt-1 text-lg font-bold tabular-nums ${Math.abs(variance) < 0.005 ? "text-emerald-700" : "text-amber-700"}`}>{varianceText}</p>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-3">
                    <p className="text-xs font-medium text-slate-500">Beginning Balance</p>
                    <p className="mt-1 text-lg font-bold tabular-nums text-slate-900">{pesoMoney(beginningBalance)}</p>
                  </div>
                </div>
                <p className="text-sm font-medium text-slate-600">Count cash by denomination</p>
                <DenominationCounter
                  counts={countedDenominations}
                  onChange={(denomination, quantity) => setCountedDenominations((counts) => ({ ...counts, [denomination]: quantity }))}
                />
                <p className="text-xs text-slate-500">Leave denominations you didn&apos;t count blank; blank fields count as 0. Enter a quantity in at least one field to close the shift.</p>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#e2e8f0] pt-4">
                  <button type="button" onClick={printSummary} className="rounded-lg border border-slate-200 px-4 py-2 font-semibold text-slate-700 transition hover:bg-slate-50">Print Summary</button>
                  <div className="flex flex-wrap items-center justify-end gap-3">
                    <span className={`text-sm font-semibold tabular-nums ${Math.abs(variance) < 0.005 ? "text-emerald-700" : "text-amber-700"}`}>Variance before: {varianceText}</span>
                    <button className="rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white transition hover:bg-blue-700">Confirm and Close Shift</button>
                  </div>
                </div>
              </form>
            ) : shiftOpenedToday ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-slate-700">
                <p className="font-semibold">Your shift is closed for today.</p>
                <p className="mt-1 text-sm">Only one shift may be opened per business day. You can review or generate today&apos;s X-Report.</p>
                <Link href="/transactions/xz-reports" className="mt-3 inline-flex rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">View X &amp; Z Reports</Link>
              </div>
            ) : (
              <form onSubmit={handleOpen} className="space-y-4">
                <label className="block max-w-md">
                  <span className="mb-2 block text-sm font-medium text-slate-600">Beginning Balance</span>
                  <div className="relative">
                    <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">₱</span>
                    <CurrencyInput
                      required
                      inputMode="decimal"
                      aria-label="Beginning Balance"
                      className="[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none w-full rounded-lg border border-[#e2e8f0] bg-slate-100 py-3 pl-8 pr-4 text-right text-lg tabular-nums outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                      value={beginningBalanceInput}
                      onChange={setBeginningBalanceInput}
                    />
                  </div>
                </label>
                <div className="flex justify-end border-t border-[#e2e8f0] pt-4">
                  <button className="rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white transition hover:bg-blue-700">
                    Open Shift
                  </button>
                </div>
              </form>
            )}
            {error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}
          </div>

          <div className="overflow-x-auto rounded-2xl border border-[#e2e8f0] bg-[#ffffff]">
            <p className="border-b border-[#e2e8f0] px-4 py-4 text-xs font-semibold uppercase tracking-wider text-slate-500">
              Shift Transactions · Session #{openSession?.session_id ?? "—"}
            </p>
            <table className="min-w-full text-left text-sm">
              <thead className="bg-[#f1f5f9] text-slate-500">
                <tr>
                  <th className="px-4 py-3">Transaction #</th>
                  <th className="px-4 py-3">Amount</th>
                  <th className="px-4 py-3">Cash Received</th>
                  <th className="px-4 py-3">Change</th>
                </tr>
              </thead>
              <tbody>
                {transactions.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                      No transactions yet today.
                    </td>
                  </tr>
                ) : (
                  transactions.map((t) => (
                    <tr key={t.transaction_id} className="border-t border-[#e2e8f0]">
                      <td className="px-4 py-3 text-blue-600">#{t.transaction_id}</td>
                      <td className="px-4 py-3">₱{Number(t.total_amount).toFixed(2)}</td>
                      <td className="px-4 py-3">
                        {t.cash_received !== null ? `₱${Number(t.cash_received).toFixed(2)}` : "—"}
                      </td>
                      <td className="px-4 py-3">
                        {t.change_amount !== null ? `₱${Number(t.change_amount).toFixed(2)}` : "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              {transactions.length > 0 ? (
                <tfoot>
                  <tr className="border-t border-[#e2e8f0] font-semibold">
                    <td className="px-4 py-3">TOTALS</td>
                    <td className="px-4 py-3">₱{totalAmount.toFixed(2)}</td>
                    <td className="px-4 py-3">₱{totalCashReceived.toFixed(2)}</td>
                    <td className="px-4 py-3" />
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </div>
        </>
      )}

      <ConfirmDialog
        open={confirmOpen}
        title="Open Cash Shift?"
        message={
          <span>
            Beginning Balance:{" "}
            <strong className="text-slate-900">
              {pesoMoney(Number(beginningBalanceInput) || 0)}
            </strong>
          </span>
        }
        confirmLabel="Yes"
        cancelLabel="Cancel"
        busy={opening}
        onConfirm={confirmOpenShift}
        onCancel={() => setConfirmOpen(false)}
      />

      <ConfirmDialog
        open={confirmClose}
        title="Close Cash Shift?"
        message={
          <span>
            This ends the current shift and locks today&apos;s totals. Counted cash:{" "}
            <strong className="text-slate-900">
              {pesoMoney(denominationTotal(countedDenominations))}
            </strong>
          </span>
        }
        confirmLabel="Yes, close shift"
        cancelLabel="Go back"
        tone="danger"
        busy={closing}
        onConfirm={confirmCloseShift}
        onCancel={() => setConfirmClose(false)}
      />
    </div>
    <div id="cash-session-print" className="hidden" aria-hidden="true">
      <header className="mb-6 border-b-2 border-black pb-4">
        <h1 className="text-2xl font-bold">OHMYGAS - Island Gas LPG Store</h1>
        <p className="mt-2 text-sm">Cash Shift Reconciliation Summary</p>
        <div className="mt-2 grid grid-cols-2 gap-2 text-sm">
          <p>Session Date/Time: {sessionDateTime}</p>
          <p>Shift Operator/Admin: {user?.full_name || "—"}</p>
          <p>Shift Status: {openSession ? "Open" : "Closed"}</p>
          <p>Session ID: {openSession?.session_id ?? "—"}</p>
        </div>
      </header>

      <section className="mb-6">
        <h2 className="mb-3 text-lg font-bold">Shift Reconciliation</h2>
        <div className="grid grid-cols-4 gap-3">
          <PrintMetric label="Beginning Balance" value={pesoMoney(beginningBalance)} />
          <PrintMetric label="Expected Cash (Beginning Balance + Shift Cash Sales / Collections)" value={pesoMoney(expectedCash)} />
          <PrintMetric label="Actual Cash Counted" value={pesoMoney(actualCashCounted)} />
          <PrintMetric label="Variance" value={varianceText} />
        </div>
      </section>

      <section className="mb-6">
        <h2 className="mb-3 text-lg font-bold">Cash Breakdown</h2>
        <table className="w-full border-collapse text-sm">
          <thead><tr className="border-b border-black text-left"><th className="py-2">Denomination</th><th className="py-2 text-right">Quantity</th><th className="py-2 text-right">Sub-Total</th></tr></thead>
          <tbody>
            {CASH_DENOMINATIONS.map((denomination) => (
              <tr key={denomination} className="border-b border-slate-300">
                <td className="py-1.5">{pesoMoney(denomination)}</td>
                <td className="py-1.5 text-right tabular-nums">{Number(countedDenominations[denomination]) || 0}</td>
                <td className="py-1.5 text-right tabular-nums">{pesoMoney(denomination * (Number(countedDenominations[denomination]) || 0))}</td>
              </tr>
            ))}
            <tr className="border-t-2 border-black font-bold"><td className="py-2">Total Cash Counted</td><td /><td className="py-2 text-right">{pesoMoney(actualCashCounted)}</td></tr>
          </tbody>
        </table>
      </section>

      <section>
        <h2 className="mb-3 text-lg font-bold">Shift Transactions</h2>
        <table className="w-full border-collapse text-sm">
          <thead><tr className="border-b border-black text-left"><th className="py-2">Transaction #</th><th className="py-2">Method</th><th className="py-2 text-right">Amount</th><th className="py-2 text-right">Cash Received</th><th className="py-2 text-right">Change</th></tr></thead>
          <tbody>
            {transactions.length === 0 ? <tr><td colSpan={5} className="py-4 text-center">No transactions recorded.</td></tr> : transactions.map((transaction) => (
              <tr key={transaction.transaction_id} className="border-b border-slate-300">
                <td className="py-1.5">#{transaction.transaction_id}</td><td className="py-1.5">{transaction.payment_method}</td>
                <td className="py-1.5 text-right tabular-nums">{pesoMoney(transaction.total_amount)}</td>
                <td className="py-1.5 text-right tabular-nums">{transaction.cash_received === null ? "—" : pesoMoney(transaction.cash_received)}</td>
                <td className="py-1.5 text-right tabular-nums">{transaction.change_amount === null ? "—" : pesoMoney(transaction.change_amount)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr className="border-t-2 border-black font-bold"><td className="py-2" colSpan={2}>TOTALS</td><td className="py-2 text-right">{pesoMoney(totalAmount)}</td><td className="py-2 text-right">{pesoMoney(totalCashReceived)}</td><td /></tr></tfoot>
        </table>
      </section>
    </div>
    <style jsx global>{`
      @page { margin: 12mm; }
      @media print {
        body * { visibility: hidden !important; }
        #cash-session-print, #cash-session-print * { visibility: visible !important; }
        #cash-session-print {
          display: block !important;
          position: absolute !important;
          inset: 0 auto auto 0 !important;
          width: 100% !important;
          padding: 0 !important;
          color: #000 !important;
          background: #fff !important;
          font-family: Arial, sans-serif !important;
        }
      }
    `}</style>
    </>
  );
}

function PrintMetric({ label, value }: { label: string; value: string }) {
  return <div className="border border-black p-3"><p className="text-xs">{label}</p><p className="mt-1 text-base font-bold tabular-nums">{value}</p></div>;
}
