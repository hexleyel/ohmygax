"use client";

import { useEffect, useRef, useState } from "react";
import CurrencyInput from "@/components/CurrencyInput";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "@/context/SessionContext";
import { listCustomers } from "@/utils/api-services/customerService";
import { listProducts } from "@/utils/api-services/productService";
import {
  cancelDelivery,
  completeDelivery,
  createDelivery,
  dispatchDelivery,
  listDeliveries,
  updateDelivery,
} from "@/utils/api-services/deliveryService";
import ConfirmDialog from "@/components/ConfirmDialog";
import DatePicker from "@/components/DatePicker";
import Pagination from "@/components/Pagination";
import { getSettings } from "@/utils/api-services/settingsService";
import { CONTACT_NUMBER_HINT, isValidContactNumber, isValidPhMobile, PH_MOBILE_HINT } from "@/lib/validation";
import { calculateCartTotals, calculateVatAmount } from "@/lib/calc";
import { isCylinderProduct as isLpgCylinderProduct } from "@/lib/productCategories";
import { formatDateMDY, formatDateTimeMDY } from "@/lib/format";
import { purchaseOrderBaseProductName, purchaseOrderVariantName } from "@/lib/purchaseOrderLineKey";

type Delivery = {
  delivery_id: number;
  customer_id: number;
  reference_no: string | null;
  sales_order_no: string | null;
  notes: string | null;
  payment_method: string | null;
  gcash_mobile?: string | null;
  gcash_reference?: string | null;
  eta: string | null;
  created_at: string;
  status: string;
  address: string;
  total_amount: number;
  delivery_fee?: number;
  discount_amount?: number;
  appliedDiscounts?: AppliedDeliveryDiscount[];
  customFees?: { id: number; name: string; amount: number | string; unit_type: string }[];
  customer: { name: string; phone?: string | null; email?: string | null };
  items: { id: number; product_id: number; product: { name: string; sku?: string | null; category?: string | null; type?: string | null; selling_price?: number | string }; quantity: number; unit_price?: number | string | null; without_cylinder_qty?: number; returned_cylinder_qty?: number; cylinder_fee?: number | string }[];
};

type CatalogDiscount = { discount_id: number; code: string; name: string; type: "PERCENTAGE" | "FIXED"; value: number; threshold_units: number | null; status: string };
type AdditionalFee = { fee_id: number; name: string; amount: number | string; unit_type: "flat" | "per_lpg_unit" };
type AppliedDeliveryDiscount = { discount_id: number | null; code: string; name: string; type: string; value: number | string; amount: number | string };

type DeliveryLineInput = {
  product_id: number;
  product_search: string;
  product_family: string;
  variant_search: string;
  quantity: number;
  quantityOverrideToken?: string;
  quantityTouched?: boolean;
  without_cylinder_qty: number;
  unitPrice?: number;
  unitPriceOverrideToken?: string;
  unitPriceDraft?: string;
};

type DeliveryAuthorizationRequest =
  | { type: "quantity"; source: "create" | "edit"; index: number; product: any; value: string; previous: number }
  | { type: "unit_price"; source: "create" | "edit"; index: number; product: any; value: string; previous: string }
  | { type: "discount"; source: "create" | "edit"; discount: CatalogDiscount; amount: string; action: "add" | "remove" };

type DeliveryDiscountModalState = {
  source: "create" | "edit";
  discount: CatalogDiscount;
  amount: string;
  defaultAmount: number;
  maxAmount: number;
};

function emptyDeliveryLine(): DeliveryLineInput {
  return { product_id: 0, product_search: "", product_family: "", variant_search: "", quantity: 0, without_cylinder_qty: 0 };
}

function currentStockOf(product: any) {
  return Number(product?.old_stock_qty ?? product?.current_stock ?? 0) || 0;
}

function reserveStockOf(product: any) {
  return Math.max(0, Number(product?.new_stock_qty ?? product?.reserve_stock ?? 0) || 0);
}

function deliveryStockIssue(lines: DeliveryLineInput[], products: any[]) {
  void lines; void products;
  return "";
}

function hasStartedDeliveryLine(line: DeliveryLineInput) {
  return line.product_id > 0 || Boolean(line.product_search.trim() || line.product_family.trim() || line.variant_search.trim()) || Boolean(line.quantityTouched) || line.quantity !== 0;
}

function isValidDeliveryLine(line: DeliveryLineInput) {
  return Number.isInteger(line.product_id) && line.product_id > 0 && Number.isInteger(line.quantity) && line.quantity > 0;
}

function deliveryProductFamily(product: any): string {
  return purchaseOrderBaseProductName({
    category: String(product?.category ?? ""),
    name: String(product?.name ?? ""),
    uom: String(product?.uom ?? ""),
  });
}

function deliveryProductVariantLabel(product: any) {
  return purchaseOrderVariantName({
    category: String(product?.category ?? ""),
    name: String(product?.name ?? ""),
    uom: String(product?.uom ?? ""),
  });
}

function todayInputDate() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

const STATUS_STYLES: Record<string, string> = {
  pending: "bg-amber-500/15 text-amber-700",
  in_transit: "bg-sky-500/15 text-sky-700",
  completed: "bg-emerald-500/15 text-emerald-700",
  cancelled: "bg-slate-500/15 text-slate-500",
};

const formatPeso = (amount: number | string) =>
  new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" }).format(Number(amount) || 0);

const STATUS_FILTERS = [
  { value: "all", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "in_transit", label: "In Transit" },
  { value: "cancelled", label: "Cancelled" },
  { value: "completed", label: "Delivered" },
];

function sanitizeContactNumber(value: string) {
  return value.replace(/\D/g, "").slice(0, 11);
}

function sanitizeDigits(value: string) {
  return value.replace(/\D/g, "");
}

