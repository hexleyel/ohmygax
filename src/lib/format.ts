/**
 * Currency display helpers.
 *
 * Amounts are stored as numeric/decimal columns; these only format them for
 * display. A formatted string must never be written back to the database.
 */

/** Formats an amount as Philippine pesos, e.g. ₱1,200.00 */
const PESO_SIGN = "\u20B1";

export function peso(value: number | string | null | undefined) {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return `${PESO_SIGN}0.00`;
  return `${PESO_SIGN}${n.toLocaleString("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
/** The same number without the symbol, for right-aligned table columns. */
export function amount(value: number | string | null | undefined) {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return "0.00";
  return n.toLocaleString("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** Formats a calendar date consistently as MM/DD/YYYY. */
export function formatDateMDY(value: Date | string | number | null | undefined) {
  if (value == null || value === "") return "—";
  const date = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? (() => { const [year, month, day] = value.split("-").map(Number); return new Date(year, month - 1, day); })()
    : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-US", { month: "2-digit", day: "2-digit", year: "numeric" }).format(date);
}

/** Returns the date and minute-precision local time as separate display parts. */
export function formatDateTimePartsMDY(value: Date | string | number | null | undefined) {
  if (value == null || value === "") return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { date: "—", time: "" };
  const datePart = formatDateMDY(date);
  const timePart = new Intl.DateTimeFormat("en-US", {
    hour: "numeric", minute: "2-digit", hour12: true,
  }).format(date);
  return { date: datePart, time: timePart };
}

/** Formats a local date and time at minute precision. */
export function formatDateTimeMDY(value: Date | string | number | null | undefined) {
  const parts = formatDateTimePartsMDY(value);
  if (typeof parts === "string") return parts;
  return `${parts.date} ${parts.time}`;
}
