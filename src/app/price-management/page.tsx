"use client";

import { useEffect, useState } from "react";
import CurrencyInput from "@/components/CurrencyInput";
import { listProducts, updateProduct } from "@/utils/api-services/productService";
import { getSettings, updateSettings } from "@/utils/api-services/settingsService";
import AdminOnly from "@/components/AdminOnly";
import ConfirmDialog from "@/components/ConfirmDialog";
import DatePicker from "@/components/DatePicker";
import { calculateMarginPct, calculateSellingPrice } from "@/lib/calc";
import { formatDateTimeMDY } from "@/lib/format";

type Product = {
  product_id: number;
  sku: string;
  name: string;
  base_price: number | string | null;
  margin_pct: number | string | null;
  selling_price: number | string | null;
};

type Draft = { base: string; margin: string; selling: string; pricingMode: "margin" | "selling" };

function readPrice(value: unknown): number | null {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

function formatPrice(value: unknown) {
  return new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value || 0));
}

function priceChanged(previous: unknown, next: unknown) {
  return Number(previous) !== Number(next);
}

function PriceManagementPageView() {
  const [products, setProducts] = useState<Product[]>([]);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [error, setError] = useState("");
  const [currentVat, setCurrentVat] = useState("");
  const [vatDraft, setVatDraft] = useState("");
  const [savingVat, setSavingVat] = useState(false);
  const [vatConfirmOpen, setVatConfirmOpen] = useState(false);
  const [vatSuccess, setVatSuccess] = useState("");
  const [loading, setLoading] = useState(true);
  const [priceToSave, setPriceToSave] = useState<Product | null>(null);
  const [savingPrice, setSavingPrice] = useState(false);
  const [activeTab, setActiveTab] = useState<"Pricing" | "Price History">("Pricing");
  const [priceHistory, setPriceHistory] = useState<any[]>([]);
  const [historyFrom, setHistoryFrom] = useState("");
  const [historyTo, setHistoryTo] = useState("");
  const [historySearch, setHistorySearch] = useState("");
  const [historyLoading, setHistoryLoading] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const [productData, settings] = await Promise.all([
        listProducts(),
        getSettings(),
      ]);
      setProducts(Array.isArray(productData)
        ? productData.map((product) => ({
            ...product,
            base_price: readPrice(product.base_price),
            selling_price: readPrice(product.selling_price),
          }))
        : []);
      setCurrentVat(settings.vat_rate || "0");
      setVatDraft(settings.vat_rate || "0");
    } finally {
      setLoading(false);
    }
  }

  function requestSaveVat() {
    const rate = Number(vatDraft);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) { setError("VAT rate must be between 0 and 100%."); return; }
    setError(""); setVatSuccess(""); setVatConfirmOpen(true);
  }

  async function saveVat() {
    const rate = Number(vatDraft);
    setSavingVat(true);
    try {
      const settings = await updateSettings({ vat_rate: String(rate) });
      setCurrentVat(String(settings.vat_rate ?? rate));
      setVatDraft(String(settings.vat_rate ?? rate));
      setVatConfirmOpen(false);
      setVatSuccess(`VAT rate updated from ${currentVat}% to ${String(settings.vat_rate ?? rate)}%.`);
      window.setTimeout(() => setVatSuccess(""), 5000);
    } catch (err) { setError(err instanceof Error ? err.message : "Failed to save VAT rate."); setVatConfirmOpen(false); }
    finally { setSavingVat(false); }
  }

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (activeTab !== "Price History") return;
    const params = new URLSearchParams();
    if (historyFrom) params.set("from", historyFrom);
    if (historyTo) params.set("to", historyTo);
    if (historySearch.trim()) params.set("search", historySearch.trim());
    params.set("tzOffset", String(new Date().getTimezoneOffset()));
    let active = true;
    setHistoryLoading(true);
    fetch(`/api/price-history?${params}`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load price history.");
        return data;
      })
      .then((data) => {
        if (!active) return;
        setPriceHistory(Array.isArray(data.changes) ? data.changes : []);
      })
      .catch((err) => { if (active) setError(err instanceof Error ? err.message : "Could not load price history."); })
      .finally(() => { if (active) setHistoryLoading(false); });
    return () => { active = false; };
  }, [activeTab, historyFrom, historyTo, historySearch]);

  function draftFor(product: Product): Draft {
    const base = readPrice(product.base_price);
    const selling = readPrice(product.selling_price);
    const pending = base === null || selling === null || base <= 0 || selling <= 0;
    return (
      drafts[product.product_id] ?? {
        base: base === null ? "" : String(base),
        margin: String(Number(product.margin_pct) || 0),
        selling: pending || selling === null ? "" : selling.toFixed(2),
        pricingMode: "margin",
      }
    );
  }

  function editSelling(product: Product, selling: string) {
    const draft = draftFor(product);
    const base = Number(draft.base);
    const amount = Number(selling);
    const margin = selling.trim() && Number.isFinite(base) && base > 0 && Number.isFinite(amount)
      ? String(calculateMarginPct(base, amount, Number(currentVat) || 0) ?? 0)
      : draft.margin;
    setDrafts((current) => ({ ...current, [product.product_id]: { ...draft, selling, margin, pricingMode: "selling" } }));
  }

  function editBase(product: Product, base: string) {
    const draft = draftFor(product);
    const baseAmount = Number(base);
    const margin = Number(draft.margin);
    const selling = base.trim() && draft.margin.trim() && Number.isFinite(baseAmount) && Number.isFinite(margin)
      ? calculateSellingPrice(baseAmount, margin, Number(currentVat) || 0).toFixed(2)
      : draft.selling;
    setDrafts((current) => ({ ...current, [product.product_id]: { ...draft, base, selling, pricingMode: "margin" } }));
  }

  function editMargin(product: Product, margin: string) {
    const draft = draftFor(product);
    const base = Number(draft.base);
    const marginAmount = Number(margin);
    const selling = draft.base.trim() && margin.trim() && Number.isFinite(base) && Number.isFinite(marginAmount)
      ? calculateSellingPrice(base, marginAmount, Number(currentVat) || 0).toFixed(2)
      : draft.selling;
    setDrafts((current) => ({ ...current, [product.product_id]: { ...draft, margin, selling, pricingMode: "margin" } }));
  }

  async function savePrice(product: Product) {
    setError("");
    const draft = draftFor(product);
    const base = Number(draft.base);
    const margin = Number(draft.margin);
    const selling = Number(draft.selling);

    if (!draft.base.trim() || !Number.isFinite(base) || base < 0 || !draft.margin.trim() || !Number.isFinite(margin)) {
      setError(`${product.name}: enter a valid unit cost and margin before saving.`);
      return;
    }
    if (!Number.isFinite(selling) || selling <= 0) {
      setError(`${product.name}: selling price must be above ₱0.00.`);
      return;
    }

    setPriceToSave(product);
  }

  async function confirmSavePrice() {
    if (!priceToSave) return;
    const product = priceToSave;
    const draft = draftFor(product);
    const base = Number(draft.base);
    const margin_pct = Number(draft.margin);
    const selling_price = Number(draft.selling);
    if (
      !draft.base.trim() || !Number.isFinite(base) || base < 0 ||
      !draft.margin.trim() || !Number.isFinite(margin_pct) ||
      !draft.selling.trim() || !Number.isFinite(selling_price) || selling_price <= 0
    ) {
      setError(`${product.name}: enter valid unit cost, margin, and selling prices before saving.`);
      setPriceToSave(null);
      return;
    }
    setSavingPrice(true);
    try {
      await updateProduct(product.product_id, draft.pricingMode === "selling"
        ? { base_price: base, selling_price }
        : { base_price: base, margin_pct });
      setDrafts((current) => {
        const next = { ...current };
        delete next[product.product_id];
        return next;
      });
      setPriceToSave(null);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save price");
    } finally {
      setSavingPrice(false);
    }
  }


  return (
    <div className="min-h-screen bg-slate-50 p-6 text-slate-900">
      <div className="mb-6">
        <p className="text-sm uppercase tracking-[0.3em] text-blue-600">
          Price Management
        </p>
        <h1 className="text-3xl font-semibold uppercase">{activeTab}</h1>
        <p className="mt-1 text-sm text-slate-500">
          ADMIN-ONLY · ADJUST MARGINS &amp; UNIT COSTS
        </p>
        <p className="mt-1 text-xs text-slate-500">
          Price changes apply to sales immediately. Existing FIFO unit costs are kept, and Reserve Stock follows the updated margin.
        </p>
      </div>

      <div className="mb-5 flex gap-2 border-b border-[#e2e8f0]">
        {(["Pricing", "Price History"] as const).map((tab) => (
          <button key={tab} type="button" onClick={() => setActiveTab(tab)}
            className={`border-b-2 px-4 py-3 text-sm font-semibold transition ${activeTab === tab ? "border-blue-600 text-blue-700" : "border-transparent text-slate-500 hover:text-slate-700"}`}>
            {tab}
          </button>
        ))}
      </div>

      {activeTab === "Pricing" ? <>

      <div className="mb-4">
        <div className="flex min-h-12 items-center justify-between gap-4 rounded-xl border border-[#e2e8f0] bg-[#ffffff] px-4 py-2">
          <div className="flex items-center gap-3">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              VAT Rate (%)
            </p>
            <input aria-label="VAT Rate (%)" type="number" min="0" max="100" step="0.01" value={vatDraft} onChange={(event) => setVatDraft(event.target.value)} className="w-24 rounded-lg border border-slate-200 px-2 py-1.5 text-right tabular-nums" />
            <span className="text-sm font-semibold text-blue-700">{currentVat}% currently applied</span>
          </div>
          <button type="button" disabled={savingVat || vatDraft === currentVat} onClick={requestSaveVat} className="shrink-0 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">Save VAT</button>
        </div>
        <p className="mt-2 text-xs text-slate-500">The saved rate is shared with POS, Delivery, and future price calculations.</p>
        {vatSuccess ? <p role="status" className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800">{vatSuccess}</p> : null}
      </div>

      {error ? (
        <p className="mb-4 rounded-lg bg-red-50 px-4 py-3 text-sm font-medium text-red-600">
          {error}
        </p>
      ) : null}

      <div className="overflow-x-auto rounded-2xl border border-[#e2e8f0] bg-[#ffffff]">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-[#f1f5f9] text-slate-500">
            <tr>
              <th className="px-4 py-3">Product Code</th>
              <th className="px-4 py-3">Name</th>
              <th className="px-4 py-3">Unit Cost</th>
              <th className="px-4 py-3">Margin %</th>
              <th className="px-4 py-3">Selling Price</th>
              <th className="px-4 py-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                  Loading…
                </td>
              </tr>
            ) : (
              products.map((product) => {
                const draft = draftFor(product);
                const dirty = drafts[product.product_id] !== undefined;
                const base = readPrice(product.base_price);
                const selling = readPrice(product.selling_price);
                const pending = base === null || selling === null || base <= 0 || selling <= 0;
                return (
                  <tr key={product.product_id} className={`border-t border-[#e2e8f0] ${pending ? "bg-amber-50/70" : ""}`}>
                    <td className="px-4 py-3">{product.sku}</td>
                    <td className="px-4 py-3">{product.name}</td>
                    <td className="px-4 py-3">
                      <div className="relative w-28">
                        <span aria-hidden="true" className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-sm text-slate-500">₱</span>
                        <CurrencyInput
                          aria-label={`Unit cost for ${product.name}`}
                          value={draft.base ?? ""}
                          onChange={(value) => editBase(product, value)}
                          className="no-spinner w-full rounded-lg border border-[#e2e8f0] bg-white py-1 pl-5 pr-2 text-right tabular-nums text-slate-900"
                        />
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <input
                        type="number"
                        step="0.01"
                        aria-label={`Margin percentage for ${product.name}`}
                        value={draft.margin ?? ""}
                        onChange={(event) => editMargin(product, event.target.value)}
                        className="no-spinner w-24 rounded-lg border border-[#e2e8f0] bg-white px-2 py-1 text-right tabular-nums text-slate-900"
                      />
                    </td>
                    <td className="px-4 py-3">
                      <div className="relative w-32">
                        <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-sm text-slate-500">
                          ₱
                        </span>
                        <CurrencyInput
                          aria-label={`Selling price for ${product.name}`}
                          placeholder={pending ? "Pending" : "0.00"}
                          value={draft.selling ?? ""}
                          onChange={(value) => editSelling(product, value)}
                          className="no-spinner w-full rounded-lg border border-[#e2e8f0] bg-white py-1 pl-5 pr-2 text-right tabular-nums font-semibold text-slate-900"
                        />
                      </div>
                      {pending ? <span className="mt-1 inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-amber-800">Pricing required</span> : null}
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        disabled={!dirty}
                        onClick={() => savePrice(product)}
                        className="rounded-md border border-[#e2e8f0] px-2 py-1 text-xs text-slate-600 transition hover:border-blue-600 hover:text-blue-700 disabled:opacity-40"
                      >
                        Save
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <ConfirmDialog
        open={vatConfirmOpen}
        title="Apply new VAT rate?"
        message={<p>Save VAT rate from <strong>{currentVat}%</strong> to <strong>{Number(vatDraft)}%</strong>? The new rate will be used by POS, Delivery, and future price calculations.</p>}
        confirmLabel="Apply VAT Rate"
        cancelLabel="Keep Current Rate"
        busy={savingVat}
        onConfirm={saveVat}
        onCancel={() => setVatConfirmOpen(false)}
      />
      <ConfirmDialog
        open={Boolean(priceToSave)}
        title="Save price changes?"
        message={priceToSave ? `Save the updated unit cost and selling prices for ${priceToSave.name}?` : undefined}
        confirmLabel="Save"
        cancelLabel="Cancel"
        busy={savingPrice}
        onConfirm={confirmSavePrice}
        onCancel={() => setPriceToSave(null)}
      />
      </> : <div className="space-y-5">
        <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-[#e2e8f0] bg-white p-4">
          <label className="flex flex-col gap-1 text-xs text-slate-500">Start Date<DatePicker value={historyFrom} onChange={setHistoryFrom} ariaLabel="Start date" /></label>
          <label className="flex flex-col gap-1 text-xs text-slate-500">End Date<DatePicker value={historyTo} onChange={setHistoryTo} ariaLabel="End date" /></label>
          <input type="search" value={historySearch} onChange={(event) => setHistorySearch(event.target.value)} placeholder="Search product name" className="min-w-56 flex-1 rounded-lg border border-[#e2e8f0] px-3 py-2 text-sm" />
          <button type="button" onClick={() => { setHistoryFrom(""); setHistoryTo(""); setHistorySearch(""); }} className="rounded-lg border border-[#e2e8f0] px-3 py-2 text-sm text-slate-600">Clear / All Dates</button>
        </div>
        <div className="overflow-x-auto rounded-2xl border border-[#e2e8f0] bg-white">
          <table className="min-w-full text-left text-sm">
            <thead className="bg-[#f1f5f9] text-slate-500">
              <tr>
                <th className="whitespace-nowrap px-4 py-3">Date / Time</th>
                <th className="px-4 py-3">Product</th>
                <th className="whitespace-nowrap px-4 py-3">Prev. Unit Cost</th>
                <th className="whitespace-nowrap px-4 py-3">Prev. Margin %</th>
                <th className="whitespace-nowrap px-4 py-3">Prev. Selling Price</th>
                <th className="whitespace-nowrap px-4 py-3">New Unit Cost</th>
                <th className="whitespace-nowrap px-4 py-3">New Margin %</th>
                <th className="whitespace-nowrap px-4 py-3">New Selling Price</th>
                <th className="whitespace-nowrap px-4 py-3">Source / Context</th>
                <th className="whitespace-nowrap px-4 py-3">Changed By</th>
              </tr>
            </thead>
            <tbody>
              {historyLoading ? <tr><td colSpan={10} className="px-4 py-8 text-center text-slate-500">Loading price history...</td></tr> : null}
              {!historyLoading && priceHistory.length === 0 ? <tr><td colSpan={10} className="px-4 py-8 text-center text-slate-500">No price changes match the selected filters.</td></tr> : null}
              {priceHistory.map((entry) => {
                const baseChanged = priceChanged(entry.previous_base_price, entry.new_base_price);
                const marginChanged = priceChanged(entry.previous_margin_pct, entry.new_margin_pct);
                const sellingChanged = priceChanged(entry.previous_selling_price, entry.new_selling_price);
                const changedClass = "font-semibold text-blue-700";
                return (
                  <tr key={entry.history_id} className="border-t border-[#e2e8f0]">
                    <td className="whitespace-nowrap px-4 py-3">{formatDateTimeMDY(entry.changed_at)}</td>
                    <td className="px-4 py-3">{entry.product.name}</td>
                    <td className={`whitespace-nowrap px-4 py-3 ${baseChanged ? "text-slate-500" : "text-slate-700"}`}>{formatPrice(entry.previous_base_price)}</td>
                    <td className={`whitespace-nowrap px-4 py-3 ${marginChanged ? "text-slate-500" : "text-slate-700"}`}>{Number(entry.previous_margin_pct).toFixed(2)}%</td>
                    <td className={`whitespace-nowrap px-4 py-3 ${sellingChanged ? "text-slate-500" : "text-slate-700"}`}>{formatPrice(entry.previous_selling_price)}</td>
                    <td className={`whitespace-nowrap px-4 py-3 ${baseChanged ? changedClass : "text-slate-700"}`}>{formatPrice(entry.new_base_price)}</td>
                    <td className={`whitespace-nowrap px-4 py-3 ${marginChanged ? changedClass : "text-slate-700"}`}>{Number(entry.new_margin_pct).toFixed(2)}%</td>
                    <td className={`whitespace-nowrap px-4 py-3 ${sellingChanged ? changedClass : "text-slate-700"}`}>{formatPrice(entry.new_selling_price)}</td>
                    <td className="px-4 py-3"><div>{entry.source || "Price Management"}</div>{entry.context ? <div className="text-xs text-slate-500">{entry.context}</div> : null}</td>
                    <td className="px-4 py-3"><div>{entry.changedBy?.full_name || "Unknown"} ({entry.changed_by_role === "admin" ? "Admin" : "Cashier"})</div>{entry.authorizedBy ? <div className="text-xs text-slate-500">Authorized by {entry.authorizedBy.full_name} (Admin)</div> : null}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>}
    </div>
  );
}

export default function PriceManagementPage() {
  return (
    <AdminOnly>
      <PriceManagementPageView />
    </AdminOnly>
  );
}