export default function DeliveryOrdersPage() {
  const { user } = useSession();
  const router = useRouter();
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [viewingDelivery, setViewingDelivery] = useState<Delivery | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Delivery | null>(null);
  const [dispatchTarget, setDispatchTarget] = useState<Delivery | null>(null);
  const [dispatchDiscountIds, setDispatchDiscountIds] = useState<number[]>([]);
  const [authorizationRequest, setAuthorizationRequest] = useState<DeliveryAuthorizationRequest | null>(null);
  const [authorizationQueue, setAuthorizationQueue] = useState<DeliveryAuthorizationRequest[]>([]);
  const authorizationResume = useRef<"create" | "edit" | null>(null);
  const [authorizationPin, setAuthorizationPin] = useState("");
  const [authorizationError, setAuthorizationError] = useState("");
  const [authorizationBusy, setAuthorizationBusy] = useState(false);
  const [discountAuthorizations, setDiscountAuthorizations] = useState<Record<number, string>>({});
  const [editDiscountAuthorizations, setEditDiscountAuthorizations] = useState<Record<number, string>>({});
  const [discountAmountOverrides, setDiscountAmountOverrides] = useState<Record<number, string>>({});
  const [editDiscountAmountOverrides, setEditDiscountAmountOverrides] = useState<Record<number, string>>({});
  const [discountModal, setDiscountModal] = useState<DeliveryDiscountModalState | null>(null);
  const [discountModalPin, setDiscountModalPin] = useState("");
  const [discountModalError, setDiscountModalError] = useState("");
  const [discountModalBusy, setDiscountModalBusy] = useState(false);
  const [dispatchEmptyCylinders, setDispatchEmptyCylinders] = useState("0");
  const [receiptTarget, setReceiptTarget] = useState<{ delivery: Delivery; emptyCylindersReturned: number; dispatchedAt: string } | null>(null);
  const [completionTarget, setCompletionTarget] = useState<Delivery | null>(null);
  const [amountReceived, setAmountReceived] = useState("");
  const [emptyCylindersReturned, setEmptyCylindersReturned] = useState("");
  const [customers, setCustomers] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [customerId, setCustomerId] = useState("");
  const [address, setAddress] = useState("");
  const [deliveryDate, setDeliveryDate] = useState(todayInputDate);
  const [notes, setNotes] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<"cod" | "gcash">("cod");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [items, setItems] = useState<DeliveryLineInput[]>([emptyDeliveryLine()]);
  const suppressAutoAppend = useRef(false);
  const [discounts, setDiscounts] = useState<CatalogDiscount[]>([]);
  const [selectedDiscountIds, setSelectedDiscountIds] = useState<number[]>([]);
  const [discountChoice, setDiscountChoice] = useState("");
  const [activeProductLine, setActiveProductLine] = useState<number | null>(null);
  const [activeVariantLine, setActiveVariantLine] = useState<number | null>(null);
  const [settings, setSettings] = useState<Record<string, string>>({ cylinder_exchange_fee: "150", delivery_fee_per_unit: "15" });
  const [additionalFees, setAdditionalFees] = useState<AdditionalFee[]>([]);
  const [gcashMobile, setGcashMobile] = useState("");
  const [gcashReference, setGcashReference] = useState("");
  const [deliveryError, setDeliveryError] = useState("");
  const [hasOpenShift, setHasOpenShift] = useState<boolean | null>(null);
  const [dailyShiftLock, setDailyShiftLock] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [isShiftAlertOpen, setIsShiftAlertOpen] = useState(false);
  const [shiftAlertMessage, setShiftAlertMessage] = useState("");
  const [duplicateWarning, setDuplicateWarning] = useState("");
  const [editingDelivery, setEditingDelivery] = useState<Delivery | null>(null);
  const [editCustomerId, setEditCustomerId] = useState("");
  const [editAddress, setEditAddress] = useState("");
  const [editDeliveryDate, setEditDeliveryDate] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editItems, setEditItems] = useState<DeliveryLineInput[]>([]);
  const [editSelectedDiscountIds, setEditSelectedDiscountIds] = useState<number[]>([]);
  const [editDiscountChoice, setEditDiscountChoice] = useState("");
  const [activeEditProductLine, setActiveEditProductLine] = useState<number | null>(null);
  const [activeEditVariantLine, setActiveEditVariantLine] = useState<number | null>(null);
  const [editPaymentMethod, setEditPaymentMethod] = useState<"cod" | "gcash">("cod");
  const [editGcashMobile, setEditGcashMobile] = useState("");
  const [editGcashReference, setEditGcashReference] = useState("");
  const [editError, setEditError] = useState("");
  const [editSaving, setEditSaving] = useState(false);
  const [editConfirmOpen, setEditConfirmOpen] = useState(false);

  async function load() {
    setLoading(true);
    setLoadError("");
    setHasOpenShift(null);
    try {
      const [d, c, p, discountResponse] = await Promise.all([
        listDeliveries(), listCustomers(), listProducts(), fetch("/api/discounts"),
      ]);
      const discountRows = await discountResponse.json();
      setDiscounts(Array.isArray(discountRows) ? discountRows : []);
      setDeliveries(d);
      setCustomers(c);
      setProducts(p);
      const cashSessionResponse = await fetch("/api/cash-sessions");
      const cashSessionData = await cashSessionResponse.json();
      if (!cashSessionResponse.ok) throw new Error(cashSessionData.error || "Could not verify the cash shift.");
      setDailyShiftLock(cashSessionData.dailyLock?.date ?? null);
      setHasOpenShift(Boolean(cashSessionData.openSession) && !cashSessionData.dailyLock);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Failed to load delivery data.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    getSettings().then(setSettings);
    fetch("/api/fees").then((response) => response.json()).then((rows) => { if (Array.isArray(rows)) setAdditionalFees(rows); }).catch(() => {});
    const refreshShift = async () => {
      try {
        const response = await fetch("/api/cash-sessions", { cache: "no-store" });
        const data = await response.json();
        if (response.ok) {
          setDailyShiftLock(data.dailyLock?.date ?? null);
          setHasOpenShift(Boolean(data.openSession) && !data.dailyLock);
        }
      } catch { setHasOpenShift(false); }
    };
    const timer = window.setInterval(refreshShift, 3000);
    window.addEventListener("focus", refreshShift);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refreshShift); };
  }, []);

  useEffect(() => {
    if (user?.role === "cashier" && hasOpenShift === false) {
      router.replace("/transactions/cash-management");
    }
  }, [hasOpenShift, router, user?.role]);

  useEffect(() => {
    if (suppressAutoAppend.current) {
      suppressAutoAppend.current = false;
      return;
    }
    const lastLine = items[items.length - 1];
    if (!lastLine?.product_id || !Number.isInteger(lastLine.quantity) || lastLine.quantity < 1) return;
    setItems((current) => {
      const currentLast = current[current.length - 1];
      if (currentLast !== lastLine || !currentLast?.product_id || !Number.isInteger(currentLast.quantity) || currentLast.quantity < 1) return current;
      return [...current, emptyDeliveryLine()];
    });
  }, [items]);

  const configuredCylinderFee = settings.cylinder_exchange_fee_archived === "true" ? 0 : Number(settings.cylinder_exchange_fee ?? 150);
  const cylinderFee = Number.isFinite(configuredCylinderFee) ? configuredCylinderFee : 150;
  const deliveryFeePerUnit = settings.delivery_fee_per_unit_archived === "true" ? 0 : Number(settings.delivery_fee_per_unit ?? 15);
  const configuredVatRate = Number(settings.vat_rate);
  const vatRate = Number.isFinite(configuredVatRate) ? configuredVatRate : 12;

  function isCylinderProduct(product: any) {
    return isLpgCylinderProduct(product);
  }

  function deliveryFeeFor(lines: DeliveryLineInput[]) {
    return lines.reduce((sum, line) => {
      const product = products.find((entry) => entry.product_id === line.product_id);
      return sum + (isCylinderProduct(product) ? line.quantity * deliveryFeePerUnit : 0);
    }, 0);
  }

  function additionalFeeFor(lines: DeliveryLineInput[]) {
    const lpgUnits = lines.reduce((sum, line) => sum + (isCylinderProduct(products.find((product) => product.product_id === line.product_id)) ? line.quantity : 0), 0);
    return additionalFees.reduce((sum, fee) => sum + Number(fee.amount) * (fee.unit_type === "per_lpg_unit" ? lpgUnits : 1), 0);
  }

  const activeDiscounts = discounts.filter((discount) => discount.status === "ACTIVE");
  const selectedDiscounts = selectedDiscountIds
    .map((id) => activeDiscounts.find((discount) => discount.discount_id === id))
    .filter((discount): discount is CatalogDiscount => Boolean(discount));
  const availableDiscounts = activeDiscounts.filter((discount) => !selectedDiscountIds.includes(discount.discount_id));
  const editSelectedDiscounts = editSelectedDiscountIds
    .map((id) => activeDiscounts.find((discount) => discount.discount_id === id))
    .filter((discount): discount is CatalogDiscount => Boolean(discount));
  const editAvailableDiscounts = activeDiscounts.filter((discount) => !editSelectedDiscountIds.includes(discount.discount_id));
  const deliveryLpgUnits = items.reduce((sum, line) => sum + (isCylinderProduct(products.find((product) => product.product_id === line.product_id)) ? Number(line.quantity) || 0 : 0), 0);
  const editLpgUnits = editItems.reduce((sum, line) => sum + (isCylinderProduct(products.find((product) => product.product_id === line.product_id)) ? Number(line.quantity) || 0 : 0), 0);

  useEffect(() => {
    setSelectedDiscountIds((current) => current.filter((id) => {
      const discount = activeDiscounts.find((entry) => entry.discount_id === id);
      return Boolean(discount && (!discount.threshold_units || deliveryLpgUnits >= discount.threshold_units));
    }));
    setEditSelectedDiscountIds((current) => current.filter((id) => {
      const discount = activeDiscounts.find((entry) => entry.discount_id === id);
      return Boolean(discount && (!discount.threshold_units || editLpgUnits >= discount.threshold_units));
    }));
  }, [deliveryLpgUnits, editLpgUnits, discounts]);

  function catalogDiscountInputs(selection: CatalogDiscount[]) {
    return selection.map((discount) => ({ ...discount, value: Number(discount.value) }));
  }

  function hasLpgLines(lines: DeliveryLineInput[]) {
    return lines.some((line) => line.product_id > 0 && isCylinderProduct(products.find((product) => product.product_id === line.product_id)));
  }

  function lineTotals(lines: DeliveryLineInput[], selection: CatalogDiscount[], discountAmountOverrides?: Record<number, number>) {
    return calculateCartTotals(lines.filter((line) => line.product_id > 0).map((line) => {
      const product = products.find((entry) => entry.product_id === line.product_id);
      return {
        quantity: Number(line.quantity) || 0,
        unitPrice: Number(line.unitPrice ?? product?.selling_price ?? 0),
        cylinderEligible: isCylinderProduct(product),
      };
    }), { vatRate, cylinderFee: 0, catalogDiscounts: catalogDiscountInputs(selection), discountAmountOverrides });
  }

  async function confirmDeliveryAuthorization() {
    if (!authorizationRequest) return;
    const request = authorizationRequest;
    const enteredValue = Number(request.type === "discount" ? request.amount : request.value);
    if (request.type === "quantity" && (!Number.isInteger(enteredValue) || enteredValue < 1)) { setAuthorizationError("Enter a positive whole-number quantity."); return; }
    if (request.type === "unit_price" && (!Number.isFinite(enteredValue) || enteredValue <= 0 || Math.round(enteredValue * 100) !== enteredValue * 100)) { setAuthorizationError("Enter a positive unit price with no more than two decimal places."); return; }
    if (request.type === "discount" && (!Number.isFinite(enteredValue) || enteredValue < 0 || Math.round(enteredValue * 100) !== enteredValue * 100)) { setAuthorizationError("Enter a non-negative discount amount with no more than two decimal places."); return; }
    setAuthorizationBusy(true);
    setAuthorizationError("");
    try {
      const body = request.type === "discount"
        ? { pin: authorizationPin, override_type: "discount", discount_id: request.discount.discount_id, amount: Number(request.amount) }
        : { pin: authorizationPin, product_id: request.product.product_id, override_type: request.type, ...(request.type === "quantity" ? { quantity: Number(request.value) } : { unit_price: Number(request.value) }) };
      const response = await fetch("/api/auth/verify-admin-pin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not authorize this override.");
      const authorization = String(data.authorization || "");
      if (!authorization) throw new Error("The server did not return an authorization token.");
      if (request.type === "quantity") {
        const setter = request.source === "create" ? setItems : setEditItems;
        setter((current) => current.map((entry, i) => i === request.index ? { ...entry, quantity: Number(request.value), quantityTouched: true, quantityOverrideToken: authorization, without_cylinder_qty: Math.min(entry.without_cylinder_qty, Number(request.value)) } : entry));
      } else if (request.type === "unit_price") {
        const setter = request.source === "create" ? setItems : setEditItems;
        setter((current) => current.map((entry, i) => i === request.index ? { ...entry, unitPrice: Number(request.value), unitPriceOverrideToken: authorization, unitPriceDraft: undefined } : entry));
      } else {
        const setTokens = request.source === "create" ? setDiscountAuthorizations : setEditDiscountAuthorizations;
        const setAmounts = request.source === "create" ? setDiscountAmountOverrides : setEditDiscountAmountOverrides;
        setTokens((current) => {
          const next = { ...current };
          if (request.action === "add") next[request.discount.discount_id] = authorization;
          else delete next[request.discount.discount_id];
          return next;
        });
        setAmounts((current) => ({ ...current, [request.discount.discount_id]: Number(request.amount).toFixed(2) }));
      }
      setAuthorizationPin("");
      const remaining = authorizationQueue.slice(1);
      setAuthorizationQueue(remaining);
      setAuthorizationRequest(remaining[0] ?? null);
      if (remaining.length === 0) {
        const resume = authorizationResume.current;
        authorizationResume.current = null;
        if (resume === "create") setConfirmOpen(true);
        else if (resume === "edit") setEditConfirmOpen(true);
      }
    } catch (error) {
      setAuthorizationError(error instanceof Error ? error.message : "Could not authorize this override.");
    } finally {
      setAuthorizationBusy(false);
    }
  }

  function appliedDiscountLabel(discount: Pick<AppliedDeliveryDiscount, "name" | "type" | "value">) {
    return `${discount.name} (${discount.type === "PERCENTAGE" ? `${Number(discount.value)}%` : formatPeso(Number(discount.value))})`;
  }

  const productFamilies = Array.from(new Set(products.map(deliveryProductFamily))).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));

  function selectCustomer(id: string) {
    setCustomerId(id);
    const picked = customers.find((c) => String(c.customer_id) === id);
    if (picked) {
      // Pull the customer's saved details across so they don't get retyped.
      setAddress(picked.address || "");
      setPhone(sanitizeContactNumber(picked.phone || ""));
      setEmail(picked.email || "");
    }
  }

  function selectProduct(index: number, productId: number) {
    suppressAutoAppend.current = false;
    setDuplicateWarning("");
    if (productId > 0 && items.some((item, i) => i !== index && item.product_id === productId)) {
      setDuplicateWarning("Product is already on this order, change the quantity on the existing line instead.");
      return;
    }
    const product = products.find((candidate) => candidate.product_id === productId);
    const family = product ? deliveryProductFamily(product) ?? "" : "";
    setItems((current) => current.map((item, i) =>
      i === index ? {
        ...item,
        product_id: productId,
        product_family: family,
        product_search: family,
        variant_search: product ? deliveryProductVariantLabel(product) : "",
        without_cylinder_qty: 0,
        unitPrice: Number(product?.selling_price || 0),
        unitPriceOverrideToken: undefined,
        unitPriceDraft: undefined,
      } : item,
    ));
    setActiveVariantLine(null);
  }

  function handleLineQuantityChange(source: "create" | "edit", index: number, quantity: number) {
    const setter = source === "create" ? setItems : setEditItems;
    const lines = source === "create" ? items : editItems;
    const line = lines[index];
    const product = products.find((entry) => entry.product_id === line?.product_id);
    if (product && quantity > 0 && Number.isInteger(quantity) && quantity > currentStockOf(product)) {
      authorizationResume.current = null;
      setAuthorizationQueue([]);
      setAuthorizationRequest({ type: "quantity", source, index, product, value: String(quantity), previous: line.quantity });
      setAuthorizationPin("");
      setAuthorizationError("");
      return;
    }
    setter((current) => current.map((entry, i) => i === index ? { ...entry, quantity, quantityTouched: true, quantityOverrideToken: undefined, without_cylinder_qty: 0 } : entry));
  }

  function handleUnitPriceDraftChange(source: "create" | "edit", index: number, value: string) {
    const setter = source === "create" ? setItems : setEditItems;
    const lines = source === "create" ? items : editItems;
    const line = lines[index];
    const product = products.find((entry) => entry.product_id === line?.product_id);
    if (!line || !product) return;
    const parsed = Number(value);
    const catalogPrice = Number(product.selling_price || 0);
    if (value.trim() && Number.isFinite(parsed) && parsed > 0 && Math.round(parsed * 100) === parsed * 100) {
      if (Math.round(parsed * 100) === Math.round(catalogPrice * 100)) {
        setter((current) => current.map((entry, i) => i === index ? { ...entry, unitPrice: catalogPrice, unitPriceOverrideToken: undefined, unitPriceDraft: undefined } : entry));
        return;
      }
      setter((current) => current.map((entry, i) => i === index ? { ...entry, unitPriceDraft: value } : entry));
      authorizationResume.current = null;
      setAuthorizationQueue([]);
      setAuthorizationRequest({ type: "unit_price", source, index, product, value: parsed.toFixed(2), previous: Number(line.unitPrice ?? catalogPrice).toFixed(2) });
      setAuthorizationPin("");
      setAuthorizationError("");
      return;
    }
    setter((current) => current.map((entry, i) => i === index ? { ...entry, unitPriceDraft: value } : entry));
  }

  function handleUnitPriceBlur(source: "create" | "edit", index: number) {
    const lines = source === "create" ? items : editItems;
    const line = lines[index];
    const product = products.find((entry) => entry.product_id === line?.product_id);
    if (!line || !product || line.unitPriceDraft === undefined || authorizationRequest?.type === "unit_price") return;
    const draft = line.unitPriceDraft.trim();
    const parsed = Number(draft);
    const setter = source === "create" ? setItems : setEditItems;
    if (!draft || !Number.isFinite(parsed) || parsed <= 0 || Math.round(parsed * 100) !== parsed * 100) {
      setter((current) => current.map((entry, i) => i === index ? { ...entry, unitPriceDraft: undefined } : entry));
      return;
    }
    const catalogPrice = Number(product.selling_price || 0);
    if (Math.round(parsed * 100) === Math.round(catalogPrice * 100)) {
      setter((current) => current.map((entry, i) => i === index ? { ...entry, unitPrice: catalogPrice, unitPriceOverrideToken: undefined, unitPriceDraft: undefined } : entry));
      return;
    }
    setAuthorizationRequest({ type: "unit_price", source, index, product, value: parsed.toFixed(2), previous: Number(line.unitPrice ?? catalogPrice).toFixed(2) });
    setAuthorizationPin("");
    setAuthorizationError("");
  }

  function requestDiscountAuthorization(source: "create" | "edit", discount: CatalogDiscount, action: "add" | "remove") {
    const setIds = source === "create" ? setSelectedDiscountIds : setEditSelectedDiscountIds;
    const setTokens = source === "create" ? setDiscountAuthorizations : setEditDiscountAuthorizations;
    setIds((current) => action === "add"
      ? current.includes(discount.discount_id) ? current : [...current, discount.discount_id]
      : current.filter((id) => id !== discount.discount_id));
    if (action === "remove") {
      setTokens((current) => { const next = { ...current }; delete next[discount.discount_id]; return next; });
      const setAmounts = source === "create" ? setDiscountAmountOverrides : setEditDiscountAmountOverrides;
      setAmounts((current) => { const next = { ...current }; delete next[discount.discount_id]; return next; });
    }
  }

  function openDeliveryDiscountModal(source: "create" | "edit", discount: CatalogDiscount) {
    const lines = source === "create" ? items : editItems;
    const existingSelection = source === "create" ? selectedDiscounts : editSelectedDiscounts;
    const amountOverrides = source === "create" ? discountAmountOverrides : editDiscountAmountOverrides;
    const selection = [...existingSelection, discount];
    const totals = lineTotals(lines, selection);
    const applied = totals.appliedDiscounts.find((entry) => entry.discount_id === discount.discount_id)?.amount ?? 0;
    const currentTotals = lineTotals(lines, selection, Object.fromEntries(Object.entries(amountOverrides).map(([id, amount]) => [Number(id), Number(amount)])));
    const targetIndex = currentTotals.appliedDiscounts.findIndex((entry) => entry.discount_id === discount.discount_id);
    const lpgBase = lines.reduce((sum, line) => {
      const product = products.find((entry) => entry.product_id === line.product_id);
      return sum + (isCylinderProduct(product) ? (Number(line.quantity) || 0) * Number(line.unitPrice ?? product?.selling_price ?? 0) : 0);
    }, 0);
    const maxAmount = Math.max(0, lpgBase - currentTotals.appliedDiscounts.slice(0, targetIndex).reduce((sum, entry) => sum + entry.amount, 0));
    setDiscountModal({ source, discount, amount: applied.toFixed(2), defaultAmount: applied, maxAmount });
    setDiscountModalPin("");
    setDiscountModalError("");
  }

  function closeDeliveryDiscountModal() {
    if (discountModalBusy) return;
    setDiscountModal(null);
    setDiscountModalPin("");
    setDiscountModalError("");
  }

  async function applyDeliveryDiscountModal() {
    if (!discountModal) return;
    const amount = Number(discountModal.amount);
    if (!Number.isFinite(amount) || amount < 0 || amount > discountModal.maxAmount || Math.round(amount * 100) !== amount * 100) {
      setDiscountModalError("Enter a discount amount within the eligible LPG amount, with up to two decimal places.");
      return;
    }
    if (!/^\d{6}$/.test(discountModalPin)) {
      setDiscountModalError("Enter the 6-digit Administrator PIN to apply this discount.");
      return;
    }
    setDiscountModalBusy(true);
    setDiscountModalError("");
    try {
      const response = await fetch("/api/auth/verify-admin-pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: discountModalPin, override_type: "discount", discount_id: discountModal.discount.discount_id, amount }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not authorize the discount adjustment.");
      const authorization = String(data.authorization || "");
      if (!authorization) throw new Error("The server did not return a discount authorization.");
      const setIds = discountModal.source === "create" ? setSelectedDiscountIds : setEditSelectedDiscountIds;
      const setTokens = discountModal.source === "create" ? setDiscountAuthorizations : setEditDiscountAuthorizations;
      const setAmounts = discountModal.source === "create" ? setDiscountAmountOverrides : setEditDiscountAmountOverrides;
      setIds((current) => current.includes(discountModal.discount.discount_id) ? current : [...current, discountModal.discount.discount_id]);
      setTokens((current) => ({ ...current, [discountModal.discount.discount_id]: authorization }));
      setAmounts((current) => ({ ...current, [discountModal.discount.discount_id]: amount.toFixed(2) }));
      setDiscountModal(null);
      setDiscountModalPin("");
    } catch (error) {
      setDiscountModalError(error instanceof Error ? error.message : "Unable to authorize the discount adjustment.");
    } finally {
      setDiscountModalBusy(false);
    }
  }

  function selectProductFamily(index: number, family: string, edit = false) {
    if (!edit) suppressAutoAppend.current = false;
    const familyProduct = products.find((product) => deliveryProductFamily(product) === family);
    const updater = edit ? setEditItems : setItems;
    updater((current) => current.map((line, i) => i === index ? {
      ...line,
      product_id: 0,
      product_family: family,
      product_search: family,
      variant_search: "",
      without_cylinder_qty: 0,
      unitPrice: undefined,
      unitPriceOverrideToken: undefined,
      unitPriceDraft: undefined,
    } : line));
    if (edit) {
      setActiveEditProductLine(null);
      setActiveEditVariantLine(familyProduct ? index : null);
    } else {
      setActiveProductLine(null);
      setActiveVariantLine(familyProduct ? index : null);
    }
  }

  function removeItemLine(index: number) {
    setDuplicateWarning("");
    if (index === items.length - 1 && items.length > 1 && !hasStartedDeliveryLine(items[index])) {
      suppressAutoAppend.current = true;
    }
    setItems((current) => current.length === 1
      ? [emptyDeliveryLine()]
      : current.filter((_, i) => i !== index),
    );
  }

  function searchItemProduct(index: number, search: string, edit = false) {
    if (!edit) suppressAutoAppend.current = false;
    const update = edit ? setEditItems : setItems;
    update((current) => current.map((line, i) => i === index
      ? { ...line, product_id: 0, product_family: "", product_search: search, variant_search: "", without_cylinder_qty: 0, unitPrice: undefined, unitPriceOverrideToken: undefined, unitPriceDraft: undefined }
      : line));
    if (edit) setActiveEditProductLine(index);
    else setActiveProductLine(index);
  }

  function searchItemVariant(index: number, search: string, edit = false) {
    if (!edit) suppressAutoAppend.current = false;
    const update = edit ? setEditItems : setItems;
    update((current) => current.map((line, i) => i === index
      ? { ...line, product_id: 0, variant_search: search, without_cylinder_qty: 0, unitPrice: undefined, unitPriceOverrideToken: undefined, unitPriceDraft: undefined }
      : line));
    if (edit) setActiveEditVariantLine(index);
    else setActiveVariantLine(index);
  }

  function openEditDelivery(delivery: Delivery) {
    setEditError("");
    setEditCustomerId(String(delivery.customer_id));
    setEditAddress(delivery.address);
    setEditDeliveryDate(delivery.eta?.slice(0, 10) ?? todayInputDate());
    setEditNotes(delivery.notes ?? "");
    setEditItems(delivery.items.map((item) => {
      const product = products.find((candidate) => candidate.product_id === item.product_id) ?? item.product;
      return {
        product_id: item.product_id,
        product_search: deliveryProductFamily(product) ?? "",
        product_family: deliveryProductFamily(product) ?? "",
        variant_search: deliveryProductVariantLabel(product),
        quantity: item.quantity,
        without_cylinder_qty: 0,
      unitPrice: Number(item.unit_price ?? product.selling_price ?? 0),
      };
    }));
    setEditPaymentMethod(delivery.payment_method === "gcash" ? "gcash" : "cod");
    setEditSelectedDiscountIds((delivery.appliedDiscounts ?? [])
      .map((discount) => discount.discount_id)
      .filter((id): id is number => id !== null && activeDiscounts.some((discount) => discount.discount_id === id)));
    setEditDiscountAuthorizations({});
    setEditDiscountAmountOverrides(Object.fromEntries((delivery.appliedDiscounts ?? [])
      .filter((discount) => discount.discount_id !== null)
      .map((discount) => [discount.discount_id!, Number(discount.amount).toFixed(2)])));
    setEditDiscountChoice("");
    setEditGcashMobile(delivery.gcash_mobile ?? "");
    setEditGcashReference(delivery.gcash_reference ?? "");
    setEditingDelivery(delivery);
  }

  function selectEditProduct(index: number, productId: number) {
    setEditError("");
    if (productId > 0 && editItems.some((item, i) => i !== index && item.product_id === productId)) {
      setEditError("Product is already on this order, change the quantity on the existing line instead.");
      return;
    }
    const product = products.find((candidate) => candidate.product_id === productId);
    const family = product ? deliveryProductFamily(product) ?? "" : "";
    setEditItems((current) => current.map((item, i) => i === index ? {
      ...item,
      product_id: productId,
      product_family: family,
      product_search: family,
      variant_search: product ? deliveryProductVariantLabel(product) : "",
      without_cylinder_qty: 0,
      unitPrice: Number(product?.selling_price || 0),
      unitPriceOverrideToken: undefined,
      unitPriceDraft: undefined,
    } : item));
    setActiveEditVariantLine(null);
  }

  async function handleEditSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    if (!editingDelivery) return;
    if (authorizationRequest || editItems.some((item) => item.unitPriceDraft !== undefined)) return;
    if (dailyShiftLock) {
      setEditError(`Your shift ended for today (${formatDateMDY(dailyShiftLock)}). Delivery operations reset tomorrow.`);
      return;
    }
    if (hasOpenShift !== true) { setEditError("Open an active cash shift before processing deliveries."); return; }
    if (!editCustomerId || !editAddress.trim() || !editDeliveryDate || editItems.length === 0 || editItems.some((item) => item.product_id <= 0 || item.quantity <= 0)) {
      setEditError("Complete the customer, address, delivery date, and all product quantities.");
      return;
    }
    const stockIssue = deliveryStockIssue(editItems, products);
    if (stockIssue) { setEditError(stockIssue); return; }
    if (editPaymentMethod === "gcash" && (!editGcashReference.trim() || !/^\d+$/.test(editGcashReference) || !/^\d+$/.test(editGcashMobile) || !isValidPhMobile(editGcashMobile))) {
      setEditError(!editGcashReference.trim() ? "Enter the GCash reference number from the customer's confirmation." : !/^\d+$/.test(editGcashReference) || !/^\d+$/.test(editGcashMobile) ? "GCash mobile and reference numbers must contain digits only." : PH_MOBILE_HINT);
      return;
    }
    if (e) {
      startAuthorizationFlow("edit", collectAuthorizationRequests("edit"));
      return;
    }
    setEditSaving(true);
    setEditError("");
    try {
      const updatedDelivery = await updateDelivery(editingDelivery.delivery_id, {
        customer_id: Number(editCustomerId),
        address: editAddress,
        eta: editDeliveryDate,
        notes: editNotes,
        payment_method: editPaymentMethod,
        gcash_mobile: editPaymentMethod === "gcash" ? editGcashMobile : undefined,
        gcash_reference: editPaymentMethod === "gcash" ? editGcashReference : undefined,
        gcashMobileNumber: editPaymentMethod === "gcash" ? editGcashMobile : undefined,
        gcashReferenceNumber: editPaymentMethod === "gcash" ? editGcashReference : undefined,
        discount_ids: editSelectedDiscountIds,
        discount_authorizations: editDiscountAuthorizations,
        discount_amount_overrides: editDiscountAmountOverrides,
        items: editItems.map((item) => ({
          product_id: item.product_id,
          quantity: item.quantity,
          quantity_override_token: item.quantityOverrideToken,
          price: Number(item.unitPrice ?? products.find((product) => product.product_id === item.product_id)?.selling_price ?? 0),
          unit_price_override_token: item.unitPriceOverrideToken,
          without_cylinder_qty: item.without_cylinder_qty,
          withoutCylinderQty: item.without_cylinder_qty,
          withoutCylinder: item.without_cylinder_qty > 0,
        })),
      });
      setDeliveries((current) => current.map((delivery) => delivery.delivery_id === updatedDelivery.delivery_id ? updatedDelivery : delivery));
      setViewingDelivery(updatedDelivery);
      setEditingDelivery(null);
      setEditConfirmOpen(false);
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Failed to update delivery.");
      setEditConfirmOpen(false);
    } finally {
      setEditSaving(false);
    }
  }

  const editItemsSubtotal = editItems.reduce((sum, item) => {
    const product = products.find((p) => p.product_id === item.product_id);
    return sum + Number(item.quantity || 0) * Number(item.unitPrice ?? product?.selling_price ?? 0);
  }, 0);
  const editCylinderFeeTotal = editItems.reduce((sum, item) => {
    const product = products.find((p) => p.product_id === item.product_id);
    return sum + (isCylinderProduct(product) ? Math.min(item.without_cylinder_qty || 0, item.quantity) * cylinderFee : 0);
  }, 0);
  const editCartTotals = lineTotals(editItems, editSelectedDiscounts, Object.fromEntries(Object.entries(editDiscountAmountOverrides).map(([id, amount]) => [Number(id), Number(amount)])));
  const editVatAmount = editCartTotals.vatAmount;
  const editDiscountAmount = editCartTotals.discountAmount;
  const editDeliveryFeeTotal = deliveryFeeFor(editItems);
  const editAdditionalFeeTotal = additionalFeeFor(editItems);
  const editTotal = editItemsSubtotal + editCylinderFeeTotal + editDeliveryFeeTotal + editAdditionalFeeTotal - editDiscountAmount;

  const deliveryItemsSubtotal = items.reduce((sum, item) => {
    const product = products.find((p) => p.product_id === item.product_id);
    return sum + Number(item.quantity || 0) * Number(item.unitPrice ?? product?.selling_price ?? 0);
  }, 0);
  const deliveryCylinderFeeTotal = items.reduce((sum, item) => {
    const product = products.find((p) => p.product_id === item.product_id);
    return sum + (isCylinderProduct(product) ? Math.min(item.without_cylinder_qty || 0, item.quantity) * cylinderFee : 0);
  }, 0);
  const deliveryCartTotals = lineTotals(items, selectedDiscounts, Object.fromEntries(Object.entries(discountAmountOverrides).map(([id, amount]) => [Number(id), Number(amount)])));
  const deliveryVatAmount = deliveryCartTotals.vatAmount;
  const deliveryDiscountAmount = deliveryCartTotals.discountAmount;
  const deliveryFeeTotal = deliveryFeeFor(items);
  const additionalFeeTotal = additionalFeeFor(items);
  const deliveryTotal = deliveryItemsSubtotal + deliveryCylinderFeeTotal + deliveryFeeTotal + additionalFeeTotal - deliveryDiscountAmount;

  function collectAuthorizationRequests(action: "create" | "edit"): DeliveryAuthorizationRequest[] {
    const lines = action === "create" ? items : editItems;
    const ids = action === "create" ? selectedDiscountIds : editSelectedDiscountIds;
    const tokens = action === "create" ? discountAuthorizations : editDiscountAuthorizations;
    const existingIds = new Set((editingDelivery?.appliedDiscounts ?? []).map((discount) => discount.discount_id).filter((id): id is number => id !== null));
    const requests: DeliveryAuthorizationRequest[] = [];
    for (const [index, line] of lines.entries()) {
      const product = products.find((entry) => entry.product_id === line.product_id);
      if (product && line.quantity > currentStockOf(product) && !line.quantityOverrideToken) requests.push({ type: "quantity", source: action, index, product, value: String(line.quantity), previous: line.quantity });
    }
    const selection = ids.flatMap((id) => activeDiscounts.find((discount) => discount.discount_id === id) ?? []);
    const overrides = action === "create" ? discountAmountOverrides : editDiscountAmountOverrides;
    const totals = lineTotals(lines, selection, Object.fromEntries(Object.entries(overrides).map(([id, amount]) => [Number(id), Number(amount)])));
    for (const discount of selection) {
      if ((action === "create" || !existingIds.has(discount.discount_id)) && !tokens[discount.discount_id]) {
        const amount = totals.appliedDiscounts.find((line) => line.discount_id === discount.discount_id)?.amount ?? 0;
        requests.push({ type: "discount", source: action, discount, amount: (overrides[discount.discount_id] ?? amount.toFixed(2)).toString(), action: "add" });
      }
    }
    return requests;
  }

  function startAuthorizationFlow(action: "create" | "edit", requests: DeliveryAuthorizationRequest[]) {
    if (!requests.length) {
      if (action === "create") setConfirmOpen(true);
      else setEditConfirmOpen(true);
      return;
    }
    authorizationResume.current = action;
    setAuthorizationQueue(requests);
    setAuthorizationRequest(requests[0]);
    setAuthorizationPin("");
    setAuthorizationError("");
  }

  function cancelAuthorizationFlow() {
    if (authorizationRequest?.type === "unit_price") {
      const setter = authorizationRequest.source === "create" ? setItems : setEditItems;
      setter((current) => current.map((entry, i) => i === authorizationRequest.index ? { ...entry, unitPriceDraft: undefined } : entry));
    }
    authorizationResume.current = null;
    setAuthorizationQueue([]);
    setAuthorizationRequest(null);
    setAuthorizationPin("");
    setAuthorizationError("");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (authorizationRequest || items.some((item) => item.unitPriceDraft !== undefined)) return;
    setDeliveryError("");
    if (hasOpenShift !== true || dailyShiftLock) {
      setDeliveryError("Cannot create delivery while the shift is closed. Please open a shift first.");
      return;
    }
    const startedLines = items.filter(hasStartedDeliveryLine);
    const validLines = startedLines.filter(isValidDeliveryLine);
    if (!customerId || !address.trim() || !deliveryDate || validLines.length === 0 || validLines.length !== startedLines.length) {
      setDeliveryError("Complete the customer, address, delivery date, and each started product line with a product and positive whole-number quantity.");
      return;
    }
    const stockIssue = deliveryStockIssue(validLines, products);
    if (stockIssue) { setDeliveryError(stockIssue); return; }
    if (phone && !isValidContactNumber(phone)) {
      setDeliveryError(CONTACT_NUMBER_HINT);
      return;
    }
    if (paymentMethod === "gcash" && !gcashReference.trim()) {
      setDeliveryError("Enter the GCash reference number from the customer's confirmation.");
      return;
    }
    if (paymentMethod === "gcash" && (!/^\d+$/.test(gcashReference) || !/^\d+$/.test(gcashMobile))) {
      setDeliveryError("GCash mobile and reference numbers must contain digits only.");
      return;
    }
    if (paymentMethod === "gcash" && !isValidPhMobile(gcashMobile)) {
      setDeliveryError(PH_MOBILE_HINT);
      return;
    }
    startAuthorizationFlow("create", collectAuthorizationRequests("create"));
  }

  async function confirmCreate() {
    setSaving(true);
    try {
      await submitDelivery();
      setConfirmOpen(false);
    } catch (error) {
      setDeliveryError(error instanceof Error ? error.message : "Failed to create delivery.");
      setConfirmOpen(false);
    } finally {
      setSaving(false);
    }
  }

  async function submitDelivery() {
    await createDelivery({
      customer_id: Number(customerId),
      customer_name: customers.find((customer) => String(customer.customer_id) === customerId)?.name,
      address,
      eta: deliveryDate,
      delivery_date: deliveryDate,
      notes,
      payment_method: paymentMethod,
      gcash_mobile: paymentMethod === "gcash" ? gcashMobile : undefined,
      gcash_reference: paymentMethod === "gcash" ? gcashReference : undefined,
      gcashMobileNumber: paymentMethod === "gcash" ? gcashMobile : undefined,
      gcashReferenceNumber: paymentMethod === "gcash" ? gcashReference : undefined,
      discount_ids: selectedDiscountIds,
      discount_authorizations: discountAuthorizations,
      discount_amount_overrides: discountAmountOverrides,
      items: items.filter(isValidDeliveryLine).map((item) => ({
        product_id: item.product_id,
        quantity: item.quantity,
        quantity_override_token: item.quantityOverrideToken,
        productId: item.product_id,
        price: Number(item.unitPrice ?? products.find((product) => product.product_id === item.product_id)?.selling_price ?? 0),
        unit_price_override_token: item.unitPriceOverrideToken,
        withoutCylinderQty: item.without_cylinder_qty,
        withoutCylinderCount: item.without_cylinder_qty,
        withoutCylinder: item.without_cylinder_qty,
      })),
    });
    setShowForm(false);
    setCustomerId("");
    setAddress("");
    setDeliveryDate(todayInputDate());
    setNotes("");
    setPhone("");
    setEmail("");
    setPaymentMethod("cod");
    setGcashMobile("");
    setGcashReference("");
    setSelectedDiscountIds([]);
    setDiscountAuthorizations({});
    setDiscountAmountOverrides({});
    setDiscountChoice("");
    setDeliveryError("");
    setItems([emptyDeliveryLine()]);
    setDuplicateWarning("");
    load();
  }

  async function handleAction(id: number, action: "dispatch" | "complete" | "cancel", completion?: { amount_received: number; empty_cylinders_returned: number }, dispatchedEmptyCylinders = 0, dispatchItems?: { item_id: number; qty: number; unitPrice: number }[]) {
    if (hasOpenShift !== true || dailyShiftLock) {
      setShiftAlertMessage(dailyShiftLock ? `Your shift ended for today (${formatDateMDY(dailyShiftLock)}). Delivery operations reset tomorrow.` : "No active cash shift. Open a shift in Cash Management before processing deliveries.");
      setIsShiftAlertOpen(true);
      return false;
    }
    setBusyId(id);
    try {
      let actionResult: unknown;
      if (action === "dispatch" && dispatchItems) actionResult = await dispatchDelivery(id, dispatchedEmptyCylinders, dispatchItems, dispatchDiscountIds);
      if (action === "complete" && completion) actionResult = await completeDelivery(id, completion);
      if (action === "cancel") await cancelDelivery(id);
      const nextStatus = action === "dispatch" ? "in_transit" : action === "complete" ? "completed" : "cancelled";
      setViewingDelivery((current) => current?.delivery_id === id ? { ...current, status: nextStatus, ...(action === "complete" ? { total_amount: completionTotalDue } : {}) } : current);
      if (action === "dispatch" || action === "cancel") {
        setEditingDelivery((current) => current?.delivery_id === id ? null : current);
        setEditConfirmOpen(false);
      }
      setDeliveries((current) => current.map((delivery) => delivery.delivery_id === id ? { ...delivery, status: nextStatus, ...(action === "complete" ? { total_amount: completionTotalDue } : {}) } : delivery));
      await load();
      return actionResult ?? true;
    } catch (error) {
      setShiftAlertMessage(error instanceof Error ? error.message : "Could not process delivery.");
      setIsShiftAlertOpen(true);
      return false;
    } finally {
      setBusyId(null);
    }
  }

  const deliveryStatusCounts: Record<string, number> = {
    all: deliveries.length,
    pending: deliveries.filter((delivery) => delivery.status === "pending").length,
    in_transit: deliveries.filter((delivery) => delivery.status === "in_transit").length,
    cancelled: deliveries.filter((delivery) => delivery.status === "cancelled").length,
    completed: deliveries.filter((delivery) => delivery.status === "completed").length,
  };
  const normalizedSearch = searchQuery.trim().toLowerCase();
  const visibleDeliveries = deliveries.filter((delivery) => {
    const matchesStatus = statusFilter === "all" || delivery.status === statusFilter;
    const searchable = [
      delivery.reference_no,
      delivery.sales_order_no,
      delivery.customer?.name,
      delivery.address,
    ].filter(Boolean).join(" ").toLowerCase();
    return matchesStatus && (!normalizedSearch || searchable.includes(normalizedSearch));
  }).sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime() || b.delivery_id - a.delivery_id);
  const ordersPerPage = 5;
  const totalPages = Math.max(1, Math.ceil(visibleDeliveries.length / ordersPerPage));
  const page = Math.min(currentPage, totalPages);
  const pageStart = (page - 1) * ordersPerPage;
  const paginatedDeliveries = visibleDeliveries.slice(pageStart, pageStart + ordersPerPage);

  const completionCylinderCount = completionTarget?.items.reduce((sum, item) => {
    const product = products.find((entry) => entry.product_id === item.product_id) || item.product;
    return sum + (isCylinderProduct(product) ? item.quantity : 0);
  }, 0) || 0;
  const dispatchItemValues = (dispatchTarget?.items || []).map((item) => ({
    item,
    qty: Number(item.quantity),
    unitPrice: Number(item.unit_price ?? item.product.selling_price ?? 0),
  }));
  const dispatchCylinderCount = dispatchItemValues.reduce((sum, { item, qty }) => {
    const product = products.find((entry) => entry.product_id === item.product_id) || item.product;
    return sum + (isCylinderProduct(product) ? (Number.isFinite(qty) ? qty : 0) : 0);
  }, 0);
  useEffect(() => {
    if (dispatchTarget) setDispatchEmptyCylinders(String(dispatchCylinderCount));
  }, [dispatchTarget?.delivery_id, dispatchCylinderCount]);
  const dispatchReturnedCount = Number.isInteger(Number(dispatchEmptyCylinders)) && Number(dispatchEmptyCylinders) > 0
    ? Math.min(Number(dispatchEmptyCylinders), dispatchCylinderCount)
    : 0;
  let cylindersLeftToAllocate = dispatchReturnedCount;
  const dispatchReturnedByItem = dispatchItemValues.map(({ item, qty }) => {
    const product = products.find((entry) => entry.product_id === item.product_id) || item.product;
    const returned = isCylinderProduct(product) ? Math.min(qty, cylindersLeftToAllocate) : 0;
    cylindersLeftToAllocate -= returned;
    return returned;
  });
  const dispatchSubtotal = dispatchItemValues.reduce((sum, { qty, unitPrice }) => sum + (Number.isFinite(qty) ? qty : 0) * (Number.isFinite(unitPrice) ? unitPrice : 0), 0);
  const dispatchSelectedDiscounts = dispatchDiscountIds.map((id) => activeDiscounts.find((discount) => discount.discount_id === id)).filter((discount): discount is CatalogDiscount => Boolean(discount));
  const dispatchCartTotals = calculateCartTotals(dispatchItemValues.map(({ item, qty, unitPrice }) => ({ quantity: qty || 0, unitPrice: unitPrice || 0, cylinderEligible: isCylinderProduct(products.find((entry) => entry.product_id === item.product_id) || item.product) })), { vatRate, cylinderFee: 0, catalogDiscounts: catalogDiscountInputs(dispatchSelectedDiscounts) });
  const dispatchDiscount = dispatchCartTotals.discountAmount;
  const dispatchCylinderFee = Number((Math.max(0, dispatchCylinderCount - dispatchReturnedCount) * cylinderFee).toFixed(2));
  const dispatchDeliveryFee = dispatchItemValues.reduce((sum, { item, qty }) => {
    const product = products.find((entry) => entry.product_id === item.product_id) || item.product;
    return sum + (isCylinderProduct(product) ? (Number.isFinite(qty) ? qty : 0) * deliveryFeePerUnit : 0);
  }, 0);
  const dispatchOriginalCylinderCount = (dispatchTarget?.items || []).reduce((sum, item) => {
    const product = products.find((entry) => entry.product_id === item.product_id) || item.product;
    return sum + (isCylinderProduct(product) ? item.quantity : 0);
  }, 0);
  const dispatchCustomFees = (dispatchTarget?.customFees || []).map((fee) => ({
    ...fee,
    amount: Number(fee.amount) * (fee.unit_type === "per_lpg_unit" && dispatchOriginalCylinderCount > 0 ? dispatchCylinderCount / dispatchOriginalCylinderCount : 1),
  }));
  const dispatchCustomFeeTotal = dispatchCustomFees.reduce((sum, fee) => sum + fee.amount, 0);
  const dispatchTotalDue = dispatchSubtotal + dispatchDeliveryFee + dispatchCylinderFee + dispatchCustomFeeTotal - dispatchDiscount;
  const completionHasCylinders = completionCylinderCount > 0;
  const completionReturnedCount = Math.max(0, Math.floor(Number(emptyCylindersReturned) || 0));
  const completionReturnError = completionHasCylinders && Number(emptyCylindersReturned) > completionCylinderCount
    ? `Returned cylinders cannot exceed ordered quantity (${completionCylinderCount})`
    : "";
  const completionSubtotal = completionTarget?.items.reduce((sum, item) => sum + Number(item.unit_price ?? item.product.selling_price ?? 0) * item.quantity, 0) || 0;
  const completionDiscount = Number(completionTarget?.discount_amount || 0);
  const completionCylinderFee = Number((Math.max(0, completionCylinderCount - completionReturnedCount) * cylinderFee).toFixed(2));
  const completionDeliveryFee = completionTarget?.items.reduce((sum, item) => {
    const product = products.find((entry) => entry.product_id === item.product_id) || item.product;
    return sum + (isCylinderProduct(product) ? item.quantity * deliveryFeePerUnit : 0);
  }, 0) || 0;
  const completionCustomFeeTotal = (completionTarget?.customFees || []).reduce((sum, fee) => sum + Number(fee.amount), 0);
  const completionVatAmount = calculateVatAmount(Math.max(0, completionSubtotal - completionDiscount), vatRate);
  const completionTotalDue = completionSubtotal + completionCylinderFee + completionDeliveryFee + completionCustomFeeTotal - completionDiscount;
  const completionIsGcash = completionTarget?.payment_method === "gcash";
  const completionPayment = Number(amountReceived) || 0;
  const completionChange = Math.max(0, completionPayment - completionTotalDue);
  const completionShort = Math.max(0, completionTotalDue - completionPayment);
  const receiptItems = receiptTarget?.delivery.items || [];
  const receiptSubtotal = receiptItems.reduce((sum, item) => sum + Number(item.unit_price ?? item.product.selling_price ?? 0) * item.quantity, 0);
  const receiptCylinderFee = receiptItems.reduce((sum, item) => sum + Number(item.cylinder_fee || 0), 0);
  const receiptDiscount = Number(receiptTarget?.delivery.discount_amount || 0);

  useEffect(() => {
    if (completionIsGcash) setAmountReceived(completionTotalDue.toFixed(2));
  }, [completionIsGcash, completionTarget?.delivery_id, completionTotalDue]);

  async function confirmCancel() {
    if (!cancelTarget || cancelTarget.status !== "pending") return;
    const currentDelivery = deliveries.find((delivery) => delivery.delivery_id === cancelTarget.delivery_id);
    if (currentDelivery && currentDelivery.status !== "pending") {
      setCancelTarget(null);
      return;
    }
    const cancelled = await handleAction(cancelTarget.delivery_id, "cancel");
    if (cancelled) setCancelTarget(null);
  }

  async function confirmDispatch() {
    if (!dispatchTarget || dispatchTarget.status !== "pending") return;
    const returnedCount = Number(dispatchEmptyCylinders);
    if (!Number.isInteger(returnedCount) || returnedCount < 0 || returnedCount > dispatchCylinderCount) {
      setDeliveryError(`Enter a whole number from 0 to ${dispatchCylinderCount} for empty cylinders returned.`);
      return;
    }
    const original = dispatchTarget;
    if (dispatchItemValues.some(({ qty, unitPrice }) => !Number.isInteger(qty) || qty < 1 || !Number.isFinite(unitPrice) || unitPrice < 0)) {
      setDeliveryError("Enter a positive whole-number quantity and a valid non-negative unit price for each item.");
      return;
    }
    const dispatched = await handleAction(original.delivery_id, "dispatch", undefined, returnedCount, dispatchItemValues.map(({ item, qty, unitPrice }) => ({ item_id: item.id, qty, unitPrice })));
    if (dispatched) {
      const delivery = typeof dispatched === "object" ? dispatched as Delivery : { ...original, status: "in_transit" };
      setDispatchTarget(null);
      setViewingDelivery(null);
      setDispatchEmptyCylinders("0");
      setDeliveryError("");
      setReceiptTarget({ delivery, emptyCylindersReturned: returnedCount, dispatchedAt: formatDateTimeMDY(new Date()) });
    }
  }

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  if (user?.role === "cashier" && hasOpenShift !== true) {
    return <div className="p-6 text-sm text-slate-600">A cashier shift is required. Redirecting to Cash Management…</div>;
  }

  return (
    <div className="min-h-screen bg-slate-50 p-6 text-slate-900">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm uppercase tracking-[0.3em] text-blue-600">Delivery</p>
          <h1 className="text-3xl font-semibold uppercase">Delivery Orders</h1>
          {!showForm ? <div className="mt-3 flex flex-wrap items-center gap-2">
            {STATUS_FILTERS.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                aria-pressed={statusFilter === value}
                onClick={() => { setStatusFilter(value); setCurrentPage(1); }}
                className={`rounded-full border px-3 py-1 text-xs font-semibold uppercase transition ${statusFilter === value ? "border-blue-600 bg-blue-600/10 text-blue-700" : "border-[#e2e8f0] text-slate-500 hover:border-blue-600"}`}
              >
                {label}
                <span className="ml-1.5 inline-flex min-w-5 items-center justify-center rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold leading-none text-slate-600">
                  {deliveryStatusCounts[value]}
                </span>
              </button>
            ))}
          </div> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
        {!showForm ? <>
        <label className="sr-only" htmlFor="delivery-search">Search delivery orders</label>
        <input
          id="delivery-search"
          type="search"
          value={searchQuery}
          onChange={(event) => { setSearchQuery(event.target.value); setCurrentPage(1); }}
          placeholder="Search deliveries..."
          className="rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-sm text-slate-700 placeholder:text-slate-400"
        />
        </> : null}
        <button
          type="button"
          disabled={!showForm && hasOpenShift !== true}
          onClick={() => { setDeliveryError(""); setShowForm((v) => !v); }}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {showForm ? "Close" : "New Delivery"}
        </button>
        </div>
      </div>

      {hasOpenShift !== true ? <div role="status" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <span><strong>{dailyShiftLock ? `Your shift ended for today (${formatDateMDY(dailyShiftLock)}).` : "No active cash shift."}</strong> Open an active shift before creating or processing deliveries.</span>
        <Link href="/transactions/cash-management" className="shrink-0 rounded-lg bg-amber-600 px-4 py-2 font-semibold text-white hover:bg-amber-700">Open Cash Management</Link>
      </div> : null}

      {loadError ? (
        <div role="alert" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{loadError}</span>
          <button type="button" onClick={() => void load()} disabled={loading} className="rounded-lg border border-red-300 px-3 py-1.5 text-xs font-semibold hover:bg-red-100 disabled:opacity-60">{loading ? "Loading…" : "Retry"}</button>
        </div>
      ) : null}

          {showForm ? (
        <form
          onSubmit={handleSubmit}
          className="mb-6 rounded-2xl border border-[#e2e8f0] bg-[#ffffff] p-5"
        >
          <div className="mb-3 grid gap-3 md:grid-cols-2">
            <label className="block text-sm font-medium text-gray-700">
              <span className="mb-1 block">Customer Name</span>
              <select
                required
                className="w-full rounded-lg border border-[#e2e8f0] bg-[#f1f5f9] px-3 py-2"
                value={customerId}
                onChange={(e) => selectCustomer(e.target.value)}
              >
                <option value="">Select customer</option>
                {customers.map((c) => (
                  <option key={c.customer_id} value={c.customer_id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-medium text-gray-700">
              <span className="mb-1 block">Delivery Address</span>
              <input
                required
                className="w-full rounded-lg border border-[#e2e8f0] bg-[#f1f5f9] px-3 py-2"
                placeholder="Delivery address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            </label>
            <label className="block text-sm font-medium text-gray-700">
              <span className="mb-1 block">Contact Number</span>
              <input
                type="text"
                inputMode="numeric"
                maxLength={11}
                pattern="\d{7,11}"
                className="w-full rounded-lg border border-[#e2e8f0] bg-[#f1f5f9] px-3 py-2"
                placeholder="7 to 11 digits"
                value={phone}
                onChange={(e) => setPhone(sanitizeContactNumber(e.target.value))}
              />
            </label>
            <label className="block text-sm font-medium text-gray-700">
              <span className="mb-1 block">Email</span>
              <input
                type="email"
                className="w-full rounded-lg border border-[#e2e8f0] bg-[#f1f5f9] px-3 py-2"
                placeholder="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Delivery Date</span>
              <DatePicker
                required
                value={deliveryDate}
                onChange={setDeliveryDate}
                ariaLabel="Delivery date"
              />
            </label>
          </div>

          <DeliveryLineEntryTable
            mode="create"
            lines={items}
            products={products}
            productFamilies={productFamilies}
            activeProductLine={activeProductLine}
            activeVariantLine={activeVariantLine}
            onProductSearch={(index, search) => searchItemProduct(index, search)}
            onProductFocus={setActiveProductLine}
            onVariantFocus={setActiveVariantLine}
            onProductFamilySelect={(index, family) => selectProductFamily(index, family)}
            onVariantSearch={(index, search) => searchItemVariant(index, search)}
            onVariantSelect={(index, productId) => selectProduct(index, productId)}
            onQuantityChange={(index, quantity) => { suppressAutoAppend.current = false; handleLineQuantityChange("create", index, quantity); }}
            onUnitPriceChange={(index, value) => handleUnitPriceDraftChange("create", index, value)}
            onUnitPriceBlur={(index) => handleUnitPriceBlur("create", index)}
            onRemove={removeItemLine}
          />
          {duplicateWarning ? (
            <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-700">
              {duplicateWarning}
            </p>
          ) : null}
          <div className="mb-4 rounded-xl border border-[#e2e8f0] bg-slate-50/70 p-4">
            <div className="mb-4">
              <p className="mb-2 text-sm font-medium text-slate-700">Mode of payment</p>
              <div className="flex gap-2">
                {(["cod", "gcash"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setPaymentMethod(m)}
                    className={`rounded-lg border px-4 py-2 text-sm font-semibold transition ${
                      paymentMethod === m
                        ? "border-blue-600 bg-blue-600/15 text-blue-700"
                        : "border-[#e2e8f0] bg-white text-slate-500"
                    }`}
                  >
                    {m === "cod" ? "COD" : "GCash"}
                  </button>
                ))}
              </div>
            </div>

            {paymentMethod === "gcash" ? (
              <div className="mb-4 grid gap-3 rounded-lg border border-[#e2e8f0] bg-white p-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">GCash Mobile Number <span className="text-red-600">*</span></span>
                  <input type="text" inputMode="numeric" pattern="[0-9]*" maxLength={11} required placeholder="09XX XXX XXXX" value={gcashMobile} onChange={(event) => { setGcashMobile(sanitizeDigits(event.target.value)); setDeliveryError(""); }} className="w-full rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-sm" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Reference Number <span className="text-red-600">*</span></span>
                  <input type="text" inputMode="numeric" pattern="[0-9]*" required placeholder="From the customer confirmation" value={gcashReference} onChange={(event) => { setGcashReference(sanitizeDigits(event.target.value)); setDeliveryError(""); }} className="w-full rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-sm" />
                </label>
              </div>
            ) : null}

            <label className="block">
              <span className="mb-1 block text-sm font-medium text-gray-700">Delivery Notes <span className="font-normal text-gray-500">(optional)</span></span>
              <textarea
                className="w-full rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-sm"
                placeholder="Landmark, preferred time, or delivery instructions…"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-medium text-gray-700">Discount</span>
              <select value={discountChoice} onChange={(event) => {
                const id = Number(event.target.value);
                const discount = availableDiscounts.find((entry) => entry.discount_id === id);
                if (discount) openDeliveryDiscountModal("create", discount);
                setDiscountChoice("");
              }} disabled={!hasLpgLines(items) || availableDiscounts.length === 0} className="w-full rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-sm disabled:bg-slate-50">
                <option value="">{availableDiscounts.length ? "Select a discount (no discount selected)" : "No more discounts available"}</option>
                {availableDiscounts.map((discount) => { const eligible = !discount.threshold_units || deliveryLpgUnits >= discount.threshold_units; return <option key={discount.discount_id} value={discount.discount_id} disabled={!eligible}>{discount.name} ({discount.type === "PERCENTAGE" ? `${discount.value}%` : formatPeso(Number(discount.value))}){eligible ? "" : ` — requires ${discount.threshold_units} LPG units`}</option>; })}
              </select>
            </label>
            {!hasLpgLines(items) ? <p className="mt-1.5 whitespace-normal text-xs text-slate-500">Discounts apply to LPG items only.</p> : null}
            {selectedDiscounts.map((discount) => {
              const applied = deliveryCartTotals.appliedDiscounts.find((line) => line.discount_id === discount.discount_id);
              return <div key={discount.discount_id} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm">
                <span>{appliedDiscountLabel(discount)}{discount.threshold_units && !applied?.threshold_met ? ` (requires ${discount.threshold_units} LPG units)` : ""}</span>
                <span className="flex items-center gap-3"><span className="tabular-nums text-emerald-700">-{formatPeso(applied?.amount ?? 0)}</span><button type="button" onClick={() => requestDiscountAuthorization("create", discount, "remove")} className="font-semibold text-blue-700 hover:underline">Remove</button></span>
              </div>;
            })}
          </div>
          <div className="mb-2 flex justify-end gap-8 text-sm text-slate-500"><span>Items subtotal</span><span className="w-28 text-right tabular-nums">{formatPeso(deliveryItemsSubtotal)}</span></div>
          {deliveryFeeTotal > 0 ? <div className="mb-2 flex justify-end gap-8 text-sm text-slate-500"><span>Delivery fee ({formatPeso(deliveryFeePerUnit)} per LPG unit)</span><span className="w-28 text-right tabular-nums">{formatPeso(deliveryFeeTotal)}</span></div> : null}
          {additionalFeeTotal > 0 ? additionalFees.map((fee) => { const units = items.reduce((sum, line) => sum + (isCylinderProduct(products.find((product) => product.product_id === line.product_id)) ? line.quantity : 0), 0); const amount = Number(fee.amount) * (fee.unit_type === "per_lpg_unit" ? units : 1); return amount > 0 ? <div key={fee.fee_id} className="mb-2 flex justify-end gap-8 text-sm text-slate-500"><span>{fee.name}</span><span className="w-28 text-right tabular-nums">{formatPeso(amount)}</span></div> : null; }) : null}
          {selectedDiscounts.map((discount) => {
            const applied = deliveryCartTotals.appliedDiscounts.find((line) => line.discount_id === discount.discount_id);
            return <div key={discount.discount_id} className="mb-2 flex justify-end gap-8 text-sm text-emerald-700"><span>{appliedDiscountLabel(discount)}</span><span className="w-28 text-right tabular-nums">-{formatPeso(applied?.amount ?? 0)}</span></div>;
          })}
          <div className="mb-2 flex justify-end gap-8 text-sm text-slate-500"><span>VAT Breakdown ({vatRate}%)</span><span className="w-28 text-right tabular-nums">{formatPeso(deliveryVatAmount)}</span></div>
          {deliveryCylinderFeeTotal > 0 ? <div className="mb-2 flex justify-end gap-8 text-sm text-slate-500"><span>Cylinder exchange/deposit fee</span><span className="w-28 text-right tabular-nums">{formatPeso(deliveryCylinderFeeTotal)}</span></div> : null}
          {deliveryError ? <p role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{deliveryError}</p> : null}
          <div className="mb-4 flex justify-end border-t border-[#e2e8f0] pt-3 text-base font-semibold">
            <span className="mr-6">Total Amount Due</span>
            <span className="tabular-nums">₱{deliveryTotal.toFixed(2)}</span>
          </div>

          {hasOpenShift === false ? (
            <p role="alert" className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              {dailyShiftLock ? `Your shift ended for today (${formatDateMDY(dailyShiftLock)}). Delivery operations reset tomorrow.` : "Cannot create delivery while the shift is closed. Please open a shift first."}
            </p>
          ) : null}
          <button
            disabled={!hasOpenShift || saving}
            className="block rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {hasOpenShift === null ? "Checking shift…" : "Create Delivery"}
          </button>
        </form>
      ) : null}

      {editingDelivery && !viewingDelivery ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-900/50 p-4">
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-delivery-title"
            onSubmit={handleEditSubmit}
            className="my-6 max-h-[calc(100vh-3rem)] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-5 shadow-xl sm:p-6"
          >
            <div className="mb-5 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">Delivery Order</p>
                <h2 id="edit-delivery-title" className="text-xl font-semibold">Edit Delivery</h2>
              </div>
              <span className="text-xs font-semibold text-slate-500">{editingDelivery.reference_no || `#${editingDelivery.delivery_id}`}</span>
            </div>

            <div className="mb-4 grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Customer Name *</span>
                <select
                  required
                  disabled
                  className="rounded-lg border border-[#e2e8f0] bg-slate-100 px-3 py-2 text-slate-500 disabled:cursor-not-allowed disabled:opacity-70"
                  value={editCustomerId}
                  onChange={(e) => setEditCustomerId(e.target.value)}
                >
                  <option value="">Select customer</option>
                  {customers.map((customer) => (
                    <option key={customer.customer_id} value={customer.customer_id}>{customer.name}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Delivery Address</span>
                <input
                  required
                  readOnly
                  className="rounded-lg border border-[#e2e8f0] bg-slate-100 px-3 py-2 text-slate-500"
                  value={editAddress}
                  onChange={(e) => setEditAddress(e.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Delivery Date</span>
                <DatePicker
                  required
                  value={editDeliveryDate}
                  onChange={setEditDeliveryDate}
                  ariaLabel="Delivery date"
                />
              </label>
            </div>

            <div className="mb-3">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Mode of payment</p>
              <div className="flex gap-2">
                {(["cod", "gcash"] as const).map((method) => (
                  <button key={method} type="button" onClick={() => setEditPaymentMethod(method)} className={`rounded-lg border px-4 py-2 text-sm font-semibold ${editPaymentMethod === method ? "border-blue-600 bg-blue-600/15 text-blue-700" : "border-[#e2e8f0] text-slate-500"}`}>{method === "cod" ? "COD" : "GCash"}</button>
                ))}
              </div>
            </div>
            {editPaymentMethod === "gcash" ? (
              <div className="mb-3 grid gap-3 rounded-lg border border-[#e2e8f0] bg-slate-50 p-3 sm:grid-cols-2">
                <label className="block"><span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">GCash Mobile Number <span className="text-red-600">*</span></span><input type="text" inputMode="numeric" pattern="[0-9]*" maxLength={11} required placeholder="09XX XXX XXXX" value={editGcashMobile} onChange={(event) => setEditGcashMobile(sanitizeDigits(event.target.value))} className="w-full rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-sm" /></label>
                <label className="block"><span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Reference Number <span className="text-red-600">*</span></span><input type="text" inputMode="numeric" pattern="[0-9]*" required placeholder="From the customer confirmation" value={editGcashReference} onChange={(event) => setEditGcashReference(sanitizeDigits(event.target.value))} className="w-full rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-sm" /></label>
              </div>
            ) : null}

            <DeliveryLineEntryTable
              mode="edit"
              lines={editItems}
              products={products}
              productFamilies={productFamilies}
              activeProductLine={activeEditProductLine}
              activeVariantLine={activeEditVariantLine}
              onProductSearch={(index, search) => searchItemProduct(index, search, true)}
              onProductFocus={setActiveEditProductLine}
              onVariantFocus={setActiveEditVariantLine}
              onProductFamilySelect={(index, family) => selectProductFamily(index, family, true)}
              onVariantSearch={(index, search) => searchItemVariant(index, search, true)}
              onVariantSelect={(index, productId) => selectEditProduct(index, productId)}
              onQuantityChange={(index, quantity) => handleLineQuantityChange("edit", index, quantity)}
              onUnitPriceChange={(index, value) => handleUnitPriceDraftChange("edit", index, value)}
              onUnitPriceBlur={(index) => handleUnitPriceBlur("edit", index)}
              onRemove={(index) => setEditItems((current) => current.length === 1
                ? [emptyDeliveryLine()]
                : current.filter((_, i) => i !== index))}
            />
            <button
              type="button"
              onClick={() => setEditItems((current) => [...current, emptyDeliveryLine()])}
              className="mb-3 text-xs font-semibold text-blue-700"
            >
              + Add line
            </button>

            <label className="mb-3 block">
              <span className="mb-1 block text-sm font-medium text-gray-700">Delivery Notes <span className="font-normal text-gray-500">(optional)</span></span>
              <textarea
                rows={2}
                className="w-full rounded-lg border border-[#e2e8f0] px-3 py-2"
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                placeholder="Delivery instructions"
              />
            </label>
            <label className="mb-3 block">
              <span className="mb-1 block text-sm font-medium text-gray-700">Discount</span>
              <select value={editDiscountChoice} onChange={(event) => {
                const id = Number(event.target.value);
                const discount = editAvailableDiscounts.find((entry) => entry.discount_id === id);
                if (discount) openDeliveryDiscountModal("edit", discount);
                setEditDiscountChoice("");
              }} disabled={!hasLpgLines(editItems) || editAvailableDiscounts.length === 0} className="w-full rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-sm disabled:bg-slate-50">
                <option value="">{editAvailableDiscounts.length ? "Select a discount (no discount selected)" : "No more discounts available"}</option>
                {editAvailableDiscounts.map((discount) => { const eligible = !discount.threshold_units || editLpgUnits >= discount.threshold_units; return <option key={discount.discount_id} value={discount.discount_id} disabled={!eligible}>{discount.name} ({discount.type === "PERCENTAGE" ? `${discount.value}%` : formatPeso(Number(discount.value))}){eligible ? "" : ` — requires ${discount.threshold_units} LPG units`}</option>; })}
              </select>
            </label>
            {!hasLpgLines(editItems) ? <p className="mt-1.5 mb-2 whitespace-normal text-xs text-slate-500">Discounts apply to LPG items only.</p> : null}
            {editSelectedDiscounts.map((discount) => {
              const applied = editCartTotals.appliedDiscounts.find((line) => line.discount_id === discount.discount_id);
              return <div key={discount.discount_id} className="mb-2 flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm">
                <span>{appliedDiscountLabel(discount)}{discount.threshold_units && !applied?.threshold_met ? ` (requires ${discount.threshold_units} LPG units)` : ""}</span>
                <span className="flex items-center gap-3"><span className="tabular-nums text-emerald-700">-{formatPeso(applied?.amount ?? 0)}</span><button type="button" onClick={() => requestDiscountAuthorization("edit", discount, "remove")} className="font-semibold text-blue-700 hover:underline">Remove</button></span>
              </div>;
            })}

            <div className="mb-2 flex justify-end gap-8 text-sm text-slate-500"><span>Items subtotal</span><span className="w-28 text-right tabular-nums">{formatPeso(editItemsSubtotal)}</span></div>
            {editDeliveryFeeTotal > 0 ? <div className="mb-2 flex justify-end gap-8 text-sm text-slate-500"><span>Delivery fee ({formatPeso(deliveryFeePerUnit)} per LPG unit)</span><span className="w-28 text-right tabular-nums">{formatPeso(editDeliveryFeeTotal)}</span></div> : null}
            {editAdditionalFeeTotal > 0 ? additionalFees.map((fee) => { const units = editItems.reduce((sum, line) => sum + (isCylinderProduct(products.find((product) => product.product_id === line.product_id)) ? line.quantity : 0), 0); const amount = Number(fee.amount) * (fee.unit_type === "per_lpg_unit" ? units : 1); return amount > 0 ? <div key={fee.fee_id} className="mb-2 flex justify-end gap-8 text-sm text-slate-500"><span>{fee.name}</span><span className="w-28 text-right tabular-nums">{formatPeso(amount)}</span></div> : null; }) : null}
            {editSelectedDiscounts.map((discount) => {
              const applied = editCartTotals.appliedDiscounts.find((line) => line.discount_id === discount.discount_id);
              return <div key={discount.discount_id} className="mb-2 flex justify-end gap-8 text-sm text-emerald-700"><span>{appliedDiscountLabel(discount)}</span><span className="w-28 text-right tabular-nums">-{formatPeso(applied?.amount ?? 0)}</span></div>;
            })}
            <div className="mb-2 flex justify-end gap-8 text-sm text-slate-500"><span>VAT Breakdown ({vatRate}%)</span><span className="w-28 text-right tabular-nums">{formatPeso(editVatAmount)}</span></div>
            {editCylinderFeeTotal > 0 ? <div className="mb-2 flex justify-end gap-8 text-sm text-slate-500"><span>Cylinder exchange/deposit fee</span><span className="w-28 text-right tabular-nums">{formatPeso(editCylinderFeeTotal)}</span></div> : null}
            <div className="mb-4 flex justify-end border-t border-[#e2e8f0] pt-3 text-base font-semibold">
              <span className="mr-6">TOTAL AMOUNT DUE</span>
              <span className="tabular-nums">₱{editTotal.toFixed(2)}</span>
            </div>
            {editError ? <p className="mb-3 text-sm text-red-600">{editError}</p> : null}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={editSaving}
                onClick={() => setEditingDelivery(null)}
                className="rounded-lg border border-[#e2e8f0] px-4 py-2 text-sm font-semibold text-slate-600"
              >CANCEL</button>
              <button
                type="submit"
                disabled={editSaving}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
              >{editSaving ? "UPDATING…" : "UPDATE"}</button>
            </div>
          </form>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmOpen}
        title="Create this delivery order?"
        size="lg"
        message={
          <div className="space-y-4 text-slate-700">
            <section className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Customer Information</h3>
              <dl className="mt-3 grid gap-3 sm:grid-cols-3">
                <ReviewField label="Customer" value={customers.find((c) => String(c.customer_id) === customerId)?.name || "—"} />
                <ReviewField label="Phone Number" value={phone || "—"} />
                <ReviewField label="Delivery Address" value={address || "—"} />
              </dl>
            </section>
            <section className="rounded-xl border border-slate-200 p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Delivery Details</h3>
              <dl className="mt-3 grid gap-3 sm:grid-cols-2">
                <ReviewField label="Delivery Date" value={formatDateMDY(deliveryDate)} />
                <ReviewField label="Payment Method" value={paymentMethod === "gcash" ? "GCash" : "COD"} />
                {paymentMethod === "gcash" ? <>
                  <ReviewField label="GCash Mobile" value={gcashMobile || "—"} />
                  <ReviewField label="Reference Number" value={gcashReference || "—"} />
                </> : null}
              </dl>
            </section>
            <section className="overflow-hidden rounded-xl border border-slate-200">
              <h3 className="px-4 pt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">Order Line Items</h3>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[520px] text-left text-sm">
                  <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-2">Product</th><th className="px-4 py-2 text-right">Qty</th><th className="px-4 py-2 text-right">Unit Price</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {items.filter((item) => item.product_id > 0).map((item, index) => {
                      const product = products.find((p) => p.product_id === item.product_id);
                      return <tr key={`${item.product_id}-${index}`}>
                        <td className="px-4 py-3 font-medium text-slate-900">{product?.name || "Product"}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{item.quantity}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{formatPeso(item.unitPrice ?? product?.selling_price ?? 0)}</td>
                      </tr>;
                    })}
                  </tbody>
                </table>
              </div>
            </section>
            <section className="rounded-xl border border-blue-100 bg-blue-50/60 p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Financial Summary</h3>
              <dl className="mt-3 space-y-2 text-sm">
                <ReviewAmount label="Subtotal" value={deliveryItemsSubtotal} />
                {deliveryFeeTotal > 0 ? <ReviewAmount label={`Delivery Fee (${formatPeso(deliveryFeePerUnit)} per LPG unit)`} value={deliveryFeeTotal} /> : null}
                {additionalFees.map((fee) => { const units = items.reduce((sum, line) => sum + (isCylinderProduct(products.find((product) => product.product_id === line.product_id)) ? line.quantity : 0), 0); const amount = Number(fee.amount) * (fee.unit_type === "per_lpg_unit" ? units : 1); return amount > 0 ? <ReviewAmount key={fee.fee_id} label={fee.name} value={amount} /> : null; })}
                {selectedDiscounts.map((discount) => {
                  const applied = deliveryCartTotals.appliedDiscounts.find((line) => line.discount_id === discount.discount_id);
                  return <ReviewAmount key={discount.discount_id} label={appliedDiscountLabel(discount)} value={-(applied?.amount ?? 0)} />;
                })}
                <ReviewAmount label={`VAT Breakdown (${vatRate}%)`} value={deliveryVatAmount} />
                {deliveryCylinderFeeTotal > 0 ? <ReviewAmount label="Cylinder Exchange/Deposit Fee" value={deliveryCylinderFeeTotal} /> : null}
                <div className="flex justify-between border-t border-blue-200 pt-3 text-base font-semibold text-slate-900"><dt>Total Amount Due</dt><dd className="tabular-nums">{formatPeso(deliveryTotal)}</dd></div>
              </dl>
            </section>
          </div>
        }
        confirmLabel="Confirm & Create Delivery"
        cancelLabel="Go back"
        busy={saving}
        onConfirm={confirmCreate}
        onCancel={() => setConfirmOpen(false)}
      />

      <ConfirmDialog
        open={editConfirmOpen}
        title="Confirm delivery changes?"
        message={editingDelivery ? `Are you sure you want to save changes to delivery order ${editingDelivery.reference_no || `DR-${editingDelivery.delivery_id}`}?` : null}
        confirmLabel="Save Changes"
        cancelLabel="Keep Editing"
        busy={editSaving}
        onConfirm={() => void handleEditSubmit()}
        onCancel={() => setEditConfirmOpen(false)}
      />

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title="Cancel this delivery?"
        message={cancelTarget ? `Cancel ${cancelTarget.reference_no || `delivery #${cancelTarget.delivery_id}`} for ${cancelTarget.customer.name}? Pending deliveries can be cancelled before dispatch.` : null}
        confirmLabel="Cancel Delivery"
        cancelLabel="Keep Delivery"
        tone="danger"
        busy={cancelTarget ? busyId === cancelTarget.delivery_id : false}
        onConfirm={confirmCancel}
        onCancel={() => setCancelTarget(null)}
      />

      {!showForm ? <>
      <div className="overflow-x-auto rounded-2xl border border-[#e2e8f0] bg-white">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-[#f1f5f9] text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3">Delivery #</th>
              <th className="px-4 py-3">Customer Name</th>
              <th className="px-4 py-3">Delivery Location</th>
              <th className="px-4 py-3">Delivery Date</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {paginatedDeliveries.length === 0 ? (
              <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">No delivery orders match this status.</td></tr>
            ) : paginatedDeliveries.map((delivery) => (
              <tr key={delivery.delivery_id} className="border-t border-[#e2e8f0]">
                <td className="whitespace-nowrap px-4 py-3 font-mono font-medium text-slate-900">{delivery.reference_no || `DR-${delivery.delivery_id}`}</td>
                <td className="px-4 py-3 font-medium text-slate-900">{delivery.customer.name}</td>
                <td className="px-4 py-3 text-slate-700">{delivery.address || "—"}</td>
                <td className="whitespace-nowrap px-4 py-3 text-slate-700">{formatDateMDY(delivery.eta?.slice(0, 10))}</td>
                <td className="px-4 py-3">
                  <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${STATUS_STYLES[delivery.status] || "bg-slate-100 text-slate-600"}`}>
                    {delivery.status.replaceAll("_", " ")}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button type="button" onClick={() => { setEditingDelivery(null); setViewingDelivery(delivery); }} className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">View</button>
                    {delivery.status === "pending" ? <>
                      <button type="button" disabled={hasOpenShift !== true || Boolean(dailyShiftLock) || busyId === delivery.delivery_id} onClick={() => { setEditingDelivery(null); setDeliveryError(""); setDispatchDiscountIds((delivery.appliedDiscounts ?? []).flatMap((discount) => discount.discount_id ? [discount.discount_id] : [])); setDispatchEmptyCylinders(String(delivery.items.reduce((sum, item) => { const product = products.find((entry) => entry.product_id === item.product_id) || item.product; return sum + (isCylinderProduct(product) ? item.quantity : 0); }, 0))); setDispatchTarget(delivery); setViewingDelivery(delivery); }} className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">{busyId === delivery.delivery_id ? "Dispatching..." : "Dispatch"}</button>
                    </> : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {visibleDeliveries.length > 0 ? (
        <Pagination
          page={page}
          total={visibleDeliveries.length}
          size={ordersPerPage}
          onChange={setCurrentPage}
          label="orders"
        />
      ) : (
        <p className="mt-3 text-xs text-slate-500">Showing 0 of 0 orders</p>
      )}
      </> : null}
      {viewingDelivery ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-6" onMouseDown={(event) => { if (event.target === event.currentTarget) { setViewingDelivery(null); setEditingDelivery(null); setEditConfirmOpen(false); setDispatchTarget(null); setDeliveryError(""); } }}>
          <section role="dialog" aria-modal="true" aria-labelledby="delivery-details-title" className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
            <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-slate-200 bg-white px-5 py-4 sm:px-6">
              <div>
                <p className="text-xs font-semibold uppercase tracking-widest text-blue-600">{dispatchTarget?.delivery_id === viewingDelivery.delivery_id ? "Delivery Details / Dispatch" : "Delivery Details"}</p>
                <h2 id="delivery-details-title" className="mt-1 text-xl font-semibold">{viewingDelivery.reference_no || `#${viewingDelivery.delivery_id}`}</h2>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-500">
                  <span>SO {viewingDelivery.sales_order_no || "—"}</span>
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${STATUS_STYLES[viewingDelivery.status] || "bg-slate-100 text-slate-600"}`}>{viewingDelivery.status.replaceAll("_", " ")}</span>
                </div>
                <p className="mt-1 text-xs text-slate-500">{formatDateTimeMDY(viewingDelivery.created_at)}</p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                {viewingDelivery.status === "in_transit" ? (
                  <button
                    type="button"
                    disabled={busyId === viewingDelivery.delivery_id}
                    onClick={() => {
                      setCompletionTarget(viewingDelivery);
                      setAmountReceived(viewingDelivery.payment_method === "gcash" ? Number(viewingDelivery.total_amount).toFixed(2) : "");
                      const cylinderCount = viewingDelivery.items.reduce((sum, item) => sum + (isCylinderProduct(products.find((product) => product.product_id === item.product_id) || item.product) ? item.quantity : 0), 0);
                      setEmptyCylindersReturned(cylinderCount === 0 ? "0" : String(viewingDelivery.items.reduce((sum, item) => sum + Number(item.returned_cylinder_qty || 0), 0)));
                    }}
                    className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-wait disabled:opacity-60"
                  >
                    {busyId === viewingDelivery.delivery_id ? "Completing..." : "Complete Delivery"}
                  </button>
                ) : null}
                <button type="button" aria-label="Close delivery details" onClick={() => { setViewingDelivery(null); setEditingDelivery(null); setEditConfirmOpen(false); setDispatchTarget(null); setDeliveryError(""); }} className="flex h-9 w-9 items-center justify-center rounded-full text-xl text-slate-500 transition hover:bg-slate-100 hover:text-slate-900">✕</button>
              </div>
            </div>
            {editingDelivery?.delivery_id === viewingDelivery.delivery_id ? (
              <form id="edit-pending-delivery" onSubmit={handleEditSubmit} className="space-y-5 p-5 sm:p-6">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="flex flex-col gap-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Customer
                    <select required disabled className="rounded-lg border border-slate-300 bg-slate-100 px-3 py-2 text-sm font-normal normal-case text-slate-500 disabled:cursor-not-allowed disabled:opacity-70" value={editCustomerId} onChange={(event) => setEditCustomerId(event.target.value)}>
                      <option value="">Select customer</option>
                      {customers.map((customer) => <option key={customer.customer_id} value={customer.customer_id}>{customer.name}</option>)}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Delivery Location
                    <input required readOnly className="rounded-lg border border-slate-300 bg-slate-100 px-3 py-2 text-sm font-normal normal-case text-slate-500" value={editAddress} onChange={(event) => setEditAddress(event.target.value)} />
                  </label>
                  <label className="flex flex-col gap-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Delivery Date
                    <DatePicker value={editDeliveryDate} onChange={setEditDeliveryDate} required ariaLabel="Delivery date" className="w-full" />
                  </label>
                </div>
                <section>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Ordered Items</h3>
                  <DeliveryLineEntryTable
                    mode="edit"
                    lines={editItems}
                    products={products}
                    productFamilies={productFamilies}
                    activeProductLine={activeEditProductLine}
                    activeVariantLine={activeEditVariantLine}
                    onProductSearch={(index, search) => searchItemProduct(index, search, true)}
                    onProductFocus={setActiveEditProductLine}
                    onVariantFocus={setActiveEditVariantLine}
                    onProductFamilySelect={(index, family) => selectProductFamily(index, family, true)}
                    onVariantSearch={(index, search) => searchItemVariant(index, search, true)}
                    onVariantSelect={(index, productId) => selectEditProduct(index, productId)}
                    onQuantityChange={(index, quantity) => handleLineQuantityChange("edit", index, quantity)}
                    onUnitPriceChange={(index, value) => handleUnitPriceDraftChange("edit", index, value)}
                    onUnitPriceBlur={(index) => handleUnitPriceBlur("edit", index)}
                    onRemove={(index) => setEditItems((current) => current.length === 1 ? [emptyDeliveryLine()] : current.filter((_, i) => i !== index))}
                  />
                  <button type="button" onClick={() => setEditItems((current) => [...current, emptyDeliveryLine()])} className="mt-2 text-xs font-semibold text-blue-700">+ Add line</button>
                </section>
                <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">Notes
                  <textarea rows={2} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal normal-case text-slate-900" value={editNotes} onChange={(event) => setEditNotes(event.target.value)} />
                </label>
                {editError ? <p role="alert" className="text-sm text-red-600">{editError}</p> : null}
              </form>
            ) : (
            <div className="space-y-5 p-5 sm:p-6">
              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Customer &amp; Shipping</h3>
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full min-w-[640px] text-left text-sm">
                    <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Customer</th>
                        <th className="px-4 py-3">Delivery Location</th>
                        <th className="px-4 py-3">Payment Method</th>
                        <th className="px-4 py-3">Contact Number</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      <tr>
                        <td className="px-4 py-3 font-medium">{viewingDelivery.customer.name}</td>
                        <td className="px-4 py-3 font-medium">{viewingDelivery.address || "—"}</td>
                        <td className="px-4 py-3 font-medium">
                          {viewingDelivery.payment_method === "gcash" ? "GCash" : viewingDelivery.payment_method ? "COD" : "—"}
                          {viewingDelivery.payment_method === "gcash" ? (
                            <span className="mt-1 block text-xs font-normal text-slate-500">
                              {viewingDelivery.gcash_mobile ? `Mobile: ${viewingDelivery.gcash_mobile}` : null}
                              {viewingDelivery.gcash_mobile && viewingDelivery.gcash_reference ? " · " : null}
                              {viewingDelivery.gcash_reference ? `Ref: ${viewingDelivery.gcash_reference}` : null}
                            </span>
                          ) : null}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-medium tabular-nums">{viewingDelivery.customer.phone || "—"}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </section>
              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Order Items</h3>
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full min-w-[640px] text-left text-sm">
                    <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="px-4 py-3">Product</th><th className="px-4 py-3 text-right">Qty</th><th className="px-4 py-3 text-right">Unit Price</th><th className="px-4 py-3 text-right">Cylinder Fee</th><th className="px-4 py-3 text-right">Subtotal</th></tr></thead>
                    <tbody className="divide-y divide-slate-100">
                      {viewingDelivery.items.map((item, index) => {
                        const product = products.find((entry) => entry.product_id === item.product_id) || item.product;
                        const isDispatchPreview = dispatchTarget?.delivery_id === viewingDelivery.delivery_id;
                        const dispatchItem = dispatchItemValues[index];
                        const unitPrice = isDispatchPreview ? dispatchItem.unitPrice : Number(item.unit_price ?? item.product.selling_price ?? 0);
                        const quantity = isDispatchPreview ? dispatchItem.qty : item.quantity;
                        const returnedQty = isDispatchPreview ? dispatchReturnedByItem[index] : Number(item.returned_cylinder_qty || 0);
                        const itemCylinderFee = isDispatchPreview
                          ? (isCylinderProduct(product) ? Math.max(0, quantity - returnedQty) * cylinderFee : 0)
                          : Number(item.cylinder_fee || 0);
                        return <tr key={`${item.product_id}-${index}`}>
                          <td className="px-4 py-3 font-medium">{item.product.name}</td>
                          <td className="px-4 py-3 text-right tabular-nums">{quantity}</td>
                          <td className="px-4 py-3 text-right tabular-nums">{formatPeso(unitPrice)}</td>
                          <td className="px-4 py-3 text-right tabular-nums">{formatPeso(itemCylinderFee)}</td>
                          <td className="px-4 py-3 text-right tabular-nums">{formatPeso(unitPrice * quantity)}</td>
                        </tr>;
                      })}
                    </tbody>
                    <tfoot className="border-t border-slate-200">
                      <tr className="text-sm text-slate-600">
                        <td colSpan={4} className="px-4 pt-4 text-right">Items subtotal</td>
                        <td className="px-4 pt-4 text-right tabular-nums">{formatPeso(dispatchTarget?.delivery_id === viewingDelivery.delivery_id ? dispatchSubtotal : viewingDelivery.items.reduce((sum, item) => sum + Number(item.unit_price ?? item.product.selling_price ?? 0) * item.quantity, 0))}</td>
                      </tr>
                      {viewingDelivery.appliedDiscounts?.map((discount, index) => <tr key={`${discount.discount_id ?? discount.code}-${index}`} className="text-sm text-emerald-700">
                        <td colSpan={4} className="px-4 pt-2 text-right">{appliedDiscountLabel(discount)}</td>
                        <td className="px-4 pt-2 text-right tabular-nums">-{formatPeso(Number(discount.amount))}</td>
                      </tr>)}
                      <tr className="text-sm text-slate-600">
                        <td colSpan={4} className="px-4 pt-2 text-right">VAT Breakdown ({vatRate}%)</td>
                        <td className="px-4 pt-2 text-right tabular-nums">{formatPeso(dispatchTarget?.delivery_id === viewingDelivery.delivery_id ? dispatchCartTotals.vatAmount : calculateVatAmount(Math.max(0, viewingDelivery.total_amount - Number(viewingDelivery.discount_amount || 0)), vatRate))}</td>
                      </tr>
                      {dispatchTarget?.delivery_id === viewingDelivery.delivery_id || viewingDelivery.items.some((item) => Number(item.cylinder_fee || 0) > 0) ? (
                        <tr className="text-sm text-slate-600">
                          <td colSpan={4} className="px-4 pt-2 text-right">Cylinder Fee</td>
                          <td className="px-4 pt-2 text-right tabular-nums">{formatPeso(dispatchTarget?.delivery_id === viewingDelivery.delivery_id ? dispatchCylinderFee : viewingDelivery.items.reduce((sum, item) => sum + Number(item.cylinder_fee || 0), 0))}</td>
                        </tr>
                      ) : null}
                      {(dispatchTarget?.delivery_id === viewingDelivery.delivery_id ? dispatchDeliveryFee : Number(viewingDelivery.delivery_fee || 0)) > 0 ? (
                        <tr className="text-sm text-slate-600">
                          <td colSpan={4} className="px-4 pt-2 text-right">Delivery fee ({formatPeso(deliveryFeePerUnit)} per LPG unit)</td>
                          <td className="px-4 pt-2 text-right tabular-nums">{formatPeso(dispatchTarget?.delivery_id === viewingDelivery.delivery_id ? dispatchDeliveryFee : Number(viewingDelivery.delivery_fee || 0))}</td>
                        </tr>
                      ) : null}
                      {(dispatchTarget?.delivery_id === viewingDelivery.delivery_id ? dispatchCustomFees : viewingDelivery.customFees || []).map((fee) => (
                        <tr key={fee.id} className="text-sm text-slate-600">
                          <td colSpan={4} className="px-4 pt-2 text-right">{fee.name}</td>
                          <td className="px-4 pt-2 text-right tabular-nums">{formatPeso(fee.amount)}</td>
                        </tr>
                      ))}
                      <tr className="text-base font-semibold text-slate-900">
                        <td colSpan={4} className="px-4 pb-3 pt-3 text-right">Total Amount Due</td>
                        <td className="px-4 pb-3 pt-3 text-right tabular-nums">{formatPeso(dispatchTarget?.delivery_id === viewingDelivery.delivery_id ? dispatchTotalDue : viewingDelivery.total_amount)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </section>
              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Delivery Notes</h3>
                <p className="min-h-16 rounded-xl bg-slate-50 p-4 text-sm text-slate-700">{viewingDelivery.notes?.trim() || "No delivery notes."}</p>
              </section>
              {dispatchTarget?.delivery_id === viewingDelivery.delivery_id ? (
                <section className="max-w-sm">
                  <label htmlFor="dispatch-empty-cylinders" className="block text-sm font-medium text-slate-700">
                    Expected Empty Cylinder Return <span className="text-red-600">*</span>
                  </label>
                  <input
                    id="dispatch-empty-cylinders"
                    type="number"
                    min={0}
                    max={dispatchCylinderCount}
                    step={1}
                    inputMode="numeric"
                    required
                    disabled={dispatchCylinderCount === 0}
                    value={dispatchEmptyCylinders}
                    onChange={(event) => { setDispatchEmptyCylinders(event.target.value); setDeliveryError(""); }}
                    className={`mt-1 w-full rounded-lg border px-3 py-2 ${dispatchCylinderCount === 0 ? "cursor-not-allowed border-slate-200 bg-slate-100 text-slate-500" : "border-slate-300 bg-white text-slate-900"}`}
                  />
                  <p className="mt-1 text-xs text-slate-500">{dispatchCylinderCount === 0 ? "No cylinders in this order." : `Enter a whole number from 0 to ${dispatchCylinderCount}.`}</p>
                  {deliveryError ? <p role="alert" className="mt-2 text-sm text-red-600">{deliveryError}</p> : null}
                </section>
              ) : null}
            </div>
            )}
            {dispatchTarget?.delivery_id === viewingDelivery.delivery_id ? (
              <footer className="flex items-center justify-end gap-3 border-t border-slate-200 px-5 py-4 sm:px-6">
                <button type="button" disabled={busyId === viewingDelivery.delivery_id} onClick={() => { setDispatchTarget(null); setViewingDelivery(null); setDeliveryError(""); }} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Close</button>
                <button type="button" disabled={hasOpenShift !== true || busyId === viewingDelivery.delivery_id || dispatchEmptyCylinders === "" || !Number.isInteger(Number(dispatchEmptyCylinders)) || Number(dispatchEmptyCylinders) < 0 || Number(dispatchEmptyCylinders) > dispatchCylinderCount} onClick={() => { void confirmDispatch(); }} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">{busyId === viewingDelivery.delivery_id ? "Dispatching…" : "Dispatch"}</button>
              </footer>
            ) : viewingDelivery.status === "pending" ? (
              <footer className="flex items-center justify-end gap-3 border-t border-slate-200 px-5 py-4 sm:px-6">
                <div className="flex gap-2">
                  {!editingDelivery ? <button type="button" disabled={hasOpenShift !== true} onClick={() => openEditDelivery(viewingDelivery)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Edit</button> : null}
                  <button type="button" disabled={hasOpenShift !== true || busyId === viewingDelivery.delivery_id} onClick={() => setCancelTarget(viewingDelivery)} className="rounded-lg border border-red-200 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50">Cancel Order</button>
                </div>
                {editingDelivery?.delivery_id === viewingDelivery.delivery_id ? (
                  <div className="flex gap-2">
                    <button type="button" disabled={editSaving} onClick={() => { setEditingDelivery(null); setEditError(""); setEditConfirmOpen(false); }} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Discard Changes</button>
                    <button type="submit" form="edit-pending-delivery" disabled={hasOpenShift !== true || editSaving} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">{editSaving ? "Saving…" : "Save Changes"}</button>
                  </div>
                ) : null}
              </footer>
            ) : null}
          </section>
        </div>
      ) : null}
      {receiptTarget && typeof document !== "undefined" ? createPortal(
        <div id="delivery-receipt-portal">
        <div className="delivery-receipt-backdrop fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-3 sm:p-6">
          <section id="delivery-receipt-modal" role="dialog" aria-modal="true" aria-labelledby="delivery-receipt-title" className="delivery-receipt-modal max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
            <article id="delivery-print-receipt" className="mx-auto max-w-md bg-white p-6 text-sm text-slate-900">
              <header className="delivery-print-header mb-5 border-b border-dashed border-slate-400 pb-4 text-center">
                <p className="text-xs font-bold tracking-[0.25em]">OHMYGAS</p>
                <h2 className="mt-1 text-lg font-bold">{settings.store_name || "Island Gas LPG Store"}</h2>
                {settings.store_location ? <p>{settings.store_location}</p> : null}
                <p id="delivery-receipt-title" className="mt-3 text-base font-bold">DELIVERY RECEIPT</p>
              </header>

              <dl className="delivery-print-meta mb-4 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                <dt className="font-semibold">Delivery No.</dt><dd>{receiptTarget.delivery.reference_no || `DR-${receiptTarget.delivery.delivery_id}`}</dd>
                <dt className="font-semibold">Date / Time</dt><dd>{receiptTarget.dispatchedAt}</dd>
                <dt className="font-semibold">Customer</dt><dd>{receiptTarget.delivery.customer.name}</dd>
                <dt className="font-semibold">Delivery Location</dt><dd>{receiptTarget.delivery.address}</dd>
                <dt className="font-semibold">Contact Number</dt><dd>{receiptTarget.delivery.customer.phone || "—"}</dd>
                <dt className="font-semibold">Payment</dt>
                <dd>
                  {receiptTarget.delivery.payment_method === "gcash" ? "GCash" : "COD"}
                  {receiptTarget.delivery.payment_method === "gcash" ? (
                    <> · Mobile: {receiptTarget.delivery.gcash_mobile || "—"} · Ref: {receiptTarget.delivery.gcash_reference || "—"}</>
                  ) : null}
                </dd>
              </dl>

              <table className="delivery-print-items mb-3 w-full border-y border-slate-400 text-xs">
                <thead>
                  <tr className="border-b border-slate-300 text-left">
                    <th className="py-2">Item</th><th className="py-2 text-right">Qty</th><th className="py-2 text-right">Unit</th><th className="py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {receiptTarget.delivery.items.map((item, index) => (
                    <tr key={`${item.product_id}-${index}`}>
                      <td className="py-1 pr-2">{item.product.name}</td>
                      <td className="py-1 text-right">{item.quantity}</td>
                      <td className="py-1 text-right">{formatPeso(Number(item.unit_price ?? item.product.selling_price ?? 0))}</td>
                      <td className="py-1 text-right">{formatPeso(Number(item.unit_price ?? item.product.selling_price ?? 0) * item.quantity)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="delivery-print-totals space-y-1 text-xs">
                <div className="flex justify-between"><span>Empty Cylinders Returned</span><span>{receiptTarget.emptyCylindersReturned}</span></div>
                <div className="flex justify-between"><span>Subtotal</span><span>{formatPeso(receiptSubtotal)}</span></div>
                <div className="flex justify-between"><span>VAT ({vatRate}%)</span><span>{formatPeso(calculateVatAmount(Math.max(0, receiptSubtotal - receiptDiscount), vatRate))}</span></div>
                <div className="flex justify-between"><span>Delivery Fee</span><span>{formatPeso(Number(receiptTarget.delivery.delivery_fee || 0))}</span></div>
                <div className="flex justify-between"><span>Cylinder Fee</span><span>{formatPeso(receiptCylinderFee)}</span></div>
                {receiptTarget.delivery.appliedDiscounts?.map((discount, index) => <div key={`${discount.discount_id ?? discount.code}-${index}`} className="flex justify-between"><span>{appliedDiscountLabel(discount)}</span><span>-{formatPeso(Number(discount.amount))}</span></div>)}
                <div className="flex justify-between border-t border-slate-400 pt-2 text-sm font-bold"><span>Total Amount Due</span><span>{formatPeso(receiptTarget.delivery.total_amount)}</span></div>
              </div>
              <p className="mt-5 border-t border-dashed border-slate-400 pt-3 text-center text-[10px]">Thank you for choosing OHMYGAS.</p>
            </article>
            <footer className="no-print flex justify-end gap-3 border-t border-slate-200 bg-slate-50 px-5 py-4">
              <button type="button" onClick={() => setReceiptTarget(null)} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100">Close</button>
              <button type="button" onClick={() => window.print()} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">Print / Save as PDF</button>
            </footer>
          </section>
        </div>
        </div>,
        document.body,
      ) : null}
      {completionTarget ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-3 sm:p-6" onMouseDown={(event) => { if (event.target === event.currentTarget && busyId !== completionTarget.delivery_id) setCompletionTarget(null); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="completion-title" className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
            <div className="border-b border-slate-200 px-5 py-4 sm:px-6">
              <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">Delivery Completion</p>
              <h2 id="completion-title" className="mt-1 text-xl font-semibold text-slate-900">Confirm delivery received</h2>
            </div>
            <div className="space-y-5 p-5 sm:p-6">
              <section className="rounded-xl bg-slate-50 p-4">
                <div className="flex flex-wrap justify-between gap-2">
                  <div><p className="text-xs text-slate-500">Customer</p><p className="font-semibold text-slate-900">{completionTarget.customer.name}</p><p className="text-sm text-slate-600">{completionTarget.customer.phone || ""}</p><p className="text-sm text-slate-600">{completionTarget.address}</p></div>
                  <div className="text-right"><p className="text-xs text-slate-500">Total amount due</p><p className="text-lg font-bold tabular-nums text-slate-900">{formatPeso(completionTotalDue)}</p></div>
                </div>
              </section>
              <section>
                <h3 className="mb-2 text-sm font-semibold text-slate-800">Ordered items</h3>
                <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {completionTarget.items.map((item, index) => {
                    const product = products.find((entry) => entry.product_id === item.product_id) || item.product;
                    const cylindersBefore = completionTarget.items.slice(0, index).reduce((sum, previous) => {
                      const previousProduct = products.find((entry) => entry.product_id === previous.product_id) || previous.product;
                      return sum + (isCylinderProduct(previousProduct) ? previous.quantity : 0);
                    }, 0);
                    const returnedForLine = isCylinderProduct(product) ? Math.max(0, Math.min(item.quantity, completionReturnedCount - cylindersBefore)) : 0;
                    const lineCylinderFee = (isCylinderProduct(product) ? item.quantity - returnedForLine : 0) * cylinderFee;
                    const lineTotal = Number(item.product.selling_price || 0) * item.quantity + lineCylinderFee;
                    return <div key={`${item.product_id}-${index}`} className="flex justify-between gap-4 px-4 py-3 text-sm"><span className="font-medium text-slate-800">{item.product.name}{isCylinderProduct(product) ? <span className="block text-xs font-normal text-slate-500">Cylinder fee: {formatPeso(lineCylinderFee)}</span> : null}</span><span className="shrink-0 tabular-nums text-slate-600">× {item.quantity} · {formatPeso(lineTotal)}</span></div>;
                  })}
                </div>
                <div className="mt-2 flex justify-between text-sm text-slate-600"><span>Cylinder Fee</span><span className="tabular-nums">{formatPeso(completionCylinderFee)}</span></div>
                <div className="mt-2 flex justify-between text-sm text-slate-600"><span>VAT ({vatRate}%)</span><span className="tabular-nums">{formatPeso(completionVatAmount)}</span></div>
                {completionDeliveryFee > 0 ? <div className="mt-2 flex justify-between text-sm text-slate-600"><span>Delivery Fee ({formatPeso(deliveryFeePerUnit)} per LPG unit)</span><span className="tabular-nums">{formatPeso(completionDeliveryFee)}</span></div> : null}
              </section>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block text-sm font-medium text-slate-700">Amount Received <span className="text-red-600">*</span>
                  <div className={`mt-1 flex items-center rounded-lg border ${completionIsGcash ? "border-slate-200 bg-slate-100" : "border-slate-300 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100"}`}><span className="pl-3 text-slate-500">₱</span><CurrencyInput value={amountReceived} readOnly={completionIsGcash} onChange={setAmountReceived} className={`h-12 w-full rounded-lg border-0 bg-transparent px-3 text-base outline-none ${completionIsGcash ? "cursor-not-allowed text-slate-500" : ""}`} /></div>
                  <div className={`mt-2 flex justify-between rounded-lg px-3 py-2 text-sm font-semibold ${completionShort > 0 ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-700"}`}>
                    <span>{completionShort > 0 ? "Short by" : "Change"}</span>
                    <span className="tabular-nums">{formatPeso(completionShort > 0 ? completionShort : completionChange)}</span>
                  </div>
                </label>
                <label className="block text-sm font-medium text-slate-700">Empty Cylinder Returned{completionHasCylinders ? <span className="text-red-600"> *</span> : null}
                  <input
                    type="number"
                    min="0"
                    max={completionCylinderCount}
                    step="1"
                    inputMode="numeric"
                    required={completionHasCylinders}
                    disabled={!completionHasCylinders}
                    value={completionHasCylinders ? emptyCylindersReturned : "0"}
                    onChange={(event) => setEmptyCylindersReturned(event.target.value)}
                    aria-invalid={Boolean(completionReturnError)}
                    className={`mt-1 h-12 w-full rounded-lg border px-3 text-base ${completionHasCylinders ? "border-slate-300 bg-white text-slate-900" : "cursor-not-allowed border-slate-200 bg-slate-100 text-slate-500"}`}
                  />
                  {completionReturnError ? <span role="alert" className="mt-1 block text-xs font-medium text-red-600">{completionReturnError}</span> : null}
                </label>
              </div>
              <div className="flex flex-col-reverse justify-end gap-2 border-t border-slate-100 pt-4 sm:flex-row">
                <button type="button" disabled={busyId === completionTarget.delivery_id} onClick={() => setCompletionTarget(null)} className="h-12 rounded-lg border border-slate-300 px-5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
                <button type="button" disabled={hasOpenShift !== true || busyId === completionTarget.delivery_id || amountReceived === "" || !Number.isFinite(Number(amountReceived)) || Number(amountReceived) < completionTotalDue || (completionHasCylinders && (emptyCylindersReturned === "" || !Number.isInteger(Number(emptyCylindersReturned)) || Number(emptyCylindersReturned) < 0 || Number(emptyCylindersReturned) > completionCylinderCount))} onClick={async () => {
                  if (completionReturnError) return;
                  const completed = await handleAction(completionTarget.delivery_id, "complete", { amount_received: Number(amountReceived), empty_cylinders_returned: completionHasCylinders ? Number(emptyCylindersReturned) : 0 });
                  if (completed) setCompletionTarget(null);
                }} className="h-12 rounded-lg bg-emerald-600 px-5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50">{busyId === completionTarget.delivery_id ? "Completing..." : "Confirm Completion"}</button>
              </div>
            </div>
          </section>
        </div>
      ) : null}
      {discountModal ? (
        <div className="fixed inset-0 z-[95] flex items-center justify-center bg-slate-900/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) closeDeliveryDiscountModal(); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="delivery-discount-title" className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-widest text-blue-600">Discount Adjustment</p>
                <h2 id="delivery-discount-title" className="mt-1 text-xl font-bold text-slate-900">{discountModal.discount.name}</h2>
                <p className="mt-1 text-sm text-slate-600">Default discount: <strong>{formatPeso(discountModal.defaultAmount)}</strong></p>
              </div>
              <button type="button" aria-label="Close discount adjustment" disabled={discountModalBusy} onClick={closeDeliveryDiscountModal} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-2xl text-slate-500 hover:bg-slate-100 disabled:opacity-50">×</button>
            </div>
            <p className="mt-4 text-sm text-slate-600">Enter the discount amount to apply. The limit is based on eligible LPG items; cylinder deposit fees are excluded.</p>
            <label className="mt-4 block text-sm font-semibold text-slate-700">
              Override Discount Amount (₱)
              <CurrencyInput aria-label="Override Discount Amount (₱)" min="0" max={discountModal.maxAmount} step="0.01" autoFocus value={discountModal.amount} onChange={(amount) => { setDiscountModal((current) => current ? { ...current, amount } : current); setDiscountModalError(""); }} onKeyDown={(event) => { if (event.key === "Enter") void applyDeliveryDiscountModal(); }} className="mt-1 h-12 w-full rounded-lg border border-slate-300 px-3 text-right text-lg tabular-nums" />
            </label>
            <p className="mt-2 text-xs text-slate-500">Maximum eligible amount: {formatPeso(discountModal.maxAmount)}</p>
            <button type="button" disabled={discountModalBusy} onClick={() => { setDiscountModal((current) => current ? { ...current, amount: current.defaultAmount.toFixed(2) } : current); setDiscountModalPin(""); setDiscountModalError(""); }} className="mt-2 text-sm font-semibold text-blue-700 hover:underline disabled:opacity-50">Reset to calculated amount</button>
            <label className="mt-4 block text-sm font-semibold text-slate-700">
              6-digit Administrator PIN
              <input type="password" inputMode="numeric" pattern="[0-9]*" maxLength={6} autoComplete="one-time-code" value={discountModalPin} onChange={(event) => { setDiscountModalPin(event.target.value.replace(/\D/g, "").slice(0, 6)); setDiscountModalError(""); }} onKeyDown={(event) => { if (event.key === "Enter" && discountModalPin.length === 6 && !discountModalBusy) void applyDeliveryDiscountModal(); }} className="mt-1 h-12 w-full rounded-lg border border-slate-300 px-3 text-center text-xl tracking-[0.5em]" />
            </label>
            {discountModalError ? <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{discountModalError}</p> : null}
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row">
              <button type="button" disabled={discountModalBusy} onClick={closeDeliveryDiscountModal} className="min-h-11 flex-1 rounded-lg border border-slate-300 px-4 font-semibold text-slate-700 disabled:opacity-50">Cancel</button>
              <button type="button" disabled={discountModalBusy || discountModalPin.length !== 6 || !discountModal.amount.trim() || !Number.isFinite(Number(discountModal.amount)) || Number(discountModal.amount) < 0 || Number(discountModal.amount) > discountModal.maxAmount || Math.round(Number(discountModal.amount) * 100) !== Number(discountModal.amount) * 100} onClick={() => void applyDeliveryDiscountModal()} className="min-h-11 flex-1 rounded-lg bg-blue-600 px-4 font-bold text-white disabled:opacity-50">{discountModalBusy ? "Verifying…" : "Apply discount"}</button>
            </div>
          </section>
        </div>
      ) : null}
      {authorizationRequest ? (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-900/55 p-4" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !authorizationBusy) cancelAuthorizationFlow();
        }}>
          <section role="dialog" aria-modal="true" aria-labelledby="delivery-authorization-title" className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div><p className="text-xs font-semibold uppercase tracking-widest text-blue-600">Administrator Authorization</p><h2 id="delivery-authorization-title" className="mt-1 text-xl font-bold text-slate-900">{authorizationRequest.type === "unit_price" ? "Change unit price" : authorizationRequest.type === "quantity" ? "Override available stock" : "Authorize override"}</h2>
                {authorizationRequest.type === "quantity" ? <p className="mt-2 text-sm text-slate-600">{authorizationRequest.product.name}: Available Current Stock {currentStockOf(authorizationRequest.product)}. Stock may become negative.</p> : null}
                {authorizationRequest.type === "unit_price" ? <p className="mt-2 text-sm text-slate-600">{authorizationRequest.product.name}: catalog price {formatPeso(authorizationRequest.product.selling_price || 0)}.</p> : null}
                {authorizationRequest.type === "discount" ? <p className="mt-2 text-sm text-slate-600">{authorizationRequest.action === "add" ? "Apply" : "Remove"} {authorizationRequest.discount.name}.</p> : null}
              </div>
              <button type="button" aria-label="Cancel authorization" disabled={authorizationBusy} onClick={cancelAuthorizationFlow} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xl text-slate-500 hover:bg-slate-100 disabled:opacity-50">×</button>
            </div>
            {authorizationRequest.type === "quantity" ? <label className="mt-4 block text-sm font-semibold text-slate-700">Ordered quantity<input type="number" min="1" step="1" autoFocus value={authorizationRequest.value} onChange={(event) => setAuthorizationRequest({ ...authorizationRequest, value: event.target.value })} className="mt-1 h-12 w-full rounded-lg border border-slate-300 px-3 text-center text-lg tabular-nums" /></label> : null}
            {authorizationRequest.type === "unit_price" ? <label className="mt-4 block text-sm font-semibold text-slate-700">Unit price<CurrencyInput autoFocus value={authorizationRequest.value} onChange={(value) => setAuthorizationRequest({ ...authorizationRequest, value })} className="mt-1 h-12 w-full rounded-lg border border-slate-300 px-3 text-right text-lg tabular-nums" /></label> : null}
            {authorizationRequest.type === "discount" ? <label className="mt-4 block text-sm font-semibold text-slate-700">Override Discount Amount (₱)<CurrencyInput autoFocus value={authorizationRequest.amount} onChange={(amount) => setAuthorizationRequest({ ...authorizationRequest, amount })} className="mt-1 h-12 w-full rounded-lg border border-slate-300 px-3 text-right text-lg tabular-nums" /></label> : null}
            <label className="mt-5 block text-sm font-medium text-slate-700">6-digit Administrator PIN
              <input type="password" inputMode="numeric" pattern="[0-9]*" maxLength={6} autoComplete="one-time-code" autoFocus value={authorizationPin} onChange={(event) => { setAuthorizationPin(event.target.value.replace(/\D/g, "").slice(0, 6)); setAuthorizationError(""); }} onKeyDown={(event) => { if (event.key === "Enter" && authorizationPin.length === 6 && !authorizationBusy) void confirmDeliveryAuthorization(); }} className="mt-1 h-12 w-full rounded-lg border border-slate-300 px-3 text-center text-xl tracking-[0.5em]" />
            </label>
            {authorizationError ? <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{authorizationError}</p> : null}
            <div className="mt-5 flex gap-3"><button type="button" disabled={authorizationBusy} onClick={cancelAuthorizationFlow} className="min-h-11 flex-1 rounded-lg border border-slate-300 px-4 font-semibold text-slate-700">Cancel</button><button type="button" disabled={authorizationBusy || authorizationPin.length !== 6} onClick={() => void confirmDeliveryAuthorization()} className="min-h-11 flex-1 rounded-lg bg-blue-600 px-4 font-bold text-white disabled:opacity-50">{authorizationBusy ? "Verifying…" : "Authorize override"}</button></div>
          </section>
        </div>
      ) : null}
      {isShiftAlertOpen ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/40 p-4 backdrop-blur-sm" onMouseDown={(event) => { if (event.target === event.currentTarget) setIsShiftAlertOpen(false); }}>
          <section role="alertdialog" aria-modal="true" aria-labelledby="delivery-action-alert-title" aria-describedby="delivery-action-alert-message" className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start gap-4">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700">
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-6 w-6">
                  <circle cx="12" cy="12" r="9" />
                  <path strokeLinecap="round" d="M12 8v4m0 4h.01" />
                </svg>
              </div>
              <div className="min-w-0">
                <h2 id="delivery-action-alert-title" className="text-lg font-semibold text-slate-900">
                  {shiftAlertMessage.toLowerCase().startsWith("no open shift") ? "Cash Shift Required" : "Action Required"}
                </h2>
                <p id="delivery-action-alert-message" className="mt-2 text-sm leading-6 text-slate-600">
                  {shiftAlertMessage.toLowerCase().startsWith("no open shift")
                    ? "No open shift found. Please open a cash shift in Cash Management or POS before processing deliveries."
                    : shiftAlertMessage}
                </p>
              </div>
            </div>
            <div className="mt-6 flex justify-end">
              <button type="button" autoFocus onClick={() => setIsShiftAlertOpen(false)} className="rounded-lg bg-blue-600 px-5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2">
                OK
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}

function ReviewField({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-1 break-words font-medium text-slate-900">{value}</dd>
    </div>
  );
}

function ReviewAmount({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex justify-between gap-4">
      <dt>{label}</dt>
      <dd className="tabular-nums">{formatPeso(value)}</dd>
    </div>
  );
}

function DeliveryLineEntryTable({
  mode,
  lines,
  products,
  productFamilies,
  activeProductLine,
  activeVariantLine,
  onProductSearch,
  onProductFocus,
  onVariantFocus,
  onProductFamilySelect,
  onVariantSearch,
  onVariantSelect,
  onQuantityChange,
  onUnitPriceChange,
  onUnitPriceBlur,
  onRemove,
}: {
  mode: "create" | "edit";
  lines: DeliveryLineInput[];
  products: any[];
  productFamilies: readonly string[];
  activeProductLine: number | null;
  activeVariantLine: number | null;
  onProductSearch: (index: number, search: string) => void;
  onProductFocus: (index: number | null) => void;
  onVariantFocus: (index: number | null) => void;
  onProductFamilySelect: (index: number, family: string) => void;
  onVariantSearch: (index: number, search: string) => void;
  onVariantSelect: (index: number, productId: number) => void;
  onQuantityChange: (index: number, quantity: number) => void;
  onUnitPriceChange: (index: number, value: string) => void;
  onUnitPriceBlur: (index: number) => void;
  onRemove: (index: number) => void;
}) {
  const [dropdownPosition, setDropdownPosition] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  const activeDropdown = activeProductLine !== null
    ? { type: "product" as const, index: activeProductLine }
    : activeVariantLine !== null
      ? { type: "variant" as const, index: activeVariantLine }
      : null;

  useEffect(() => {
    if (!activeDropdown) {
      setDropdownPosition(null);
      return;
    }
    const inputId = `${mode}-delivery-${activeDropdown.type}-${activeDropdown.index}`;
    const updatePosition = () => {
      const input = document.getElementById(inputId);
      if (!input) return;
      const rect = input.getBoundingClientRect();
      setDropdownPosition({
        left: rect.left,
        top: rect.bottom,
        width: rect.width,
        maxHeight: Math.max(120, window.innerHeight - rect.bottom - 12),
      });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [activeDropdown?.index, activeDropdown?.type, mode]);

  return (
    <div className="mb-3 overflow-x-auto rounded-lg border border-[#e2e8f0]">
      <table className="w-full min-w-[1000px] table-fixed text-sm">
        <colgroup>
          <col style={{ width: 260 }} />
          <col style={{ width: 140 }} />
          <col style={{ width: 130 }} />
          <col style={{ width: 110 }} />
          <col style={{ width: 150 }} />
          <col style={{ width: 150 }} />
          <col style={{ width: 60 }} />
        </colgroup>
        <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-3 py-3 text-left">Product</th>
            <th className="px-3 py-3 text-left">Category</th>
            <th className="px-3 py-3 text-left">UOM / Size</th>
            <th className="px-3 py-3 text-right">Quantity</th>
            <th className="px-3 py-3 text-right">Unit Price (₱)</th>
            <th className="px-3 py-3 text-right">Subtotal</th>
            <th className="px-3 py-3 text-center">Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {lines.map((line, index) => {
            const product = products.find((candidate) => candidate.product_id === line.product_id);
            const unitPrice = Number(line.unitPrice ?? product?.selling_price ?? 0);
            const size = String(product?.name ?? "").match(/\d+(?:\.\d+)?\s*(?:kg|g|ml|l|m)\b/i)?.[0]?.replace(/\s+/g, "");
            const uomSize = product ? size || product.uom || "—" : "";

            return (
              <tr key={`${mode}-${index}`}>
                <td className="relative px-3 py-2">
                  <input
                    type="text"
                    role="combobox"
                    id={`${mode}-delivery-product-${index}`}
                    aria-label="Product"
                    aria-autocomplete="list"
                    aria-expanded={activeProductLine === index}
                    autoComplete="off"
                    placeholder="Search products"
                    value={line.product_search}
                    onChange={(event) => onProductSearch(index, event.target.value)}
                    onFocus={() => onProductFocus(index)}
                    onBlur={() => onProductFocus(null)}
                    className="w-full min-w-0 rounded-lg border border-[#e2e8f0] bg-white px-2 py-2 text-sm"
                  />
                </td>
                <td className="px-3 py-2">
                  <input
                    type="text"
                    aria-label="Category"
                    readOnly
                    value={product?.category ?? ""}
                    className="w-full min-w-0 rounded-lg border border-[#e2e8f0] bg-slate-50 px-2 py-2 text-sm text-slate-600"
                  />
                </td>
                <td className="relative px-3 py-2">
                  <input
                    type="text"
                    aria-label="UOM / Size"
                    id={`${mode}-delivery-variant-${index}`}
                    role="combobox"
                    aria-autocomplete="list"
                    aria-expanded={activeVariantLine === index}
                    autoComplete="off"
                    disabled={!line.product_family}
                    placeholder={line.product_family ? "Search size or unit" : "Select product group"}
                    value={line.variant_search || (line.product_id ? uomSize : "")}
                    onFocus={() => line.product_family && onVariantFocus(index)}
                    onBlur={() => onVariantFocus(null)}
                    onChange={(event) => onVariantSearch(index, event.target.value)}
                    className="w-full min-w-0 rounded-lg border border-[#e2e8f0] bg-white px-2 py-2 text-sm text-slate-700 disabled:bg-slate-50 disabled:text-slate-400"
                  />
                </td>
                <td className="px-3 py-2">
                  <div>
                    <input
                      type="number"
                      min={1}
                      step={1}
                      required={hasStartedDeliveryLine(line)}
                      aria-label="Quantity"
                      placeholder="Qty"
                      value={line.quantity || ""}
                      onChange={(event) => onQuantityChange(index, Number(event.target.value))}
                      className="no-spinner w-full rounded-lg border border-[#e2e8f0] bg-white px-2 py-2 text-right tabular-nums"
                    />
                  </div>
                </td>
                <td className="px-3 py-2">
                  <CurrencyInput
                    aria-label="Unit price in pesos"
                    placeholder="0.00"
                    value={product ? line.unitPriceDraft ?? unitPrice.toFixed(2) : ""}
                    disabled={!product}
                    onChange={(value) => onUnitPriceChange(index, value)}
                    onBlur={() => onUnitPriceBlur(index)}
                    className="w-full rounded-lg border border-[#e2e8f0] bg-white px-2 py-2 text-right tabular-nums text-slate-700 disabled:bg-slate-50 disabled:text-slate-400"
                  />
                </td>
                <td className="px-3 py-2 text-right font-medium tabular-nums">
                  {product && line.quantity > 0 ? formatPeso(unitPrice * line.quantity) : "—"}
                </td>
                <td className="px-3 py-2 text-center">
                  <button
                    type="button"
                    onClick={() => onRemove(index)}
                    title="Remove this line"
                    aria-label="Remove product line"
                    className="h-9 w-9 rounded-lg border border-[#e2e8f0] text-sm text-slate-500 transition hover:border-red-500 hover:text-red-600"
                  >
                    ×
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {activeDropdown && dropdownPosition && typeof document !== "undefined" ? (() => {
        const line = lines[activeDropdown.index];
        if (!line) return null;
        const productQuery = line.product_search.trim().toLocaleLowerCase();
        const options = activeDropdown.type === "product"
          ? productFamilies.filter((family) => {
              const familyProducts = products.filter((candidate) => deliveryProductFamily(candidate) === family);
              return !productQuery || `${family} ${familyProducts.map((candidate) => `${candidate.name} ${candidate.sku ?? ""} ${candidate.category ?? ""} ${candidate.uom ?? ""}`).join(" ")}`.toLocaleLowerCase().includes(productQuery);
            })
          : products.filter((candidate) => deliveryProductFamily(candidate) === line.product_family && (!line.variant_search.trim() || `${deliveryProductVariantLabel(candidate)} ${candidate.name} ${candidate.sku ?? ""} ${candidate.uom ?? ""}`.toLocaleLowerCase().includes(line.variant_search.trim().toLocaleLowerCase()))).slice(0, 20);
        return createPortal(
          <div role="listbox" style={{ position: "fixed", left: dropdownPosition.left, top: dropdownPosition.top, width: dropdownPosition.width, maxHeight: dropdownPosition.maxHeight }} className="z-[100] overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-xl">
            {options.length ? options.map((option: any) => activeDropdown.type === "product" ? (
              <button key={option} type="button" role="option" aria-selected={line.product_family === option} onMouseDown={(event) => event.preventDefault()} onClick={() => onProductFamilySelect(activeDropdown.index, option)} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm text-slate-700 hover:bg-blue-50 hover:text-blue-700"><span>{option}</span><span className="shrink-0 text-xs text-slate-500">{products.filter((candidate) => deliveryProductFamily(candidate) === option).length} {products.filter((candidate) => deliveryProductFamily(candidate) === option).length === 1 ? "option" : "options"}</span></button>
            ) : (
              <button key={option.product_id} type="button" role="option" aria-selected={line.product_id === option.product_id} onMouseDown={(event) => event.preventDefault()} onClick={() => onVariantSelect(activeDropdown.index, option.product_id)} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm text-slate-700 hover:bg-blue-50 hover:text-blue-700"><span>{deliveryProductVariantLabel(option)}</span></button>
            )) : <p className="px-3 py-2 text-sm text-slate-500">{activeDropdown.type === "product" ? "No matching product categories." : "No matching products."}</p>}
          </div>,
          document.body,
        );
      })() : null}
    </div>
  );
}
