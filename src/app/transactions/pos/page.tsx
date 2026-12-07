"use client";

import { useEffect, useMemo, useState } from "react";
import CurrencyInput from "@/components/CurrencyInput";
import { listProducts } from "@/utils/api-services/productService";
import { getSettings } from "@/utils/api-services/settingsService";
import { checkout, recordVoidedItem } from "@/utils/api-services/posService";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { calculateCartTotals } from "@/lib/calc";
import { isCylinderProduct } from "@/lib/productCategories";
import { getCashSessionStatus } from "@/utils/api-services/cashSessionService";
import ConfirmDialog from "@/components/ConfirmDialog";
import { useSession } from "@/context/SessionContext";
import { amount, formatDateMDY, peso } from "@/lib/format";
import { isValidPhMobile, PH_MOBILE_HINT } from "@/lib/validation";
import Pagination, { clampPage, pageSlice } from "@/components/Pagination";
import { productStockStatus, productStockStatusLabel } from "@/lib/stockStatus";

type Product = {
  product_id: number;
  sku: string;
  name: string;
  category: string;
  uom: string;
  base_price: number;
  selling_price: number;
  stock_qty: number;
  old_stock_qty: number;
  min_stock: number;
};

type CartLine = {
  product: Product;
  quantity: number;
  unitPrice: number;
  quantityOverrideToken?: string;
  unitPriceOverrideToken?: string;
  /** Empty cylinders returned with this line. */
  withoutCylinderQty: number;
};

type PosOverrideRequest = {
  product: Product;
  type: "quantity" | "unit_price";
  quantity: string;
  unitPrice: string;
};

type ProductTile =
  | { kind: "family"; key: "lpg" | "accessory"; variants: Product[] }
  | { kind: "product"; key: number; product: Product };
type CatalogDiscount = { discount_id: number; code: string; name: string; type: "PERCENTAGE" | "FIXED"; value: number; threshold_units: number | null; status: string };
type CustomFee = { fee_id: number; name: string; amount: number | string; unit_type: "flat" | "per_lpg_unit" };

const QUICK_AMOUNTS = [50, 100, 200, 500, 1000];

