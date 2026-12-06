"use client";

import { useEffect, useRef, useState } from "react";
import { listSuppliers } from "@/utils/api-services/supplierService";
import { listProducts } from "@/utils/api-services/productService";
import { listCategories } from "@/utils/api-services/categoryService";
import {
  cancelPurchaseOrder,
  confirmPurchaseOrder,
  createPurchaseOrder,
  listPurchaseOrders,
  updatePurchaseOrder,
} from "@/utils/api-services/purchaseOrderService";
import ConfirmDialog from "@/components/ConfirmDialog";
import CurrencyInput from "@/components/CurrencyInput";
import DatePicker from "@/components/DatePicker";
import Pagination, { clampPage, pageSlice } from "@/components/Pagination";
import {
  PURCHASE_ORDER_STATUS_FILTERS,
  PurchaseOrderStatusBadge,
  PurchaseOrderStatusTabs,
  type PurchaseOrderStatusCounts,
  type PurchaseOrderStatusFilter,
} from "@/components/PurchaseOrderStatus";
import { useSession } from "@/context/SessionContext";
import { formatDateMDY, formatDateTimeMDY, peso } from "@/lib/format";
import { purchaseOrderBaseProductName, purchaseOrderLineKey, purchaseOrderVariantName } from "@/lib/purchaseOrderLineKey";
import { todayInManila } from "@/lib/dateOnly";
import { useShiftXReportStatus } from "@/hooks/useShiftXReportStatus";
import { X_REPORT_MUTATION_LOCK_MESSAGE } from "@/lib/xReportLock";
import { isNonNegativeCurrencyAmount } from "@/lib/formValidation";

type Line = {
  product_id: number;
  product_code: string;
  product_family: ProductFamily | "";
  product_search: string;
  category_code: string;
  category_search: string;
  variant_search: string;
  quantity: string;
  unit_cost: string;
};

type ProductFamily = string;

type Supplier = {
  supplier_id: number;
  name: string;
  suppliedProducts: { product_id: number }[];
};

type Product = {
  product_id: number;
  sku: string;
  name: string;
  category: string;
  uom: string;
  base_price: number;
  stock_qty: number;
  new_stock_qty: number;
  old_stock_qty: number;
  min_stock: number;
  last_unit_cost?: number | null;
};

type Category = { category_id: number; code: string; name: string };

type PO = {
  po_id: number;
  supplier_id: number;
  reference_no: string | null;
  status: string;
  total_amount: number;
  order_date: string;
  estimated_delivery: string | null;
  received_at: string | null;
  cancelled_at: string | null;
  supplier: { name: string };
  createdBy: { full_name: string; role: string } | null;
  items: {
    id: number;
    product: { name: string; sku: string; category: string; uom: string };
    quantity: number;
    unit_cost: number;
    expected_total?: number | null;
  }[];
};

type ConfirmationLine = Line & { item_id: number };
type PendingLineRemoval =
  | { source: "form"; lineIndex: number; productName: string }
  | { source: "confirmation"; itemId: number; productName: string };

const PAGE_SIZE = 5;

const emptyLine: Line = {
  product_id: 0,
  product_code: "",
  product_family: "",
  product_search: "",
  category_code: "",
  category_search: "",
  variant_search: "",
  quantity: "",
  unit_cost: "",
};

function formatDeliveryDate(value: string | null | undefined) {
  if (!value) return "—";
  return formatDateMDY(value.slice(0, 10));
}

