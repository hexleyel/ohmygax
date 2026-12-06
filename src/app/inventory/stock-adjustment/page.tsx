"use client";

import { useEffect, useState } from "react";
import { listProducts } from "@/utils/api-services/productService";
import { adjustStock } from "@/utils/api-services/inventoryService";
import AdminOnly from "@/components/AdminOnly";
import ConfirmDialog from "@/components/ConfirmDialog";
import { formatDateTimeMDY } from "@/lib/format";

type StockTier = "new" | "old";
type AdjustmentMode = "DEDUCT" | "ADD";
type AdjustmentReason = { reason_id: number; code: string; name: string; direction: string; status: string };

type Product = {
  product_id: number;
  sku: string;
  name: string;
  uom: string;
  stock_qty: number;
  new_stock_qty: number;
  old_stock_qty: number;
  min_stock: number;
};

type AdjustmentHistoryEntry = {
  log_id: number;
  product_name: string;
  sku: string;
  uom: string;
  stock_tier: string;
  adjustment: number;
  reason: string;
  created_at: string;
};

function StockAdjustmentPageView() {
  const [products, setProducts] = useState<Product[]>([]);
  const [selected, setSelected] = useState<{ product: Product; tier: StockTier } | null>(null);
  const [adjustment, setAdjustment] = useState("");
  const [mode, setMode] = useState<AdjustmentMode>("DEDUCT");
  const [reason, setReason] = useState("");
  const [adjustmentReasons, setAdjustmentReasons] = useState<AdjustmentReason[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<AdjustmentHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [deductionConfirmOpen, setDeductionConfirmOpen] = useState(false);
  const [fifoSyncing, setFifoSyncing] = useState(false);

  async function load() {
    const data = await listProducts();
    setProducts(data);
  }

  useEffect(() => {
    load();
    fetch("/api/stock-adjustment-reasons?status=ACTIVE").then((response) => response.json()).then((rows) => {
      if (Array.isArray(rows)) setAdjustmentReasons(rows.filter((row: AdjustmentReason) => row.status === "ACTIVE"));
    }).catch(() => setAdjustmentReasons([]));
  }, []);

  function openAdjustment(product: Product) {
    setError("");
    setAdjustment("");
    setMode("DEDUCT");
    setReason("");
    setSelected({ product, tier: "new" });
  }

  async function openHistory() {
    setHistoryOpen(true);
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const response = await fetch("/api/inventory/adjustments");
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Failed to load adjustment history.");
      setHistory(data);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : "Failed to load adjustment history.");
    } finally {
      setHistoryLoading(false);
    }
  }

  async function syncFifoLayers() {
    setError("");
    setMessage("");
    setFifoSyncing(true);
    try {
      const response = await fetch("/api/inventory/reconcile-fifo", { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Failed to reconcile FIFO layers.");
      const added = Number(data.reserveLayersAdded || 0) + Number(data.currentLayersAdded || 0);
      const mismatchCount = Array.isArray(data.mismatches) ? data.mismatches.length : 0;
      setMessage(added > 0
        ? `Created ${data.reserveLayersAdded || 0} Reserve and ${data.currentLayersAdded || 0} Current opening FIFO units across the catalog.`
        : mismatchCount > 0 ? "No missing layers were added; some over-counted FIFO ledgers need review." : "FIFO batch layers are already reconciled with product stock.");
      if (mismatchCount > 0) {
        const first = data.mismatches[0];
        setError(`${data.mismatches.length} product(s) have FIFO batches above stock totals and were not changed. ${first.name}: ${first.error}`);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reconcile FIFO layers.");
    } finally {
      setFifoSyncing(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    setError("");
    if (!Number.isInteger(Number(adjustment)) || Number(adjustment) <= 0) {
      setError("Enter a positive whole-number quantity.");
      return;
    }
    const available = selected.tier === "new" ? selected.product.new_stock_qty : selected.product.old_stock_qty;
    if (mode === "DEDUCT" && Number(adjustment) > available) {
      setError(`Deduction cannot exceed the selected tier's available quantity (${available}).`);
      return;
    }
    if (!reason.trim()) {
      setError("A reason is required for this adjustment.");
      return;
    }
    setDeductionConfirmOpen(true);
  }

  async function confirmAdjustment() {
    if (!selected) return;
    setDeductionConfirmOpen(false);
    setError("");
    setMessage("");
    setSubmitting(true);
    try {
      await adjustStock(selected.product.product_id, Number(adjustment), reason.trim(), selected.tier, mode);
      setMessage("Stock adjusted.");
      setSelected(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to adjust stock");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 p-6 text-slate-900">
      <div className="mb-6">
        <p className="text-sm uppercase tracking-[0.3em] text-blue-600">Inventory</p>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-semibold uppercase">Stock Adjustment</h1>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void syncFifoLayers()} disabled={fifoSyncing} className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700 transition hover:bg-blue-100 disabled:opacity-50">
              {fifoSyncing ? "Syncing FIFO Layers…" : "Sync FIFO Layers"}
            </button>
            <button
              type="button"
              onClick={openHistory}
              className="rounded-lg border border-[#cbd5e1] bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              View Adjustments
            </button>
          </div>
        </div>
      </div>

      {message ? (
        <p className="mb-4 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{message}</p>
      ) : null}

      <div className="overflow-x-auto rounded-2xl border border-[#e2e8f0] bg-white">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-[#f1f5f9] text-slate-500">
            <tr>
              <th className="px-4 py-3">Product</th>
              <th className="px-4 py-3 text-center">Current Stock</th>
              <th className="px-4 py-3 text-center">Reserve Stock</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {products.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                  No products found.
                </td>
              </tr>
            ) : products.map((product) => {
              return (
                <tr key={product.product_id} className="border-b border-[#e2e8f0] last:border-0">
                  <td className="px-4 py-3">
                    <p className="font-medium">{product.name}</p>
                    <p className="text-sm text-slate-500">{product.sku}</p>
                  </td>
                  <td className="px-4 py-3 text-center font-normal tabular-nums">
                    {product.old_stock_qty}
                  </td>
                  <td className="px-4 py-3 text-center font-normal tabular-nums">
                    {product.new_stock_qty}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => openAdjustment(product)}
                      className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700"
                    >
                      Adjust
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {selected ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-slate-900/50 p-4">
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="adjustment-title"
            onSubmit={handleSubmit}
            className="my-8 w-full max-w-md rounded-2xl bg-white p-6 shadow-xl"
          >
            <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">Stock Adjustment</p>
            <h2 id="adjustment-title" className="mb-4 text-xl font-semibold">
              {selected.product.name}
            </h2>
            <p className="mb-4 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">
              {selected.tier === "new" ? "Reserve Stock" : "Current Stock"} · Current quantity {" "}
              {selected.tier === "new" ? selected.product.new_stock_qty : selected.product.old_stock_qty}{" "}
              {selected.product.uom.toUpperCase()}
            </p>

            <fieldset className="mb-4">
              <legend className="mb-2 block text-sm text-slate-500">Stock type</legend>
              <div className="flex flex-wrap gap-4">
                <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                  <input type="radio" name="stockType" value="old" checked={selected.tier === "old"} onChange={() => setSelected((current) => current ? { ...current, tier: "old" } : current)} />
                  Current Stock
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                  <input type="radio" name="stockType" value="new" checked={selected.tier === "new"} onChange={() => setSelected((current) => current ? { ...current, tier: "new" } : current)} />
                  Reserve Stock
                </label>
              </div>
            </fieldset>

            <fieldset className="mb-4">
              <legend className="mb-2 block text-sm text-slate-500">Adjustment mode</legend>
              <div className="flex flex-wrap gap-4">
                <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                  <input type="radio" name="adjustmentMode" value="DEDUCT" checked={mode === "DEDUCT"} onChange={() => setMode("DEDUCT")} />
                  Deduct (-)
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                  <input type="radio" name="adjustmentMode" value="ADD" checked={mode === "ADD"} onChange={() => setMode("ADD")} />
                  Add (+)
                </label>
              </div>
            </fieldset>

            <label htmlFor="adjustment-quantity" className="mb-1 block text-sm text-slate-500">
              Quantity to {mode === "ADD" ? "Add" : "Deduct"}
            </label>
            <input
              id="adjustment-quantity"
              type="number"
              min="1"
              step={1}
              value={adjustment}
              placeholder="0"
              onChange={(e) => setAdjustment(e.target.value)}
              className="mb-4 w-full [appearance:textfield] rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            />

            <label className="mb-1 block text-sm text-slate-500">Reason (required)</label>
            <select value={adjustmentReasons.some((item) => item.name === reason) ? reason : ""} onChange={(event) => setReason(event.target.value)} className="mb-2 w-full rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-sm">
              <option value="">{adjustmentReasons.length ? "Choose a preset (optional)" : "No preset reasons available"}</option>
              {adjustmentReasons.map((item) => <option key={item.reason_id} value={item.name}>{item.name}</option>)}
            </select>
            <textarea required value={reason} onChange={(event) => setReason(event.target.value)} className="mb-4 w-full rounded-lg border border-[#e2e8f0] bg-white px-3 py-2" rows={2} placeholder="Choose a preset or enter a reason" />

            {error ? <p className="mb-3 text-sm text-red-600">{error}</p> : null}

            <div className="flex gap-2">
              <button
                disabled={submitting}
                className="flex-1 rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white transition hover:bg-blue-700 disabled:opacity-60"
              >
                {submitting ? "Applying…" : "Apply Adjustment"}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setSelected(null)}
                className="rounded-lg border border-[#e2e8f0] px-4 py-2 text-sm text-slate-600"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {historyOpen ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="adjustment-history-title"
            className="max-h-[85vh] w-full max-w-5xl overflow-hidden rounded-2xl bg-white shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">Inventory</p>
                <h2 id="adjustment-history-title" className="text-xl font-semibold">Adjustment History</h2>
              </div>
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-600 hover:bg-slate-50"
              >
                Close
              </button>
            </div>
            <div className="max-h-[calc(85vh-5rem)] overflow-auto p-4">
              {historyLoading ? <p className="p-6 text-center text-sm text-slate-500">Loading adjustments…</p> : null}
              {historyError ? <p className="p-4 text-sm text-red-600">{historyError}</p> : null}
              {!historyLoading && !historyError ? (
                <div className="overflow-x-auto">
                  <table className="min-w-full text-left text-sm">
                    <thead className="bg-slate-100 text-xs uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Product</th>
                        <th className="px-4 py-3">Stock Tier</th>
                        <th className="px-4 py-3 text-right">Adjustment</th>
                        <th className="px-4 py-3">Reason</th>
                        <th className="px-4 py-3">Date / Time</th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.length === 0 ? (
                        <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">No adjustments recorded.</td></tr>
                      ) : history.map((entry) => (
                        <tr key={entry.log_id} className="border-t border-slate-200">
                          <td className="px-4 py-3">
                            <p className="font-medium">{entry.product_name}</p>
                            <p className="text-xs text-slate-500">{entry.sku}</p>
                          </td>
                          <td className="px-4 py-3">{entry.stock_tier}</td>
                          <td className="px-4 py-3 text-right font-semibold tabular-nums">
                            {entry.adjustment > 0 ? "+" : ""}{entry.adjustment} {entry.uom.toUpperCase()}
                          </td>
                          <td className="px-4 py-3">{entry.reason}</td>
                          <td className="whitespace-nowrap px-4 py-3">{formatDateTimeMDY(entry.created_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          </section>
        </div>
      ) : null}

      <ConfirmDialog
        open={deductionConfirmOpen && Boolean(selected)}
        title={`Confirm Stock ${mode === "ADD" ? "Addition" : "Deduction"}`}
        message={selected ? `Are you sure you want to ${mode === "ADD" ? "add" : "deduct"} ${Number(adjustment)} ${selected.product.uom.toUpperCase()} ${mode === "ADD" ? "to" : "from"} ${selected.product.name} (${selected.tier === "new" ? "Reserve Stock" : "Current Stock"})?` : null}
        confirmLabel="Apply Adjustment"
        cancelLabel="Cancel"
        busy={submitting}
        onConfirm={confirmAdjustment}
        onCancel={() => setDeductionConfirmOpen(false)}
      />

    </div>
  );
}

export default function StockAdjustmentPage() {
  return (
    <AdminOnly>
      <StockAdjustmentPageView />
    </AdminOnly>
  );
}
