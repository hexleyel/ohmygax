"use client";

import { useEffect, useState } from "react";
import { listProducts, updateProduct } from "@/utils/api-services/productService";
import { listWarehouseLocations } from "@/utils/api-services/warehouseLocationService";
import { isGeneratedProductPlaceholder, realBinLocation } from "@/lib/binLocations";
import AdminOnly from "@/components/AdminOnly";
import ConfirmDialog from "@/components/ConfirmDialog";
import { formatDateTimeMDY } from "@/lib/format";
import Pagination, { PAGE_SIZE, clampPage, pageSlice } from "@/components/Pagination";

type Product = {
  product_id: number;
  sku: string;
  name: string;
  uom: string;
  stock_qty: number;
  new_stock_qty: number;
  old_stock_qty: number;
  location: string | null;
  base_price: number;
  selling_price: number;
  next_reserve_batch: { reserve_qty: number; base_price: number; selling_price: number } | null;
};

type ArchivedLocation = { code: string; location_type: string; archived_at: string | null };
type StockBatchRow = { batch_id: number | string; date: string | null; po_number: string | null; supplier: string | null; quantity: number; unit_cost: number | null; selling_price: number | null; unassigned?: boolean };

function hasPendingMargin(product: Product) {
  return Number(product.base_price) <= 0 || Number(product.selling_price) <= 0;
}

function reservePriceMatchesCurrent(product: Product) {
  const batch = product.next_reserve_batch;
  return Boolean(batch) &&
    Math.round(Number(product.base_price) * 100) === Math.round(Number(batch?.base_price) * 100) &&
    Math.round(Number(product.selling_price) * 100) === Math.round(Number(batch?.selling_price) * 100);
}

function canTransferReserveBatch(product: Product) {
  return product.old_stock_qty === 0 || reservePriceMatchesCurrent(product);
}

