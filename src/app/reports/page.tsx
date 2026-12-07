"use client";

import { useEffect, useState } from "react";
import { getSalesReport } from "@/utils/api-services/reportService";
import { listPurchaseOrders } from "@/utils/api-services/purchaseOrderService";
import { listDeliveries } from "@/utils/api-services/deliveryService";
import { listProducts } from "@/utils/api-services/productService";
import AdminOnly from "@/components/AdminOnly";
import Pagination, { clampPage, pageSlice } from "@/components/Pagination";
import DatePicker from "@/components/DatePicker";
import { formatDateMDY, formatDateTimeMDY, formatDateTimePartsMDY } from "@/lib/format";

const TABS = [
  "Sales",
  "Annual",
  "Transactions",
  "Delivery",
  "Stock History",
  "Purchase Orders",
  "Receiving",
] as const;

function dateInputValue(date: Date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

function ReportsPageView() {
  const [tab, setTab] = useState<(typeof TABS)[number]>("Sales");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [selectedYear, setSelectedYear] = useState("");
  const [sales, setSales] = useState<any>(null);
  const [loadError, setLoadError] = useState("");
  const [orders, setOrders] = useState<any[]>([]);
  const [deliveries, setDeliveries] = useState<any[]>([]);
  const [stockHistory, setStockHistory] = useState<any[]>([]);
  const [products, setProducts] = useState<{ product_id: number; sku: string; name: string }[]>([]);
  const [stockHistoryProductId, setStockHistoryProductId] = useState("");
  const [stockHistoryLoading, setStockHistoryLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [tablePage, setTablePage] = useState(1);

  async function load(fromDate = from, toDate = to) {
    setLoadError("");
    try {
      const [salesData, orderData, deliveryData] = await Promise.all([
        getSalesReport({
          ...(fromDate ? { from: fromDate } : {}),
          ...(toDate ? { to: toDate } : {}),
          tzOffset: String(new Date().getTimezoneOffset()),
        }),
        // Reports cover the full history, not the recent-only default the
        // Purchase Orders screen uses.
        listPurchaseOrders({ all: "1" }),
        listDeliveries(),
      ]);
      setSales(salesData);
      setOrders(orderData);
      setDeliveries(deliveryData);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Unable to load report data.");
    }
  }

  useEffect(() => {
    const today = dateInputValue(new Date());
    const year = String(new Date().getFullYear());
    setFrom(today);
    setTo(today);
    setSelectedYear(year);
    void load(today, today);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let active = true;
    listProducts({ all: "1" })
      .then((data) => { if (active) setProducts(Array.isArray(data) ? data : []); })
      .catch((error) => {
        if (active) setLoadError(error instanceof Error ? error.message : "Unable to load products for stock history.");
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (tab !== "Stock History") return;
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    params.set("tzOffset", String(new Date().getTimezoneOffset()));
    if (query.trim()) params.set("search", query.trim());
    let active = true;
    setLoadError("");
    setStockHistoryLoading(true);
    fetch(`/api/reports/stock-history?${params}`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load stock history.");
        return data;
      })
      .then((data) => { if (active) setStockHistory(Array.isArray(data) ? data : []); })
      .catch((error) => { if (active) setLoadError(error instanceof Error ? error.message : "Unable to load stock history."); })
      .finally(() => { if (active) setStockHistoryLoading(false); });
    return () => { active = false; };
  }, [tab, from, to, query]);
  function selectTab(nextTab: (typeof TABS)[number]) {
    setTab(nextTab);
    setTablePage(1);
    if (nextTab === "Annual" && selectedYear) {
      void load(`${selectedYear}-01-01`, `${selectedYear}-12-31`);
    } else if ((nextTab === "Sales" || nextTab === "Transactions") && from && to) {
      void load(from, to);
    }
  }

  /** Case-insensitive match across any of the given values. */
  function matches(...values: (string | number | null | undefined)[]) {
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    return values.some((v) =>
      String(v ?? "").toLowerCase().includes(q),
    );
  }

  function exportPdf() {
    const generatedAt = formatDateTimeMDY(new Date());
    const reportRows = tab === "Sales" || tab === "Annual" || tab === "Transactions"
      ? filteredTransactions.map((transaction: any) => [
          `Transaction ${transaction.transaction_id}`,
          formatDateTimeMDY(transaction.transaction_date),
          transaction.reference_no || "",
          transaction.payment_method || "",
          `Total: ${Number(transaction.total_amount || 0).toFixed(2)}`,
        ].join(" | "))
      : tab === "Delivery"
        ? filteredDeliveries.map((delivery: any) => [
            delivery.reference_no || `Delivery ${delivery.delivery_id}`,
            delivery.customer?.name || "",
            delivery.status || "",
            formatDateMDY(delivery.eta),
            `Total: ${Number(delivery.total_amount || 0).toFixed(2)}`,
          ].join(" | "))
        : tab === "Stock History"
          ? filteredStockHistory.map((movement: any) => [
              formatDateTimeMDY(movement.date),
              movement.sku || "",
              movement.product || "",
              movement.movement_action || movement.movement_type || "",
              `Change: ${movement.quantity_change}`,
              `Resulting stock: ${movement.resulting_stock}`,
              `Value: ${Number(movement.value || 0).toFixed(2)}`,
            ].join(" | "))
          : filteredOrders.map((order: any) => [
              order.reference_no || `PO ${order.po_id}`,
              order.supplier?.name || "",
              order.status || "",
              formatDateMDY(order.order_date),
              `Total: ${Number(order.total_amount || 0).toFixed(2)}`,
            ].join(" | "));

    const period = tab === "Annual"
      ? `Calendar year: ${selectedYear}`
      : from || to
        ? `Date range: ${from || "Beginning"} to ${to || "Today"}`
        : "Date range: All available dates";
    const rawLines = [
      `OHMYGAS - ${tab} Report`,
      period,
      `Generated: ${generatedAt}`,
      `Records: ${reportRows.length}`,
      "",
      ...reportRows,
    ];
    const pdfLines = rawLines.flatMap((line) => {
      const ascii = line.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7E]/g, " ");
      const wrapped: string[] = ascii.match(/.{1,100}(?:\s|$)|.{1,100}/g) || [""];
      return wrapped.map((part: string) => {
        const text = part.trim();
        const money = text.match(/^(.*(?:Total|Value): )(-?[\d,]+\.\d{2})$/);
        return money ? { text: money[1], amount: money[2] } : { text, amount: null };
      });
    });
    const pages = Array.from({ length: Math.max(1, Math.ceil(pdfLines.length / 50)) }, (_, index) => pdfLines.slice(index * 50, (index + 1) * 50));
    const objects: string[] = [];
    const pageObjectIds = pages.map((_, index) => 4 + index * 2);
    objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
    objects[2] = `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
    objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
    pages.forEach((lines, index) => {
      const pageId = pageObjectIds[index];
      const contentId = pageId + 1;
      const textCommands = lines.map((line, lineIndex) => {
        const escapePdf = (value: string) => value.replace(/([\\()])/g, "\\$1");
        const y = 790 - lineIndex * 14;
        if (!line.amount) return `1 0 0 1 50 ${y} Tm (${escapePdf(line.text)}) Tj`;
        const amountWidth = line.amount.length * 5.5;
        return `1 0 0 1 50 ${y} Tm (${escapePdf(line.text)}) Tj\n1 0 0 1 ${Math.max(50, 562 - amountWidth)} ${y} Tm (${escapePdf(line.amount)}) Tj`;
      }).join("\n");
      const stream = `BT\n/F1 10 Tf\n${textCommands}\nET`;
      objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
      objects[contentId] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
    });

    let pdf = "%PDF-1.4\n";
    const offsets = [0];
    for (let id = 1; id < objects.length; id += 1) {
      offsets[id] = pdf.length;
      pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
    }
    const xrefOffset = pdf.length;
    pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
    for (let id = 1; id < objects.length; id += 1) {
      pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
    }
    pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;

    const blob = new Blob([pdf], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${tab.toLowerCase().replace(/\s+/g, "-")}-report.pdf`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const filteredTransactions = (sales?.transactions ?? []).filter((transaction: any) =>
    matches(transaction.transaction_id, transaction.reference_no, transaction.payment_method, transaction.user?.full_name),
  );
  const filteredDeliveries = deliveries.filter((delivery) =>
    matches(delivery.delivery_id, delivery.reference_no, delivery.sales_order_no, delivery.customer?.name, delivery.status),
  );
  const filteredStockHistory = stockHistory.filter((movement: any) =>
    !stockHistoryProductId || String(movement.product_id) === stockHistoryProductId,
  );
  const filteredOrders = orders
    .filter((order) => (tab === "Receiving" ? order.status === "received" : true))
    .filter((order) => matches(order.po_id, order.supplier?.name, order.status));
  const transactionPage = clampPage(tablePage, filteredTransactions.length);
  const deliveryPage = clampPage(tablePage, filteredDeliveries.length);
  const stockHistoryPage = clampPage(tablePage, filteredStockHistory.length);
  const ordersPage = clampPage(tablePage, filteredOrders.length);
  const pagedTransactions = pageSlice(filteredTransactions, transactionPage);
  const pagedDeliveries = pageSlice(filteredDeliveries, deliveryPage);
  const pagedStockHistory = pageSlice(filteredStockHistory, stockHistoryPage);
  const pagedOrders = pageSlice(filteredOrders, ordersPage);

  return (
    <div className="min-h-screen bg-slate-50 p-6 text-slate-900">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm uppercase tracking-[0.3em] text-blue-600">Reports</p>
          <h1 className="text-3xl font-semibold uppercase">Reports &amp; Analytics</h1>
          <p className="mt-1 text-sm text-slate-500">ADMINISTRATIVE REPORTING</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setTablePage(1); }}
            placeholder="Search product code, product, Receipt #"
            className="w-64 rounded-lg border border-[#e2e8f0] bg-[#ffffff] px-3 py-2 text-sm"
          />
          {tab !== "Annual" ? (
            <>
              <label className="flex items-center gap-2 text-xs text-slate-500">
                Start Date
                <DatePicker
                  value={from}
                  onChange={(value) => { setFrom(value); setTablePage(1); void load(value, to); }}
                  ariaLabel="Start date"
                />
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-500">
                End Date
                <DatePicker
                  value={to}
                  onChange={(value) => { setTo(value); setTablePage(1); void load(from, value); }}
                  ariaLabel="End date"
                />
              </label>
            </>
          ) : null}
          {tab === "Annual" ? (
            <label className="flex items-center gap-2 text-xs text-slate-500">
              Calendar Year
              <select
                value={selectedYear}
                onChange={(event) => {
                  const year = event.target.value;
                  setSelectedYear(year);
                  setTablePage(1);
                  if (year) void load(`${year}-01-01`, `${year}-12-31`);
                }}
                className="rounded-lg border border-[#e2e8f0] bg-[#ffffff] px-3 py-2 text-sm text-slate-700"
              >
                {Array.from({ length: 11 }, (_, index) => new Date().getFullYear() + 1 - index).map((year) => (
                  <option key={year} value={String(year)}>{year}</option>
                ))}
              </select>
            </label>
          ) : null}
          <button
            type="button"
            onClick={exportPdf}
            className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-blue-700"
          >
            Export PDF
          </button>
        </div>
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => selectTab(t)}
            className={`rounded-lg border px-3 py-2 text-xs font-semibold uppercase transition ${
              tab === t
                ? "border-blue-600 bg-blue-600/15 text-blue-700"
                : "border-[#e2e8f0] text-slate-500"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {loadError ? (
        <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {loadError}
        </div>
      ) : null}

      {(tab === "Sales" || tab === "Annual") && sales ? (
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-3">
            <SummaryCard label="Total Sales" value={`₱${sales.totalSales.toFixed(2)}`} monetary />
            <SummaryCard label="Total VAT" value={`₱${sales.totalVat.toFixed(2)}`} monetary />
            <SummaryCard label="Transactions" value={String(sales.transactionCount)} />
          </div>
          <div className="overflow-x-auto rounded-2xl border border-[#e2e8f0] bg-[#ffffff]">
            <p className="border-b border-[#e2e8f0] px-4 py-3 text-sm font-semibold uppercase text-slate-600">
              Product Performance
            </p>
            <table className="min-w-full text-left text-sm">
              <thead className="bg-[#f1f5f9] text-slate-500">
                <tr>
                  <th className="px-4 py-3">Product Code</th>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3">Qty Sold</th>
                  <th className="px-4 py-3 whitespace-nowrap text-right">Revenue</th>
                </tr>
              </thead>
              <tbody>
                {sales.productPerformance
                  .filter((p: any) => matches(p.sku, p.name))
                  .map((p: any) => (
                  <tr key={p.sku} className="border-t border-[#e2e8f0]">
                    <td className="px-4 py-3">{p.sku}</td>
                    <td className="px-4 py-3">{p.name}</td>
                    <td className="px-4 py-3">{p.qty}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-900">₱{p.revenue.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {tab === "Transactions" && sales ? (
        <>
        <div className="overflow-x-auto rounded-2xl border border-[#e2e8f0] bg-[#ffffff]">
          <table className="min-w-full text-left text-sm">
            <thead className="bg-[#f1f5f9] text-slate-500">
              <tr>
                <th className="px-4 py-3">TXN</th>
                <th className="px-4 py-3">Cashier</th>
                <th className="px-4 py-3">Method</th>
                <th className="whitespace-nowrap px-4 py-3 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {pagedTransactions.map((t: any) => (
                <tr key={t.transaction_id} className="border-t border-[#e2e8f0]">
                  <td className="px-4 py-3 text-blue-600">#{t.transaction_id}</td>
                  <td className="px-4 py-3">{t.user.full_name}</td>
                  <td className="px-4 py-3 uppercase">{t.payment_method}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">₱{Number(t.total_amount).toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pagination page={transactionPage} total={filteredTransactions.length} onChange={setTablePage} label="transactions" />
        </>
      ) : null}

      {tab === "Delivery" ? (
        <>
        <div className="overflow-x-auto rounded-2xl border border-[#e2e8f0] bg-[#ffffff]">
          <table className="min-w-full text-left text-sm">
            <thead className="bg-[#f1f5f9] text-slate-500">
              <tr>
                <th className="px-4 py-3">Delivery #</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Status</th>
                <th className="whitespace-nowrap px-4 py-3 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {pagedDeliveries.map((d) => (
                <tr key={d.delivery_id} className="border-t border-[#e2e8f0]">
                  <td className="px-4 py-3">#{d.delivery_id}</td>
                  <td className="px-4 py-3">{d.customer.name}</td>
                  <td className="px-4 py-3 capitalize">{d.status.replace("_", " ")}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">₱{Number(d.total_amount).toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pagination page={deliveryPage} total={filteredDeliveries.length} onChange={setTablePage} label="deliveries" />
        </>
      ) : null}

      {tab === "Stock History" ? (
        <>
        <div className="overflow-x-auto rounded-2xl border border-[#e2e8f0] bg-[#ffffff]">
          <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 p-4">
            <label htmlFor="stock-history-product" className="text-sm font-medium text-slate-700">Filter by Product</label>
            <select
              id="stock-history-product"
              value={stockHistoryProductId}
              onChange={(event) => { setStockHistoryProductId(event.target.value); setTablePage(1); }}
              className="min-w-64 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800"
            >
              <option value="">All Products</option>
              {products.map((product) => (
                <option key={product.product_id} value={product.product_id}>
                  {product.sku} - {product.name}
                </option>
              ))}
            </select>
          </div>
          <table className="min-w-full text-left text-sm">
            <thead className="bg-[#f1f5f9] text-slate-500"><tr>
              <th className="px-4 py-3">Date / Time</th><th className="px-4 py-3">Product</th>
              <th className="px-4 py-3">Movement / Action</th><th className="px-4 py-3">Quantity Change</th>
              <th className="px-4 py-3">Resulting Stock</th><th className="px-4 py-3">Min</th><th className="min-w-[10rem] whitespace-nowrap px-4 py-3 text-right">Value</th>
            </tr></thead>
            <tbody>
              {stockHistoryLoading ? <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-500">Loading stock history...</td></tr> : null}
              {!stockHistoryLoading && pagedStockHistory.length === 0 ? <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-500">No stock movements found for the selected filters.</td></tr> : null}
              {pagedStockHistory.map((movement: any) => <tr key={movement.log_id} className="border-t border-[#e2e8f0]">
                <td className="px-4 py-3 whitespace-nowrap">{(() => {
                  const timestamp = formatDateTimePartsMDY(movement.date);
                  return typeof timestamp === "string" ? timestamp : <><span className="block">{timestamp.date}</span><span className="block">{timestamp.time}</span></>;
                })()}</td>
                <td className="px-4 py-3">{movement.sku} - {movement.product}</td>
                <td className="px-4 py-3"><span>{movement.movement_action || String(movement.movement_type).replaceAll("_", " ")}</span>{movement.reason ? <span className="block text-xs text-slate-400">{movement.reason}</span> : null}</td>
                <td className={`px-4 py-3 tabular-nums ${movement.quantity_change > 0 ? "text-emerald-700" : movement.quantity_change < 0 ? "text-red-600" : "text-slate-600"}`}>{movement.quantity_change > 0 ? "+" : ""}{movement.quantity_change}</td>
                <td className="px-4 py-3 tabular-nums">{movement.resulting_stock}</td><td className="px-4 py-3 tabular-nums">{movement.min_stock}</td>
                <td className="min-w-[10rem] whitespace-nowrap px-4 py-3 text-right tabular-nums">PHP {Number(movement.value || 0).toFixed(2)}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
        <Pagination page={stockHistoryPage} total={filteredStockHistory.length} onChange={setTablePage} label="stock movements" />
        </>
      ) : null}
      {(tab === "Purchase Orders" || tab === "Receiving") ? (
        <>
        <div className="overflow-x-auto rounded-2xl border border-[#e2e8f0] bg-[#ffffff]">
          <table className="min-w-full text-left text-sm">
            <thead className="bg-[#f1f5f9] text-slate-500">
              <tr>
                <th className="px-4 py-3">PO #</th>
                <th className="px-4 py-3">Supplier</th>
                <th className="px-4 py-3">Status</th>
                <th className="whitespace-nowrap px-4 py-3 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {pagedOrders.map((o) => (
                  <tr key={o.po_id} className="border-t border-[#e2e8f0]">
                    <td className="px-4 py-3">#{o.po_id}</td>
                    <td className="px-4 py-3">{o.supplier.name}</td>
                    <td className="px-4 py-3 capitalize">{o.status === "back-order" ? "Back Order" : o.status}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">₱{Number(o.total_amount).toFixed(2)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        <Pagination page={ordersPage} total={filteredOrders.length} onChange={setTablePage} label={tab === "Receiving" ? "receiving records" : "purchase orders"} />
        </>
      ) : null}
    </div>
  );
}

function SummaryCard({ label, value, monetary = false }: { label: string; value: string; monetary?: boolean }) {
  return (
    <div className="rounded-2xl border border-[#e2e8f0] bg-[#ffffff] p-5">
      <p className="text-sm text-slate-500">{label}</p>
      <p className={`mt-2 text-2xl font-semibold text-blue-600 ${monetary ? "whitespace-nowrap text-right tabular-nums" : ""}`}>{value}</p>
    </div>
  );
}

export default function ReportsPage() {
  return (
    <AdminOnly>
      <ReportsPageView />
    </AdminOnly>
  );
}