function PurchaseOrdersPageView() {
  const { user } = useSession();
  const { loaded: shiftStatusLoaded, failed: shiftStatusFailed, xReportGenerated } = useShiftXReportStatus();
  const mutationsLocked = !shiftStatusLoaded || shiftStatusFailed || xReportGenerated;
  const [orders, setOrders] = useState<PO[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [supplierId, setSupplierId] = useState("");
  const [estimatedDeliveryDate, setEstimatedDeliveryDate] = useState("");
  const [lines, setLines] = useState<Line[]>([{ ...emptyLine }]);
  const [restockQueue, setRestockQueue] = useState<Line[]>([]);
  const [supplierFilterNotice, setSupplierFilterNotice] = useState("");
  const [pendingLineRemoval, setPendingLineRemoval] = useState<PendingLineRemoval | null>(null);
  const [activeProductLine, setActiveProductLine] = useState<number | null>(null);
  const [activeCategoryLine, setActiveCategoryLine] = useState<number | null>(null);
  const [activeUomLine, setActiveUomLine] = useState<number | null>(null);
  const [viewing, setViewing] = useState<PO | null>(null);
  const [statusFilter, setStatusFilter] =
    useState<PurchaseOrderStatusFilter>("all");
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [duplicateWarning, setDuplicateWarning] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState<PO | null>(null);
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const [confirmModalMode, setConfirmModalMode] = useState<"view" | "create">("create");
  const [confirmLines, setConfirmLines] = useState<ConfirmationLine[]>([]);
  const [confirmBaseline, setConfirmBaseline] = useState("");
  const [successNotice, setSuccessNotice] = useState("");
  const [activeConfirmDropdown, setActiveConfirmDropdown] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<PO | null>(null);
  const [saving, setSaving] = useState(false);
  const minimumDeliveryDate = todayInManila();
  const restockPrefillHandled = useRef(false);

  useEffect(() => {
    if (!xReportGenerated) return;
    setShowForm(false);
    setConfirmOpen(false);
    setConfirmTarget(null);
    setCancelTarget(null);
    setDiscardConfirmOpen(false);
  }, [xReportGenerated]);

  useEffect(() => {
    if (!pendingLineRemoval) return;

    function handleEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setPendingLineRemoval(null);
    }

    document.addEventListener("keydown", handleEscape, true);
    return () => document.removeEventListener("keydown", handleEscape, true);
  }, [pendingLineRemoval]);

  async function load() {
    const [poData, supplierData, productData, categoryData] = await Promise.all([
      listPurchaseOrders({ all: "1" }),
      listSuppliers(),
      listProducts({ all: "1" }),
      listCategories(),
    ]);
    setOrders(poData);
    setSuppliers(supplierData);
    setProducts(productData);
    setCategories(categoryData.filter((category: Category & { status?: string }) => !category.status || category.status === "active"));
  }

  // The results are dropped if the filter changed again before they arrived,
  // so a fast switch can't leave the previous filter's rows on screen.
  useEffect(() => {
    let active = true;
    Promise.all([
      listPurchaseOrders({ all: "1" }),
      listSuppliers(),
      listProducts({ all: "1" }),
      listCategories(),
    ]).then(([poData, supplierData, productData, categoryData]) => {
      if (!active) return;
      setOrders(poData);
      setSuppliers(supplierData);
      setProducts(productData);
      setCategories(categoryData.filter((category: Category & { status?: string }) => !category.status || category.status === "active"));
      setPage(1);
      const restockProductIds = [...new Set(
        new URLSearchParams(window.location.search)
          .getAll("restockProductId")
          .map(Number)
          .filter((id) => Number.isInteger(id) && id > 0),
      )];
      if (!restockPrefillHandled.current && restockProductIds.length > 0) {
        const restockLines = restockProductIds.flatMap((productId) => {
          const product = productData.find((candidate: Product) => candidate.product_id === productId);
          if (!product) return [];
          const category = categoryData.find((candidate: Category) => candidate.code === product.category);
          const family = purchaseOrderBaseProductName(product);
          const unitCost = Number(product.last_unit_cost ?? product.base_price);
          const currentStock = Number.isFinite(Number(product.stock_qty))
            ? Number(product.stock_qty)
            : Number(product.new_stock_qty || 0) + Number(product.old_stock_qty || 0);
          const suggestedQuantity = Math.max(1, Number(product.min_stock || 0) - currentStock + 1);
          return [{
            ...emptyLine,
            product_id: product.product_id,
            product_code: product.sku,
            product_family: family,
            product_search: family,
            category_code: product.category,
            category_search: category?.name ?? product.category,
            variant_search: purchaseOrderVariantName(product),
            quantity: String(suggestedQuantity),
            unit_cost: unitCost > 0 ? unitCost.toFixed(2) : "",
          }];
        });
        if (restockLines.length > 0) {
          setRestockQueue(restockLines);
          setLines(restockLines);
          setShowForm(true);
          restockPrefillHandled.current = true;
          const url = new URL(window.location.href);
          url.searchParams.delete("restockProductId");
          window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
        }
      }
    });
    return () => {
      active = false;
    };
  }, [statusFilter]);

  function updateLine(index: number, patch: Partial<Line>) {
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );
  }

  useEffect(() => {
    const lastLine = lines[lines.length - 1];
    if (!lastLine?.product_id || !lastLine.category_code || !lastLine.variant_search.trim()) return;
    const quantity = Number(lastLine.quantity);
    const unitCost = Number(lastLine.unit_cost);
    if (!Number.isInteger(quantity) || quantity < 1 || !lastLine.unit_cost.trim() || !Number.isFinite(unitCost) || unitCost < 0) return;
    setLines((current) => {
      const currentLast = current[current.length - 1];
      if (currentLast !== lastLine || !currentLast?.product_id || !currentLast.category_code || !currentLast.variant_search.trim()) return current;
      const currentQuantity = Number(currentLast.quantity);
      const currentUnitCost = Number(currentLast.unit_cost);
      if (!Number.isInteger(currentQuantity) || currentQuantity < 1 || !currentLast.unit_cost.trim() || !Number.isFinite(currentUnitCost) || currentUnitCost < 0) return current;
      return [...current, { ...emptyLine }];
    });
  }, [lines]);

  useEffect(() => {
    if (confirmModalMode !== "create" && !(confirmTarget?.status === "issued" && !mutationsLocked)) return;
    const lastLine = confirmLines[confirmLines.length - 1];
    if (!lastLine?.product_id || !lastLine.category_code || !lastLine.variant_search.trim()) return;
    const quantity = Number(lastLine.quantity);
    const unitCost = Number(lastLine.unit_cost);
    if (!Number.isInteger(quantity) || quantity < 1 || !lastLine.unit_cost.trim() || !Number.isFinite(unitCost) || unitCost < 0) return;
    setConfirmLines((current) => {
      const currentLast = current[current.length - 1];
      if (currentLast !== lastLine || !currentLast?.product_id || !currentLast.category_code || !currentLast.variant_search.trim()) return current;
      const currentQuantity = Number(currentLast.quantity);
      const currentUnitCost = Number(currentLast.unit_cost);
      if (!Number.isInteger(currentQuantity) || currentQuantity < 1 || !currentLast.unit_cost.trim() || !Number.isFinite(currentUnitCost) || currentUnitCost < 0) return current;
      const nextItemId = Math.min(0, ...current.map((line) => line.item_id)) - 1;
      return [...current, { ...emptyLine, item_id: nextItemId }];
    });
  }, [confirmLines, confirmModalMode, confirmTarget?.status, mutationsLocked]);

  function categoryName(code: string) {
    if (code.toLocaleLowerCase() === "cylinder") return "Cylinder";
    return categories.find((category) => category.code === code)?.name ?? code;
  }

  function baseProductLabel(product: Product) {
    return purchaseOrderBaseProductName(product);
  }

  function selectCategory(index: number, categoryCode: string) {
    updateLine(index, {
      product_id: 0,
      product_code: "",
      product_family: "",
      product_search: "",
      category_code: categoryCode,
      category_search: categoryName(categoryCode),
      variant_search: "",
      unit_cost: "",
    });
    setActiveCategoryLine(null);
    setActiveUomLine(index);
  }

  function selectBaseProduct(index: number, baseLabel: string) {
    const product = supplierProducts.find((candidate) => baseProductLabel(candidate) === baseLabel);
    updateLine(index, {
      product_id: 0,
      product_code: "",
      product_family: product ? baseProductLabel(product) : "",
      product_search: baseLabel,
      category_code: product?.category ?? "",
      category_search: product ? categoryName(product.category) : "",
      variant_search: "",
      unit_cost: "",
    });
    setActiveProductLine(null);
    setActiveUomLine(product ? index : null);
  }

  function productVariantLabel(product: Product) {
    return purchaseOrderVariantName(product);
  }

  function selectedVariantLabel(product: Product) {
    return productVariantLabel(product);
  }

  function selectProduct(index: number, productId: number) {
    setDuplicateWarning("");

    if (productId > 0) {
      const selectedProduct = products.find((candidate) => candidate.product_id === productId);
      const selectedKey = selectedProduct ? purchaseOrderLineKey(selectedProduct) : "";
      const alreadyOn = lines.some((line, i) => {
        if (i === index || !line.product_id) return false;
        const existingProduct = products.find((candidate) => candidate.product_id === line.product_id);
        return Boolean(existingProduct && purchaseOrderLineKey(existingProduct) === selectedKey);
      });
      if (alreadyOn) {
        const product = products.find((p) => p.product_id === productId);
        setDuplicateWarning(
          `${product ? `${baseProductLabel(product)} / ${productVariantLabel(product)}` : "That product and size"} are already on this order. Increase the existing line quantity instead.`,
        );
        return;
      }
    }

    const product = products.find((p) => p.product_id === productId);
    updateLine(index, {
      product_id: productId,
      product_code: product?.sku ?? "",
      product_family: product ? baseProductLabel(product) : "",
      product_search: product ? baseProductLabel(product) : "",
      category_code: product?.category ?? "",
      category_search: product ? categoryName(product.category) : "",
      variant_search: product ? selectedVariantLabel(product) : "",
      unit_cost:
        productId > 0 && product && Number(product.last_unit_cost ?? product.base_price) > 0
          ? Number(product.last_unit_cost ?? product.base_price).toFixed(2)
          : "",
    });
    setActiveUomLine(null);
  }

  function requestLineRemoval(index: number) {
    const line = lines[index];
    if (!line || lines.length <= 1) return;
    const product = products.find((candidate) => candidate.product_id === line.product_id);
    const productName = product?.name || [line.product_family, line.variant_search].filter(Boolean).join(" / ") || line.product_search || "this item";
    setPendingLineRemoval({ source: "form", lineIndex: index, productName });
  }

  function requestConfirmationLineRemoval(itemId: number) {
    const line = confirmLines.find((candidate) => candidate.item_id === itemId);
    if (!line || confirmLines.length <= 1) return;
    const product = products.find((candidate) => candidate.product_id === line.product_id);
    const productName = product?.name || line.product_search || line.variant_search || "this item";
    setPendingLineRemoval({ source: "confirmation", itemId, productName });
  }

  function confirmLineRemoval() {
    if (!pendingLineRemoval) return;
    if (pendingLineRemoval.source === "form") {
      setDuplicateWarning("");
      setLines((current) => current.length <= 1 ? current : current.filter((_, index) => index !== pendingLineRemoval.lineIndex));
    } else {
      setConfirmLines((current) => current.length <= 1 ? current : current.filter((line) => line.item_id !== pendingLineRemoval.itemId));
    }
    setPendingLineRemoval(null);
  }

  const filledLines = lines.filter((l) => l.product_id > 0);
  const selectedSupplier = suppliers.find((supplier) => String(supplier.supplier_id) === supplierId);
  const supplierProductIds = new Set((selectedSupplier?.suppliedProducts ?? []).map((product) => product.product_id));
  const hasSupplierProductMapping = suppliers.some((supplier) => supplier.suppliedProducts.length > 0);
  const supplierProducts = hasSupplierProductMapping
    ? products.filter((product) => supplierProductIds.has(product.product_id))
    : products;
  const confirmationSupplierProducts = confirmTarget
    ? products.filter((product) => suppliers.find((supplier) => supplier.supplier_id === confirmTarget.supplier_id)?.suppliedProducts.some((item) => item.product_id === product.product_id))
    : [];
  const confirmationSupplierCategoryCodes = new Set(confirmationSupplierProducts.map((product) => product.category));

  const poTotal = lines.reduce(
    (sum, line) => {
      const quantity = Number(line.quantity || 0);
      const unitCost = Number(line.unit_cost || 0);
      return sum + (Number.isFinite(quantity) ? quantity : 0) * (Number.isFinite(unitCost) ? unitCost : 0);
    },
    0,
  );

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (mutationsLocked) {
      setError(X_REPORT_MUTATION_LOCK_MESSAGE);
      return;
    }

    if (!supplierId) {
      setError("Choose a supplier first.");
      return;
    }
    if (!estimatedDeliveryDate || estimatedDeliveryDate < minimumDeliveryDate) {
      setError("Estimated delivery date must be today or later.");
      return;
    }
    if (filledLines.length === 0) {
      setError("Add at least one product.");
      return;
    }
    if (filledLines.some((line) => !Number.isInteger(Number(line.quantity)) || Number(line.quantity) <= 0 || !isNonNegativeCurrencyAmount(line.unit_cost))) {
      setError("Enter a positive whole quantity and a valid non-negative unit cost for each restock item.");
      return;
    }
    setConfirmOpen(true);
  }

  async function confirmCreate() {
    if (mutationsLocked) { setError(X_REPORT_MUTATION_LOCK_MESSAGE); setConfirmOpen(false); return; }
    if (!filledLines.length || filledLines.some((line) => !Number.isInteger(Number(line.quantity)) || Number(line.quantity) <= 0 || !isNonNegativeCurrencyAmount(line.unit_cost))) {
      setError("Enter a positive whole quantity and a valid non-negative unit cost for each restock item.");
      setConfirmOpen(false);
      return;
    }
    setError("");
    setSaving(true);
    try {
      await createPurchaseOrder({
        supplier_id: Number(supplierId),
        estimated_delivery: estimatedDeliveryDate,
        items: filledLines.map((l) => ({
          product_id: l.product_id,
          product_code: l.product_code,
          quantity: Number(l.quantity || 0),
          unit_cost: Number(l.unit_cost || 0),
        })),
      });
      const orderedProductIds = new Set(filledLines.map((line) => line.product_id));
      const remainingRestockLines = restockQueue
        .filter((line) => !orderedProductIds.has(line.product_id))
        .map((line) => ({ ...line, quantity: "" }));
      setRestockQueue(remainingRestockLines);
      setLines(remainingRestockLines.length > 0 ? remainingRestockLines : [{ ...emptyLine }]);
      setSupplierId("");
      setEstimatedDeliveryDate("");
      setSupplierFilterNotice("");
      setConfirmOpen(false);
      await load();
      setShowForm(false);
    } catch (err) {
      console.error("CREATE_PURCHASE_ORDER_SUBMIT_ERROR:", err);
      setError(err instanceof Error ? err.message : String(err) || "Failed to create PO");
      setConfirmOpen(false);
    } finally {
      setSaving(false);
    }
  }

  async function confirmCancel() {
    if (mutationsLocked) { setError(X_REPORT_MUTATION_LOCK_MESSAGE); setCancelTarget(null); return; }
    if (!cancelTarget) return;
    setSaving(true);
    try {
      await cancelPurchaseOrder(cancelTarget.po_id);
      setCancelTarget(null);
      setViewing(null);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to cancel PO");
      setCancelTarget(null);
    } finally {
      setSaving(false);
    }
  }

  async function confirmOrder() {
    if (mutationsLocked) { setError(X_REPORT_MUTATION_LOCK_MESSAGE); return; }
    if (!confirmTarget) return;
    const items = confirmLines.map((line) => ({
      item_id: line.item_id,
      product_id: line.product_id,
      quantity: Number(line.quantity),
      unit_cost: Number(line.unit_cost),
    }));
    if (!items.length || items.some((item) => !item.product_id || !Number.isInteger(item.quantity) || item.quantity < 1 || !Number.isFinite(item.unit_cost) || item.unit_cost < 0)) {
      setError("Keep at least one item and enter a product, positive whole-number quantity, and valid unit price for each item.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await confirmPurchaseOrder(confirmTarget.po_id, items);
      setConfirmTarget(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to confirm PO");
    } finally {
      setSaving(false);
    }
  }

  async function confirmViewedOrder() {
    if (mutationsLocked) { setError(X_REPORT_MUTATION_LOCK_MESSAGE); return; }
    if (!viewing) return;
    const items = viewing.items.map((item) => ({
      item_id: item.id,
      product_id: products.find((product) => product.sku === item.product.sku)?.product_id ?? 0,
      quantity: Number(item.quantity),
      unit_cost: Number(item.unit_cost),
    }));
    if (!items.length || items.some((item) => !item.product_id)) {
      setError("Could not resolve all purchase order products for confirmation.");
      return;
    }

    setSaving(true);
    setError("");
    try {
      await confirmPurchaseOrder(viewing.po_id, items);
      setViewing(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to confirm PO");
    } finally {
      setSaving(false);
    }
  }

  function openEditableOrderModal(order: PO, mode: "view" | "create" = "create") {
    if (mode !== "view" && mutationsLocked) { setError(X_REPORT_MUTATION_LOCK_MESSAGE); return; }
    setError("");
    setViewing(null);
    setConfirmModalMode(mode);
    const initialLines = order.items.map((item) => {
      const product = products.find((row) => row.sku === item.product.sku);
      const family = product ? baseProductLabel(product) : "";
      return {
        ...emptyLine,
        item_id: item.id,
        product_id: product?.product_id ?? 0,
        product_code: product?.sku ?? item.product.sku,
        product_family: family,
        product_search: product ? baseProductLabel(product) : item.product.name,
        category_code: product?.category ?? "",
        category_search: product ? categoryName(product.category) : "",
        variant_search: product ? productVariantLabel(product) : item.product.name,
        quantity: String(item.quantity),
        unit_cost: String(item.unit_cost),
      };
    });
    setConfirmLines(initialLines);
    setConfirmBaseline(JSON.stringify(initialLines.map(({ item_id, product_id, quantity, unit_cost }) => ({ item_id, product_id, quantity: Number(quantity), unit_cost: Number(unit_cost) }))));
    setActiveConfirmDropdown(null);
    setConfirmTarget(order);
  }

  function openReadOnlyOrderModal(order: PO) {
    setConfirmTarget(null);
    setViewing(order);
  }

  function updateConfirmationLine(itemId: number, patch: Partial<ConfirmationLine>) {
    setConfirmLines((current) => current.map((line) => line.item_id === itemId ? { ...line, ...patch } : line));
  }

  function selectConfirmationFamily(itemId: number, family: ProductFamily) {
    const product = confirmationSupplierProducts.find((row) => baseProductLabel(row) === family);
    updateConfirmationLine(itemId, {
      product_id: 0, product_code: "", product_family: family, product_search: family,
      category_code: product?.category ?? "", category_search: product ? categoryName(product.category) : "",
      variant_search: "", unit_cost: "",
    });
    setActiveConfirmDropdown(null);
  }

  function selectConfirmationCategory(itemId: number, categoryCode: string) {
    updateConfirmationLine(itemId, {
      product_id: 0, product_code: "", product_family: "", product_search: "",
      category_code: categoryCode, category_search: categoryName(categoryCode),
      variant_search: "", unit_cost: "",
    });
    setActiveConfirmDropdown(null);
  }

  function selectConfirmationProduct(itemId: number, product: Product) {
    const duplicate = confirmLines.some((line) => {
      if (line.item_id === itemId || !line.product_id) return false;
      const selected = products.find((candidate) => candidate.product_id === line.product_id);
      return Boolean(selected && purchaseOrderLineKey(selected) === purchaseOrderLineKey(product));
    });
    if (duplicate) {
      setError("That product and size are already on this order. Increase the existing line quantity instead.");
      return;
    }
    setError("");
    updateConfirmationLine(itemId, {
      product_id: product.product_id, product_code: product.sku,
      product_family: baseProductLabel(product), product_search: baseProductLabel(product),
      category_code: product.category,
      category_search: categoryName(product.category),
      variant_search: productVariantLabel(product),
      unit_cost: Number(product.last_unit_cost ?? product.base_price).toFixed(2),
    });
    setActiveConfirmDropdown(null);
  }

  const confirmationTotal = confirmLines.reduce((sum, line) => {
    const quantity = Number(line.quantity);
    const unitCost = Number(line.unit_cost);
    return sum + (Number.isFinite(quantity) ? quantity : 0) * (Number.isFinite(unitCost) ? unitCost : 0);
  }, 0);
  const canEditIssuedOrder = Boolean(confirmTarget?.status === "issued") && !mutationsLocked;
  const confirmationPayload = confirmLines
    .filter((line) => Boolean(line.product_id || line.category_code || line.variant_search.trim() || line.product_search.trim() || line.unit_cost.trim()))
    .map(({ item_id, product_id, quantity, unit_cost }) => ({ item_id: item_id > 0 ? item_id : null, product_id, quantity: Number(quantity), unit_cost: Number(unit_cost), expected_total: Number(quantity) * Number(unit_cost) }));
  const currentConfirmationSignature = JSON.stringify(confirmationPayload);
  const confirmationDirty = currentConfirmationSignature !== confirmBaseline;
  const confirmationLines = confirmLines.filter((line) => Boolean(line.product_id || line.category_code || line.variant_search.trim() || line.product_search.trim() || line.unit_cost.trim()));
  const confirmationInvalid = confirmationPayload.length === 0 || confirmationPayload.some((item) => !Number.isInteger(item.product_id) || item.product_id < 1 || !Number.isInteger(item.quantity) || item.quantity < 1 || !Number.isFinite(item.unit_cost) || item.unit_cost < 0) || confirmationLines.some((line) => !isNonNegativeCurrencyAmount(line.unit_cost));

  async function saveIssuedOrder() {
    if (mutationsLocked) { setError(X_REPORT_MUTATION_LOCK_MESSAGE); return; }
    if (!confirmTarget || !canEditIssuedOrder) return;
    if (confirmationInvalid) {
      setError("Add at least one line and choose a product, category, and UOM / size with a positive whole-number quantity and non-negative unit price for every line.");
      return;
    }
    if (!confirmationDirty) return;
    setSaving(true);
    setError("");
    try {
      const updated = await updatePurchaseOrder(confirmTarget.po_id, confirmationPayload);
      setConfirmTarget(updated);
      setConfirmLines(updated.items.map((item: PO["items"][number]) => {
        const product = products.find((row) => row.sku === item.product.sku);
        return { ...emptyLine, item_id: item.id, product_id: product?.product_id ?? 0, product_code: product?.sku ?? item.product.sku, product_family: product ? baseProductLabel(product) : "", product_search: product ? baseProductLabel(product) : item.product.name, category_code: product?.category ?? "", category_search: product ? categoryName(product.category) : "", variant_search: product ? productVariantLabel(product) : item.product.name, quantity: String(item.quantity), unit_cost: String(item.unit_cost) };
      }));
      setConfirmBaseline(
        JSON.stringify(
          (updated.items as PO["items"]).map((item) => ({
            item_id: item.id,
            product_id: products.find((product) => product.sku === item.product.sku)?.product_id ?? 0,
            quantity: Number(item.quantity),
            unit_cost: Number(item.unit_cost),
          })),
        ),
      );
      setSuccessNotice("Purchase order changes saved.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save purchase order changes.");
    } finally {
      setSaving(false);
    }
  }

  function closeConfirmationModal() {
    if (canEditIssuedOrder && confirmationDirty) {
      setDiscardConfirmOpen(true);
      return;
    }
    setConfirmTarget(null);
    setError("");
  }

  function discardPurchaseOrderChanges() {
    setDiscardConfirmOpen(false);
    setConfirmTarget(null);
    setError("");
  }

  const filteredOrders = orders.filter((order) =>
    statusFilter === "all" || order.status === statusFilter,
  );
  const currentPage = clampPage(page, filteredOrders.length, PAGE_SIZE);
  const visibleOrders = pageSlice(filteredOrders, currentPage, PAGE_SIZE);

  const statusCounts = PURCHASE_ORDER_STATUS_FILTERS.reduce(
    (counts, status) => {
      counts[status] = status === "all"
        ? orders.length
        : orders.filter((order) => order.status === status).length;
      return counts;
    },
    {} as PurchaseOrderStatusCounts,
  );
  return (
    <div className="min-h-screen bg-slate-50 p-6 text-slate-900">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm uppercase tracking-[0.3em] text-blue-600">
            Transactions
          </p>
          <h1 className="text-3xl font-semibold uppercase">Purchase Orders</h1>
        </div>
        {xReportGenerated ? <p role="status" className="basis-full rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{X_REPORT_MUTATION_LOCK_MESSAGE} Purchase order changes, confirmations, receipts, and cancellations are unavailable.</p> : null}
        {shiftStatusFailed ? <p role="alert" className="basis-full rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">Shift status could not be verified. Purchase order actions are temporarily unavailable.</p> : null}
        <button
          type="button"
          disabled={mutationsLocked}
          onClick={() => {
            if (mutationsLocked) { setError(X_REPORT_MUTATION_LOCK_MESSAGE); return; }
            if (showForm) {
              setRestockQueue([]);
              setSupplierFilterNotice("");
              setLines([{ ...emptyLine }]);
              setSupplierId("");
              setEstimatedDeliveryDate("");
              setShowForm(false);
            } else {
              setEstimatedDeliveryDate("");
              setShowForm(true);
            }
          }}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {!shiftStatusLoaded ? "Checking Shift…" : xReportGenerated ? "PO Actions Locked" : showForm ? "Close" : "Create PO"}
        </button>
      </div>

      {showForm && !mutationsLocked ? (
        <form
          onSubmit={handleSubmit}
          className="mb-6 rounded-2xl border border-[#e2e8f0] bg-[#ffffff] p-5"
        >
          <div className="mb-4 grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Supplier</span>
              <select
                required
                className="w-full"
                value={supplierId}
                onChange={(e) => {
                  const nextSupplierId = e.target.value;
                  setSupplierId(nextSupplierId);
                  setActiveProductLine(null);
                  setActiveCategoryLine(null);
                  setActiveUomLine(null);
                  setDuplicateWarning("");
                  setSupplierFilterNotice("");
                  if (!nextSupplierId || !hasSupplierProductMapping) return;

                  const supplier = suppliers.find((candidate) => String(candidate.supplier_id) === nextSupplierId);
                  const coveredIds = new Set((supplier?.suppliedProducts ?? []).map((item) => item.product_id));
                  const queueIds = new Set(restockQueue.map((line) => line.product_id));
                  const currentRestockByProduct = new Map(
                    lines.filter((line) => queueIds.has(line.product_id)).map((line) => [line.product_id, line] as const),
                  );
                  const currentRestockQueue = restockQueue.map((line) => ({
                    ...line,
                    ...(currentRestockByProduct.get(line.product_id) ?? {}),
                  }));
                  setRestockQueue(currentRestockQueue);
                  const filteredRestockCount = currentRestockQueue.filter((line) => !coveredIds.has(line.product_id)).length;
                  const retainedNonRestockLines = lines.filter((line) => line.product_id > 0 && !queueIds.has(line.product_id) && coveredIds.has(line.product_id));
                  const filteredNonRestockCount = lines.filter((line) => line.product_id > 0 && !queueIds.has(line.product_id) && !coveredIds.has(line.product_id)).length;
                  const retainedRestockLines = currentRestockQueue.filter((line) => coveredIds.has(line.product_id));
                  const filteredCount = filteredRestockCount + filteredNonRestockCount;
                  setLines([...retainedRestockLines, ...retainedNonRestockLines, { ...emptyLine }]);
                  if (filteredCount > 0) {
                    setSupplierFilterNotice(`${filteredCount} item${filteredCount === 1 ? " was" : "s were"} moved to the pending restock queue because ${supplier?.name ?? "this supplier"} does not supply them.`);
                  }
                }}
              >
                <option value="">Select supplier</option>
                {suppliers.map((s) => <option key={s.supplier_id} value={s.supplier_id}>{s.name}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Estimated Delivery</span>
              <DatePicker
                required
                min={minimumDeliveryDate}
                value={estimatedDeliveryDate}
                onChange={(value) => {
                  if (value && value < minimumDeliveryDate) {
                    setError("Estimated delivery date must be today or later.");
                    return;
                  }
                  setError("");
                  setEstimatedDeliveryDate(value);
                }}
                className="w-full rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-slate-900"
              />
            </label>
          </div>

          {supplierFilterNotice ? (
            <p role="status" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              {supplierFilterNotice} They will remain in the restock queue for the next purchase order.
            </p>
          ) : null}

          <div className="mb-2 grid min-w-[1160px] grid-cols-[minmax(0,2.5fr)_minmax(0,1.5fr)_minmax(0,2fr)_minmax(0,1fr)_minmax(0,2fr)_minmax(0,2fr)_minmax(0,1fr)] items-center gap-3 px-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
            <span>PRODUCT</span>
            <span>CATEGORY</span>
            <span>UOM / SIZE</span>
            <span>QTY</span>
            <span className="text-right">UNIT COST (₱)</span>
            <span className="text-right">AMOUNT (₱)</span>
            <span>ACTION</span>
          </div>

          {lines.map((line, index) => (
            <div
              key={index}
              className="mb-3 grid min-w-[1160px] grid-cols-[minmax(0,2.5fr)_minmax(0,1.5fr)_minmax(0,2fr)_minmax(0,1fr)_minmax(0,2fr)_minmax(0,2fr)_minmax(0,1fr)] items-center gap-3"
            >
              <div className="relative min-w-0">
                <span id={`po-product-label-${index}`} className="sr-only">Product</span>
                <input
                  type="text"
                  role="combobox"
                  aria-label="Product"
                  aria-labelledby={`po-product-label-${index}`}
                  aria-autocomplete="list"
                  aria-expanded={activeProductLine === index}
                  aria-controls={`po-product-options-${index}`}
                  autoComplete="off"
                  placeholder={supplierId ? "Search supplier products" : "Select a supplier first"}
                  disabled={!supplierId}
                  className="w-full rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-slate-900"
                  value={line.product_search}
                  onFocus={() => setActiveProductLine(index)}
                  onBlur={() => setActiveProductLine(null)}
                  onChange={(event) => {
                    setDuplicateWarning("");
                    updateLine(index, {
                      product_id: 0,
                      product_code: "",
                      product_family: "",
                      product_search: event.target.value,
                      category_code: "",
                      category_search: "",
                      variant_search: "",
                      unit_cost: "",
                    });
                    setActiveProductLine(index);
                  }}
                />
                {activeProductLine === index ? (() => {
                  const query = line.product_search.trim().toLocaleLowerCase();
                  const baseGroups = supplierProducts.reduce<Map<string, Product[]>>((groups, product) => {
                    const label = baseProductLabel(product);
                    groups.set(label, [...(groups.get(label) ?? []), product]);
                    return groups;
                  }, new Map());
                  const matchingBases = Array.from(baseGroups.entries()).filter(([label, variants]) =>
                    (!line.category_code || variants.some((product) => product.category === line.category_code)) &&
                    (!query || `${label} ${variants.map((product) => `${product.name} ${product.sku} ${product.category} ${product.uom}`).join(" ")}`.toLocaleLowerCase().includes(query)),
                  );
                  return (
                    <div id={`po-product-options-${index}`} role="listbox" className="absolute left-0 top-full z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
                      {matchingBases.length ? matchingBases.map(([baseLabel, variants]) => (
                        <button
                          key={baseLabel}
                          type="button"
                          role="option"
                          aria-selected={line.product_search === baseLabel}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => selectBaseProduct(index, baseLabel)}
                          className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                        >
                          <span>{baseLabel}</span>
                          <span className="shrink-0 text-xs text-slate-500">{variants.length} {variants.length === 1 ? "option" : "options"}</span>
                        </button>
                      )) : <p className="px-3 py-2 text-sm text-slate-500">{supplierId ? "No matching products linked to this supplier." : "Select a supplier first."}</p>}
                    </div>
                  );
                })() : null}
              </div>

              <div className="relative min-w-0">
                <span id={`po-category-label-${index}`} className="sr-only">Category</span>
                <input
                  type="text"
                  role="combobox"
                  aria-label="Category"
                  aria-labelledby={`po-category-label-${index}`}
                  aria-autocomplete="list"
                  aria-expanded={activeCategoryLine === index}
                  aria-controls={`po-category-options-${index}`}
                  autoComplete="off"
                  placeholder="Search category"
                  className="w-full rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-slate-900"
                  value={line.category_search}
                  onFocus={() => {
                    setActiveCategoryLine(index);
                    if (line.category_code) updateLine(index, { category_search: "" });
                  }}
                  onBlur={() => {
                    setActiveCategoryLine(null);
                    if (line.category_code) {
                      const selectedCategory = categories.find((category) => category.code === line.category_code);
                      updateLine(index, { category_search: selectedCategory?.name ?? line.category_code });
                    }
                  }}
                  onChange={(event) => {
                    setDuplicateWarning("");
                    updateLine(index, {
                      product_id: 0,
                      product_code: "",
                      product_family: "",
                      product_search: "",
                      category_code: "",
                      category_search: event.target.value,
                      variant_search: "",
                      unit_cost: "",
                    });
                    setActiveCategoryLine(index);
                  }}
                />
                {activeCategoryLine === index ? (() => {
                  const query = line.category_search.trim().toLocaleLowerCase();
                  const supplierCategoryCodes = new Set(supplierProducts.map((product) => product.category));
                  const matches = categories.filter((category) => supplierCategoryCodes.has(category.code) && (
                    !query || `${category.name} ${category.code}`.toLocaleLowerCase().includes(query)
                  ));
                  return (
                    <div id={`po-category-options-${index}`} role="listbox" className="absolute left-0 top-full z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
                      {matches.length ? matches.map((category) => (
                        <button
                          key={category.category_id}
                          type="button"
                          role="option"
                          aria-selected={line.category_code === category.code}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => selectCategory(index, category.code)}
                          className="w-full px-3 py-2 text-left text-sm text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                        >
                          {category.code.toLocaleLowerCase() === "cylinder" ? "Cylinder" : category.name}
                        </button>
                      )) : <p className="px-3 py-2 text-sm text-slate-500">No matching categories.</p>}
                    </div>
                  );
                })() : null}
              </div>

              <div className="relative min-w-0">
                <span id={`po-uom-label-${index}`} className="sr-only">UOM / Size</span>
                <input
                  type="text"
                  role="combobox"
                  aria-label="Unit of measurement or size"
                  aria-labelledby={`po-uom-label-${index}`}
                  aria-autocomplete="list"
                  aria-expanded={activeUomLine === index}
                  aria-controls={`po-uom-options-${index}`}
                  autoComplete="off"
                  disabled={!line.category_code}
                  placeholder={line.category_code ? "Search size or unit" : "Select category first"}
                  className="w-full rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-slate-900 disabled:bg-slate-100 disabled:text-slate-400"
                  value={line.variant_search}
                  onFocus={() => setActiveUomLine(index)}
                  onBlur={() => setActiveUomLine(null)}
                  onChange={(event) => {
                    updateLine(index, { product_id: 0, product_code: "", variant_search: event.target.value, unit_cost: "" });
                    setActiveUomLine(index);
                  }}
                />
                {activeUomLine === index && line.category_code ? (() => {
                  const query = line.variant_search.trim().toLocaleLowerCase();
                  const selectedKeys = new Set(lines.flatMap((selectedLine, selectedIndex) => {
                    if (selectedIndex === index || !selectedLine.product_id) return [];
                    const selectedProduct = products.find((product) => product.product_id === selectedLine.product_id);
                    return selectedProduct ? [purchaseOrderLineKey(selectedProduct)] : [];
                  }));
                  const matches = supplierProducts.filter((product) => {
                    if (product.category !== line.category_code || (line.product_family && baseProductLabel(product) !== line.product_family)) return false;
                    if (selectedKeys.has(purchaseOrderLineKey(product))) return false;
                    const searchable = `${productVariantLabel(product)} ${product.name} ${product.sku} ${product.uom}`.toLocaleLowerCase();
                    return !query || searchable.includes(query);
                  }).slice(0, 20);
                  return (
                    <div id={`po-uom-options-${index}`} role="listbox" className="absolute left-0 top-full z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
                      {matches.length ? matches.map((product) => (
                        <button
                          key={product.product_id}
                          type="button"
                          role="option"
                          aria-selected={line.product_id === product.product_id}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => selectProduct(index, product.product_id)}
                          className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                        >
                          <span>{productVariantLabel(product)}</span>
                          <span className="shrink-0 text-xs text-slate-500">{product.sku}</span>
                        </button>
                      )) : <p className="px-3 py-2 text-sm text-slate-500">No available sizes or units.</p>}
                    </div>
                  );
                })() : null}
              </div>

              <label className="min-w-0">
                <span className="sr-only">Quantity</span>
                <input
                  type="number"
                  min={1}
                  step={1}
                  placeholder="Qty"
                  className="no-spinner w-full rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-right tabular-nums text-slate-900"
                  value={line.quantity}
                  onChange={(e) =>
                    updateLine(index, { quantity: e.target.value })
                  }
                />
              </label>

              <label className="min-w-0">
                <span className="sr-only">Unit Cost (₱)</span>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-slate-500">
                    ₱
                  </span>
                  <CurrencyInput
                    placeholder="0.00"
                    className="no-spinner w-full rounded-lg border border-[#e2e8f0] bg-white py-2 pl-7 pr-3 text-right tabular-nums font-semibold text-slate-900"
                    value={line.unit_cost}
                    onChange={(value) => updateLine(index, { unit_cost: value })}
                  />
                </div>
              </label>

              <div className="flex min-w-0 items-center justify-end px-2 text-right text-sm font-semibold tabular-nums text-slate-800">
                  {peso((Number.isFinite(Number(line.quantity)) ? Number(line.quantity) : 0) * (Number.isFinite(Number(line.unit_cost)) ? Number(line.unit_cost) : 0))}
              </div>

              <button
                type="button"
                onClick={() => requestLineRemoval(index)}
                disabled={lines.length <= 1}
                title="Remove this line"
                aria-label="Remove line"
                className="h-10.5 w-full rounded-lg border border-[#e2e8f0] text-sm text-slate-500 transition hover:border-red-500 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-40"
              >
                ×
              </button>
            </div>
          ))}

          {duplicateWarning ? (
            <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-700">
              {duplicateWarning}
            </p>
          ) : null}

          <div className="mb-4 flex justify-end border-t border-[#e2e8f0] pt-3 text-base font-semibold">
            <span className="mr-6">Total</span>
            <span className="tabular-nums">{peso(poTotal)}</span>
          </div>

          {error ? <p className="mb-3 text-sm text-red-600">{error}</p> : null}

          <button className="block rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white transition hover:bg-blue-700">
            Create Purchase Order
          </button>
        </form>
      ) : null}

      {!showForm && !confirmTarget ? <>
      <PurchaseOrderStatusTabs
        value={statusFilter}
        counts={statusCounts}
        onChange={setStatusFilter}
      />

      {error ? (
        <p className="mb-3 rounded-lg bg-red-50 px-4 py-3 text-sm font-medium text-red-600">
          {error}
        </p>
      ) : null}

      <div className="overflow-x-auto rounded-2xl border border-[#e2e8f0] bg-[#ffffff]">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-[#f1f5f9] text-slate-500">
            <tr>
              <th className="break-words px-2 py-3">Date</th>
              <th className="break-words px-2 py-3">PO #</th>
              <th className="break-words px-2 py-3">Supplier</th>
              <th className="break-words px-2 py-3">Status</th>
              <th className="px-4 py-3 text-right">Total</th>
              <th className="break-words px-2 py-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {visibleOrders.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                  No purchase orders in this view.
                </td>
              </tr>
            ) : (
              visibleOrders.map((order) => (
                <tr key={order.po_id} className="border-t border-[#e2e8f0]">
                  <td className="break-words px-2 py-3">{formatDateMDY(order.order_date)}</td>
                  <td className="px-4 py-3 text-slate-900">
                    {order.reference_no || `#${order.po_id}`}
                  </td>
                  <td className="break-words px-2 py-3">{order.supplier.name}</td>
                  <td className="break-words px-2 py-3">
                    <PurchaseOrderStatusBadge status={order.status} />
                  </td>
                  <td className="px-2 py-3 text-right tabular-nums">
                    {peso(Number(order.total_amount))}
                  </td>
                  <td className="break-words px-2 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openEditableOrderModal(order, "view")}
                        className="rounded-md border border-[#e2e8f0] px-2 py-1 text-sm text-slate-600 hover:border-blue-600 hover:text-blue-700"
                      >
                        View
                      </button>
                      {user?.role === "admin" && order.status === "issued" && !mutationsLocked ? (
                        <button
                          type="button"
                          onClick={() => openReadOnlyOrderModal(order)}
                          disabled={saving}
                          className="rounded-md bg-blue-600 px-3 py-1 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          Confirm
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Pagination
        page={currentPage}
        total={filteredOrders.length}
        size={PAGE_SIZE}
        onChange={setPage}
        label="purchase orders"
      />
      </> : null}

      {pendingLineRemoval ? (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPendingLineRemoval(null);
          }}
        >
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="remove-po-line-title"
            aria-describedby="remove-po-line-message"
            className="w-full max-w-md rounded-2xl border border-[#e2e8f0] bg-white p-6 shadow-2xl"
          >
            <h2 id="remove-po-line-title" className="text-lg font-semibold text-slate-900">
              Remove line item?
            </h2>
            <p id="remove-po-line-message" className="mt-2 text-sm leading-6 text-slate-600">
              Are you sure you want to remove “{pendingLineRemoval.productName}” from this purchase order?
            </p>
            <div className="mt-6 flex gap-3">
              <button
                type="button"
                autoFocus
                onClick={() => setPendingLineRemoval(null)}
                className="min-h-11 flex-1 rounded-lg border border-[#e2e8f0] px-4 py-2 text-sm font-semibold text-slate-600 transition hover:border-slate-400 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmLineRemoval}
                className="min-h-11 flex-1 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-red-700"
              >
                Remove Item
              </button>
            </div>
          </section>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmOpen}
        title="Purchase Order Overview"
        size="xl"
        message={
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Supplier</p>
              <p className="mt-1 font-semibold text-slate-900">
                {suppliers.find((supplier) => String(supplier.supplier_id) === supplierId)?.name || "Supplier not selected"}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Estimated Delivery</p>
              <p className="mt-1 font-semibold text-slate-900">{formatDeliveryDate(estimatedDeliveryDate)}</p>
            </div>
            <div className="overflow-hidden rounded-xl border border-slate-200">
              <div className="border-b border-slate-200 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-500">Line Items</div>
              <div>
                <table className="w-full table-fixed text-left text-sm">
                  <colgroup>
                    <col className="w-[22%]" />
                    <col className="w-[14%]" />
                    <col className="w-[16%]" />
                    <col className="w-[14%]" />
                    <col className="w-[17%]" />
                    <col className="w-[17%]" />
                  </colgroup>
                  <thead className="bg-slate-50 uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="whitespace-nowrap px-2 py-2">Product</th>
                      <th className="whitespace-nowrap px-2 py-2">Category</th>
                      <th className="whitespace-nowrap px-2 py-2">UOM / Size</th>
                       <th className="whitespace-nowrap px-2 py-2 text-right">Quantity</th>
                       <th className="whitespace-nowrap px-2 py-2 text-right">Unit Cost (₱)</th>
                      <th className="whitespace-nowrap px-2 py-2 text-right">Amount (₱)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filledLines.map((line) => {
                      const product = products.find((p) => p.product_id === line.product_id);
                      const quantity = Number(line.quantity || 0);
                      const unitPrice = Number(line.unit_cost || 0);
                      return (
                        <tr key={line.product_id}>
                          <td className="break-words px-2 py-3 font-medium text-slate-900">{product ? baseProductLabel(product) : "Product"}</td>
                          <td className="break-words px-2 py-3">{product ? categoryName(product.category) : "—"}</td>
                          <td className="break-words px-2 py-3">{product ? productVariantLabel(product) : "—"}</td>
                          <td className="px-2 py-3 text-right tabular-nums">{quantity}</td>
                          <td className="px-2 py-3 text-right tabular-nums">{peso(unitPrice)}</td>
                          <td className="px-2 py-3 text-right font-medium tabular-nums">{peso(quantity * unitPrice)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-between border-t border-slate-200 bg-blue-50 px-4 py-3 text-base font-semibold text-slate-900">
                <span>Total Purchase Amount</span>
                <span className="tabular-nums">{peso(poTotal)}</span>
              </div>
            </div>
          </div>
        }
        confirmLabel="Confirm & Create PO"
        cancelLabel="Go back"
        busy={saving}
        onConfirm={confirmCreate}
        onCancel={() => setConfirmOpen(false)}
      />

      {successNotice ? <div role="status" className="fixed right-5 top-5 z-[100] rounded-lg bg-emerald-700 px-4 py-3 text-sm font-semibold text-white shadow-lg">{successNotice}<button type="button" aria-label="Dismiss notification" className="ml-3" onClick={() => setSuccessNotice("")}>×</button></div> : null}
      {confirmTarget ? (
        <div className="fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4">
          <section className="my-6 max-h-[85vh] w-full max-w-4xl overflow-y-auto rounded-2xl bg-white shadow-xl">
            <div id="printable-document" className="p-6 md:p-8">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-300 pb-5">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-[0.3em] text-blue-700">OHMYGAS</p>
                  <h2 className="text-lg font-bold text-slate-900">Island Gas LPG Store</h2>
                  <p className="text-xs text-slate-500">Bachaw Sur, Kalibo, Aklan</p>
                </div>
                <div className="text-right">
                  <p className="text-xs font-bold uppercase tracking-widest text-slate-500">Purchase Order</p>
                  <p className="mt-1 font-mono text-sm font-semibold text-slate-900">
                    {confirmTarget.reference_no || `PO-${confirmTarget.po_id}`}
                  </p>
                  <div className="mt-2"><PurchaseOrderStatusBadge status={confirmTarget.status} /></div>
                </div>
              </div>

              <div className="grid gap-4 border-b border-slate-200 py-5 text-sm sm:grid-cols-2">
                <div><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Supplier</p><p className="mt-1 font-medium text-slate-900">{confirmTarget.supplier.name}</p></div>
                <div><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Purchaser</p><p className="mt-1 font-medium text-slate-900">{user?.full_name || "—"}</p></div>
                <div><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Date &amp; Time of Purchase</p><p className="mt-1 font-medium text-slate-900">{formatDateTimeMDY(confirmTarget.order_date)}</p></div>
                <div><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Estimated Delivery</p><p className="mt-1 font-medium text-slate-900">{formatDeliveryDate(confirmTarget.estimated_delivery)}</p></div>
              </div>

              <div className="overflow-visible pt-5">
                <div className="w-full">
                  <div className="grid min-w-0 grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)_minmax(0,1.3fr)_minmax(56px,0.6fr)_minmax(0,1fr)_minmax(0,1fr)_32px] items-center gap-2 border-b border-slate-200 pb-3 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    <span>PRODUCT</span><span>CATEGORY</span><span>UOM / SIZE</span><span className="text-right">QTY</span><span className="text-right">UNIT COST (₱)</span><span className="text-right">AMOUNT (₱)</span><span className="text-center">ACTION</span>
                  </div>
                  {confirmLines.map((line) => {
                    const itemKey = line.item_id;
                    const productKey = `${itemKey}:product`;
                    const categoryKey = `${itemKey}:category`;
                    const uomKey = `${itemKey}:uom`;
                    const quantity = Number(line.quantity);
                    const unitPrice = Number(line.unit_cost);
                    const productQuery = line.product_search.trim().toLocaleLowerCase();
                    const categoryQuery = line.category_search.trim().toLocaleLowerCase();
                    const uomQuery = line.variant_search.trim().toLocaleLowerCase();
                    const selectedKeys = new Set(confirmLines.flatMap((selectedLine) => {
                      if (selectedLine.item_id === itemKey || !selectedLine.product_id) return [];
                      const selectedProduct = products.find((product) => product.product_id === selectedLine.product_id);
                      return selectedProduct ? [purchaseOrderLineKey(selectedProduct)] : [];
                    }));
                    const matchingProducts = confirmationSupplierProducts.filter((product) => !selectedKeys.has(purchaseOrderLineKey(product)) && (!line.category_code || product.category === line.category_code) && (!line.product_family || baseProductLabel(product) === line.product_family) && (!uomQuery || `${productVariantLabel(product)} ${product.name} ${product.sku} ${product.uom}`.toLocaleLowerCase().includes(uomQuery)));
                    return (
                      <div key={itemKey} className="grid min-w-0 grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)_minmax(0,1.3fr)_minmax(56px,0.6fr)_minmax(0,1fr)_minmax(0,1fr)_32px] items-center gap-2 border-b border-slate-100 py-3">
                          <div className="relative min-w-0">
                            <span className="sr-only">Product</span>
                            <input aria-label="Product" disabled={confirmModalMode === "view" && !canEditIssuedOrder} role="combobox" aria-expanded={activeConfirmDropdown === productKey} aria-controls={`confirm-options-${productKey}`} autoComplete="off" placeholder="Product" value={line.product_search} className="w-full rounded-md border border-slate-300 px-2 py-2 text-sm disabled:bg-slate-100" onFocus={() => setActiveConfirmDropdown(productKey)} onChange={(event) => { updateConfirmationLine(itemKey, { product_id: 0, product_code: "", product_family: "", product_search: event.target.value, category_code: "", category_search: "", variant_search: "", unit_cost: "" }); setActiveConfirmDropdown(productKey); }} />
                            {activeConfirmDropdown === productKey && (confirmModalMode === "create" || canEditIssuedOrder) ? <div id={`confirm-options-${productKey}`} role="listbox" className="absolute left-0 top-full z-50 mt-1 max-h-52 w-full overflow-y-auto rounded-md border border-slate-200 bg-white py-1 shadow-xl">{Array.from(new Set(confirmationSupplierProducts.map(baseProductLabel))).filter((label) => !productQuery || label.toLocaleLowerCase().includes(productQuery) || confirmationSupplierProducts.some((product) => baseProductLabel(product) === label && product.name.toLocaleLowerCase().includes(productQuery))).map((label) => <button key={label} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => selectConfirmationFamily(itemKey, label)} className="block w-full px-3 py-2 text-left text-sm hover:bg-blue-50">{label}</button>)}</div> : null}
                          </div>
                          <div className="relative min-w-0">
                            <span className="sr-only">Category</span>
                            <input aria-label="Category" disabled={confirmModalMode === "view" && !canEditIssuedOrder} role="combobox" aria-expanded={activeConfirmDropdown === categoryKey} aria-controls={`confirm-options-${categoryKey}`} autoComplete="off" placeholder="Category" value={line.category_search} className="w-full rounded-md border border-slate-300 px-2 py-2 text-sm" onFocus={() => setActiveConfirmDropdown(categoryKey)} onChange={(event) => { updateConfirmationLine(itemKey, { product_id: 0, product_code: "", product_family: "", product_search: "", category_code: "", category_search: event.target.value, variant_search: "", unit_cost: "" }); setActiveConfirmDropdown(categoryKey); }} />
                            {activeConfirmDropdown === categoryKey && (confirmModalMode === "create" || canEditIssuedOrder) ? <div id={`confirm-options-${categoryKey}`} role="listbox" className="absolute left-0 top-full z-50 mt-1 max-h-52 w-48 overflow-y-auto rounded-md border border-slate-200 bg-white py-1 shadow-xl">{categories.filter((category) => confirmationSupplierCategoryCodes.has(category.code) && (!categoryQuery || `${category.name} ${category.code}`.toLocaleLowerCase().includes(categoryQuery))).map((category) => <button key={category.category_id} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => selectConfirmationCategory(itemKey, category.code)} className="block w-full px-3 py-2 text-left text-sm hover:bg-blue-50">{category.code.toLocaleLowerCase() === "cylinder" ? "Cylinder" : category.name}</button>)}</div> : null}
                          </div>
                          <div className="relative min-w-0">
                            <span className="sr-only">UOM / Size</span>
                            <input aria-label="UOM / Size" role="combobox" aria-expanded={activeConfirmDropdown === uomKey} aria-controls={`confirm-options-${uomKey}`} autoComplete="off" disabled={!line.category_code || (confirmModalMode === "view" && !canEditIssuedOrder)} placeholder="UOM / Size" value={line.variant_search} className="w-full rounded-md border border-slate-300 px-2 py-2 text-sm disabled:bg-slate-100" onFocus={() => setActiveConfirmDropdown(uomKey)} onChange={(event) => { updateConfirmationLine(itemKey, { product_id: 0, product_code: "", variant_search: event.target.value, unit_cost: "" }); setActiveConfirmDropdown(uomKey); }} />
                            {activeConfirmDropdown === uomKey && line.category_code && (confirmModalMode === "create" || canEditIssuedOrder) ? <div id={`confirm-options-${uomKey}`} role="listbox" className="absolute left-0 top-full z-50 mt-1 max-h-52 w-64 overflow-y-auto rounded-md border border-slate-200 bg-white py-1 shadow-xl">{matchingProducts.map((product) => <button key={product.product_id} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => selectConfirmationProduct(itemKey, product)} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-blue-50"><span>{productVariantLabel(product)}</span><span className="text-xs text-slate-500">{product.sku}</span></button>)}</div> : null}
                          </div>
                        <span className="text-right tabular-nums"><input aria-label="Quantity" placeholder="Qty" disabled={confirmModalMode === "view" && !canEditIssuedOrder} type="number" min="1" step="1" value={line.quantity} onChange={(event) => updateConfirmationLine(itemKey, { quantity: event.target.value })} className="no-print w-full rounded-md border border-slate-300 px-2 py-2 text-right tabular-nums" /><span className="print-only">{line.quantity}</span></span>
                        <span className="text-right tabular-nums"><CurrencyInput aria-label="Unit Cost (₱)" disabled={confirmModalMode === "view" && !canEditIssuedOrder} value={line.unit_cost} onChange={(value) => updateConfirmationLine(itemKey, { unit_cost: value })} className="no-print w-full rounded-md border border-slate-300 px-2 py-2 text-right tabular-nums disabled:border-transparent disabled:bg-transparent" /><span className="print-only">{peso(unitPrice)}</span></span>
                        <span className="text-right font-medium tabular-nums">{peso((Number.isFinite(quantity) ? quantity : 0) * (Number.isFinite(unitPrice) ? unitPrice : 0))}</span>
                        <button type="button" aria-label="Remove item" title="Remove item" disabled={confirmLines.length <= 1 || (confirmModalMode === "view" && !canEditIssuedOrder)} onClick={() => requestConfirmationLineRemoval(itemKey)} className="no-print mx-auto flex h-8 w-8 items-center justify-center rounded-md border border-slate-300 text-slate-600 hover:border-red-400 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-40">×</button>
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="mt-4 flex justify-end border-t border-slate-200 pt-4 text-base font-bold text-slate-900">
                <span className="mr-6">Total</span><span className="tabular-nums">{peso(confirmationTotal)}</span>
              </div>
              {canEditIssuedOrder && confirmationInvalid ? <p role="alert" className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Add at least one line and select a valid product, category, and UOM / size. Quantity must be a positive whole number and unit price cannot be negative.</p> : null}
              {error ? <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
            </div>
            <div className="no-print flex flex-wrap justify-end gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4 md:px-8">
              <button type="button" onClick={() => window.print()} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100">Print</button>
              <button type="button" onClick={closeConfirmationModal} disabled={saving} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50">Close</button>
              {canEditIssuedOrder ? <button type="button" onClick={saveIssuedOrder} disabled={!confirmationDirty || confirmationInvalid || saving} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50">{saving ? "Saving..." : "Save Changes"}</button> : null}
              {confirmModalMode === "create" ? (
                <button type="button" onClick={confirmOrder} disabled={saving} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">{saving ? "Confirming…" : "Confirm Order"}</button>
              ) : null}
            </div>
          </section>
        </div>
      ) : null}

      {discardConfirmOpen ? (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/60 p-4">
          <section role="alertdialog" aria-modal="true" aria-labelledby="discard-po-title" aria-describedby="discard-po-message" className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
            <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-full bg-red-50 text-xl font-bold text-red-600" aria-hidden="true">!</div>
            <h2 id="discard-po-title" className="text-lg font-bold text-slate-900">Discard unsaved changes?</h2>
            <p id="discard-po-message" className="mt-2 text-sm leading-6 text-slate-600">Your purchase order edits have not been saved. Discard them and close this order?</p>
            <div className="mt-6 flex flex-wrap justify-end gap-3">
              <button type="button" onClick={() => setDiscardConfirmOpen(false)} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Keep Editing</button>
              <button type="button" onClick={discardPurchaseOrderChanges} className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700">Discard Changes</button>
            </div>
          </section>
        </div>
      ) : null}

      <ConfirmDialog
        open={cancelTarget !== null}
        title="Cancel this purchase order?"
        message={
          cancelTarget ? (
            <span>
              <strong className="text-slate-900">
                {cancelTarget.reference_no || `PO #${cancelTarget.po_id}`}
              </strong>{" "}
              will be marked cancelled and can no longer be received.
            </span>
          ) : null
        }
        confirmLabel="Yes, cancel order"
        cancelLabel="Keep order"
        tone="danger"
        busy={saving}
        onConfirm={confirmCancel}
        onCancel={() => setCancelTarget(null)}
      />

      {viewing ? (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4">
          <div className="my-8 w-full max-w-4xl rounded-2xl bg-white shadow-xl">
            <div id="printable-document" className="p-8">
              <div className="flex items-start justify-between border-b border-slate-300 pb-4">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-[0.3em] text-blue-600">
                    OhMyGas
                  </p>
                  <p className="text-lg font-bold">Island Gas LPG Store</p>
                  <p className="text-xs text-slate-500">
                    Bachaw Sur, Kalibo, Aklan
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">
                    Purchase Order
                  </p>
                  <p className="font-mono text-lg font-bold">
                    {viewing.reference_no || `PO #${viewing.po_id}`}
                  </p>
                  <PurchaseOrderStatusBadge status={viewing.status} />
                </div>
              </div>

              <div className="grid gap-4 border-b border-slate-300 py-4 text-sm md:grid-cols-2">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Supplier
                  </p>
                  <p className="font-semibold">{viewing.supplier.name}</p>
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Purchaser
                  </p>
                  <p className="font-semibold">
                    {viewing.createdBy
                      ? `${viewing.createdBy.full_name} (${
                          viewing.createdBy.role === "admin"
                            ? "Admin"
                            : "Cashier"
                        })`
                      : "—"}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Date &amp; Time of Purchase
                  </p>
                  <p>{formatDateTimeMDY(viewing.order_date)}</p>
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Estimated Delivery
                  </p>
                  <p>
                    {formatDeliveryDate(viewing.estimated_delivery)}
                  </p>
                </div>
              </div>

              <div className="min-w-0">
                <table className="my-4 w-full min-w-0 table-auto text-sm">
                  <thead>
                    <tr className="border-b border-slate-300 text-left text-xs uppercase tracking-wide text-slate-500">
                      <th className="w-[24%] pb-2 pr-3">Product</th>
                      <th className="w-[17%] pb-2 pr-3">Category</th>
                      <th className="w-[14%] pb-2 pr-3">UOM / Size</th>
                      <th className="w-[9%] pb-2 text-right">Qty</th>
                      <th className="w-[18%] pb-2 text-right whitespace-nowrap">Unit Cost (₱)</th>
                      <th className="w-[18%] pb-2 text-right whitespace-nowrap">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {viewing.items.map((item, i) => (
                      <tr key={i} className="border-b border-slate-200">
                        <td className="py-2 pr-3 break-words">{purchaseOrderBaseProductName(item.product)}</td>
                        <td className="py-2 pr-3 break-words">{item.product.category === "cylinder" ? "Cylinder" : categories.find((category) => category.code === item.product.category)?.name ?? item.product.category}</td>
                        <td className="py-2 pr-3 break-words">{item.product.name.match(/\d+(?:\.\d+)?\s*(?:kg|m)\b/i)?.[0]?.replace(/\s+/g, "").toLowerCase() ?? (item.product.uom.toLowerCase() === "pcs" ? "PCS" : item.product.uom.toUpperCase())}</td>
                        <td className="whitespace-nowrap py-2 text-right tabular-nums">
                          {item.quantity}
                        </td>
                        <td className="whitespace-nowrap py-2 text-right tabular-nums">
                          {peso(Number(item.unit_cost))}
                        </td>
                        <td className="whitespace-nowrap py-2 text-right tabular-nums">
                          {peso(Number(item.expected_total ?? item.quantity * Number(item.unit_cost)))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="text-sm font-semibold">
                      <td className="pt-3" colSpan={5}>
                        Total
                      </td>
                      <td className="pt-3 text-right tabular-nums">
                        {peso(Number(viewing.total_amount))}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

            </div>

            {error ? <p role="alert" className="border-t border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p> : null}
            <div className="no-print flex flex-wrap items-center justify-between gap-2 border-t border-[#e2e8f0] p-4">
              {user?.role === "admin" && viewing.status === "issued" && !mutationsLocked ? (
                <button
                  type="button"
                  onClick={() => setCancelTarget(viewing)}
                  className="rounded-lg border border-red-300 px-4 py-2 text-sm font-semibold text-red-600 transition hover:bg-red-50"
                >
                  Cancel Order
                </button>
              ) : null}
              <div className="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setViewing(null)}
                  disabled={saving}
                  className="rounded-lg border border-[#e2e8f0] px-4 py-2 text-sm text-slate-600"
                >
                  Close
                </button>
                {user?.role === "admin" && viewing.status === "issued" && !mutationsLocked ? (
                  <button
                    type="button"
                    onClick={confirmViewedOrder}
                    disabled={saving}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700"
                  >
                    {saving ? "Confirming…" : "Confirm Order"}
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function PurchaseOrdersPage() {
  return <PurchaseOrdersPageView />;
}
