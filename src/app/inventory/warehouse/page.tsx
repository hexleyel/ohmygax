"use client";

import { useEffect, useState } from "react";
import { listProducts, updateProduct } from "@/utils/api-services/productService";
import { listWarehouseLocations } from "@/utils/api-services/warehouseLocationService";
import { isGeneratedProductPlaceholder, realBinLocation } from "@/lib/binLocations";
import AdminOnly from "@/components/AdminOnly";
import ConfirmDialog from "@/components/ConfirmDialog";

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
};

type ArchivedLocation = { code: string; location_type: string; archived_at: string | null };

function hasPendingMargin(product: Product) {
  return Number(product.base_price) <= 0 || Number(product.selling_price) <= 0;
}

function WarehousePageView() {
  const [products, setProducts] = useState<Product[]>([]);
  const [search, setSearch] = useState("");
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
  const [addLocationOpen, setAddLocationOpen] = useState(false);
  const [rackCode, setRackCode] = useState("");
  const [locationType, setLocationType] = useState("RACK");
  const [addLocationError, setAddLocationError] = useState("");
  const [addLocationSubmitting, setAddLocationSubmitting] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState("");
  const [archiveError, setArchiveError] = useState("");
  const [archiveSubmitting, setArchiveSubmitting] = useState(false);
  const [viewArchiveOpen, setViewArchiveOpen] = useState(false);
  const [archivedLocations, setArchivedLocations] = useState<ArchivedLocation[]>([]);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [restoreCode, setRestoreCode] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState("");
  const [restoreSubmitting, setRestoreSubmitting] = useState(false);
  const [confirmNewLocationOpen, setConfirmNewLocationOpen] = useState(false);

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

  function requestStockTransfer(event: React.FormEvent) {
    event.preventDefault();
    const quantity = Number(transferQuantity);
    if (!transferProduct || !Number.isInteger(quantity) || quantity < 1 || quantity > transferProduct.new_stock_qty) return;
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

  function openAddLocation() {
    setRackCode("");
    setLocationType("RACK");
    setAddLocationError("");
    setAddLocationOpen(true);
  }

  function saveNewLocation(event: React.FormEvent) {
    event.preventDefault();
    setAddLocationError("");
    if (!rackCode.trim()) {
      setAddLocationError("Enter a bin or rack code.");
      return;
    }
    setConfirmNewLocationOpen(true);
  }

  async function confirmNewLocation() {
    const code = `${locationType}-${rackCode.trim().toUpperCase()}`;
    setAddLocationSubmitting(true);
    try {
      const response = await fetch("/api/inventory/locations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          location: code,
          location_type: locationType,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Failed to save location.");
      setConfirmNewLocationOpen(false);
      setAddLocationOpen(false);
      await load();
    } catch (error) {
      setConfirmNewLocationOpen(false);
      setAddLocationError(error instanceof Error ? error.message : "Failed to save location.");
    } finally {
      setAddLocationSubmitting(false);
    }
  }

  async function openArchive() {
    setViewArchiveOpen(true);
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

  async function restoreLocation(code: string) {
    setRestoreCode(code);
    setRestoreError("");
    setRestoreSubmitting(true);
    try {
      const response = await fetch("/api/inventory/locations", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Failed to restore location.");
      setArchivedLocations((locations) => locations.filter((location) => location.code !== code));
      await load();
    } catch (error) {
      setRestoreError(error instanceof Error ? error.message : "Failed to restore location.");
    } finally {
      setRestoreCode(null);
      setRestoreSubmitting(false);
    }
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
      setArchiveTarget("");
      await load();
    } catch (error) {
      setArchiveError(error instanceof Error ? error.message : "Failed to archive storage location.");
      setArchiveTarget("");
    } finally {
      setArchiveSubmitting(false);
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
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="flex items-center gap-2">
          <button type="button" onClick={openAddLocation} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700">
            <span aria-hidden="true" className="text-lg leading-none">+</span> Add Rack
          </button>
          <button type="button" onClick={openArchive} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50">
            View Archive
          </button>
        </div>
      </div>
      {locationError ? <p className="mb-3 text-sm text-red-600">{locationError}</p> : null}

      <div className="overflow-x-auto rounded-2xl border border-[#e2e8f0] bg-[#ffffff]">
        <table className="w-full min-w-[1050px] table-fixed text-left text-sm">
          <colgroup>
            <col className="w-[16%]" />
            <col className="w-[22%]" />
            <col className="w-[13%]" />
            <col className="w-[13%]" />
            <col className="w-[36%]" />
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
            {filteredEntries.map(([location, items]) => items.length === 0 ? (
              <tr key={location} className="border-t border-[#e2e8f0]">
                <td className="px-4 py-3 font-semibold">{location}</td>
                <td colSpan={3} className="px-4 py-3 text-sm text-slate-500">Empty storage location</td>
                <td className="py-3 pl-8 pr-5 text-right">
                  <button type="button" onClick={() => { setArchiveError(""); setArchiveTarget(location); }} className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:border-slate-500 hover:bg-slate-50">
                    Archive
                  </button>
                </td>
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
                        title="Locations holding products cannot be archived."
                        className="w-[82px] shrink-0 cursor-not-allowed rounded-md border border-slate-300 px-2 py-1.5 text-xs font-semibold text-slate-600 opacity-50"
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

      {addLocationOpen ? (
        <div className="fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-slate-900/50 p-4">
          <form role="dialog" aria-modal="true" aria-labelledby="add-location-title" onSubmit={saveNewLocation} className="my-8 w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl">
            <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">Warehouse</p>
            <h2 id="add-location-title" className="mb-5 text-xl font-semibold">Add Storage Location</h2>
            <label className="mb-4 block">
              <span className="mb-1 block text-sm text-slate-600">Bin / Rack Code</span>
              <div className="flex overflow-hidden rounded-lg border border-[#e2e8f0]">
                <span className="bg-slate-100 px-3 py-2 text-sm font-medium text-slate-600">{locationType}-</span>
                <input required maxLength={70} value={rackCode} onChange={(event) => setRackCode(event.target.value.toUpperCase())} placeholder="A-01" className="min-w-0 flex-1 px-3 py-2 text-sm outline-none" />
              </div>
              <span className="mt-1 block text-xs text-slate-500">Saved location: {locationType}-{rackCode.trim().toUpperCase() || "..."}</span>
            </label>
            <label className="mb-5 block">
              <span className="mb-1 block text-sm text-slate-600">Location Type</span>
              <select value={locationType} onChange={(event) => setLocationType(event.target.value)} className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-primary">
                <option value="RACK">Rack</option><option value="SHELF">Shelf</option>
              </select>
            </label>
            {addLocationError ? <p role="alert" className="mb-4 text-sm text-red-600">{addLocationError}</p> : null}
            <div className="flex justify-end gap-2">
              <button type="button" disabled={addLocationSubmitting} onClick={() => setAddLocationOpen(false)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50">Cancel</button>
              <button type="submit" disabled={addLocationSubmitting} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">{addLocationSubmitting ? "Savingâ€¦" : "Save Location"}</button>
            </div>
          </form>
        </div>
      ) : null}

      {confirmNewLocationOpen ? (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-900/55 p-4">
          <section role="dialog" aria-modal="true" aria-labelledby="confirm-new-location-title" className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
            <h2 id="confirm-new-location-title" className="text-lg font-semibold text-slate-900">Confirm New Location</h2>
            <p className="mt-2 text-sm text-slate-600">Review the storage location details before saving.</p>
            <dl className="mt-4 space-y-3 rounded-lg bg-slate-50 p-4 text-sm">
              <div className="flex justify-between gap-4"><dt className="text-slate-500">Code</dt><dd className="font-mono font-semibold text-slate-900">{locationType}-{rackCode.trim().toUpperCase()}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-slate-500">Type</dt><dd className="font-semibold capitalize text-slate-900">{locationType.toLowerCase()}</dd></div>
            </dl>
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" disabled={addLocationSubmitting} onClick={() => setConfirmNewLocationOpen(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60">Cancel</button>
              <button type="button" disabled={addLocationSubmitting} onClick={confirmNewLocation} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">{addLocationSubmitting ? "Savingâ€¦" : "Confirm"}</button>
            </div>
          </section>
        </div>
      ) : null}

      {viewArchiveOpen ? (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4">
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
              {archiveLoading ? <p className="p-6 text-center text-sm text-slate-500">Loading archived locationsâ€¦</p> : (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="min-w-full text-left text-sm">
                    <thead className="bg-slate-100 text-slate-500"><tr>
                      <th className="px-4 py-3">Bin Location</th><th className="px-4 py-3">Location Type</th><th className="px-4 py-3">Archived Date</th><th className="px-4 py-3 text-right">Action</th>
                    </tr></thead>
                    <tbody>
                      {archivedLocations.length ? archivedLocations.map((location) => (
                        <tr key={location.code} className="border-t border-slate-200">
                          <td className="px-4 py-3 font-mono">{location.code}</td>
                          <td className="px-4 py-3 capitalize">{location.location_type.toLowerCase()}</td>
                          <td className="px-4 py-3">{location.archived_at ? new Date(location.archived_at).toLocaleString() : "â€”"}</td>
                          <td className="px-4 py-3 text-right"><button type="button" disabled={restoreSubmitting} onClick={() => restoreLocation(location.code)} className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50">{restoreCode === location.code ? "Restoringâ€¦" : "Unarchive"}</button></td>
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
            <p className="text-xs font-semibold uppercase tracking-widest text-blue-600">Warehouse Stock Transfer</p>
            <h2 id="stock-transfer-title" className="mt-1 text-xl font-semibold">Transfer to Store</h2>
            <p className="mb-5 mt-1 text-sm text-slate-500">Move reserve stock into current sellable stock</p>
            <dl className="mb-5 grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 text-sm">
              <dt className="text-slate-500">Item</dt><dd className="text-right font-semibold">{transferProduct.name}</dd>
              <dt className="text-slate-500">Bin ID</dt><dd className="text-right font-mono">{realBinLocation(transferProduct.location) || "UNASSIGNED"}</dd>
              <dt className="text-slate-500">Current Stock</dt><dd className="text-right tabular-nums">{transferProduct.old_stock_qty}</dd>
              <dt className="text-slate-500">Reserve Stock</dt><dd className="text-right tabular-nums">{transferProduct.new_stock_qty}</dd>
            </dl>
            <label className="block text-sm font-medium text-slate-700">Quantity to transfer from Reserve to Current Stock
              <input autoFocus type="number" min="1" max={transferProduct.new_stock_qty} step="1" required value={transferQuantity} onChange={(event) => { setTransferQuantity(event.target.value); setTransferError(""); }} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-right tabular-nums" />
            </label>
            {Number.isInteger(Number(transferQuantity)) && Number(transferQuantity) >= 1 && Number(transferQuantity) <= transferProduct.new_stock_qty ? (
              <div className="mt-4 rounded-xl border border-blue-100 bg-blue-50 p-4 text-sm">
                <p className="mb-2 font-semibold text-slate-800">New balances</p>
                <div className="flex justify-between"><span>New Current Stock</span><span className="font-semibold tabular-nums">{transferProduct.old_stock_qty + Number(transferQuantity)}</span></div>
                <div className="mt-1 flex justify-between"><span>New Reserve Stock</span><span className="font-semibold tabular-nums">{transferProduct.new_stock_qty - Number(transferQuantity)}</span></div>
              </div>
            ) : null}
            {transferError ? <p role="alert" className="mt-4 text-sm text-red-600">{transferError}</p> : null}
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" disabled={transferSubmitting} onClick={() => setTransferProduct(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50">Cancel</button>
              <button type="submit" disabled={transferSubmitting || !Number.isInteger(Number(transferQuantity)) || Number(transferQuantity) < 1 || Number(transferQuantity) > transferProduct.new_stock_qty} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60">Confirm Transfer</button>
            </div>
          </form>
        </div>
      ) : null}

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
      <ConfirmDialog
        open={Boolean(archiveTarget)}
        title="Archive Empty Location?"
        message={archiveTarget ? `Archive ${archiveTarget}? It will be hidden from the active warehouse locations.` : null}
        confirmLabel="Archive Location"
        cancelLabel="Cancel"
        tone="danger"
        busy={archiveSubmitting}
        onConfirm={archiveLocation}
        onCancel={() => setArchiveTarget("")}
      />
      {archiveError ? <p role="alert" className="fixed bottom-4 right-4 z-[80] rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 shadow-lg">{archiveError}</p> : null}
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
