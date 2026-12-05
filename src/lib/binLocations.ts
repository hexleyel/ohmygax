export const BIN_LOCATION_HINT = "Use a rack or bin ID such as RACK-A2 or SHELF-C2-01.";

export function normalizeBinLocation(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.trim().toUpperCase() || null;
}

/** Legacy placeholder IDs created automatically before products were assigned real racks. */
export function isGeneratedProductPlaceholder(value: unknown): boolean {
  return typeof value === "string" && /^BIN-PRODUCT-\d+-\d+$/i.test(value.trim());
}

/** Return the first real bin, ignoring legacy auto-generated placeholders. */
export function realBinLocation(...values: unknown[]): string | null {
  for (const value of values) {
    const location = normalizeBinLocation(value);
    if (location && !isGeneratedProductPlaceholder(location)) return location;
  }
  return null;
}

export function isBinLocation(value: string) {
  // Accept legacy saved codes such as "SHELF A1-01" as well as the newer
  // hyphenated form. The receipt picker submits the database code verbatim.
  return /^(?:RACK|SHELF)[ -][A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(value) || /^[A-Z0-9]+(?:-[A-Z0-9]+){2,}$/.test(value);
}
