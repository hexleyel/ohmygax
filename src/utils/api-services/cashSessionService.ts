async function readJsonResponse<T extends Record<string, unknown>>(res: Response, context: string): Promise<T> {
  const rawText = await res.text();
  let data: T = {} as T;
  if (rawText.trim()) {
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as T;
    } catch {
      if (res.ok) throw new Error(`The server returned invalid data while ${context}.`);
    }
  }
  if (!res.ok) {
    const message = typeof data.error === "string"
      ? data.error
      : typeof data.message === "string"
        ? data.message
        : null;
    throw new Error(message || `${context} failed (HTTP ${res.status}).`);
  }
  if (!rawText.trim()) throw new Error(`The server returned an empty response while ${context}.`);
  return data;
}

export async function getCashSessionStatus() {
  const res = await fetch("/api/cash-sessions", { cache: "no-store" });
  return readJsonResponse(res, "loading cash session");
}

export async function openCashSession(beginning_balance: number) {
  const res = await fetch("/api/cash-sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ beginning_balance }),
  });
  return readJsonResponse(res, "opening shift");
}

export async function closeCashSession(actual_cash_counted: number, cash_denominations: Record<string, number>) {
  const res = await fetch("/api/cash-sessions", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actual_cash_counted, cash_denominations }),
  });
  return readJsonResponse(res, "closing shift");
}
