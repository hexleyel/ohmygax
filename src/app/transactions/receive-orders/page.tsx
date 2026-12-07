"use client";

import { useEffect, useState } from "react";
import CurrencyInput from "@/components/CurrencyInput";
import { useSession } from "@/context/SessionContext";
import { formatDateMDY, formatDateTimeMDY } from "@/lib/format";
import {
  PURCHASE_ORDER_STATUS_FILTERS,
  PurchaseOrderStatusBadge,
  PurchaseOrderStatusTabs,
  RECEIVE_ORDER_STATUS_FILTERS,
  type PurchaseOrderStatusCounts,
  type PurchaseOrderStatusFilter,
} from "@/components/PurchaseOrderStatus";
import { peso } from "@/lib/format";
import Pagination, { clampPage, pageSlice } from "@/components/Pagination";
import { validateReceipt, type LineStatus } from "@/lib/receiving";
import {
  listPurchaseOrders,
  receivePurchaseOrderLines,
} from "@/utils/api-services/purchaseOrderService";
import { listWarehouseLocations } from "@/utils/api-services/warehouseLocationService";
import { realBinLocation } from "@/lib/binLocations";

type POLine = {
  id: number;
  quantity: number;
  unit_cost: number;
  received_qty: number;
  missing_qty: number;
  damaged_qty: number;
  excess_qty: number;
  receive_status: string;
  receive_note: string | null;
  received_at: string | null;
  product: { product_id: number; name: string; sku: string; location?: string | null };
  warehouseLocation?: { code: string } | null;
};

type PO = {
  po_id: number;
  reference_no: string | null;
  status: string;
  total_amount: number;
  order_date: string;
  received_at: string | null;
  supplier: { name: string; email?: string | null };
  items: POLine[];
};

type ReceiptDraft = {
  actualQty: string;
  unitCost: string;
  location: string;
};
type ReceiptOverride = { line: POLine; type: "quantity" | "unit_price"; value: string; expected: number };
type ReceiptOverrideTokens = Record<number, { quantity?: string; unitCost?: string }>;

const PAGE_SIZE = 5;
/** Display labels for the shared status list, so the two can't drift apart. */
const STATUS_LABELS: Record<LineStatus, string> = {
  pending: "Pending",
  "back-order": "Back Order",
  complete: "Complete",
};

function deriveReceiptStatus(expectedQty: number, actualQty: number): Exclude<LineStatus, "pending"> {
  return expectedQty > 0 && actualQty >= expectedQty ? "complete" : "back-order";
}

function calculateExpectedTotal(line: POLine, draft?: ReceiptDraft) {
  const expectedQty = Math.max(0, line.quantity - line.received_qty);
  const quantity = draft?.actualQty.trim() ? Number(draft.actualQty) : expectedQty;
  const unitCost = Number(draft?.unitCost ?? line.unit_cost);
  return Number.isFinite(quantity) && Number.isFinite(unitCost) ? quantity * unitCost : 0;
}

