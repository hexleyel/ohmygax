export type PurchaseOrderProductLabel = {
  category: string;
  name: string;
  uom: string;
};

export function purchaseOrderBaseProductName(product: PurchaseOrderProductLabel) {
  if (product.category.toLocaleLowerCase() === "cylinder") return "LPG";
  if (/regulator/i.test(product.name)) return "Regulator";
  if (/hose/i.test(product.name)) return "Hose";
  const normalizedName = product.name
    .replace(/^(?:set|kit)\s*[-:]\s*/i, "")
    .replace(/\s+\d+(?:\.\d+)?\s*(?:kg|g|ml|l|m|inches?|burners?)\b.*$/i, "")
    .trim();
  return normalizedName || product.name;
}

export function purchaseOrderVariantName(product: PurchaseOrderProductLabel) {
  const size = product.name.match(/\d+(?:\.\d+)?\s*(?:kg|m)\b/i)?.[0];
  if (size) return size.replace(/\s+/g, "").toLocaleLowerCase();
  if (product.category.toLocaleLowerCase() === "cylinder" && product.name.trim().toLocaleLowerCase() === "lpg") {
    return "Cylinder";
  }
  return product.uom.toLocaleLowerCase() === "pcs" ? "Pcs" : product.uom;
}

export function purchaseOrderLineKey(product: PurchaseOrderProductLabel) {
  return `${purchaseOrderBaseProductName(product).trim().toLocaleLowerCase()}|${purchaseOrderVariantName(product).trim().toLocaleLowerCase()}`;
}
