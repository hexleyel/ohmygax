"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { listProducts, updateProduct } from "@/utils/api-services/productService";
import { getSettings } from "@/utils/api-services/settingsService";
import AdminOnly from "@/components/AdminOnly";
import ConfirmDialog from "@/components/ConfirmDialog";
import { calculateMarginPct, calculateSellingPrice } from "@/lib/calc";

type Product = {
  product_id: number;
  sku: string;
  name: string;
  base_price: number | string | null;
  selling_price: number | string | null;
};

type Draft = { base: string; margin: string; selling: string; pricingMode: "margin" | "selling" };

function readPrice(value: unknown): number | null {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

function PriceManagementPageView() {
  const [products, setProducts] = useState<Product[]>([]);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [error, setError] = useState("");
  const [currentVat, setCurrentVat] = useState("");
  const [loading, setLoading] = useState(true);
  const [priceToSave, setPriceToSave] = useState<Product | null>(null);
  const [savingPrice, setSavingPrice] = useState(false);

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
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function draftFor(product: Product): Draft {
    const base = readPrice(product.base_price);
    const selling = readPrice(product.selling_price);
    const pending = base === null || selling === null || base <= 0 || selling <= 0;
    return (
      drafts[product.product_id] ?? {
        base: base === null ? "" : String(base),
        margin: String(pending ? 0 : calculateMarginPct(base, selling) ?? 0),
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
      ? String(calculateMarginPct(base, amount) ?? 0)
      : draft.margin;
    setDrafts((current) => ({ ...current, [product.product_id]: { ...draft, selling, margin, pricingMode: "selling" } }));
  }

  function editBase(product: Product, base: string) {
    const draft = draftFor(product);
    const baseAmount = Number(base);
    const margin = Number(draft.margin);
    const selling = base.trim() && draft.margin.trim() && Number.isFinite(baseAmount) && Number.isFinite(margin)
      ? calculateSellingPrice(baseAmount, margin).toFixed(2)
      : draft.selling;
    setDrafts((current) => ({ ...current, [product.product_id]: { ...draft, base, selling, pricingMode: "margin" } }));
  }

  function editMargin(product: Product, margin: string) {
    const draft = draftFor(product);
    const base = Number(draft.base);
    const marginAmount = Number(margin);
    const selling = draft.base.trim() && margin.trim() && Number.isFinite(base) && Number.isFinite(marginAmount)
      ? calculateSellingPrice(base, marginAmount).toFixed(2)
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
      setError(`${product.name}: enter a valid base price and margin before saving.`);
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
      setError(`${product.name}: enter valid base, margin, and selling prices before saving.`);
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
        <h1 className="text-3xl font-semibold uppercase">Pricing</h1>
        <p className="mt-1 text-sm text-slate-500">
          ADMIN-ONLY · ADJUST MARGINS &amp; BASE PRICES
        </p>
      </div>

      <div className="mb-4">
        <div className="flex min-h-12 items-center justify-between gap-4 rounded-xl border border-[#e2e8f0] bg-[#ffffff] px-4 py-2">
          <div className="flex items-center gap-2">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              VAT Rate
            </p>
            <span className="rounded-full bg-blue-50 px-2.5 py-1 text-sm font-semibold tabular-nums text-blue-700">
              {currentVat}% VAT
            </span>
          </div>
          <Link
            href="/settings"
            className="shrink-0 rounded-lg border border-[#e2e8f0] px-3 py-1.5 text-sm font-semibold text-slate-600 transition hover:border-blue-600 hover:text-blue-700"
          >
            Open Settings
          </Link>
        </div>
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
              <th className="px-4 py-3">Base Price</th>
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
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          aria-label={`Base price for ${product.name}`}
                          value={draft.base ?? ""}
                          onChange={(event) => editBase(product, event.target.value)}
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
                        <input
                          type="number"
                          step="0.01"
                          aria-label={`Selling price for ${product.name}`}
                          placeholder={pending ? "Pending" : "0.00"}
                          value={draft.selling ?? ""}
                          onChange={(e) => editSelling(product, e.target.value)}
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
        open={Boolean(priceToSave)}
        title="Save price changes?"
        message={priceToSave ? `Save the updated base and selling prices for ${priceToSave.name}?` : undefined}
        confirmLabel="Save"
        cancelLabel="Cancel"
        busy={savingPrice}
        onConfirm={confirmSavePrice}
        onCancel={() => setPriceToSave(null)}
      />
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
