export function isLettersAndSpaces(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z ]+$/.test(value) && /[A-Za-z]/.test(value);
}

export function isNonNegativeDecimal(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0;
  if (typeof value !== "string") return false;
  return /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) && Number.isFinite(Number(value)) && Number(value) >= 0;
}

/** Strict currency amount validation: required, non-negative, and no more than two decimals. */
export function isNonNegativeCurrencyAmount(value: unknown): boolean {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 && value <= 9_999_999_999.99 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-7;
  }
  if (typeof value !== "string" || !/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return false;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 && amount <= 9_999_999_999.99;
}