function WarehousePageView() {
  const [products, setProducts] = useState<Product[]>([]);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [locationDraft, setLocationDraft] = useState("");
  const [currentStockTransfer, setCurrentStockTransfer] = useState("");
  const [reserveStockTransfer, setReserveStockTransfer] = useState("");
  const [transferProduct, setTransferProduct] = useState<Product | null>(null);
  const [transferQuantity, setTransferQuantity] = useState("");
  const [transferConfirmOpen, setTransferConfirmOpen] = useState(false);
  const [transferSubmitting, setTransferSubmitting] = useState(false);
  const [transferError, setTransferError] = useState("");
  const [locationOptions, setLocationOptions] = useState<string[]>([]);
  const [emptyLocationOptions, setEmptyLocationOptions] = useState<string[]>([]);
  const [locationSubmitting, setLocationSubmitting] = useState(false);
  const [locationError, setLocationError] = useState("");
  const [viewArchiveOpen, setViewArchiveOpen] = useState(false);
  const [archivedLocations, setArchivedLocations] = useState<ArchivedLocation[]>([]);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<string | null>(null);
  const [archiveSubmitting, setArchiveSubmitting] = useState(false);
  const [archiveError, setArchiveError] = useState("");
  const [restoreTarget, setRestoreTarget] = useState<ArchivedLocation | null>(null);
  const [restoreSubmitting, setRestoreSubmitting] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  const [batchProduct, setBatchProduct] = useState<Product | null>(null);
  const [stockBatches, setStockBatches] = useState<StockBatchRow[]>([]);
  const [batchReserveTotal, setBatchReserveTotal] = useState(0);
  const [batchQueueTotal, setBatchQueueTotal] = useState(0);
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchError, setBatchError] = useState("");

  async function load() {
    const [nextProducts, nextLocations, nextEmptyLocations] = await Promise.all([
      listProducts(),
      listWarehouseLocations(),
      listWarehouseLocations({ emptyOnly: true }),
    ]);
    setProducts(nextProducts);
    setLocationOptions(nextLocations);
    setEmptyLocationOptions(nextEmptyLocations);
  }

  useEffect(() => {
    load();
  }, []);

  function openLocationEditor(product: Product) {
    setEditingProduct(product);
    setLocationDraft("");
    setCurrentStockTransfer(String(product.old_stock_qty));
    setReserveStockTransfer(String(product.new_stock_qty));
    setLocationError("");
  }

  async function saveLocationAssignment(event: React.FormEvent) {
    event.preventDefault();
    if (!editingProduct) return;
    const currentQuantity = Number(currentStockTransfer);
    const reserveQuantity = Number(reserveStockTransfer);
    if (!Number.isInteger(currentQuantity) || currentQuantity !== editingProduct.old_stock_qty) {
      setLocationError(`Enter the full current stock quantity (${editingProduct.old_stock_qty}) to move this item.`);
      return;
    }
    if (!Number.isInteger(reserveQuantity) || reserveQuantity !== editingProduct.new_stock_qty) {
      setLocationError(`Enter the full reserve stock quantity (${editingProduct.new_stock_qty}) to move this item.`);
      return;
    }
    const occupiedLocation = products.find((product) => product.location === locationDraft && product.product_id !== editingProduct.product_id);
    if (!locationDraft || occupiedLocation) {
      setLocationError("Choose an empty storage location.");
      return;
    }
    setLocationSubmitting(true);
    setLocationError("");
    try {
      await updateProduct(editingProduct.product_id, { location: locationDraft });
      setEditingProduct(null);
      await load();
    } catch (error) {
      setLocationError(error instanceof Error ? error.message : "Failed to update location.");
    } finally {
      setLocationSubmitting(false);
    }
  }

  function openStockTransfer(product: Product) {
    setTransferProduct(product);
    setTransferQuantity("");
    setTransferError("");
  }

  async function openBatchViewer(product: Product) {
    setBatchProduct(product);
    setStockBatches([]);
    setBatchReserveTotal(product.new_stock_qty);
    setBatchQueueTotal(0);
    setBatchError("");
    setBatchLoading(true);
    try {
      const response = await fetch(`/api/inventory/${product.product_id}/batches`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Failed to load stock batches.");
      setStockBatches(Array.isArray(data.batches) ? data.batches : []);
      setBatchReserveTotal(Number(data.reserve_stock ?? product.new_stock_qty));
      setBatchQueueTotal(Number(data.queued_total ?? 0));
    } catch (error) {
      setBatchError(error instanceof Error ? error.message : "Failed to load stock batches.");
    } finally {
      setBatchLoading(false);
    }
  }

  function requestStockTransfer(event: React.FormEvent) {
    event.preventDefault();
    const quantity = Number(transferQuantity);
    const maxQuantity = transferProduct?.next_reserve_batch?.reserve_qty ?? 0;
    if (!transferProduct || !canTransferReserveBatch(transferProduct) || !Number.isInteger(quantity) || quantity < 1 || quantity > maxQuantity) return;
    setTransferConfirmOpen(true);
  }

  async function confirmStockTransfer() {
    if (!transferProduct) return;
    const quantity = Number(transferQuantity);
    setTransferSubmitting(true);
    try {
      const response = await fetch(`/api/inventory/${transferProduct.product_id}/transfer-to-active`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quantity }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Failed to transfer stock.");
      setTransferConfirmOpen(false);
      setTransferProduct(null);
      setTransferQuantity("");
      await load();
    } catch (error) {
      setTransferConfirmOpen(false);
      setTransferError(error instanceof Error ? error.message : "Failed to transfer stock.");
    } finally {
      setTransferSubmitting(false);
    }
  }

  async function refreshArchivedLocations() {
    setArchiveLoading(true);
    setRestoreError("");
    try {
      const response = await fetch("/api/inventory/locations?archived=1");
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Failed to load archived locations.");
      setArchivedLocations(Array.isArray(data) ? data : []);
    } catch (error) {
      setRestoreError(error instanceof Error ? error.message : "Failed to load archived locations.");
    } finally {
      setArchiveLoading(false);
    }
  }

  async function openArchive() {
    setViewArchiveOpen(true);
    await refreshArchivedLocations();
  }

  async function archiveLocation() {
    if (!archiveTarget) return;
    setArchiveSubmitting(true);
    setArchiveError("");
    try {
      const response = await fetch("/api/inventory/locations", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: archiveTarget }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Failed to archive storage location.");
      setArchiveTarget(null);
      await load();
      if (viewArchiveOpen) await refreshArchivedLocations();
    } catch (error) {
      setArchiveError(error instanceof Error ? error.message : "Failed to archive storage location.");
    } finally {
      setArchiveSubmitting(false);
    }
  }

  async function restoreLocation() {
    if (!restoreTarget) return;
    setRestoreSubmitting(true);
    setRestoreError("");
    try {
      const response = await fetch("/api/inventory/locations", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: restoreTarget.code }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Failed to restore storage location.");
      setRestoreTarget(null);
      setArchivedLocations((current) => current.filter((location) => location.code !== restoreTarget.code));
      await load();
    } catch (error) {
      setRestoreError(error instanceof Error ? error.message : "Failed to restore storage location.");
    } finally {
      setRestoreSubmitting(false);
    }
  }

  const grouped = products.reduce<Record<string, Product[]>>((acc, p) => {
    const key = realBinLocation(p.location) || "UNASSIGNED";
    acc[key] = acc[key] || [];
    acc[key].push(p);
    return acc;
  }, {});

  const allEntries: [string, Product[]][] = [
    ...Object.entries(grouped),
    ...locationOptions.filter((location) => !isGeneratedProductPlaceholder(location) && !grouped[location]).map((location) => [location, []] as [string, Product[]]),
  ];

  const filteredEntries = allEntries.filter(
    ([location, items]) =>
      !search ||
      location.toLowerCase().includes(search.toLowerCase()) ||
      items.some((p) => p.name.toLowerCase().includes(search.toLowerCase())),
  );
  const currentPage = clampPage(page, filteredEntries.length, PAGE_SIZE);
  const pagedEntries = pageSlice(filteredEntries, currentPage, PAGE_SIZE);
  return (
    <div className="min-h-screen bg-slate-50 p-6 text-slate-900">
      <div className="mb-6">
        <p className="text-sm uppercase tracking-[0.3em] text-blue-600">Inventory</p>
        <h1 className="text-3xl font-semibold uppercase">Warehouse</h1>
      </div>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <input
          className="w-full max-w-sm rounded-lg border border-[#e2e8f0] bg-[#ffffff] px-3 py-2 text-sm"
          placeholder="Search by bin location or product name..."
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
        />
        <div className="flex items-center gap-2">
          <button type="button" onClick={openArchive} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50">
            View Archive
          </button>
        </div>
      </div>
      {locationError ? <p className="mb-3 text-sm text-red-600">{locationError}</p> : null}

      <div className="overflow-x-auto rounded-2xl border border-[#e2e8f0] bg-[#ffffff]">
        <table className="w-full min-w-[1050px] table-fixed text-left text-sm">
          <colgroup>
            <col className="w-[14%]" />
            <col className="w-[20%]" />
            <col className="w-[12%]" />
            <col className="w-[12%]" />
            <col className="w-[42%]" />
          </colgroup>
          <thead className="bg-[#f1f5f9] text-slate-500">
            <tr>
              <th className="px-4 py-3">Bin Location</th>
              <th className="px-4 py-3">Products</th>
              <th className="px-4 py-3 text-center">Current Stock</th>
              <th className="px-4 py-3 text-center">Reserve Stock</th>
              <th className="py-3 pl-8 pr-5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {pagedEntries.map(([location, items]) => items.length === 0 ? (
              <tr key={location} className="border-t border-[#e2e8f0]">
                <td className="px-4 py-3 font-semibold">{location}</td>
                <td colSpan={3} className="px-4 py-3 text-sm text-slate-500">Empty storage location</td>
                <td className="py-3 pl-8 pr-5 text-right"><button type="button" onClick={() => { setArchiveError(""); setArchiveTarget(location); }} className="rounded-md border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50">Archive</button></td>
              </tr>
            ) : items.map((product, idx) => (
                <tr key={product.product_id} className="border-t border-[#e2e8f0]">
                  {idx === 0 ? (
                    <td className="px-4 py-3 font-semibold" rowSpan={items.length}>
                      {location}
                    </td>
                  ) : null}
                  <td className="px-4 py-3">
                    <span>{product.name}</span>
                    {hasPendingMargin(product) ? <span className="ml-2 inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-amber-800">Margin Pending</span> : null}
                  </td>
                  <td className="px-4 py-3 text-center tabular-nums">{product.old_stock_qty}</td>
                  <td className="px-4 py-3 text-center tabular-nums">{product.new_stock_qty}</td>
                  <td className="py-3 pl-8 pr-5 text-right">
                    <div className="ml-auto flex min-h-9 w-fit max-w-full items-center justify-end gap-2 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => openLocationEditor(product)}
                        className="w-[82px] shrink-0 rounded-md border border-[#e2e8f0] px-2 py-1 text-xs text-slate-600 hover:border-blue-600 hover:text-blue-700"
                      >
                        Edit Location
                      </button>
                      <button
                        type="button"
                        onClick={() => openStockTransfer(product)}
                        className="w-[122px] shrink-0 rounded-md bg-blue-600 px-2 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                      >
                        Transfer to Store
                      </button>
                      <button
                        type="button"
                        disabled
                        title="Cannot archive location with existing products"
                        className="shrink-0 cursor-not-allowed rounded-md border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 opacity-50"
                      >
                        Archive
                      </button>
                    </div>
                  </td>
                </tr>
              )))}
          </tbody>
        </table>
      </div>
      <Pagination page={currentPage} total={filteredEntries.length} size={PAGE_SIZE} onChange={setPage} label="locations" />

      {batchProduct ? (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setBatchProduct(null); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="warehouse-batches-title" className="w-full max-w-5xl overflow-hidden rounded-2xl bg-white shadow-xl">
            <header className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-widest text-blue-600">Warehouse Stock Transfer</p>
                <h2 id="warehouse-batches-title" className="mt-1 text-xl font-semibold text-slate-900">Stock Batch Queue</h2>
                <p className="mt-1 text-sm text-slate-500">{batchProduct.name} · {realBinLocation(batchProduct.location) || "UNASSIGNED"}</p>
              </div>
              <button type="button" onClick={() => setBatchProduct(null)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-700 hover:bg-slate-50">Close</button>
            </header>
            <div className="max-h-[65vh] overflow-auto p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
                <p className="text-slate-500">FIFO queue · oldest batch is next to transfer</p>
                <p className="font-semibold text-slate-700">Queued Qty: <span className="tabular-nums">{batchQueueTotal}</span> / Reserve Stock: <span className="tabular-nums">{batchReserveTotal}</span></p>
              </div>
              {batchError ? <p role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{batchError}</p> : null}
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="min-w-full text-left text-sm">
                  <thead className="bg-slate-100 text-slate-500"><tr>
                    <th className="px-4 py-3">Date</th><th className="px-4 py-3">PO#</th><th className="px-4 py-3">Supplier</th><th className="px-4 py-3 text-right">Qty</th><th className="whitespace-nowrap px-4 py-3 text-right">Unit Cost</th><th className="whitespace-nowrap px-4 py-3 text-right">Selling price</th>
                  </tr></thead>
                  <tbody>
                    {batchLoading ? <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">Loading batches…</td></tr> : stockBatches.length ? stockBatches.map((batch, index) => (
                      <tr key={batch.batch_id} className="border-t border-slate-200">
                        <td className="whitespace-nowrap px-4 py-3"><span className={`mr-2 inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${batch.unassigned ? "bg-amber-50 text-amber-700" : "bg-blue-50 text-blue-700"}`}>#{index + 1}{index === 0 ? " · Next" : ""}</span>{batch.unassigned ? `Opening stock${batch.date ? ` · ${formatDateTimeMDY(batch.date)}` : ""}` : formatDateTimeMDY(batch.date)}</td>
                        <td className="whitespace-nowrap px-4 py-3">{batch.unassigned ? "OPENING" : batch.po_number || "—"}</td><td className="whitespace-nowrap px-4 py-3">{batch.unassigned ? "Opening Balance" : batch.supplier || "—"}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{batch.quantity}</td>
                        <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{batch.unit_cost == null ? "—" : `₱${Number(batch.unit_cost).toFixed(2)}`}</td>
                        <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{batch.selling_price == null ? "—" : `₱${Number(batch.selling_price).toFixed(2)}`}</td>
                      </tr>
                    )) : <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">No active stock batches are waiting in this FIFO queue.</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </div>
      ) : null}

      {viewArchiveOpen ? (
        <div className="fixed inset-0 z-[50] flex items-center justify-center bg-slate-900/50 p-4">
          <section role="dialog" aria-modal="true" aria-labelledby="warehouse-archive-title" className="w-full max-w-4xl overflow-hidden rounded-2xl bg-white shadow-xl">
            <header className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">Warehouse</p>
                <h2 id="warehouse-archive-title" className="text-xl font-semibold text-slate-900">Archived Locations</h2>
              </div>
              <button type="button" onClick={() => setViewArchiveOpen(false)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-700 hover:bg-slate-50">Close</button>
            </header>
            {restoreError ? <p role="alert" className="mx-6 mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{restoreError}</p> : null}
            <div className="max-h-[65vh] overflow-auto p-4">
                  {archiveLoading ? <p className="p-6 text-center text-sm text-slate-500">Loading archived locations…</p> : (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="min-w-full text-left text-sm">
                    <thead className="bg-slate-100 text-slate-500"><tr>
                      <th className="px-4 py-3">Bin Location</th><th className="px-4 py-3">Location Type</th><th className="px-4 py-3">Archived Date</th><th className="px-4 py-3 text-right">Actions</th>
                    </tr></thead>
                    <tbody>
                      {archivedLocations.length ? archivedLocations.map((location) => (
                        <tr key={location.code} className="border-t border-slate-200">
                          <td className="px-4 py-3 font-mono">{location.code}</td>
                          <td className="px-4 py-3 capitalize">{location.location_type.toLowerCase()}</td>
                          <td className="px-4 py-3">{formatDateTimeMDY(location.archived_at)}</td>
                          <td className="px-4 py-3 text-right"><button type="button" onClick={() => { setRestoreError(""); setRestoreTarget(location); }} className="rounded-md border border-emerald-200 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50">Restore</button></td>
                        </tr>
                      )) : <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">No archived locations.</td></tr>}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        </div>
      ) : null}

      {editingProduct ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-slate-900/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget && !locationSubmitting) setEditingProduct(null); }}>
          <form role="dialog" aria-modal="true" aria-labelledby="warehouse-location-title" onSubmit={saveLocationAssignment} className="my-8 w-full max-w-3xl rounded-2xl bg-white p-6 shadow-xl">
            <p className="text-xs font-semibold uppercase tracking-widest text-blue-600">Warehouse Stock Transfer</p>
            <h2 id="warehouse-location-title" className="mb-5 mt-1 text-xl font-semibold">Transfer Item to Empty Location</h2>
            <div className="mb-5 overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full min-w-[620px] text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <tr><th className="px-3 py-3">Item</th><th className="px-3 py-3 text-right">Current Stock</th><th className="px-3 py-3 text-right">Reserve Stock</th><th className="px-3 py-3">Location</th></tr>
                </thead>
                <tbody><tr className="border-t border-slate-200"><td className="px-3 py-4 font-medium text-slate-900">{editingProduct.name}</td><td className="px-3 py-4 text-right tabular-nums">{editingProduct.old_stock_qty}</td><td className="px-3 py-4 text-right tabular-nums">{editingProduct.new_stock_qty}</td><td className="px-3 py-4 font-mono text-xs text-slate-700">{realBinLocation(editingProduct.location) || "UNASSIGNED"}</td></tr></tbody>
              </table>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <label className="text-sm font-medium text-slate-700">Current stock to transfer
                <input type="number" min="0" max={editingProduct.old_stock_qty} step="1" required value={currentStockTransfer} onChange={(event) => setCurrentStockTransfer(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-right tabular-nums" />
              </label>
              <label className="text-sm font-medium text-slate-700">Reserve stock to transfer
                <input type="number" min="0" max={editingProduct.new_stock_qty} step="1" required value={reserveStockTransfer} onChange={(event) => setReserveStockTransfer(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-right tabular-nums" />
              </label>
              <label className="text-sm font-medium text-slate-700">Destination location
                <select autoFocus required value={locationDraft} onChange={(event) => setLocationDraft(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                  <option value="">Select an empty location</option>
                  {emptyLocationOptions.filter((location) => location !== editingProduct.location).map((location) => <option key={location} value={location}>{location} · Empty storage location</option>)}
                </select>
              </label>
            </div>
            {locationError ? <p role="alert" className="mt-4 text-sm text-red-600">{locationError}</p> : null}
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" disabled={locationSubmitting} onClick={() => setEditingProduct(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50">Cancel</button>
              <button type="submit" disabled={locationSubmitting || emptyLocationOptions.filter((location) => location !== editingProduct.location).length === 0} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60">{locationSubmitting ? "Transferring…" : "Confirm Transfer"}</button>
            </div>
          </form>
        </div>
      ) : null}

      {transferProduct ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-slate-900/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget && !transferSubmitting) setTransferProduct(null); }}>
          <form role="dialog" aria-modal="true" aria-labelledby="stock-transfer-title" onSubmit={requestStockTransfer} className="my-8 w-full max-w-xl rounded-2xl bg-white p-6 shadow-xl">
            <header className="mb-5 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-widest text-blue-600">Warehouse Stock Transfer</p>
                <h2 id="stock-transfer-title" className="mt-1 text-xl font-semibold">Transfer to Store</h2>
                <p className="mt-1 text-sm text-slate-500">Move reserve stock into current sellable stock</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {transferProduct.new_stock_qty > 0 ? <button type="button" onClick={() => void openBatchViewer(transferProduct)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:border-blue-600 hover:text-blue-700">View Batch</button> : null}
                <button type="button" aria-label="Close transfer modal" onClick={() => setTransferProduct(null)} className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 text-lg leading-none text-slate-700 hover:bg-slate-50">×</button>
              </div>
            </header>
            <dl className="mb-5 grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 text-sm">
              <dt className="text-slate-500">Item</dt><dd className="text-right font-semibold">{transferProduct.name}</dd>
              <dt className="text-slate-500">Bin ID</dt><dd className="text-right font-mono">{realBinLocation(transferProduct.location) || "UNASSIGNED"}</dd>
              <dt className="text-slate-500">Current Stock</dt><dd className="text-right tabular-nums">{transferProduct.old_stock_qty}</dd>
              <dt className="text-slate-500">Reserve Stock</dt><dd className="text-right tabular-nums">{transferProduct.new_stock_qty}</dd>
              <dt className="text-slate-500">Current product price</dt><dd className="text-right tabular-nums">₱{Number(transferProduct.base_price).toFixed(2)} base · ₱{Number(transferProduct.selling_price).toFixed(2)} selling</dd>
              <dt className="text-slate-500">Next batch price</dt><dd className="whitespace-nowrap text-right tabular-nums">{transferProduct.next_reserve_batch ? `₱${Number(transferProduct.next_reserve_batch.base_price).toFixed(2)} base · ₱${Number(transferProduct.next_reserve_batch.selling_price).toFixed(2)} selling` : "No FIFO layer recorded"}</dd>
              <dt className="text-slate-500">Available in this price layer</dt><dd className="text-right tabular-nums">{transferProduct.next_reserve_batch?.reserve_qty ?? 0}</dd>
            </dl>
            {transferProduct.old_stock_qty > 0 && !reservePriceMatchesCurrent(transferProduct) ? <p role="alert" className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">Current Stock has a different price. Sell it before transferring this batch.</p> : null}
            {transferProduct.old_stock_qty === 0 && !reservePriceMatchesCurrent(transferProduct) ? <p className="mb-4 rounded-lg bg-blue-50 p-3 text-sm text-blue-800">Current Stock is empty. The product price will update to this batch when transferred.</p> : null}
            <label className="block text-sm font-medium text-slate-700">Quantity to transfer from Reserve to Current Stock
              <input autoFocus type="number" min="1" max={transferProduct.next_reserve_batch?.reserve_qty ?? 0} step="1" required disabled={!canTransferReserveBatch(transferProduct)} value={transferQuantity} onChange={(event) => { setTransferQuantity(event.target.value); setTransferError(""); }} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-right tabular-nums disabled:cursor-not-allowed disabled:bg-slate-100" />
            </label>
            {Number.isInteger(Number(transferQuantity)) && Number(transferQuantity) >= 1 && Number(transferQuantity) <= (transferProduct.next_reserve_batch?.reserve_qty ?? 0) ? (
              <div className="mt-4 rounded-xl border border-blue-100 bg-blue-50 p-4 text-sm">
                <p className="mb-2 font-semibold text-slate-800">New balances</p>
                <div className="flex justify-between"><span>New Current Stock</span><span className="font-semibold tabular-nums">{transferProduct.old_stock_qty + Number(transferQuantity)}</span></div>
                <div className="mt-1 flex justify-between"><span>New Reserve Stock</span><span className="font-semibold tabular-nums">{transferProduct.new_stock_qty - Number(transferQuantity)}</span></div>
              </div>
            ) : null}
            {transferError ? <p role="alert" className="mt-4 text-sm text-red-600">{transferError}</p> : null}
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" disabled={transferSubmitting} onClick={() => setTransferProduct(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50">Cancel</button>
              <button type="submit" disabled={transferSubmitting || !canTransferReserveBatch(transferProduct) || !Number.isInteger(Number(transferQuantity)) || Number(transferQuantity) < 1 || Number(transferQuantity) > (transferProduct.next_reserve_batch?.reserve_qty ?? 0)} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60">Confirm Transfer</button>
            </div>
          </form>
        </div>
      ) : null}

      <ConfirmDialog
        open={archiveTarget !== null}
        title={`Archive ${archiveTarget ?? "storage location"}?`}
        message={<div><p>Archive this empty storage location? It can be restored from the Archived Locations list.</p>{archiveError ? <p role="alert" className="mt-2 text-red-600">{archiveError}</p> : null}</div>}
        confirmLabel="Archive"
        cancelLabel="Cancel"
        tone="danger"
        busy={archiveSubmitting}
        onConfirm={() => void archiveLocation()}
        onCancel={() => { if (!archiveSubmitting) { setArchiveTarget(null); setArchiveError(""); } }}
      />
      <ConfirmDialog
        open={restoreTarget !== null}
        title={`Restore ${restoreTarget?.code ?? "storage location"}?`}
        message={<div><p>Restore this location to the active warehouse list?</p>{restoreError ? <p role="alert" className="mt-2 text-red-600">{restoreError}</p> : null}</div>}
        confirmLabel="Restore"
        cancelLabel="Cancel"
        busy={restoreSubmitting}
        onConfirm={() => void restoreLocation()}
        onCancel={() => { if (!restoreSubmitting) { setRestoreTarget(null); setRestoreError(""); } }}
      />
      <ConfirmDialog
        open={transferConfirmOpen && Boolean(transferProduct)}
        title="Confirm Transfer to Store"
        message={transferProduct ? (
          <dl className="space-y-2 rounded-lg bg-slate-50 p-3">
            <div className="flex justify-between gap-4"><dt>Item</dt><dd className="text-right font-semibold text-slate-800">{transferProduct.name}</dd></div>
            <div className="flex justify-between gap-4"><dt>Bin ID</dt><dd className="font-mono text-slate-800">{realBinLocation(transferProduct.location) || "UNASSIGNED"}</dd></div>
            <div className="flex justify-between gap-4"><dt>Transfer quantity</dt><dd className="font-semibold text-slate-800">{transferQuantity}</dd></div>
            <div className="flex justify-between gap-4"><dt>New Current Stock</dt><dd className="font-semibold text-slate-800">{transferProduct.old_stock_qty + Number(transferQuantity)}</dd></div>
            <div className="flex justify-between gap-4"><dt>New Reserve Stock</dt><dd className="font-semibold text-slate-800">{transferProduct.new_stock_qty - Number(transferQuantity)}</dd></div>
          </dl>
        ) : null}
        confirmLabel="Confirm"
        cancelLabel="Cancel"
        busy={transferSubmitting}
        onConfirm={confirmStockTransfer}
        onCancel={() => setTransferConfirmOpen(false)}
      />
    </div>
  );
}

export default function WarehousePage() {
  return (
    <AdminOnly>
      <WarehousePageView />
    </AdminOnly>
  );
}
