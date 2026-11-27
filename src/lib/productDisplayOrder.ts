export type ProductDisplayOrderItem = {
  sku: string;
  name: string;
};

const STANDARD_CYLINDER_ORDER: Record<string, number> = {
  "LPG-2.7": 0,
  "LPG-11": 1,
  "LPG-22": 2,
  "LPG-50": 3,
};

const naturalCompare = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export function compareProductDisplayOrder(
  left: ProductDisplayOrderItem,
  right: ProductDisplayOrderItem,
) {
  const leftRank = STANDARD_CYLINDER_ORDER[left.sku.toUpperCase()];
  const rightRank = STANDARD_CYLINDER_ORDER[right.sku.toUpperCase()];

  if (leftRank !== undefined || rightRank !== undefined) {
    if (leftRank === undefined) return 1;
    if (rightRank === undefined) return -1;
    if (leftRank !== rightRank) return leftRank - rightRank;
  }

  return naturalCompare.compare(left.sku, right.sku) || naturalCompare.compare(left.name, right.name);
}
