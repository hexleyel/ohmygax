export async function getCashSessionStatus() {
  const res = await fetch("/api/cash-sessions", { cache: "no-store" });
  if (!res.ok) throw new Error("Failed to load cash session");
  return res.json();
}

export async function openCashSession(beginning_balance: number) {
  const res = await fetch("/api/cash-sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ beginning_balance }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Failed to open shift");
  return data;
}

export async function closeCashSession(actual_cash_counted: number, cash_denominations: Record<string, number>) {
  const res = await fetch("/api/cash-sessions/close", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actual_cash_counted, cash_denominations }),
  });
  const text = await res.text();
  let data: { error?: string } = {};
  try {
    const parsed: unknown = text ? JSON.parse(text) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      data = parsed as { error?: string };
    }
  } catch {
    throw new Error(`The server returned an invalid response while closing the shift (${res.status}).`);
  }
  if (!res.ok) throw new Error(data.error || `Failed to close shift (${res.status})`);
  return data;
}
