"use client";

import { useEffect, useState } from "react";
import { listProducts } from "@/utils/api-services/productService";
import AdminOnly from "@/components/AdminOnly";
import { compareProductDisplayOrder } from "@/lib/productDisplayOrder";
import { productStockStatus, productStockStatusLabel } from "@/lib/stockStatus";

type Product = {
  product_id: number;
  sku: string;
  name: string;
  category: string;
  stock_qty: number;
  new_stock_qty: number;
  old_stock_qty: number;
  full_qty: number;
  empty_qty: number;
  min_stock: number;
  max_stock: number;
  location: string | null;
  base_price: number;
  selling_price: number;
  next_reserve_batch: { batch_id: number; reserve_qty: number; base_price: number; selling_price: number } | null;
};

function hasPendingMargin(p: Product) {
  return Number(p.base_price) <= 0 || Number(p.selling_price) <= 0;
}

const STATUS_STYLES: Record<string, string> = {
  active: "bg-emerald-500/15 text-emerald-700",
  low: "bg-amber-500/15 text-amber-700",
  out: "bg-red-500/15 text-red-600",
  negative: "bg-violet-500/15 text-violet-700",
};

function StockMonitorPageView() {
  const [products, setProducts] = useState<Product[]>([]);
  const [filter, setFilter] = useState<"all" | "active" | "low" | "out" | "negative">("all");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    listProducts()
      .then(setProducts)
      .finally(() => setLoading(false));
  }, []);

  const counts = {
    active: products.filter((p) => productStockStatus(p.old_stock_qty + p.new_stock_qty, p.min_stock) === "active").length,
    low: products.filter((p) => productStockStatus(p.old_stock_qty + p.new_stock_qty, p.min_stock) === "low").length,
    out: products.filter((p) => productStockStatus(p.old_stock_qty + p.new_stock_qty, p.min_stock) === "out").length,
    negative: products.filter((p) => productStockStatus(p.old_stock_qty + p.new_stock_qty, p.min_stock) === "negative").length,
  };
  const stockFilters = [
    { value: "all", label: "All", count: products.length },
    { value: "active", label: "Active", count: counts.active },
    { value: "low", label: "Low", count: counts.low },
    { value: "out", label: "Out", count: counts.out },
    { value: "negative", label: "Negative", count: counts.negative },
  ] as const;

  const filtered = products
    .filter((p) => filter === "all" || productStockStatus(p.old_stock_qty + p.new_stock_qty, p.min_stock) === filter)
    .sort(compareProductDisplayOrder);

  return (
    <div className="min-h-screen bg-slate-50 p-6 text-slate-900">
      <div className="mb-6">
        <p className="text-sm uppercase tracking-[0.3em] text-blue-600">Inventory</p>
        <h1 className="text-3xl font-semibold uppercase">Stock Monitor</h1>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        {stockFilters.map(({ value, label, count }) => (
          <button
            key={value}
            type="button"
            onClick={() => setFilter(value)}
            className={`rounded-full border px-3 py-1 text-xs font-semibold uppercase transition ${
              filter === value
                ? "border-blue-600 bg-blue-600/10 text-blue-700"
                : "border-[#e2e8f0] text-slate-500 hover:border-blue-600"
            }`}
          >
            {label}
            <span className="ml-1.5 inline-flex min-w-5 items-center justify-center rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold leading-none text-slate-600">
              {count}
            </span>
          </button>
        ))}
      </div>

      <div className="overflow-x-auto rounded-2xl border border-[#e2e8f0] bg-[#ffffff]">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-[#f1f5f9] text-slate-500">
            <tr>
              <th className="px-4 py-3">Product</th>
              <th className="px-4 py-3">Stock</th>
              <th className="px-4 py-3">Minimum Stock</th>
              <th className="px-4 py-3 text-center">Current Stock</th>
              <th className="px-4 py-3 text-center">Reserve Stock</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Bin Location</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={7} className="px-4 py-6 text-center text-slate-500">
                  Loading…
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-6 text-center text-slate-500">
                  No products in this view.
                </td>
              </tr>
            ) : (
              filtered.map((p) => {
                const newStocks = p.new_stock_qty;
                const oldStocks = p.old_stock_qty;
                const totalStock = newStocks + oldStocks;
        const status = productStockStatus(totalStock, p.min_stock);
                const pct = p.min_stock > 0
                  ? Math.max(0, Math.min(100, (totalStock / p.min_stock) * 100))
                  : totalStock > 0 ? 100 : 0;
                return (
                  <tr key={p.product_id} className="border-t border-[#e2e8f0]">
                    <td className="px-4 py-3">
                      <p>{p.name}</p>
                      <p className="text-sm text-slate-500">{p.sku}</p>
                    </td>
                    <td className="px-4 py-3">
                      <div className="mb-1 text-sm text-slate-500">
                        <span className="tabular-nums">{totalStock}</span>
                      </div>
                      <div className="h-1.5 w-32 overflow-hidden rounded-full bg-[#f1f5f9]">
                        <div
                          className={`h-full ${status === "out" ? "bg-red-500" : status === "low" ? "bg-amber-500" : "bg-emerald-500"}`}
                          style={{ width: `${pct}%` }}
                          title={`${totalStock} total stock against ${p.min_stock} minimum`}
                        />
                      </div>
                    </td>
                    <td className="px-4 py-3 tabular-nums">{p.min_stock}</td>
                    <td className="px-4 py-3 text-center font-normal tabular-nums">{oldStocks}</td>
                    <td className="px-4 py-3 text-center font-normal tabular-nums">
                      <div>{newStocks}</div>
                      {p.next_reserve_batch ? <div className="mt-1 whitespace-nowrap text-[10px] leading-4 text-slate-500">Next FIFO layer: {p.next_reserve_batch.reserve_qty} @ ₱{Number(p.next_reserve_batch.base_price).toFixed(2)}</div> : null}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${STATUS_STYLES[status]}`}
                      >
                        {productStockStatusLabel(status)}
                      </span>
                      {hasPendingMargin(p) ? <span className="ml-2 inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-sm font-semibold uppercase text-amber-800">Margin Pending</span> : null}
                    </td>
                    <td className="px-4 py-3 text-slate-700">{p.location || "UNASSIGNED"}</td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function StockMonitorPage() {
  return (
    <AdminOnly>
      <StockMonitorPageView />
    </AdminOnly>
  );
}
