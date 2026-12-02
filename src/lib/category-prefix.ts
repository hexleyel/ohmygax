export function normalizeCategoryPrefix(value: unknown) {
  return typeof value === "string" ? value.trim().toUpperCase() : "";
}

export function suggestCategoryPrefix(name: string) {
  const normalized = name.trim();
  const slug = normalized.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (slug === "cylinder" || slug === "lpg") return "CYL";
  if (slug === "accessory") return "ACC";
  if (slug === "appliance") return "APP";
  return normalized.replace(/[^a-z0-9]/gi, "").slice(0, 3).toUpperCase();
}

export function isValidCategoryPrefix(value: string) {
  return /^[A-Z0-9]{1,10}$/.test(value);
}
