export type ProductStockStatus = "negative" | "out" | "low" | "active";

export function productStockStatus(availableStock: number, minimumStock: number): ProductStockStatus {
  if (availableStock < 0) return "negative";
  if (availableStock === 0) return "out";
  if (availableStock <= minimumStock) return "low";
  return "active";
}

export function productStockStatusLabel(status: ProductStockStatus) {
  if (status === "negative") return "Negative Stock";
  if (status === "out") return "Out of Stock";
  if (status === "low") return "Low Stock";
  return "In Stock";
}
