export function calculateSellingPrice(basePrice: number, marginPct: number, vatRate = 0) {
  const base = Number(basePrice);
  const margin = Number(marginPct);
  const vat = Number(vatRate);
  if (!Number.isFinite(base) || !Number.isFinite(margin) || !Number.isFinite(vat)) return 0;
  return Number((base * (1 + margin / 100) * (1 + vat / 100)).toFixed(2));
}

/**
 * Whether a margin-based price can be worked out at all.
 *
 * A base price of zero or less has no defined margin — every selling price
 * would be an infinite markup over it — so a pricing operation against such a
 * product is refused rather than quietly storing a zero selling price. Shared
 * by Price Management and the products API so both apply the same rule.
 *
 * Returns the reason it is refused, or null when the figures are usable.
 */
export function validateMarginPricing(
  basePrice: number,
  marginPct?: number,
): string | null {
  const base = Number(basePrice);
  if (!Number.isFinite(base)) {
    return "Base price must be a number.";
  }
  if (base <= 0) {
    return "A margin-based selling price needs a base price above ₱0.00. Set the base price first.";
  }
  if (marginPct !== undefined && !Number.isFinite(Number(marginPct))) {
    return "Margin must be a number.";
  }
  return null;
}

/**
 * The inverse of calculateSellingPrice: the margin that produces a given
 * selling price. Price Management edits either side, so the two must agree.
 *
 * A base price of zero has no defined margin (every selling price would be an
 * infinite markup), so it returns null and the caller refuses the edit rather
 * than writing NaN or Infinity to the column.
 */
export function calculateMarginPct(
  basePrice: number,
  sellingPrice: number,
  vatRate = 0,
): number | null {
  const base = Number(basePrice);
  const selling = Number(sellingPrice);
  const vat = Number(vatRate);
  if (!Number.isFinite(base) || !Number.isFinite(selling) || !Number.isFinite(vat) || base <= 0) return null;
  return Number((((selling / (1 + vat / 100) - base) / base) * 100).toFixed(2));
}

export type CartLine = {
  quantity: number;
  unitPrice: number;
  /** Returned empty cylinders on this line. */
  returnedCylinderQty?: number;
  /** Whether this line incurs the LPG cylinder deposit fee. */
  cylinderEligible?: boolean;
};

export type AppliedCatalogDiscount = {
  discount_id: number;
  code: string;
  name: string;
  type: "PERCENTAGE" | "FIXED";
  value: number;
  threshold_units?: number | null;
};

export type CartSettings = {
  vatRate: number;
  cylinderFee: number;
  catalogDiscounts?: AppliedCatalogDiscount[];
  discountAmountOverrides?: Record<number, number>;
};

/** Extract the VAT portion from a VAT-inclusive selling price. */
export function calculateVatAmount(subtotal: number, vatRate: number) {
  const amount = Number(subtotal);
  const rate = Number(vatRate);
  if (!Number.isFinite(amount) || !Number.isFinite(rate)) return 0;
  return round2(amount * (rate / (100 + rate)));
}

/**
 * Computes POS cart totals. Catalog discounts are applied in selection order,
 * once each, against the remaining subtotal. LPG deposits remain separate.
 */
export function calculateCartTotals(lines: CartLine[], settings: CartSettings) {
  let subtotal = 0;
  let lpgSubtotal = 0;
  let cylinderFee = 0;

  for (const line of lines) {
    const lineSubtotal = line.quantity * line.unitPrice;
    subtotal += lineSubtotal;
    if (line.cylinderEligible) lpgSubtotal += lineSubtotal;

    const returnedCylinderQty = Math.min(
      Math.max(line.returnedCylinderQty ?? 0, 0),
      line.quantity,
    );
    if (line.cylinderEligible) {
      cylinderFee += settings.cylinderFee * (line.quantity - returnedCylinderQty);
    }
  }

  let remainingLpgSubtotal = lpgSubtotal;
  const lpgUnits = lines.reduce((sum, line) => sum + (line.cylinderEligible ? line.quantity : 0), 0);
  const appliedDiscounts = (settings.catalogDiscounts ?? []).map((discount) => {
    const thresholdMet = !discount.threshold_units || lpgUnits >= discount.threshold_units;
    const discountAmount = thresholdMet
      ? Math.min(remainingLpgSubtotal, settings.discountAmountOverrides?.[discount.discount_id] ?? (discount.type === "PERCENTAGE" ? remainingLpgSubtotal * discount.value / 100 : discount.value))
      : 0;
    const roundedDiscountAmount = round2(discountAmount);
    remainingLpgSubtotal = Math.max(0, remainingLpgSubtotal - roundedDiscountAmount);
    return { discount_id: discount.discount_id, code: discount.code, name: discount.name, amount: roundedDiscountAmount, threshold_met: thresholdMet };
  });
  const catalogDiscountAmount = appliedDiscounts.reduce((sum, discount) => sum + discount.amount, 0);
  // Product prices include VAT. Discounts reduce the VAT-inclusive product
  // amount; cylinder deposits are added separately and do not affect VAT.
  const taxableSubtotal = subtotal - lpgSubtotal + remainingLpgSubtotal;
  const vatAmount = calculateVatAmount(taxableSubtotal, settings.vatRate);
  const discountAmount = catalogDiscountAmount;
  const total = subtotal + cylinderFee - discountAmount;

  return {
    subtotal: round2(subtotal),
    catalogDiscountAmount: round2(catalogDiscountAmount),
    appliedDiscounts,
    discountAmount: round2(discountAmount),
    cylinderFee: round2(cylinderFee),
    returnedCylinderQty: lines.reduce((sum, line) => sum + (line.cylinderEligible ? Math.min(Math.max(line.returnedCylinderQty ?? 0, 0), line.quantity) : 0), 0),
    taxableSubtotal: round2(taxableSubtotal),
    vatAmount: round2(vatAmount),
    total: round2(total),
  };
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}
