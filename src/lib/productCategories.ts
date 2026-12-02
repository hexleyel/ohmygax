type CylinderProductLike = {
  category?: string | { name?: string | null; code?: string | null } | null;
  category_name?: string | null;
  category_code?: string | null;
  sku?: string | null;
  code?: string | null;
  name?: string | null;
};

/** Shared LPG cylinder detection for products whose category flag is unset. */
export function isCylinderProduct(
  product: CylinderProductLike | null | undefined,
  categoryCodes?: ReadonlySet<string>,
): boolean {
  if (!product) return false;

  const category = product.category;
  const categoryName = typeof category === "object" && category !== null ? category.name : category;
  const categoryCode = (typeof category === "object" && category !== null ? category.code : undefined)
    ?? product.category_code;
  const normalizedCategory = String(categoryName ?? "").trim().toLowerCase();
  const normalizedCode = String(categoryCode ?? "").trim().toLowerCase();
  const normalizedName = String(product.name ?? "").trim().toLowerCase();
  const sku = String(product.sku ?? product.code ?? "").trim().toUpperCase();

  return normalizedCategory === "cylinder"
    || normalizedCategory === "lpg"
    || normalizedCode === "cylinder"
    || normalizedCode === "lpg"
    || Boolean(categoryCodes?.has(String(categoryName ?? "")))
    || Boolean(categoryCodes?.has(String(categoryCode ?? "")))
    || sku.startsWith("CYL-")
    || sku.startsWith("LPG-")
    || normalizedName.includes("lpg cylinder");
}