function ReceiveOrdersPageView() {
  const { user } = useSession();
  const isAdmin = user?.role === "admin";
  const [orders, setOrders] = useState<PO[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] =
    useState<PurchaseOrderStatusFilter>("all");
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [viewing, setViewing] = useState<PO | null>(null);

  const [selectedPO, setSelectedPO] = useState<{ order: PO; lines: POLine[] } | null>(null);
  const [receiptDrafts, setReceiptDrafts] = useState<Record<number, ReceiptDraft>>({});
  const [receiptErrors, setReceiptErrors] = useState<Record<number, string>>({});
  const [warehouseLocations, setWarehouseLocations] = useState<string[]>([]);
  const [warehouseLocationsLoaded, setWarehouseLocationsLoaded] = useState(false);
  const [warehouseLocationsError, setWarehouseLocationsError] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmReceiptOpen, setConfirmReceiptOpen] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const [overrideQueue, setOverrideQueue] = useState<ReceiptOverride[]>([]);
  const [overrideIndex, setOverrideIndex] = useState(0);
  const [adminPin, setAdminPin] = useState("");
  const [overrideTokens, setOverrideTokens] = useState<ReceiptOverrideTokens>({});
  const [overrideAuthorizing, setOverrideAuthorizing] = useState(false);


  async function load() {
    setLoading(true);
    try {
      setOrders(
        (await listPurchaseOrders({ all: "1", receivableOnly: "1" }))
          .filter((order: PO) => order.status !== "issued" && order.status !== "cancelled"),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load orders");
    } finally {
      setLoading(false);
    }
  }

  // Load the full order set once; filtering and pagination are client-side.
  useEffect(() => {
    let active = true;
    listPurchaseOrders({ all: "1", receivableOnly: "1" })
      .then((rows) => {
        if (active) {
          setOrders(rows.filter((order: PO) => order.status !== "issued" && order.status !== "cancelled"));
          setPage(1);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : "Failed to load orders");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    listWarehouseLocations({ emptyOnly: true })
      .then((locations) => {
        if (!active) return;
        setWarehouseLocations(locations);
        setWarehouseLocationsError("");
      })
      .catch((err) => {
        if (active) setWarehouseLocationsError(err instanceof Error ? err.message : "Could not load empty storage locations.");
      })
      .finally(() => {
        if (active) setWarehouseLocationsLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  function openReceive(order: PO) {
    const lines = order.items.filter((line) => !isLineComplete(line));
    setViewing(null);
    setSelectedPO({ order, lines });
    setReceiptDrafts(Object.fromEntries(lines.map((line) => [line.id, {
      actualQty: String(Math.max(0, line.quantity - line.received_qty)),
      unitCost: Number(line.unit_cost).toFixed(2),
      location: realBinLocation(line.product.location, line.warehouseLocation?.code) ?? "",
    }])));
    setReceiptErrors({});
    setDialogError("");
  }

  function updateReceiptDraft(lineId: number, patch: Partial<ReceiptDraft>) {
    setReceiptDrafts((current) => ({ ...current, [lineId]: { ...current[lineId], ...patch } }));
    setReceiptErrors((current) => ({ ...current, [lineId]: "" }));
  }

  function updateReceiptQuantity(lineId: number, actualQty: string) {
    const line = selectedPO?.lines.find((item) => item.id === lineId);
    const expectedQty = line ? Math.max(0, line.quantity - line.received_qty) : 0;
    if (line && !isAdmin && Number.isInteger(Number(actualQty)) && Number(actualQty) > expectedQty) {
      setOverrideQueue([{ line, type: "quantity", value: actualQty, expected: expectedQty }]);
      setOverrideIndex(0);
      setAdminPin("");
      setDialogError("");
      return;
    }
    setReceiptDrafts((current) => {
      const draft = current[lineId];
      return { ...current, [lineId]: { ...draft, actualQty } };
    });
    setOverrideTokens((current) => ({ ...current, [lineId]: { ...current[lineId], quantity: undefined } }));
    setReceiptErrors((current) => ({ ...current, [lineId]: "" }));
  }

  function updateReceiptUnitCost(lineId: number, unitCost: string) {
    const line = selectedPO?.lines.find((item) => item.id === lineId);
    if (line && !isAdmin && Number.isFinite(Number(unitCost)) && Number(unitCost) > Number(line.unit_cost) + 0.000001) {
      setOverrideQueue([{ line, type: "unit_price", value: unitCost, expected: Number(line.unit_cost) }]);
      setOverrideIndex(0);
      setAdminPin("");
      setDialogError("");
      return;
    }
    setReceiptDrafts((current) => {
      const draft = current[lineId];
      return { ...current, [lineId]: { ...draft, unitCost } };
    });
    setOverrideTokens((current) => ({ ...current, [lineId]: { ...current[lineId], unitCost: undefined } }));
    setReceiptErrors((current) => ({ ...current, [lineId]: "" }));
  }

  function closeReceive() {
    setSelectedPO(null);
    setReceiptDrafts({});
    setReceiptErrors({});
    setDialogError("");
    setOverrideQueue([]);
    setOverrideIndex(0);
    setAdminPin("");
    setOverrideTokens({});
  }

  function reportDiscrepancy(order: PO) {
    const reference = order.reference_no || `PO-${order.po_id}`;
    const subject = `Discrepancy Report: ${reference} - ${order.supplier.name}`;
    const itemDetails = order.items.map((line) => {
      const issues = [
        line.missing_qty ? `Missing: ${line.missing_qty}` : null,
        line.damaged_qty ? `Damaged: ${line.damaged_qty}` : null,
        line.excess_qty ? `Excess: ${line.excess_qty}` : null,
      ].filter(Boolean).join(", ");
      return [
        `- Product: ${line.product.name}`,
        `  Ordered Qty: ${line.quantity}`,
        `  Received Qty: ${line.received_qty}`,
        `  Issue Description: ${issues || line.receive_note || ""}`,
      ].join("\n");
    }).join("\n\n");
    const body = [
      "Hi Team,",
      "",
      `We noted a discrepancy with the recent delivery under PO #${reference}.`,
      "",
      "Details of concern (damaged / incomplete qty / other):",
      itemDetails || "- Product: \n- Ordered Qty: \n- Received Qty: \n- Issue Description: ",
      "",
      "Please advise on replacement or credit memo.",
      "",
      "Thank you,",
      "OHMYGAS Store",
    ].join("\n");
    const mailto = `mailto:${encodeURIComponent(order.supplier.email || "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    window.open(mailto, "_blank");
  }

  function getReceiptErrors() {
    if (!selectedPO) return {} as Record<number, string>;
    const errors: Record<number, string> = {};
    for (const line of selectedPO.lines) {
      const draft = receiptDrafts[line.id];
      const actual = Number(draft?.actualQty);
      const remaining = Math.max(0, line.quantity - line.received_qty);
      if (!draft?.actualQty.trim() || !Number.isInteger(actual) || actual < 0) {
        errors[line.id] = "Enter a whole number of zero or more.";
        continue;
      }
      if (!Number.isFinite(Number(draft.unitCost)) || Number(draft.unitCost) < 0) {
        errors[line.id] = "Enter a valid unit cost of zero or more.";
        continue;
      }
      const status = deriveReceiptStatus(remaining, actual);
      const totalReceived = line.received_qty + actual;
      const missing = Math.max(0, line.quantity - totalReceived);
      const problem = validateReceipt({
        orderedQty: line.quantity,
        receivedQty: totalReceived,
        missingQty: missing,
        damagedQty: line.damaged_qty,
        excessQty: Math.max(0, totalReceived - line.quantity),
        status,
        note: line.receive_note?.trim() || (status === "back-order" ? `Short received: ${actual} of ${remaining} units received.` : ""),
      });
      if (problem) {
        errors[line.id] = problem;
        continue;
      }
      const assignedLocation = realBinLocation(line.product.location, line.warehouseLocation?.code);
      if (actual > 0 && !assignedLocation && !draft.location.trim()) {
        errors[line.id] = warehouseLocationsError || (warehouseLocationsLoaded && warehouseLocations.length === 0
          ? "No empty racks available. Add an empty rack in Stock Transfer before receiving this product."
          : "Choose an empty storage location for received items.");
      }
    }
    return errors;
  }

  function beginConfirmReceipt() {
    const errors = getReceiptErrors();
    setReceiptErrors(errors);
    if (Object.values(errors).some(Boolean)) {
      setDialogError("Review the highlighted line items before confirming receipt.");
      return;
    }
    setDialogError("");
    setConfirmReceiptOpen(true);
  }

  async function saveReceive(tokens: ReceiptOverrideTokens = overrideTokens) {
    if (!selectedPO) return;
    setDialogError("");
    const errors = getReceiptErrors();
    setReceiptErrors(errors);
    if (Object.values(errors).some(Boolean)) {
      setDialogError("Review the highlighted line items before confirming receipt.");
      setConfirmReceiptOpen(false);
      return;
    }

    setSaving(true);
    try {
      const items = selectedPO.lines.map((line) => ({
        item_id: line.id,
        status: deriveReceiptStatus(Math.max(0, line.quantity - line.received_qty), Number(receiptDrafts[line.id].actualQty)),
        received_qty: Number(receiptDrafts[line.id].actualQty),
        unit_cost: Number(receiptDrafts[line.id].unitCost),
        ...(tokens[line.id]?.quantity ? { quantity_override_token: tokens[line.id].quantity } : {}),
        ...(tokens[line.id]?.unitCost ? { unit_cost_override_token: tokens[line.id].unitCost } : {}),
        location: receiptDrafts[line.id].location.trim().toUpperCase(),
        note: line.receive_note?.trim() || (deriveReceiptStatus(Math.max(0, line.quantity - line.received_qty), Number(receiptDrafts[line.id].actualQty)) === "back-order"
          ? `Short received: ${Number(receiptDrafts[line.id].actualQty)} of ${Math.max(0, line.quantity - line.received_qty)} units received.`
          : ""),
      }));
      await receivePurchaseOrderLines(selectedPO.order.po_id, items);
      setWarehouseLocations((locations) => locations.filter((location) => !items.some((item) => item.location === location)));
      try {
        setWarehouseLocations(await listWarehouseLocations({ emptyOnly: true }));
        setWarehouseLocationsError("");
      } catch {
        // The receipt has already committed. Keep the local options filtered
        // until the empty-bin list can be refreshed on the next visit.
      }
      closeReceive();
      setConfirmReceiptOpen(false);
      await load();
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  }

  function beginSaveReceipt() {
    if (!selectedPO) return;
    const overrides: ReceiptOverride[] = [];
    if (!isAdmin) {
      for (const line of selectedPO.lines) {
        const draft = receiptDrafts[line.id];
        const actualQty = Number(draft?.actualQty);
        const unitCost = Number(draft?.unitCost);
        const expectedQty = Math.max(0, line.quantity - line.received_qty);
        if (Number.isInteger(actualQty) && actualQty > expectedQty && !overrideTokens[line.id]?.quantity) overrides.push({ line, type: "quantity", value: String(actualQty), expected: expectedQty });
        if (Number.isFinite(unitCost) && unitCost > Number(line.unit_cost) + 0.000001 && !overrideTokens[line.id]?.unitCost) overrides.push({ line, type: "unit_price", value: String(unitCost), expected: Number(line.unit_cost) });
      }
    }
    if (!overrides.length) {
      void saveReceive(overrideTokens);
      return;
    }
    setOverrideQueue(overrides);
    setOverrideIndex(0);
    setAdminPin("");
    setConfirmReceiptOpen(false);
  }

  async function authorizeReceiptOverride() {
    const override = overrideQueue[overrideIndex];
    if (!override) return;
    const overrideValue = Number(override.value);
    if (override.type === "quantity" && (!Number.isInteger(overrideValue) || overrideValue < 1)) {
      setDialogError("Enter a positive whole-number quantity.");
      return;
    }
    if (override.type === "unit_price" && (!Number.isFinite(overrideValue) || overrideValue < 0)) {
      setDialogError("Enter a valid unit cost of zero or more.");
      return;
    }
    if (!/^\d{6}$/.test(adminPin)) {
      setDialogError("Enter the 6-digit Administrator PIN.");
      return;
    }
    setOverrideAuthorizing(true);
    setDialogError("");
    try {
      const response = await fetch("/api/auth/verify-admin-pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pin: adminPin,
          product_id: override.line.product.product_id,
          override_type: override.type === "unit_price" ? "unit_price" : "quantity",
          ...(override.type === "quantity" ? { quantity: overrideValue } : { unit_price: overrideValue }),
        }),
      });
      const result = await response.json();
      if (!response.ok || typeof result.authorization !== "string") throw new Error(result.error || "Unable to authorize this receipt override.");
      const nextTokens = { ...overrideTokens, [override.line.id]: {
        ...overrideTokens[override.line.id],
        ...(override.type === "quantity" ? { quantity: result.authorization } : { unitCost: result.authorization }),
      } };
      setReceiptDrafts((current) => ({
        ...current,
        [override.line.id]: {
          ...current[override.line.id],
          ...(override.type === "quantity" ? { actualQty: String(overrideValue) } : { unitCost: String(overrideValue) }),
        },
      }));
      setOverrideTokens(nextTokens);
      setAdminPin("");
      setDialogError("");
      if (overrideIndex + 1 < overrideQueue.length) setOverrideIndex((index) => index + 1);
      else {
        setOverrideQueue([]);
        setOverrideIndex(0);
        await saveReceive(nextTokens);
      }
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : "Unable to authorize this receipt override.");
    } finally {
      setOverrideAuthorizing(false);
    }
  }

  const filteredOrders = orders.filter((order) => {
    if (statusFilter === "all") return true;
    return order.status === statusFilter;
  });
  const statusCounts = PURCHASE_ORDER_STATUS_FILTERS.reduce(
    (counts, status) => {
      counts[status] = status === "all"
        ? orders.length
        : orders.filter((order) => order.status === status).length;
      return counts;
    },
    {} as PurchaseOrderStatusCounts,
  );
  const currentPage = clampPage(page, filteredOrders.length, PAGE_SIZE);
  const visibleOrders = pageSlice(filteredOrders, currentPage, PAGE_SIZE);
  function isLineComplete(line: POLine) {
    const status = String(line.receive_status || "").trim().toLowerCase();
    return ["complete", "completed", "received"].includes(status);
  }

  return (
    <div className="min-h-screen bg-slate-50 p-6 text-slate-900">
      <div className="mb-6">
        <p className="text-sm uppercase tracking-[0.3em] text-blue-600">
          Transactions
        </p>
        <h1 className="text-3xl font-semibold uppercase">Receive Orders</h1>
      </div>

      {!selectedPO ? <>
      <PurchaseOrderStatusTabs
        value={statusFilter}
        counts={statusCounts}
        filters={RECEIVE_ORDER_STATUS_FILTERS}
        onChange={(status) => { setStatusFilter(status); setPage(1); }}
      />

      {error ? (
        <p className="mb-4 rounded-lg bg-red-50 px-4 py-3 text-sm font-medium text-red-600">
          {error}
        </p>
      ) : null}

      {loading ? (
        <p className="rounded-2xl border border-[#e2e8f0] bg-white px-4 py-6 text-center text-sm text-slate-500">
          Loading...
        </p>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-[#e2e8f0] bg-white">
          <table className="min-w-full text-left text-sm">
            <thead className="bg-[#f1f5f9] text-slate-500">
              <tr>
                <th className="px-4 py-3">PO #</th>
                <th className="px-4 py-3">Supplier</th>
                <th className="px-4 py-3 text-right">Total</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {visibleOrders.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                    No purchase orders in this view.
                  </td>
                </tr>
              ) : visibleOrders.map((order) => {
                const canReceive = order.status === "pending" || order.status === "back-order";
                const receivableLines = canReceive ? order.items.filter((line) => !isLineComplete(line)) : [];
                return (
                  <tr key={order.po_id} className="border-t border-[#e2e8f0]">
                    <td className="px-4 py-3 text-slate-900">
                      {order.reference_no || `PO #${order.po_id}`}
                    </td>
                    <td className="px-4 py-3">{order.supplier.name}</td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {peso(Number(order.total_amount))}
                    </td>
                    <td className="px-4 py-3">
                      <PurchaseOrderStatusBadge status={order.status} />
                    </td>
                    <td className="px-4 py-3">{formatDateMDY(order.order_date)}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setViewing(order)}
                          className="rounded-md border border-[#e2e8f0] px-2 py-1 text-sm text-slate-600 hover:border-blue-600 hover:text-blue-700"
                        >
                          View
                        </button>
                        {receivableLines.length ? (
                          <button
                            type="button"
                            onClick={() => openReceive(order)}
                            className="rounded-md bg-blue-600 px-3 py-1 text-sm font-semibold text-white transition hover:bg-blue-700"
                          >
                            Receive
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Pagination
        page={currentPage}
        total={filteredOrders.length}
        size={PAGE_SIZE}
        onChange={setPage}
        label="purchase orders"
      />
      </> : null}

      {viewing && !selectedPO ? (
        <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4">
          <div className="my-8 w-full max-w-4xl overflow-hidden rounded-2xl bg-white shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e2e8f0] bg-[#f8fafc] px-5 py-4">
              <div>
                <h2 className="font-mono text-lg font-bold">{viewing.reference_no || `PO #${viewing.po_id}`}</h2>
                <p className="text-sm text-slate-500">{viewing.supplier.name} | {formatDateTimeMDY(viewing.order_date)}</p>
              </div>
              <div className="flex items-center gap-3">
                <PurchaseOrderStatusBadge status={viewing.status} />
                <span className="font-semibold tabular-nums">{peso(Number(viewing.total_amount))}</span>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-sm">
                <thead className="text-slate-500">
                    <tr className="border-b border-[#e2e8f0] text-sm uppercase tracking-wide">
                    <th className="px-4 py-3">Product</th>
                    <th className="px-4 py-3">Bin Location</th>
                    <th className="px-4 py-3 text-right">Ordered</th>
                    <th className="px-4 py-3 text-right">Received</th>
                    <th className="px-4 py-3 text-right">Unit Cost (₱)</th>
                    <th className="px-4 py-3 text-right">Expected Total (₱)</th>
                    <th className="px-4 py-3">Item Status</th>
                  </tr>
                </thead>
                <tbody>
                  {viewing.items.map((line) => (
                    <tr key={line.id} className="border-b border-[#e2e8f0] last:border-0">
                      <td className="px-4 py-3">
                        <p>{line.product.name}</p>
                        <p className="text-sm text-slate-500">{line.product.sku}</p>
                      </td>
                      <td className="px-4 py-3">{realBinLocation(line.product.location, line.warehouseLocation?.code) || "UNASSIGNED"}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{line.quantity}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{line.received_qty}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{peso(Number(line.unit_cost))}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{peso(line.quantity * Number(line.unit_cost))}</td>
                      <td className="px-4 py-3">
                        <PurchaseOrderStatusBadge status={line.receive_status} />
                        {(line.missing_qty || line.damaged_qty || line.excess_qty) ? (
                          <p className="mt-1 font-medium text-amber-700">
                            {[line.missing_qty ? `${line.missing_qty} missing` : null, line.damaged_qty ? `${line.damaged_qty} damaged` : null, line.excess_qty ? `${line.excess_qty} excess` : null].filter(Boolean).join(" · ")}
                          </p>
                        ) : null}
                        {line.receive_note ? <p className="mt-1 text-sm text-slate-500">{line.receive_note}</p> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[#e2e8f0] p-4">
              {isAdmin && viewing.status.toLowerCase().replaceAll("_", "-") === "back-order" ? <button
                type="button"
                disabled={!viewing.supplier.email}
                title={viewing.supplier.email ? `Email ${viewing.supplier.email}` : "Supplier email is not available"}
                onClick={() => reportDiscrepancy(viewing)}
                className="rounded-lg border border-amber-300 px-4 py-2 text-sm font-semibold text-amber-800 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Report Discrepancy
              </button> : null}
              <button type="button" onClick={() => setViewing(null)} className="rounded-lg border border-[#e2e8f0] px-4 py-2 text-sm text-slate-600">Close</button>
            </div>
          </div>
        </div>
      ) : null}
      {selectedPO ? (
        <section className="mt-6 w-full rounded-2xl border border-slate-200 bg-white p-4 shadow-sm md:p-6">
          <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">Receive Purchase Order</p>
              <h2 className="font-mono text-lg font-bold">{selectedPO.order.reference_no || `PO #${selectedPO.order.po_id}`}</h2>
              <p className="text-sm text-slate-600">{selectedPO.order.supplier.name} · {formatDateTimeMDY(selectedPO.order.order_date)}</p>
            </div>
            <PurchaseOrderStatusBadge status={selectedPO.order.status} />
          </div>
          <div className="w-full">
            <table className="w-full table-fixed text-left text-sm">
              <colgroup><col className="w-[4%]" /><col className="w-[17%]" /><col className="w-[8%]" /><col className="w-[9%]" /><col className="w-[12%]" /><col className="w-[14%]" /><col className="w-[10%]" /><col className="w-[26%]" /></colgroup>
              <thead className="text-xs font-semibold uppercase tracking-wide text-slate-500"><tr className="border-b border-slate-300"><th className="pb-2 pr-2">#</th><th className="pb-2 pr-2">Item</th><th className="pb-2 pr-2 text-right">Expected Qty</th><th className="px-2 pb-2 text-right">Actual Qty</th><th className="px-2 pb-2 text-right">Unit Cost (₱)</th><th className="px-2 pb-2 text-right">Expected Total (₱)</th><th className="px-2 pb-2">Status</th><th className="pb-2 pl-2">Storage Location</th></tr></thead>
              <tbody>
                {selectedPO.lines.map((line, index) => {
                  const draft = receiptDrafts[line.id];
                  const remaining = Math.max(0, line.quantity - line.received_qty);
                  const expectedTotal = calculateExpectedTotal(line, draft);
                  const assignedLocation = realBinLocation(line.product.location, line.warehouseLocation?.code) ?? "";
                  const locationLocked = assignedLocation.length > 0;
                  const noEmptyLocations = warehouseLocationsLoaded && !warehouseLocationsError && warehouseLocations.length === 0;
                  return <tr key={line.id} className="border-b border-slate-200 align-top">
                    <td className="py-3 pr-2 tabular-nums">{index + 1}</td>
                    <td className="py-3 pr-2"><span className="block truncate" title={line.product.name}>{line.product.name}</span><span className="text-xs text-slate-500">{line.product.sku}</span></td>
                    <td className="whitespace-nowrap py-3 pr-2 text-right tabular-nums">{remaining}</td>
                    <td className="px-2 py-2">
                      <input type="number" min={0} step={1} aria-label={`Actual quantity for ${line.product.name}`} aria-invalid={Boolean(receiptErrors[line.id])} className={`no-spinner w-full min-w-0 rounded-md border bg-white px-2 py-2 text-right tabular-nums ${receiptErrors[line.id] ? "border-red-500" : "border-slate-300"}`} value={draft?.actualQty ?? ""} onChange={(event) => {
                        const actualQty = event.target.value;
                        updateReceiptQuantity(line.id, actualQty);
                      }} />
                      {receiptErrors[line.id] ? <span role="alert" className="mt-1 block text-[10px] text-red-600">{receiptErrors[line.id]}</span> : null}
                    </td>
                    <td className="px-2 py-2"><CurrencyInput aria-label={`Unit cost for ${line.product.name}`} value={draft?.unitCost ?? ""} onChange={(value) => updateReceiptUnitCost(line.id, value)} className="w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 py-2 text-right tabular-nums" /></td>
                    <td className="whitespace-nowrap px-2 py-2 text-right text-xs font-semibold tabular-nums text-slate-800">{peso(expectedTotal)}</td>
                    <td className="px-2 py-2"><span role="status" aria-label={`Receipt status for ${line.product.name}: ${STATUS_LABELS[deriveReceiptStatus(remaining, Number(draft?.actualQty ?? 0))]}`} className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${deriveReceiptStatus(remaining, Number(draft?.actualQty ?? 0)) === "complete" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>{STATUS_LABELS[deriveReceiptStatus(remaining, Number(draft?.actualQty ?? 0))]}</span></td>
                    <td className="py-2 pl-2">
                      <select
                        aria-label={`Storage location for ${line.product.name}`}
                        disabled={locationLocked || !warehouseLocationsLoaded || Boolean(warehouseLocationsError) || noEmptyLocations}
                        value={locationLocked ? assignedLocation : draft?.location ?? ""}
                        onChange={(event) => updateReceiptDraft(line.id, { location: event.target.value })}
                        className={`w-full min-w-0 rounded-md border bg-white px-2 py-2 text-xs text-slate-900 disabled:cursor-not-allowed disabled:bg-slate-100 ${receiptErrors[line.id] && Number(draft?.actualQty) > 0 ? "border-red-500" : "border-slate-300"}`}
                      >
                        {locationLocked ? <option value={assignedLocation}>{assignedLocation} · Assigned to this product</option> : <option value="">Select an empty bin</option>}
                        {!locationLocked ? warehouseLocations.map((location) => <option key={location} value={location}>{location} · Empty</option>) : null}
                      </select>
                      {!locationLocked && warehouseLocationsError ? <span role="alert" className="mt-1 block text-[10px] text-red-600">{warehouseLocationsError}</span> : null}
                      {!locationLocked && noEmptyLocations ? <span role="alert" className="mt-1 block text-[10px] text-amber-700">No empty racks available — add one in <a className="underline" href="/inventory/stock-transfer">Stock Transfer</a>.</span> : null}
                      {locationLocked ? <span className="mt-1 block text-[10px] text-slate-500">This product is already assigned to this bin.</span> : null}
                      {receiptErrors[line.id] && Number(draft?.actualQty) > 0 ? <span role="alert" className="mt-1 block text-[10px] text-red-600">{receiptErrors[line.id]}</span> : null}
                    </td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
          {dialogError ? <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{dialogError}</p> : null}
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" disabled={saving} onClick={closeReceive} className="rounded-lg border border-[#e2e8f0] px-4 py-2 text-sm text-slate-600 disabled:opacity-60">Back</button>
            <button type="button" disabled={saving} onClick={beginConfirmReceipt} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:opacity-60">Confirm Receipt</button>
          </div>
        </section>
      ) : null}
      {selectedPO && confirmReceiptOpen ? (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/50 p-4" role="presentation">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-receipt-title"
            aria-describedby="confirm-receipt-message"
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
          >
            <h2 id="confirm-receipt-title" className="text-lg font-semibold text-slate-900">
              Confirm Order Receipt?
            </h2>
            <p id="confirm-receipt-message" className="mt-2 text-sm leading-6 text-slate-600">
              Confirm the quantities and storage locations for all {selectedPO.lines.length} receivable line items. Stock and receipt records will update together.
            </p>
            <div className="mt-3 max-h-48 space-y-2 overflow-y-auto rounded-lg bg-slate-50 p-3 text-sm">
              {selectedPO.lines.map((line) => {
                const draft = receiptDrafts[line.id];
                return <div key={line.id} className="flex justify-between gap-3"><span className="min-w-0 truncate">{line.product.name}: {draft?.actualQty || 0} × {peso(Number(draft?.unitCost || 0))}</span><span className="shrink-0 font-medium tabular-nums">{peso(calculateExpectedTotal(line, draft))}</span></div>;
              })}
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => setConfirmReceiptOpen(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={beginSaveReceipt}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
              >
                {saving ? "Saving…" : "Confirm & Save"}
              </button>
            </div>
          </section>
        </div>
      ) : null}
      {selectedPO && overrideQueue[overrideIndex] ? (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/60 p-4">
          <section role="dialog" aria-modal="true" aria-labelledby="receive-override-title" className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
            {(() => {
              const override = overrideQueue[overrideIndex];
              const quantityOverride = override.type === "quantity";
              const overrideAmount = Number(override.value);
              return <>
                <p className="text-xs font-bold uppercase tracking-widest text-amber-700">ADMINISTRATOR AUTHORIZATION</p>
                <h2 id="receive-override-title" className="mt-1 text-lg font-semibold text-slate-900">{quantityOverride ? "Override available stock" : "Change unit price"}</h2>
                <p className="mt-2 text-sm text-slate-600">{override.line.product.name}</p>
                <p className="mt-2 text-sm text-slate-600">{quantityOverride
                  ? `Expected PO quantity: ${override.expected}. Enter the quantity to authorize increasing above the expected order quantity.`
                  : `Expected PO unit cost: ${peso(override.expected)}. Enter the unit cost to authorize increasing above the expected cost.`}</p>
                <label className="mt-4 block text-sm font-semibold text-slate-700">{quantityOverride ? "Actual quantity" : "Unit Cost (₱)"}
                  {quantityOverride ? <input type="number" min={0} step={1} inputMode="numeric" autoFocus value={override.value} onChange={(event) => setOverrideQueue((current) => current.map((item, index) => index === overrideIndex ? { ...item, value: event.target.value } : item))} className="mt-1 h-12 w-full rounded-lg border border-slate-300 px-3 text-center text-lg tabular-nums" /> : <CurrencyInput aria-label="Override received unit cost" autoFocus value={override.value} onChange={(value) => setOverrideQueue((current) => current.map((item, index) => index === overrideIndex ? { ...item, value } : item))} className="mt-1 h-12 w-full rounded-lg border border-slate-300 px-3 text-right text-lg tabular-nums" />}
                </label>
                <label className="mt-4 block text-sm font-semibold text-slate-700">6-digit Administrator PIN
                  <input type="password" inputMode="numeric" pattern="[0-9]*" maxLength={6} autoComplete="one-time-code" value={adminPin} onChange={(event) => { setAdminPin(event.target.value.replace(/\D/g, "").slice(0, 6)); setDialogError(""); }} onKeyDown={(event) => { if (event.key === "Enter" && adminPin.length === 6 && !overrideAuthorizing) void authorizeReceiptOverride(); }} className="mt-1 h-12 w-full rounded-lg border border-slate-300 px-3 text-center text-xl tracking-[0.5em]" />
                </label>
                {dialogError ? <p role="alert" className="mt-3 text-sm text-red-700">{dialogError}</p> : null}
                <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row">
                  <button type="button" disabled={overrideAuthorizing} onClick={() => { setOverrideQueue([]); setAdminPin(""); setDialogError(""); }} className="min-h-11 flex-1 rounded-lg border border-slate-300 px-4 font-semibold text-slate-700">Cancel</button>
                  <button type="button" disabled={overrideAuthorizing || adminPin.length !== 6 || !Number.isFinite(overrideAmount)} onClick={authorizeReceiptOverride} className="min-h-11 flex-1 rounded-lg bg-blue-600 px-4 font-bold text-white disabled:opacity-50">{overrideAuthorizing ? "Verifying…" : "Authorize override"}</button>
                </div>
              </>;
            })()}
          </section>
        </div>
      ) : null}
    </div>
  );
}

export default function ReceiveOrdersPage() {
  return <ReceiveOrdersPageView />;
}

function QtyField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        {label}
      </span>
      <input
        type="number"
        min={0}
        step={1}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="no-spinner w-full rounded-lg border border-[#e2e8f0] bg-white px-2 py-2 text-right tabular-nums text-slate-900"
      />
    </label>
  );
}
