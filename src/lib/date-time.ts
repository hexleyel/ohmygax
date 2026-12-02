import { formatDateMDY } from "@/lib/format";

export function formatSystemDateTime(value: Date) {
  if (Number.isNaN(value.getTime())) return "—";
  const datePart = formatDateMDY(value);
  const timePart = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(value);
  return `${datePart} ${timePart}`;
}
