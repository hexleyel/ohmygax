export type CheckoutItem = {
  product_id: number;
  quantity: number;
  unit_price?: number;
  quantity_override_token?: string;
  unit_price_override_token?: string;
  returned_cylinder_qty?: number;
  without_cylinder_qty?: number;
};

export async function checkout(payload: {
  items: CheckoutItem[];
  payment_method: "cash" | "gcash";
  cash_received?: number;
  /** Captured at the till for GCash sales so the payment can be reconciled. */
  gcash_mobile?: string;
  gcash_reference?: string;
  discount_ids?: number[];
  discount_overrides?: { discount_id: number; enabled: boolean; amount?: number; authorization?: string }[];
}) {
  const res = await fetch("/api/pos/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  let data: any = {};
  let invalidJson = false;
  try {
    data = text.trim() ? JSON.parse(text) : {};
  } catch {
    invalidJson = true;
  }
  if (!res.ok) throw new Error(data.error || data.message || text || "Checkout failed");
  if (!text.trim()) throw new Error("Checkout returned an empty response. Please check whether the sale was recorded before retrying.");
  if (invalidJson) throw new Error("Checkout returned an invalid response. Please check whether the sale was recorded before retrying.");
  if (data.error) throw new Error(data.error);
  return data;
}

/** Records a cart line being voided before checkout, for the audit trail. */
export async function recordVoidedItem(product_id: number, quantity: number, pin?: string) {
  const res = await fetch("/api/pos/void-item", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ product_id, quantity, pin }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Failed to record voided item");
  return data;
}