export default function PosPage() {
  const { user } = useSession();
  const router = useRouter();
  const [products, setProducts] = useState<Product[]>([]);
  const [page, setPage] = useState(1);
  const [cart, setCart] = useState<Record<number, CartLine>>({});
  const [variantSelection, setVariantSelection] = useState<{
    family: "lpg" | "accessory";
    variants: Product[];
  } | null>(null);
  const [discounts, setDiscounts] = useState<CatalogDiscount[]>([]);
  const [selectedDiscountIds, setSelectedDiscountIds] = useState<number[]>([]);
  const [discountChoice, setDiscountChoice] = useState("");
  const [discountOverrideEnabled, setDiscountOverrideEnabled] = useState<Record<number, boolean>>({});
  const [discountOverrideAmounts, setDiscountOverrideAmounts] = useState<Record<number, string>>({});
  const [discountOverrideTokens, setDiscountOverrideTokens] = useState<Record<number, string>>({});
  const [discountModalId, setDiscountModalId] = useState<number | null>(null);
  const [discountModalAmount, setDiscountModalAmount] = useState("");
  const [discountModalPin, setDiscountModalPin] = useState("");
  const [discountModalError, setDiscountModalError] = useState("");
  const [discountModalBusy, setDiscountModalBusy] = useState(false);
  const [discountModalNewSelection, setDiscountModalNewSelection] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "gcash">("cash");
  const [cashInput, setCashInput] = useState("");
  const [gcashMobile, setGcashMobile] = useState("");
  const [gcashRef, setGcashRef] = useState("");
  const [settings, setSettings] = useState<Record<string, string>>({ vat_rate: "12" });
  const [customFees, setCustomFees] = useState<CustomFee[]>([]);
  const [receipt, setReceipt] = useState<any>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Checkout requires an open shift, so surface that before a cart is built.
  const [shiftOpen, setShiftOpen] = useState<boolean | null>(null);
  const [dailyLock, setDailyLock] = useState<{ date: string; report?: unknown } | null>(null);
  const [voidTargets, setVoidTargets] = useState<CartLine[]>([]);
  const [selectedVoidIds, setSelectedVoidIds] = useState<number[]>([]);
  const [voidPickerOpen, setVoidPickerOpen] = useState(false);
  const [cylinderReturnOpen, setCylinderReturnOpen] = useState(false);
  const [cylinderReturnDraft, setCylinderReturnDraft] = useState<Record<number, number>>({});
  const [voidStep, setVoidStep] = useState<"confirm" | "authorize">("confirm");
  const [voidPin, setVoidPin] = useState("");
  const [voidError, setVoidError] = useState("");
  const [voidBusy, setVoidBusy] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [overrideRequest, setOverrideRequest] = useState<PosOverrideRequest | null>(null);
  const [overridePin, setOverridePin] = useState("");
  const [overrideError, setOverrideError] = useState("");
  const [overrideBusy, setOverrideBusy] = useState(false);

  useEffect(() => {
    listProducts().then(setProducts);
    getSettings().then(setSettings);
    fetch("/api/fees").then((response) => response.json()).then((rows) => { if (Array.isArray(rows)) setCustomFees(rows); }).catch(() => {});
    fetch("/api/discounts").then((response) => response.json()).then((rows) => { if (Array.isArray(rows)) setDiscounts(rows); }).catch(() => {});
    getCashSessionStatus()
      .then((d) => {
        setShiftOpen(Boolean(d.openSession) && !d.dailyLock);
        setDailyLock((d.dailyLock ?? null) as { date: string; report?: unknown } | null);
      })
      .catch(() => setShiftOpen(null));
    const refreshShift = () => getCashSessionStatus().then((d) => {
      setShiftOpen(Boolean(d.openSession) && !d.dailyLock);
      setDailyLock((d.dailyLock ?? null) as { date: string; report?: unknown } | null);
    }).catch(() => setShiftOpen(false));
    const timer = window.setInterval(refreshShift, 3000);
    window.addEventListener("focus", refreshShift);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refreshShift); };
  }, []);

  useEffect(() => {
    if (user?.role === "cashier" && shiftOpen === false) {
      router.replace("/transactions/cash-management");
    }
  }, [router, shiftOpen, user?.role]);

  useEffect(() => {
    function handleModalEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (cylinderReturnOpen) {
        setCylinderReturnOpen(false);
        setCylinderReturnDraft({});
      } else if (voidPickerOpen) {
        setVoidPickerOpen(false);
      } else if (voidTargets.length > 0 && !voidBusy) {
        setVoidTargets([]);
        setSelectedVoidIds([]);
        setVoidPin("");
        setVoidError("");
        setVoidStep("confirm");
      }
    }
    window.addEventListener("keydown", handleModalEscape);
    return () => window.removeEventListener("keydown", handleModalEscape);
  }, [cylinderReturnOpen, voidPickerOpen, voidTargets, voidBusy]);

  function openCylinderReturns() {
    setCylinderReturnDraft(Object.fromEntries(
      Object.values(cart).filter((line) => line.product.category === "cylinder")
        .map((line) => [line.product.product_id, line.withoutCylinderQty]),
    ));
    setCylinderReturnOpen(true);
  }

  function dismissCylinderReturns() {
    setCylinderReturnOpen(false);
    setCylinderReturnDraft({});
  }

  function saveCylinderReturns() {
    setCart((current) => {
      const next = { ...current };
      for (const [productId, quantity] of Object.entries(cylinderReturnDraft)) {
        const line = next[Number(productId)];
        if (line) next[Number(productId)] = { ...line, withoutCylinderQty: Math.min(line.quantity, Math.max(0, Math.floor(quantity))) };
      }
      return next;
    });
    dismissCylinderReturns();
  }

  const filteredProducts = useMemo(() => {
    return products.filter((product) => Number(product.base_price) > 0 && Number(product.selling_price) > 0);
  }, [products]);

  const productTiles = useMemo<ProductTile[]>(() => {
    const lpgVariants = filteredProducts.filter((product) => product.category === "cylinder");
    const accessoryVariants = filteredProducts.filter((product) => product.category === "accessory");
    return [
      ...(lpgVariants.length ? [{ kind: "family" as const, key: "lpg" as const, variants: lpgVariants }] : []),
      ...(accessoryVariants.length ? [{ kind: "family" as const, key: "accessory" as const, variants: accessoryVariants }] : []),
      ...filteredProducts
        .filter((product) => product.category !== "cylinder" && product.category !== "accessory")
        .map((product) => ({ kind: "product" as const, key: product.product_id, product })),
    ];
  }, [filteredProducts]);

  // The grid pages at 10 so a long catalogue stays one screen tall.
  const currentPage = clampPage(page, productTiles.length);
  const pagedProductTiles = pageSlice(productTiles, currentPage);

  const cartLines = Object.values(cart);
  const itemCount = cartLines.reduce((sum, l) => sum + l.quantity, 0);
  const qualifyingLpgUnits = cartLines.reduce((sum, line) => sum + (isCylinderProduct({ category: line.product.category, sku: line.product.sku, name: line.product.name }) ? line.quantity : 0), 0);
  const hasLpgItems = qualifyingLpgUnits > 0;

  const configuredVatRate = Number(settings.vat_rate);
  const vatRate = Number.isFinite(configuredVatRate) ? configuredVatRate : 12;
  const selectedDiscounts = useMemo(
    () => selectedDiscountIds.map((id) => discounts.find((discount) => discount.discount_id === id)).filter((discount): discount is CatalogDiscount => Boolean(discount && (!discount.threshold_units || qualifyingLpgUnits >= discount.threshold_units))),
    [discounts, selectedDiscountIds, qualifyingLpgUnits],
  );
  const availableDiscounts = discounts.filter((discount) => discount.status === "ACTIVE" && !selectedDiscountIds.includes(discount.discount_id));
  useEffect(() => {
    const eligibleIds = new Set(selectedDiscounts.map((discount) => discount.discount_id));
    const removedIds = selectedDiscountIds.filter((id) => !eligibleIds.has(id));
    if (!removedIds.length) return;
    setSelectedDiscountIds((current) => current.filter((id) => eligibleIds.has(id)));
    setDiscountOverrideEnabled((current) => Object.fromEntries(Object.entries(current).filter(([id]) => eligibleIds.has(Number(id)))));
    setDiscountOverrideAmounts((current) => Object.fromEntries(Object.entries(current).filter(([id]) => eligibleIds.has(Number(id)))));
    setDiscountOverrideTokens((current) => Object.fromEntries(Object.entries(current).filter(([id]) => eligibleIds.has(Number(id)))));
    if (discountModalId !== null && removedIds.includes(discountModalId)) {
      setDiscountModalId(null);
      setDiscountModalNewSelection(false);
      setDiscountModalPin("");
      setDiscountModalError("");
    }
  }, [selectedDiscounts, selectedDiscountIds, discountModalId]);
  useEffect(() => {
    if (!hasLpgItems) {
      setSelectedDiscountIds([]);
      setDiscountOverrideEnabled({});
      setDiscountOverrideAmounts({});
      setDiscountOverrideTokens({});
      setDiscountModalId(null);
      setDiscountModalNewSelection(false);
      setDiscountModalPin("");
      setDiscountChoice("");
    }
  }, [hasLpgItems]);

  // Reuses the exact same math the server uses at checkout, so the preview
  // shown here can never drift from what actually gets charged.
  const totals = useMemo(() => {
      const lines = cartLines.map((l) => ({
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          returnedCylinderQty: l.withoutCylinderQty,
          cylinderEligible: isCylinderProduct({ category: l.product.category, sku: l.product.sku, name: l.product.name }),
        }));
      const discountRules = selectedDiscounts.map((discount) => ({ ...discount, value: Number(discount.value) }));
      const common = {
          vatRate,
          cylinderFee: settings.cylinder_exchange_fee_archived === "true" ? 0 : Number(settings.cylinder_exchange_fee || 0),
          catalogDiscounts: discountRules,
        };
      const defaults = calculateCartTotals(lines, common);
      const calculated = calculateCartTotals(lines, {
        ...common,
        discountAmountOverrides: Object.fromEntries(selectedDiscounts.filter((discount) => discountOverrideEnabled[discount.discount_id]).map((discount) => [discount.discount_id, Number(discountOverrideAmounts[discount.discount_id] ?? defaults.appliedDiscounts.find((line) => line.discount_id === discount.discount_id)?.amount ?? 0)])),
      });
      const lpgUnits = cartLines.reduce((sum, line) => sum + (isCylinderProduct({ category: line.product.category, sku: line.product.sku, name: line.product.name }) ? line.quantity : 0), 0);
      const appliedFees = customFees.map((fee) => ({ ...fee, amount: Number((Number(fee.amount) * (fee.unit_type === "per_lpg_unit" ? lpgUnits : 1)).toFixed(2)) }));
      const extra = appliedFees.reduce((sum, fee) => sum + Number(fee.amount), 0);
      return { ...calculated, defaultAppliedDiscounts: defaults.appliedDiscounts, customFees: appliedFees, total: Number((calculated.total + extra).toFixed(2)) };
    },
    [cartLines, settings, selectedDiscounts, vatRate, customFees, discountOverrideEnabled, discountOverrideAmounts],
  );

  const discountModal = selectedDiscounts.find((discount) => discount.discount_id === discountModalId) ?? null;
  const discountModalDefault = discountModal ? totals.defaultAppliedDiscounts.find((line) => line.discount_id === discountModal.discount_id)?.amount ?? 0 : 0;
  const discountModalIndex = discountModal ? selectedDiscounts.findIndex((discount) => discount.discount_id === discountModal.discount_id) : -1;
  const discountModalLpgBase = cartLines.reduce((sum, line) => sum + (isCylinderProduct({ category: line.product.category, sku: line.product.sku, name: line.product.name }) ? line.quantity * line.unitPrice : 0), 0);
  const discountModalMax = discountModal ? Math.max(0, discountModalLpgBase - totals.appliedDiscounts.slice(0, discountModalIndex).reduce((sum, line) => sum + line.amount, 0)) : 0;
  function closeDiscountModal() {
    if (discountModalBusy) return;
    if (discountModalNewSelection && discountModalId !== null) {
      const id = discountModalId;
      setSelectedDiscountIds((current) => current.filter((selectedId) => selectedId !== id));
      setDiscountOverrideEnabled((current) => { const next = { ...current }; delete next[id]; return next; });
      setDiscountOverrideAmounts((current) => { const next = { ...current }; delete next[id]; return next; });
      setDiscountOverrideTokens((current) => { const next = { ...current }; delete next[id]; return next; });
    }
    setDiscountModalId(null);
    setDiscountModalNewSelection(false);
    setDiscountModalPin("");
    setDiscountModalError("");
  }

  function openDiscountModal(discountId: number) {
    const appliedAmount = totals.appliedDiscounts.find((line) => line.discount_id === discountId)?.amount ?? 0;
    const defaultAmount = totals.defaultAppliedDiscounts.find((line) => line.discount_id === discountId)?.amount ?? appliedAmount;
    const modalAmount = discountOverrideEnabled[discountId] ? discountOverrideAmounts[discountId] ?? defaultAmount.toFixed(2) : defaultAmount.toFixed(2);
    setDiscountModalAmount(modalAmount);
    setDiscountModalPin("");
    setDiscountModalError("");
    setDiscountModalId(discountId);
    setDiscountModalNewSelection(false);
  }

  async function applyDiscountModal() {
    if (!discountModal) return;
    const parsedAmount = Number(discountModalAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0 || parsedAmount > discountModalMax || Math.round(parsedAmount * 100) !== parsedAmount * 100) return;
    let authorization = "";
    if (!/^\d{6}$/.test(discountModalPin)) {
      setDiscountModalError("Enter the 6-digit Administrator PIN to apply this discount.");
      return;
    }
    {
      setDiscountModalBusy(true);
      setDiscountModalError("");
      try {
        const response = await fetch("/api/auth/verify-admin-pin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pin: discountModalPin, override_type: "discount", discount_id: discountModal.discount_id, amount: parsedAmount }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `Could not authorize the discount override (${response.status}).`);
        authorization = String(data.authorization || "");
        if (!authorization) throw new Error("The server did not return a discount override authorization.");
      } catch (error) {
        setDiscountModalError(error instanceof Error ? error.message : "Unable to verify Administrator PIN.");
        setDiscountModalBusy(false);
        return;
      }
      setDiscountModalBusy(false);
    }
    if (Math.round(parsedAmount * 100) === Math.round(discountModalDefault * 100)) {
      setDiscountOverrideEnabled((current) => ({ ...current, [discountModal.discount_id]: false }));
      setDiscountOverrideAmounts((current) => ({ ...current, [discountModal.discount_id]: discountModalDefault.toFixed(2) }));
      setDiscountOverrideTokens((current) => ({ ...current, [discountModal.discount_id]: authorization }));
    } else {
      setDiscountOverrideEnabled((current) => ({ ...current, [discountModal.discount_id]: true }));
      setDiscountOverrideAmounts((current) => ({ ...current, [discountModal.discount_id]: parsedAmount.toFixed(2) }));
      setDiscountOverrideTokens((current) => ({ ...current, [discountModal.discount_id]: authorization }));
    }
    setDiscountModalId(null);
    setDiscountModalNewSelection(false);
    setDiscountModalPin("");
    setDiscountModalError("");
  }

  const cashReceived = Number(cashInput || 0);
  const changeDue = cashReceived - totals.total;
  // A sale can't complete until the payment side is actually settled: enough
  // cash on the counter, or a GCash reference to reconcile against later.
  const cashShort = paymentMethod === "cash" && cashReceived < totals.total;
  const mobileTouched = gcashMobile.trim().length > 0;
  const mobileInvalid = mobileTouched && !isValidPhMobile(gcashMobile);
  const gcashIncomplete =
    paymentMethod === "gcash" &&
    (!gcashMobile.trim() || !isValidPhMobile(gcashMobile) || !gcashRef.trim());
  const paymentIncomplete = cashShort || gcashIncomplete;
  function addToCart(product: Product) {
    if (shiftOpen !== true || dailyLock) return;
    if (Number(product.base_price) <= 0 || Number(product.selling_price) <= 0) return;
    const available = Number(product.old_stock_qty) || 0;
    const desiredQuantity = (cart[product.product_id]?.quantity ?? 0) + 1;
    if (desiredQuantity > available) {
      setOverrideRequest({ product, type: "quantity", quantity: String(desiredQuantity), unitPrice: "" });
      setOverridePin("");
      setOverrideError("");
      return;
    }
    setCart((current) => {
      const existing = current[product.product_id];
      return {
        ...current,
        [product.product_id]: existing
          ? { ...existing, quantity: existing.quantity + 1 }
          : { product, quantity: 1, unitPrice: Number(product.selling_price), withoutCylinderQty: 0 },
      };
    });
  }

  function requestPriceOverride(line: CartLine) {
    setOverrideRequest({ product: line.product, type: "unit_price", quantity: "", unitPrice: line.unitPrice.toFixed(2) });
    setOverridePin("");
    setOverrideError("");
  }

  function openVariantPicker(family: "lpg" | "accessory", variants: Product[]) {
    setVariantSelection({ family, variants });
  }

  function selectVariant(product: Product) {
    addToCart(product);
    closeVariantPicker();
  }

  function closeVariantPicker() {
    setVariantSelection(null);
  }

  function productSizeLabel(product: Product) {
    const size = product.name.match(/\d+(?:\.\d+)?\s*(?:kg|m)\b/i)?.[0];
    if (size) return size.replace(/\s+/g, "");
    return product.uom.toLowerCase() === "pcs" ? "Pcs" : product.uom;
  }

  function getVariantOptionLabel(product: Product, family: "lpg" | "accessory") {
    return family === "lpg" ? productSizeLabel(product) : product.name;
  }

  function updateQuantity(productId: number, quantity: number) {
    const lineNow = cart[productId];
    if (!lineNow) return;
    const requested = Number.isFinite(quantity) ? Math.floor(quantity) : 0;
    if (requested > Number(lineNow.product.old_stock_qty)) {
      setOverrideRequest({ product: lineNow.product, type: "quantity", quantity: String(requested), unitPrice: "" });
      setOverridePin("");
      setOverrideError("");
      return;
    }
    setCart((current) => {
      const line = current[productId];
      if (!line) return current;
      const next = requested > 0 ? requested : 0;
      return {
        ...current,
        [productId]: {
          ...line,
          quantity: next,
          quantityOverrideToken: undefined,
          withoutCylinderQty: Math.min(line.withoutCylinderQty, next),
        },
      };
    });
  }

  async function confirmPosOverride() {
    if (!overrideRequest) return;
    const requestedQuantity = Number(overrideRequest.quantity);
    const requestedPrice = Number(overrideRequest.unitPrice);
    if (overrideRequest.type === "quantity" && (!Number.isInteger(requestedQuantity) || requestedQuantity < 1)) {
      setOverrideError("Enter a positive whole-number quantity.");
      return;
    }
    if (overrideRequest.type === "unit_price" && (!Number.isFinite(requestedPrice) || requestedPrice <= 0)) {
      setOverrideError("Enter a valid unit price greater than 0.");
      return;
    }

    setOverrideBusy(true);
    setOverrideError("");
    try {
      const response = await fetch("/api/auth/verify-admin-pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pin: overridePin,
          product_id: overrideRequest.product.product_id,
          override_type: overrideRequest.type,
          ...(overrideRequest.type === "quantity" ? { quantity: requestedQuantity } : { unit_price: requestedPrice }),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Could not authorize the override (${response.status}).`);
      const token = String(data.authorization || "");
      if (!token) throw new Error("The server did not return an override authorization.");

      if (overrideRequest.type === "quantity") {
        setCart((current) => {
          const existing = current[overrideRequest.product.product_id];
          return {
            ...current,
            [overrideRequest.product.product_id]: existing
              ? {
                  ...existing,
                  quantity: requestedQuantity,
                  quantityOverrideToken: token,
                  withoutCylinderQty: Math.min(existing.withoutCylinderQty, requestedQuantity),
                }
              : {
                  product: overrideRequest.product,
                  quantity: requestedQuantity,
                  unitPrice: Number(overrideRequest.product.selling_price),
                  quantityOverrideToken: token,
                  withoutCylinderQty: 0,
                },
          };
        });
      } else {
        setCart((current) => {
          const existing = current[overrideRequest.product.product_id];
          if (!existing) return current;
          return {
            ...current,
            [overrideRequest.product.product_id]: {
              ...existing,
              unitPrice: Number(requestedPrice.toFixed(2)),
              unitPriceOverrideToken: token,
            },
          };
        });
      }
      setOverrideRequest(null);
      setOverridePin("");
    } catch (err) {
      setOverrideError(err instanceof Error ? err.message : "Could not authorize the override.");
    } finally {
      setOverrideBusy(false);
    }
  }

  function setWithoutCylinderQty(productId: number, value: number) {
    setCart((current) => {
      const line = current[productId];
      const clamped = Number.isFinite(value)
        ? Math.min(Math.max(Math.floor(value), 0), line.quantity)
        : 0;
      return {
        ...current,
        [productId]: { ...line, withoutCylinderQty: clamped },
      };
    });
  }

  async function confirmVoid(lines: CartLine[]) {
    if (shiftOpen !== true || dailyLock) return;
    setVoidBusy(true);
    setVoidError("");
    const completedIds: number[] = [];
    try {
      for (const line of lines) {
        await recordVoidedItem(line.product.product_id, line.quantity, user?.role === "admin" ? undefined : voidPin);
        completedIds.push(line.product.product_id);
        removeLine(line.product.product_id);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to authorize void.";
      setVoidError(message.startsWith("Invalid 6-digit PIN") ? "Invalid Admin PIN." : message);
      setVoidTargets((current) => current.filter((line) => !completedIds.includes(line.product.product_id)));
      setVoidBusy(false);
      return;
    }
    setVoidBusy(false);
    setVoidPin("");
    setVoidTargets([]);
    setSelectedVoidIds([]);
  }

  function removeLine(productId: number) {
    setCart((current) => {
      const next = { ...current };
      delete next[productId];
      return next;
    });
  }

  async function handleCheckout() {
    setError("");
    if (shiftOpen !== true || dailyLock) { setError("Open an active cash shift before processing POS transactions."); return; }
    if (itemCount <= 0) return;
    setSubmitting(true);
    // Snapshot the cart before it is cleared so the receipt can list what was sold.
    const activeCartLines = cartLines.filter((line) => line.quantity > 0);
    const soldLines = activeCartLines.map((l) => ({
      name: l.product.name,
      sku: l.product.sku,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      returnedCylinderQty: l.withoutCylinderQty,
    }));
    try {
      const data = await checkout({
        items: activeCartLines.map((l) => ({
          product_id: l.product.product_id,
          quantity: l.quantity,
          unit_price: l.unitPrice,
          quantity_override_token: l.quantityOverrideToken,
          unit_price_override_token: l.unitPriceOverrideToken,
          returned_cylinder_qty: l.withoutCylinderQty,
        })),
        payment_method: paymentMethod,
        cash_received: paymentMethod === "cash" ? cashReceived : undefined,
        gcash_mobile: paymentMethod === "gcash" ? gcashMobile.trim() : undefined,
        gcash_reference: paymentMethod === "gcash" ? gcashRef.trim() : undefined,
        discount_ids: selectedDiscounts.map((discount) => discount.discount_id),
        discount_overrides: selectedDiscounts.map(({ discount_id }) => ({
          discount_id,
          enabled: Boolean(discountOverrideEnabled[discount_id]),
          amount: discountOverrideEnabled[discount_id] ? Number(discountOverrideAmounts[discount_id]) : totals.defaultAppliedDiscounts.find((line) => line.discount_id === discount_id)?.amount ?? 0,
          authorization: discountOverrideTokens[discount_id],
        })),
      });
      setReceipt({
        ...data,
        lines: soldLines,
        paymentMethod,
        cashier: user?.full_name ?? "",
        vatRate,
      });
      setConfirmOpen(false);
      setCart({});
      setCashInput("");
      setGcashMobile("");
      setGcashRef("");
      setSelectedDiscountIds([]);
      setDiscountOverrideEnabled({});
      setDiscountOverrideAmounts({});
      setDiscountOverrideTokens({});
      setDiscountChoice("");
      listProducts().then(setProducts);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Checkout failed");
    } finally {
      setSubmitting(false);
    }
  }

  if (user?.role === "cashier" && shiftOpen !== true) {
    return <div className="p-6 text-sm text-slate-600">A cashier shift is required. Redirecting to Cash Management…</div>;
  }

  return (
    <div className="flex min-h-[calc(100vh-3.5rem)] flex-col bg-slate-50 p-6 pt-4 text-slate-900">
      <div className="grid flex-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_480px]">
        <div className="flex min-w-0 flex-col">
          {dailyLock ? (
            <div className="mb-2 flex w-full flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5">
              <p className="text-sm text-amber-900"><strong>You have already generated your X-Report for today ({formatDateMDY(dailyLock.date)}).</strong> Transactions are locked until tomorrow.</p>
              <Link href="/transactions/xz-reports" className="shrink-0 rounded-lg bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-blue-700">View X-Report</Link>
            </div>
          ) : shiftOpen !== true ? (
            <div className="mb-2 flex w-full flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5">
              <p className="text-sm text-amber-900">
                <strong>No active shift</strong>
              </p>
              <Link
                href="/transactions/cash-management"
                className="shrink-0 rounded-lg bg-amber-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-amber-700"
              >
                Open Shift
              </Link>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2 xl:grid-cols-3">
            {productTiles.length === 0 ? (
              <div className="col-span-full rounded-xl border border-dashed border-[#e2e8f0] bg-white px-4 py-10 text-center">
                <p className="text-sm font-medium text-slate-700">No products found.</p>
              </div>
            ) : pagedProductTiles.map((tile) => {
              if (tile.kind === "family") {
                const available = tile.variants.reduce((sum, product) => sum + (Number(product.old_stock_qty) || 0), 0);
                const stockStatus = productStockStatus(available, 0);
                return (
                  <button
                    key={tile.key}
                    type="button"
                    disabled={shiftOpen !== true || Boolean(dailyLock)}
                    aria-label={`${tile.key === "lpg" ? "LPG" : "Accessories"}, ${tile.variants.length} ${tile.key === "lpg" ? "sizes" : "models"} available, ${available} current stock`}
                    onClick={() => openVariantPicker(tile.key, tile.variants)}
                    className={`flex min-h-24 flex-col rounded-xl border p-2 text-left transition ${stockStatus === "negative" ? "border-violet-200 bg-violet-50 hover:border-violet-400" : stockStatus === "out" ? "border-red-200 bg-slate-50" : "border-[#e2e8f0] bg-white hover:border-blue-600"} disabled:cursor-not-allowed disabled:opacity-60`}
                  >
                    <span className="flex w-full items-center justify-between gap-2">
                      <span className="max-w-[calc(100%-3rem)] min-w-0 truncate whitespace-nowrap rounded-full bg-blue-600/15 px-2 py-0.5 text-[10px] font-semibold uppercase text-blue-700">
                        {tile.key === "lpg" ? "Cylinder" : "Accessory"}
                      </span>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${stockStatus === "negative" ? "bg-violet-100 text-violet-800" : stockStatus === "out" ? "bg-red-100 text-red-700" : "bg-[#f1f5f9] text-slate-500"}`}>
                        {productStockStatusLabel(stockStatus)} · {available}
                      </span>
                    </span>
                    <p className="mt-2 whitespace-nowrap text-base font-bold leading-tight">{tile.key === "lpg" ? "LPG" : "Accessories"}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {tile.variants.length} {tile.key === "lpg" ? "sizes" : "models"}
                    </p>
                  </button>
                );
              }

              const product = tile.product;
              const stockStatus = productStockStatus(product.old_stock_qty, product.min_stock);
              return (
                <button
                  key={tile.key}
                  type="button"
                  disabled={shiftOpen !== true || Boolean(dailyLock)}
                  aria-label={`${product.name}, ${productStockStatusLabel(stockStatus)}, ${product.old_stock_qty} old stock`}
                  onClick={() => addToCart(product)}
                  className={`flex min-h-24 flex-col rounded-xl border p-2 text-left transition ${stockStatus === "negative" ? "border-violet-200 bg-violet-50 hover:border-violet-400" : stockStatus === "out" ? "border-red-200 bg-slate-50 hover:border-red-300" : stockStatus === "low" ? "border-amber-200 bg-amber-50/40 hover:border-amber-400" : "border-[#e2e8f0] bg-[#ffffff] hover:border-blue-600"} disabled:cursor-not-allowed disabled:opacity-60`}
                >
                  <span className="flex w-full items-center justify-between gap-2">
                    <span className="min-w-0 truncate whitespace-nowrap rounded-full bg-blue-600/15 px-2 py-0.5 text-[10px] font-semibold uppercase text-blue-700">
                      {product.category}
                    </span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${stockStatus === "negative" ? "bg-violet-100 text-violet-800" : stockStatus === "out" ? "bg-red-100 text-red-700" : stockStatus === "low" ? "bg-amber-100 text-amber-800" : "bg-[#f1f5f9] text-slate-500"}`}>
                      {productStockStatusLabel(stockStatus)} · {product.old_stock_qty}
                    </span>
                  </span>
                  <p className="mt-2 break-words text-base font-semibold leading-tight">{product.name}</p>
                  <p className="mt-1 text-lg font-semibold tabular-nums text-slate-900">
                    {peso(product.selling_price)}
                  </p>
                  {stockStatus !== "active" ? (
                    <span className={`mt-2 block rounded-md px-2 py-1 text-[10px] font-semibold leading-4 ${stockStatus === "negative" ? "bg-violet-100 text-violet-800" : stockStatus === "out" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-800"}`}>
                      {productStockStatusLabel(stockStatus)}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {productTiles.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">0 items available</p>
          ) : (
            <Pagination
              page={currentPage}
              total={productTiles.length}
              onChange={setPage}
              summaryText={(first, last, total) =>
                total <= 10
                  ? `${total} items available`
                  : `Showing ${first}–${last} of ${total} items available`
              }
            />
          )}
          <section className="mt-2 flex min-h-0 flex-1 flex-col overflow-visible rounded-2xl border border-[#e2e8f0] bg-white p-4" aria-label="Cart and order summary">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-base font-semibold uppercase tracking-wide text-slate-600">Order ({itemCount} items)</h2>
              <span className="text-sm text-slate-500">{cartLines.length} products</span>
            </div>
            <div className="min-w-0">
              <table className="w-full border-collapse text-left">
                <thead className="block bg-white"><tr className="grid grid-cols-[minmax(0,1fr)_132px_95px_110px] border-b border-slate-200 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                  <th scope="col" className="whitespace-nowrap px-2 py-2 text-left">PRODUCTS&apos; NAME</th>
                  <th scope="col" className="whitespace-nowrap px-1 py-2 text-center">QTY</th>
                  <th scope="col" className="whitespace-nowrap px-2 py-2 text-right">UNIT PRICE</th>
                  <th scope="col" className="whitespace-nowrap px-2 py-2 text-right">AMOUNT</th>
                </tr></thead>
                <tbody className="block min-h-0 overflow-visible">
                  {cartLines.length === 0 ? (
                    <tr className="grid grid-cols-[minmax(0,1fr)_132px_95px_110px]"><td colSpan={4} className="px-3 py-8 text-center text-sm text-slate-500">Tap a product to add it to the order.</td></tr>
              ) : cartLines.map((line) => (
                    <tr key={line.product.product_id} className="grid grid-cols-[minmax(0,1fr)_132px_95px_110px] items-center border-b border-slate-100">
                      <td className="min-w-0 px-2 py-2">
                        <p className="truncate font-semibold text-slate-800" title={line.product.name}>{line.product.name}</p>
                        {line.quantity > line.product.old_stock_qty ? <p className="mt-1 text-[10px] font-semibold text-violet-700">Admin stock override</p> : null}
                        {Math.round(line.unitPrice * 100) !== Math.round(Number(line.product.selling_price) * 100) ? <p className="mt-1 text-[10px] font-semibold text-blue-700">Admin price override</p> : null}
                        {isCylinderProduct({ category: line.product.category, sku: line.product.sku, name: line.product.name }) && line.withoutCylinderQty > 0 ? <p className="mt-1 truncate text-xs text-slate-500">Cylinders returned: {line.withoutCylinderQty}</p> : null}
                      </td>
                      <td className="px-1 py-2">
                        <div role="group" aria-label={`Quantity of ${line.product.name}`} className="flex items-center justify-center gap-1">
                          <button type="button" aria-label={`Decrease ${line.product.name} quantity`} disabled={line.quantity <= 1} onClick={() => updateQuantity(line.product.product_id, line.quantity - 1)} className="h-10 w-9 shrink-0 touch-manipulation rounded-md border border-slate-200 text-lg font-bold disabled:opacity-40">−</button>
                          <input type="number" inputMode="numeric" min={1} aria-label={`${line.product.name} quantity`} value={line.quantity} onChange={(event) => { if (event.target.value !== "") updateQuantity(line.product.product_id, Number(event.target.value)); }} className="h-9 w-14 min-w-0 rounded-md border border-slate-200 text-center text-sm font-semibold tabular-nums" />
                          <button type="button" aria-label={`Increase ${line.product.name} quantity`} onClick={() => updateQuantity(line.product.product_id, line.quantity + 1)} className="h-10 w-9 shrink-0 touch-manipulation rounded-md border border-slate-200 text-lg font-bold">+</button>
                        </div>
                      </td>
                      <td className="px-2 py-2 text-right text-xs tabular-nums text-slate-700">
                        <button type="button" onClick={() => requestPriceOverride(line)} aria-label={`Edit unit price for ${line.product.name}`} className="whitespace-nowrap rounded-md px-1 py-1 text-right hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                          {peso(line.unitPrice)} <span className="block text-[9px] font-semibold uppercase text-blue-600">Edit</span>
                        </button>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2 text-right text-xs font-semibold tabular-nums text-slate-900">{peso(line.quantity * line.unitPrice)}</td>
                    </tr>
              ))}
                </tbody>
              </table>
            </div>
            <div className="sticky bottom-0 ml-auto mt-auto w-full max-w-sm space-y-1 border-t border-slate-200 bg-white pt-3 text-sm">
              <div className="flex justify-between text-slate-500"><span>Subtotal</span><span>{peso(totals.subtotal)}</span></div>
              {totals.appliedDiscounts.map((discount) => <div key={discount.discount_id} className="flex justify-between text-slate-500"><span>{discount.name}</span><span>-{peso(discount.amount)}</span></div>)}
              {totals.cylinderFee > 0 ? <div className="flex justify-between text-slate-500"><span>Cylinder Deposit Fee</span><span>{peso(totals.cylinderFee)}</span></div> : null}
              {totals.customFees.map((fee) => fee.amount > 0 ? <div key={fee.fee_id} className="flex justify-between text-slate-500"><span>{fee.name}</span><span>{peso(fee.amount)}</span></div> : null)}
              <div className="flex justify-between text-slate-500"><span>VAT ({vatRate}%)</span><span>{peso(totals.vatAmount)}</span></div>
              <div className="flex justify-between pt-1 text-lg font-bold text-slate-900"><span>Total Due</span><span>{peso(totals.total)}</span></div>
            </div>
          </section>
        </div>

        <div className="flex h-full min-h-0 w-full flex-col overflow-hidden rounded-2xl border border-[#e2e8f0] bg-[#ffffff] p-5 lg:sticky lg:top-6">
          {paymentMethod === "cash" ? (
            <div className="mb-4 grid grid-cols-6 gap-2">
              {QUICK_AMOUNTS.map((preset, index) => (
                <button key={preset} type="button"
                  disabled={shiftOpen !== true || Boolean(dailyLock)}
                  onClick={() => setCashInput((current) => ((Number(current) || 0) + preset).toFixed(2))}
                  className={`${index < 3 ? "col-span-2" : "col-span-3"} min-h-14 min-w-0 touch-manipulation rounded-xl border border-blue-200 bg-blue-50 px-3 py-3 text-base font-bold text-blue-700 hover:bg-blue-100 disabled:opacity-50`}>
                  ₱{preset.toLocaleString("en-PH")}
                </button>
              ))}
            </div>
          ) : null}

          <div className="mb-3 grid grid-cols-2 gap-2">
            <button type="button" disabled={shiftOpen !== true || Boolean(dailyLock) || !cartLines.some((line) => line.product.category === "cylinder")} onClick={openCylinderReturns} className="min-h-11 rounded-lg border border-[#e2e8f0] bg-white font-bold text-slate-700 disabled:opacity-50">Cylinder Return</button>
            <button type="button" disabled={shiftOpen !== true || Boolean(dailyLock) || cartLines.length === 0} onClick={() => { setSelectedVoidIds([]); setVoidPickerOpen(true); }} className="min-h-11 rounded-lg border border-red-200 bg-white font-bold text-red-700 disabled:opacity-50">Void</button>
          </div>

          <div className="mb-4 flex gap-2">
            <button
              type="button"
              disabled={shiftOpen !== true || Boolean(dailyLock)}
              onClick={() => setPaymentMethod("cash")}
              className={`min-h-12 flex-1 rounded-lg border px-4 py-3 text-base font-bold ${
                paymentMethod === "cash"
                  ? "border-blue-600 bg-blue-600/15 text-gray-900"
                  : "border-[#e2e8f0] text-slate-500"
              }`}
            >
              Cash
            </button>
            <button
              type="button"
              disabled={shiftOpen !== true || Boolean(dailyLock)}
              onClick={() => setPaymentMethod("gcash")}
              className={`min-h-12 flex-1 rounded-lg border px-4 py-3 text-base font-bold ${
                paymentMethod === "gcash"
                  ? "border-blue-600 bg-blue-600/15 text-blue-700"
                  : "border-[#e2e8f0] text-slate-500"
              }`}
            >
              GCash
            </button>
          </div>

          {paymentMethod === "gcash" ? (
            <div className="mb-4 space-y-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-3">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
                  GCash Mobile Number
                </span>
                <input
                  inputMode="numeric"
                  placeholder="09XX XXX XXXX"
                  value={gcashMobile}
                  disabled={shiftOpen !== true || Boolean(dailyLock)}
                  onChange={(e) => setGcashMobile(e.target.value)}
                  aria-invalid={mobileInvalid}
                  className={`h-12 w-full rounded-lg border bg-white px-4 text-base tabular-nums text-slate-900 ${
                    mobileInvalid ? "border-red-400" : "border-[#e2e8f0]"
                  }`}
                />
                {mobileInvalid ? (
                  <span className="mt-1 block text-[11px] font-medium text-red-600">
                    {PH_MOBILE_HINT}
                  </span>
                ) : null}
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Reference Number
                </span>
                <input
                  inputMode="numeric"
                  placeholder="From the customer confirmation"
                  value={gcashRef}
                  disabled={shiftOpen !== true || Boolean(dailyLock)}
                  onChange={(e) => setGcashRef(e.target.value)}
                  className="h-12 w-full rounded-lg border border-[#e2e8f0] bg-white px-4 text-base tabular-nums text-slate-900"
                />
              </label>
            </div>
          ) : null}

          <label className="mb-4 block text-xs font-semibold uppercase tracking-wide text-slate-500">Discount
            <select value={discountChoice} onChange={(event) => {
              const id = Number(event.target.value);
              const selected = availableDiscounts.find((discount) => discount.discount_id === id);
              if (selected && !selectedDiscountIds.includes(id)) {
                setSelectedDiscountIds((current) => [...current, id]);
                const nextDiscounts = [...selectedDiscounts, selected].map((discount) => ({ ...discount, value: Number(discount.value) }));
                const defaults = calculateCartTotals(cartLines.map((line) => ({ quantity: line.quantity, unitPrice: line.unitPrice, returnedCylinderQty: line.withoutCylinderQty, cylinderEligible: isCylinderProduct({ category: line.product.category, sku: line.product.sku, name: line.product.name }) })), { vatRate, cylinderFee: settings.cylinder_exchange_fee_archived === "true" ? 0 : Number(settings.cylinder_exchange_fee || 0), catalogDiscounts: nextDiscounts });
                const defaultAmount = defaults.appliedDiscounts.find((line) => line.discount_id === id)?.amount ?? 0;
                setDiscountModalAmount(defaultAmount.toFixed(2));
                setDiscountModalPin("");
                setDiscountModalError("");
                setDiscountModalId(id);
                setDiscountModalNewSelection(true);
              }
              setDiscountChoice("");
            }} disabled={shiftOpen !== true || Boolean(dailyLock) || !hasLpgItems || availableDiscounts.length === 0} className="mt-1 h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm font-normal normal-case tracking-normal text-slate-900 disabled:bg-slate-50">
              <option value="">{availableDiscounts.length ? "Select a discount" : "No more discounts available"}</option>
              {availableDiscounts.map((discount) => {
                const thresholdMet = !discount.threshold_units || qualifyingLpgUnits >= discount.threshold_units;
                return <option key={discount.discount_id} value={discount.discount_id} disabled={!thresholdMet}>{discount.name} ({discount.type === "PERCENTAGE" ? `${discount.value}%` : peso(Number(discount.value))}){thresholdMet ? "" : ` — requires ${discount.threshold_units} units`}</option>;
              })}
            </select>
          </label>
          {!hasLpgItems ? <p className="-mt-3 mb-4 text-xs font-normal normal-case tracking-normal text-slate-500">Discounts apply to LPG items only</p> : null}
          {selectedDiscounts.length ? <div className="mb-4 space-y-2" aria-label="Applied discounts">
            {selectedDiscounts.map((discount) => {
              const applied = totals.appliedDiscounts.find((line) => line.discount_id === discount.discount_id);
              const defaultAmount = totals.defaultAppliedDiscounts.find((line) => line.discount_id === discount.discount_id)?.amount ?? 0;
              const overridden = Boolean(discountOverrideEnabled[discount.discount_id]);
              const displayedAmount = overridden ? Number(discountOverrideAmounts[discount.discount_id] ?? defaultAmount) : defaultAmount;
              return <div key={discount.discount_id} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
                <div className="flex items-center justify-between"><span>{discount.name}{discount.threshold_units && !applied?.threshold_met ? ` (requires ${discount.threshold_units} units)` : ""}</span>
                  <span className="flex items-center gap-3"><span className="tabular-nums">-{peso(displayedAmount)}</span><button type="button" disabled={shiftOpen !== true || Boolean(dailyLock)} onClick={() => openDiscountModal(discount.discount_id)} className="font-semibold text-blue-700 hover:underline disabled:opacity-50">Edit</button><button type="button" onClick={() => { setSelectedDiscountIds((current) => current.filter((id) => id !== discount.discount_id)); setDiscountOverrideEnabled((current) => { const next = { ...current }; delete next[discount.discount_id]; return next; }); setDiscountOverrideAmounts((current) => { const next = { ...current }; delete next[discount.discount_id]; return next; }); setDiscountOverrideTokens((current) => { const next = { ...current }; delete next[discount.discount_id]; return next; }); }} className="font-semibold text-blue-700 hover:underline">Remove</button></span>
                </div>
              </div>;
            })}
          </div> : null}

          {paymentMethod === "cash" ? (
            <div className="mb-4">
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm font-semibold text-slate-500">
                  ₱
                </span>
                <CurrencyInput
                  placeholder="0.00"
                  value={cashInput}
                  disabled={shiftOpen !== true || Boolean(dailyLock)}
                  onChange={setCashInput}
                  className="no-spinner h-12 w-full rounded-lg border border-[#e2e8f0] bg-[#f1f5f9] pl-8 pr-4 text-right text-base tabular-nums text-slate-900"
                />
              </div>
              {cartLines.length > 0 ? (
                cashShort ? (
                  <p className="mt-2 text-xs font-medium text-red-600">
                    Short by {peso(totals.total - cashReceived)}
                  </p>
                ) : (
                  <p className="mt-2 text-xs font-medium text-emerald-700">
                    Change {peso(changeDue)}
                  </p>
                )
              ) : null}
            </div>
          ) : null}

          {error ? <p className="mb-3 text-sm text-red-600">{error}</p> : null}

          <button
            type="button"
            disabled={
              itemCount === 0 ||
              shiftOpen !== true || Boolean(dailyLock) ||
              submitting ||
              paymentIncomplete
            }
            onClick={() => setConfirmOpen(true)}
            className="h-14 w-full rounded-lg bg-blue-600 px-5 text-lg font-bold text-white transition hover:bg-blue-700 disabled:opacity-50"
          >
            {submitting
              ? "Processing…"
              : shiftOpen === false
                ? "Shift Closed"
                : cashShort
                  ? "Not enough cash received"
                  : mobileInvalid
                    ? "Check the GCash mobile number"
                    : gcashIncomplete
                      ? "Enter GCash details"
                      : "Pay"}
          </button>
        </div>
      </div>


      {discountModal ? (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) closeDiscountModal(); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="pos-discount-title" className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-widest text-blue-600">Discount Adjustment</p>
                <h2 id="pos-discount-title" className="mt-1 text-xl font-bold text-slate-900">{discountModal.name}</h2>
                <p className="mt-1 text-sm text-slate-600">Default discount: <strong>{peso(discountModalDefault)}</strong></p>
              </div>
              <button type="button" aria-label="Close discount adjustment" disabled={discountModalBusy} onClick={closeDiscountModal} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-2xl text-slate-500 hover:bg-slate-100 disabled:opacity-50">×</button>
            </div>
            <p className="mt-4 text-sm text-slate-600">Enter the discount amount to apply. The limit is based on eligible LPG products; cylinder deposit fees are excluded.</p>
            <label className="mt-4 block text-sm font-semibold text-slate-700">
              Override Discount Amount (₱)
              <CurrencyInput aria-label="Override Discount Amount" min="0" max={discountModalMax} step="0.01" autoFocus value={discountModalAmount} onChange={setDiscountModalAmount} onKeyDown={(event) => { if (event.key === "Enter") void applyDiscountModal(); }} className="mt-1 h-12 w-full rounded-lg border border-slate-300 px-3 text-right text-lg tabular-nums" />
            </label>
            <p className="mt-2 text-xs text-slate-500">Maximum eligible amount: {peso(discountModalMax)}</p>
            <button type="button" disabled={discountModalBusy} onClick={() => { setDiscountModalAmount(discountModalDefault.toFixed(2)); setDiscountModalPin(""); setDiscountModalError(""); }} className="mt-2 text-sm font-semibold text-blue-700 hover:underline disabled:opacity-50">Reset to calculated amount</button>
            <label className="mt-4 block text-sm font-semibold text-slate-700">
              6-digit Administrator PIN
              <input type="password" inputMode="numeric" pattern="[0-9]*" maxLength={6} autoComplete="one-time-code" value={discountModalPin} onChange={(event) => { setDiscountModalPin(event.target.value.replace(/\D/g, "").slice(0, 6)); setDiscountModalError(""); }} onKeyDown={(event) => { if (event.key === "Enter" && discountModalPin.length === 6 && !discountModalBusy) void applyDiscountModal(); }} className="mt-1 h-12 w-full rounded-lg border border-slate-300 px-3 text-center text-xl tracking-[0.5em]" />
            </label>
            {discountModalError ? <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{discountModalError}</p> : null}
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row">
              <button type="button" disabled={discountModalBusy} onClick={closeDiscountModal} className="min-h-11 flex-1 rounded-lg border border-slate-300 px-4 font-semibold text-slate-700 disabled:opacity-50">Cancel</button>
              <button type="button" disabled={discountModalBusy || discountModalPin.length !== 6 || !discountModalAmount.trim() || !Number.isFinite(Number(discountModalAmount)) || Number(discountModalAmount) < 0 || Number(discountModalAmount) > discountModalMax || Math.round(Number(discountModalAmount) * 100) !== Number(discountModalAmount) * 100} onClick={() => void applyDiscountModal()} className="min-h-11 flex-1 rounded-lg bg-blue-600 px-4 font-bold text-white disabled:opacity-50">{discountModalBusy ? "Verifying…" : "Apply discount"}</button>
            </div>
          </section>
        </div>
      ) : null}

      {overrideRequest ? (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget && !overrideBusy) setOverrideRequest(null); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="pos-override-title" className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl sm:p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-widest text-blue-600">Administrator Authorization</p>
                <h2 id="pos-override-title" className="mt-1 text-xl font-bold text-slate-900">
                  {overrideRequest.type === "quantity" ? "Override available stock" : "Change unit price"}
                </h2>
                <p className="mt-1 text-sm text-slate-600">{overrideRequest.product.name}</p>
              </div>
              <button type="button" aria-label="Cancel override" disabled={overrideBusy} onClick={() => setOverrideRequest(null)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-2xl text-slate-500 hover:bg-slate-100 disabled:opacity-50">×</button>
            </div>
            {overrideRequest.type === "quantity" ? (
              <>
                <p className="mt-4 text-sm text-slate-600">Available current stock: <strong>{overrideRequest.product.old_stock_qty}</strong>. Enter the quantity to authorize; stock may become negative.</p>
                <label className="mt-4 block text-sm font-semibold text-slate-700">
                  Ordered quantity
                  <input type="number" min={1} step={1} inputMode="numeric" autoFocus value={overrideRequest.quantity} onChange={(event) => setOverrideRequest((current) => current ? { ...current, quantity: event.target.value } : current)} className="mt-1 h-12 w-full rounded-lg border border-slate-300 px-3 text-center text-lg tabular-nums" />
                </label>
              </>
            ) : (
              <>
                <p className="mt-4 text-sm text-slate-600">Catalog unit price: {peso(overrideRequest.product.selling_price)}. Enter the price to apply to this order item.</p>
                <label className="mt-4 block text-sm font-semibold text-slate-700">
                  Unit price
                  <CurrencyInput aria-label="Override unit price" autoFocus value={overrideRequest.unitPrice} onChange={(value) => setOverrideRequest((current) => current ? { ...current, unitPrice: value } : current)} className="mt-1 h-12 w-full rounded-lg border border-slate-300 px-3 text-right text-lg tabular-nums" />
                </label>
              </>
            )}
            <label className="mt-4 block text-sm font-semibold text-slate-700">
              6-digit Administrator PIN
              <input type="password" inputMode="numeric" pattern="[0-9]*" maxLength={6} autoComplete="one-time-code" value={overridePin} onChange={(event) => { setOverridePin(event.target.value.replace(/\D/g, "").slice(0, 6)); setOverrideError(""); }} onKeyDown={(event) => { if (event.key === "Enter" && overridePin.length === 6 && !overrideBusy) void confirmPosOverride(); }} className="mt-1 h-12 w-full rounded-lg border border-slate-300 px-3 text-center text-xl tracking-[0.5em]" />
            </label>
            {overrideError ? <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{overrideError}</p> : null}
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row">
              <button type="button" disabled={overrideBusy} onClick={() => setOverrideRequest(null)} className="min-h-11 flex-1 rounded-lg border border-slate-300 px-4 font-semibold text-slate-700">Cancel</button>
              <button type="button" disabled={overrideBusy || overridePin.length !== 6} onClick={() => void confirmPosOverride()} className="min-h-11 flex-1 rounded-lg bg-blue-600 px-4 font-bold text-white disabled:opacity-50">{overrideBusy ? "Verifying…" : "Authorize override"}</button>
            </div>
          </section>
        </div>
      ) : null}

      {variantSelection ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4 transition-opacity duration-150" onMouseDown={(event) => { if (event.target === event.currentTarget) closeVariantPicker(); }}>
          <section role="dialog" aria-modal="true" aria-label={variantSelection.family === "accessory" ? "Select accessory" : "Select LPG size"} className="w-full max-w-2xl rounded-2xl border border-[#e2e8f0] bg-white p-5 shadow-2xl sm:p-6">
            <div className="mb-5 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-xl font-semibold text-slate-900">{variantSelection.family === "accessory" ? "Select Accessory" : "Select LPG Size"}</h2>
                <p className="mt-1 text-sm text-slate-500">Choose an item to add it to the order.</p>
              </div>
              <button type="button" aria-label="Close variant selection" onClick={closeVariantPicker} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-2xl text-slate-500 transition hover:bg-slate-100 hover:text-slate-900">&#215;</button>
            </div>
            <div className="grid max-h-[65vh] grid-cols-2 gap-3 overflow-y-auto sm:grid-cols-3">
              {variantSelection.variants.map((product) => {
                const available = Number(product.old_stock_qty) || 0;
                const stockStatus = productStockStatus(available, product.min_stock);
                return (
                  <button
                    key={product.product_id}
                    type="button"
                    disabled={shiftOpen !== true || Boolean(dailyLock)}
                    aria-label={`${product.name}, ${productStockStatusLabel(stockStatus)}, ${available} old stock`}
                    onClick={() => selectVariant(product)}
                    className={`flex min-h-36 flex-col items-start justify-between rounded-xl border p-4 text-left transition ${stockStatus === "negative" ? "border-violet-200 bg-violet-50 hover:border-violet-400" : stockStatus === "out" ? "border-red-200 bg-slate-50 hover:border-red-300" : stockStatus === "low" ? "border-amber-200 bg-amber-50/40 hover:border-amber-400" : "border-slate-200 bg-white hover:border-blue-600 hover:bg-blue-50"} disabled:cursor-not-allowed disabled:opacity-60`}
                  >
                    <span className="text-lg font-bold text-slate-900">{getVariantOptionLabel(product, variantSelection.family)}</span>
                    <span className="text-base font-semibold text-slate-700">{peso(product.selling_price)}</span>
                    <span className={`mt-2 rounded-full px-2.5 py-1 text-xs font-semibold ${stockStatus === "negative" ? "bg-violet-100 text-violet-800" : stockStatus === "out" ? "bg-red-100 text-red-700" : stockStatus === "low" ? "bg-amber-100 text-amber-800" : "bg-emerald-50 text-emerald-700"}`}>
                      {productStockStatusLabel(stockStatus)} · {available}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      ) : null}

      {voidPickerOpen ? (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setVoidPickerOpen(false); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="void-picker-title" className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <h2 id="void-picker-title" className="text-lg font-bold text-slate-900">Select an item to void</h2>
              <button type="button" aria-label="Close void item selection" onClick={() => setVoidPickerOpen(false)} className="-mr-2 -mt-2 flex h-11 w-11 items-center justify-center rounded-lg text-3xl leading-none text-slate-500 hover:bg-slate-100">×</button>
            </div>
            <p className="mt-1 text-sm text-slate-500">Select one or more cart items to remove from this order.</p>
            <label className="mt-4 flex min-h-11 items-center gap-3 rounded-lg bg-slate-50 px-3 text-sm font-semibold text-slate-700">
              <input type="checkbox" checked={cartLines.length > 0 && selectedVoidIds.length === cartLines.length} onChange={(event) => setSelectedVoidIds(event.target.checked ? cartLines.map((line) => line.product.product_id) : [])} className="h-5 w-5 accent-red-600" />
              Select All
            </label>
            <div className="mt-4 max-h-[55vh] space-y-2 overflow-y-auto">
              {cartLines.map((line) => (
                <label key={line.product.product_id} className="flex min-h-14 cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-4 hover:border-red-300 hover:bg-red-50">
                  <span className="flex min-w-0 items-center gap-3">
                    <input type="checkbox" checked={selectedVoidIds.includes(line.product.product_id)} onChange={(event) => setSelectedVoidIds((current) => event.target.checked ? [...current, line.product.product_id] : current.filter((id) => id !== line.product.product_id))} className="h-5 w-5 shrink-0 accent-red-600" />
                    <span className="truncate font-semibold text-slate-800">{line.product.name}</span>
                  </span>
                  <span className="shrink-0 text-sm tabular-nums text-slate-500">Qty {line.quantity} · {peso(line.quantity * line.unitPrice)}</span>
                </label>
              ))}
            </div>
            <div className="mt-4 flex gap-3">
              <button type="button" onClick={() => setVoidPickerOpen(false)} className="min-h-11 flex-1 rounded-lg border border-slate-200 font-semibold text-slate-700">Cancel</button>
              <button type="button" disabled={selectedVoidIds.length === 0} onClick={() => {
                const selectedLines = cartLines.filter((line) => selectedVoidIds.includes(line.product.product_id));
                if (selectedLines.length) {
                  setVoidError(""); setVoidPin(""); setVoidStep("confirm"); setVoidTargets(selectedLines); setVoidPickerOpen(false);
                }
              }} className="min-h-11 flex-1 rounded-lg bg-red-600 font-bold text-white disabled:opacity-50">Void Selected ({selectedVoidIds.length})</button>
            </div>
          </section>
        </div>
      ) : null}

      {cylinderReturnOpen ? (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) dismissCylinderReturns(); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="cylinder-return-title" className="w-full max-w-xl rounded-2xl bg-white p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <h2 id="cylinder-return-title" className="text-lg font-bold text-slate-900">Cylinder Returns</h2>
              <button type="button" aria-label="Close cylinder returns" onClick={dismissCylinderReturns} className="-mr-2 -mt-2 flex h-11 w-11 items-center justify-center rounded-lg text-3xl leading-none text-slate-500 hover:bg-slate-100">×</button>
            </div>
            <p className="mt-1 text-sm text-slate-500">Enter returned empty cylinders for each purchased line. Returns are limited to the quantity sold.</p>
            <div className="mt-4 max-h-[55vh] space-y-3 overflow-y-auto">
              {cartLines.filter((line) => line.product.category === "cylinder").map((line) => (
                <div key={line.product.product_id} className="rounded-lg border border-slate-200 p-3">
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <span className="font-semibold text-slate-800">{line.product.name}</span>
                    <span className="text-xs text-slate-500">Purchased: {line.quantity}</span>
                  </div>
                  <div role="group" aria-label={`Returned cylinders for ${line.product.name}`} className="flex items-center gap-2">
                    <span className="text-sm text-slate-600">Returned</span>
                    <button type="button" aria-label={`Decrease returned cylinders for ${line.product.name}`} disabled={(cylinderReturnDraft[line.product.product_id] ?? 0) <= 0} onClick={() => setCylinderReturnDraft((current) => ({ ...current, [line.product.product_id]: Math.max(0, (current[line.product.product_id] ?? 0) - 1) }))} className="h-11 w-11 rounded-lg border border-slate-200 text-xl font-bold disabled:opacity-40">−</button>
                    <input type="number" inputMode="numeric" min={0} max={line.quantity} step={1} aria-label={`Returned cylinders for ${line.product.name}`} value={cylinderReturnDraft[line.product.product_id] ?? 0} onChange={(event) => {
                      const next = event.target.value === "" ? 0 : Number(event.target.value);
                      setCylinderReturnDraft((current) => ({ ...current, [line.product.product_id]: Number.isFinite(next) ? Math.min(line.quantity, Math.max(0, Math.floor(next))) : 0 }));
                    }} className="h-11 w-24 rounded-lg border border-slate-200 text-center text-lg font-semibold tabular-nums focus:border-blue-500 focus:outline-none" />
                    <button type="button" aria-label={`Increase returned cylinders for ${line.product.name}`} disabled={(cylinderReturnDraft[line.product.product_id] ?? 0) >= line.quantity} onClick={() => setCylinderReturnDraft((current) => ({ ...current, [line.product.product_id]: Math.min(line.quantity, (current[line.product.product_id] ?? 0) + 1) }))} className="h-11 w-11 rounded-lg border border-slate-200 text-xl font-bold disabled:opacity-40">+</button>
                    <span className="text-sm text-slate-500">of {line.quantity}</span>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-4 flex gap-3">
              <button type="button" onClick={dismissCylinderReturns} className="min-h-11 flex-1 rounded-lg border border-slate-200 font-semibold text-slate-700">Cancel</button>
              <button type="button" onClick={saveCylinderReturns} className="min-h-11 flex-1 rounded-lg bg-blue-600 font-semibold text-white">Done</button>
            </div>
          </section>
        </div>
      ) : null}

      <ConfirmDialog
        open={voidTargets.length > 0}
        title={voidStep === "confirm" ? "Void selected items?" : "Supervisor Authorization Required"}
        message={
          voidTargets.length > 0 ? (
            <div>
              {voidStep === "confirm" ? (
                <>
                  <p>Remove these {voidTargets.length} selected {voidTargets.length === 1 ? "item" : "items"} from the cart?</p>
                  <ul className="mt-3 max-h-40 space-y-1 overflow-y-auto rounded-lg bg-slate-50 p-3 text-slate-700">
                    {voidTargets.map((line) => <li key={line.product.product_id} className="flex justify-between gap-3"><span>{line.product.name}</span><span className="shrink-0">Qty {line.quantity}</span></li>)}
                  </ul>
                </>
              ) : (
                <>
                  <p>Enter the administrator&apos;s 6-digit PIN to authorize voiding {voidTargets.length} selected {voidTargets.length === 1 ? "item" : "items"}.</p>
                  <input
                    autoFocus
                    type="password"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={6}
                    autoComplete="one-time-code"
                    aria-label="Administrator 6-digit PIN"
                    value={voidPin}
                    onChange={(event) => { setVoidPin(event.target.value.replace(/\D/g, "").slice(0, 6)); setVoidError(""); }}
                    onKeyDown={(event) => { if (event.key === "Enter" && voidPin.length === 6 && !voidBusy && voidTargets.length) void confirmVoid(voidTargets); }}
                    className="mt-4 h-12 w-full rounded-lg border border-[#e2e8f0] px-4 text-center text-xl tracking-[0.5em]"
                  />
                  {voidError ? <p role="alert" className="mt-2 text-sm text-red-600">{voidError}</p> : null}
                </>
              )}
            </div>
          ) : null
        }
        confirmLabel={voidStep === "confirm" ? `Void Selected (${voidTargets.length})` : `Confirm Void (${voidTargets.length})`}
        cancelLabel={voidStep === "confirm" ? "Keep item" : "Cancel"}
        tone="danger"
        confirmDisabled={voidStep === "authorize" && voidPin.length !== 6}
        busy={voidBusy}
        onClose={() => { setVoidTargets([]); setSelectedVoidIds([]); setVoidPin(""); setVoidError(""); setVoidStep("confirm"); }}
        onConfirm={() => {
          if (!voidTargets.length) return;
          if (voidStep === "confirm" && user?.role !== "admin") {
            setVoidStep("authorize");
            return;
          }
          confirmVoid(voidTargets);
        }}
        onCancel={() => { setVoidTargets([]); setSelectedVoidIds([]); setVoidPin(""); setVoidError(""); setVoidStep("confirm"); }}
      />

      <ConfirmDialog
        open={confirmOpen}
        title="Confirm checkout?"
        message={
          <div className="space-y-1">
            <div className="flex justify-between">
              <span>Items</span>
              <span className="tabular-nums">{itemCount}</span>
            </div>
            <div className="flex justify-between">
              <span>Subtotal</span>
              <span className="tabular-nums">{peso(totals.subtotal)}</span>
            </div>
            {totals.appliedDiscounts.map((discount) => <div key={discount.discount_id} className="flex justify-between"><span>{discount.name}</span><span className="tabular-nums">-{peso(discount.amount)}</span></div>)}
            {totals.cylinderFee > 0 ? (
              <div className="flex justify-between">
                <span>Cylinder Deposit Fee</span>
                <span className="tabular-nums">{peso(totals.cylinderFee)}</span>
              </div>
            ) : null}
            {totals.customFees.map((fee) => fee.amount > 0 ? <div key={fee.fee_id} className="flex justify-between"><span>{fee.name}</span><span className="tabular-nums">{peso(fee.amount)}</span></div> : null)}
            <div className="flex justify-between">
              <span>VAT Breakdown ({vatRate}%)</span>
              <span className="tabular-nums">{peso(totals.vatAmount)}</span>
            </div>
            <div className="flex justify-between border-t border-[#e2e8f0] pt-1 text-base font-semibold text-slate-900">
              <span>Total Amount Due</span>
              <span className="tabular-nums">{peso(totals.total)}</span>
            </div>
            {paymentMethod === "cash" ? (
              <>
                <div className="flex justify-between border-t border-[#e2e8f0] pt-1">
                  <span>Cash received</span>
                  <span className="tabular-nums">{peso(cashReceived)}</span>
                </div>
                <div className="flex justify-between font-semibold text-emerald-700">
                  <span>Change</span>
                  <span className="tabular-nums">
                    {peso(Math.max(0, changeDue))}
                  </span>
                </div>
              </>
            ) : (
              <div className="space-y-0.5 border-t border-[#e2e8f0] pt-1 text-xs text-slate-500">
                <div className="flex justify-between">
                  <span>GCash mobile</span>
                  <span className="tabular-nums">{gcashMobile}</span>
                </div>
                <div className="flex justify-between">
                  <span>Reference no.</span>
                  <span className="tabular-nums">{gcashRef}</span>
                </div>
              </div>
            )}
            <p className="pt-1 text-xs">
              Paying by {paymentMethod === "cash" ? "Cash" : "GCash"}
            </p>
          </div>
        }
        confirmLabel="Confirm Payment"
        cancelLabel="Go back"
        busy={submitting}
        onConfirm={handleCheckout}
        onCancel={() => setConfirmOpen(false)}
      />

      {receipt ? (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4">
          <div className="my-8 w-full max-w-[340px]">
            {/* Styled to read like an 80mm thermal receipt: monospace, narrow
                measure, dashed rules and aligned amount columns. */}
            <div
              id="printable-receipt"
              className="bg-white px-5 py-6 font-mono text-[12px] leading-relaxed text-black shadow-xl"
              style={{ fontFamily: "var(--font-geist-mono), Consolas, monospace" }}
            >
              <div className="text-center">
                <p className="text-[15px] font-bold tracking-[0.2em]">OHMYGAS</p>
                <p className="text-[11px]">Island Gas LPG Store</p>
                <p className="text-[11px]">Bachaw Sur, Kalibo, Aklan</p>
                <p className="text-[11px]">VAT Reg. TIN: 282-002-009-00000</p>
              </div>

              <Rule />

              <p className="text-center text-[11px] font-bold tracking-widest">
                SALES INVOICE
              </p>

              <Rule />

              <ReceiptRow label="OR No." value={receipt.transaction.reference_no || "—"} bold />
              <ReceiptRow
                label="Date"
                value={formatDateMDY(receipt.transaction.transaction_date)}
              />
              <ReceiptRow
                label="Time"
                value={new Date(receipt.transaction.transaction_date).toLocaleTimeString()}
              />
              <ReceiptRow
                label="Cashier"
                value={receipt.cashier || "—"}
              />
              <ReceiptRow
                label="Payment"
                value={receipt.transaction.payment_method === "gcash" ? "GCASH" : "CASH"}
              />
              {receipt.transaction.gcash_reference ? (
                <ReceiptRow label="GCash Ref" value={receipt.transaction.gcash_reference} />
              ) : null}
              {receipt.transaction.gcash_mobile ? (
                <ReceiptRow label="GCash No." value={receipt.transaction.gcash_mobile} />
              ) : null}

              <Rule />

              {/* item column headers */}
              <div className="flex justify-between text-[10px] uppercase tracking-wider">
                <span>Item</span>
                <span>Amount</span>
              </div>

              <Rule thin />

              {receipt.lines?.map((line: any) => (
                <div key={line.sku} className="mb-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate">{line.name}</span>
                    <span className="shrink-0 tabular-nums">{amount(line.quantity * Number(line.unitPrice))}</span>
                  </div>
                  <div className="text-[10px] text-neutral-600">{line.quantity} × {peso(line.unitPrice)}</div>
                </div>
              ))}

              <Rule />

              {receipt.totals.returnedCylinderQty > 0 ? <ReceiptRow label="Empty Cylinders Returned" value={String(receipt.totals.returnedCylinderQty)} /> : null}
              <ReceiptRow label="Subtotal" value={amount(receipt.totals.subtotal)} />
              {receipt.totals.appliedDiscounts?.map((discount: { discount_id: number; name: string; amount: number }) => <ReceiptRow key={discount.discount_id} label={discount.name} value={`-${amount(discount.amount)}`} />)}
              {receipt.totals.cylinderFee > 0 ? <ReceiptRow label="Cylinder Deposit Fee" value={amount(receipt.totals.cylinderFee)} /> : null}
              {receipt.totals.customFees?.map((fee: { fee_id: number; name: string; amount: number }) => fee.amount > 0 ? <ReceiptRow key={fee.fee_id} label={fee.name} value={amount(fee.amount)} /> : null)}
              <ReceiptRow label={`VAT Breakdown (${receipt.vatRate ?? vatRate}%)`} value={amount(receipt.totals.vatAmount)} />

              <Rule />

              <div className="flex justify-between text-[14px] font-bold">
                <span>TOTAL AMOUNT DUE</span>
                <span className="tabular-nums">
                  P {amount(receipt.totals.total)}
                </span>
              </div>

              <Rule thin />

              {receipt.transaction.cash_received !== null ? (
                <ReceiptRow
                  label="Cash Received"
                  value={amount(receipt.transaction.cash_received)}
                />
              ) : null}
              {receipt.change_amount !== null ? (
                <ReceiptRow
                  label="Change"
                  value={amount(receipt.change_amount)}
                  bold
                />
              ) : null}

              <Rule />

              <div className="text-center text-[10px] leading-snug">
                <p className="font-bold">THANK YOU FOR YOUR PURCHASE!</p>
                <p className="mt-1">This serves as your official receipt.</p>
                <p className="mt-2 tracking-[0.3em]">* * *</p>
              </div>
            </div>

            <div className="no-print mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="flex-1 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700"
              >
                Print Receipt
              </button>
              <button
                type="button"
                onClick={() => setReceipt(null)}
                className="flex-1 rounded-lg border border-white/40 bg-white/90 py-2 text-sm font-semibold text-slate-700 transition hover:bg-white"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Dashed separator, mimicking the tear lines on a printed receipt. */
function Rule({ thin }: { thin?: boolean }) {
  return (
    <div
      className={`my-2 border-t border-dashed border-neutral-400 ${thin ? "opacity-50" : ""}`}
    />
  );
}

/** Label on the left, right-aligned amount — the standard receipt line. */
function ReceiptRow({
  label,
  value,
  bold,
}: {
  label: string;
  value: string;
  bold?: boolean;
}) {
  return (
    <div className={`flex justify-between gap-2 ${bold ? "font-bold" : ""}`}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
