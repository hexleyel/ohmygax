export async function getXReport() {
  const res = await fetch("/api/reports/x-report");
  const responseText = await res.text();
  let data: any = null;
  if (responseText.trim()) {
    try {
      data = JSON.parse(responseText);
    } catch {
      if (res.ok) throw new Error("The server returned an invalid response while loading the X report.");
    }
  }
  if (!res.ok) throw new Error(data?.error || `Failed to load X report (${res.status})`);
  if (data === null) throw new Error("The server returned an empty response while loading the X report.");
  return data;
}

export async function generateXReport() {
  const res = await fetch("/api/reports/x-report", { method: "POST" });
  const rawText = await res.text();
  let data: any = {};
  try { data = rawText ? JSON.parse(rawText) : {}; } catch { data = {}; }
  if (!res.ok) throw new Error(data.error || data.message || rawText || "Failed to generate X-Report");
  if (!rawText.trim()) throw new Error("The X-Report API returned an empty response.");
  return data;
}

export async function generateZReport() {
  const res = await fetch("/api/reports/z-report", { method: "POST" });
  const rawText = await res.text();
  let data: any = {};
  try { data = rawText ? JSON.parse(rawText) : {}; } catch { data = {}; }
  if (!res.ok) throw new Error(data.error || data.message || rawText || `Failed to generate Z report (${res.status})`);
  if (!rawText.trim()) throw new Error("The Z-Report API returned an empty response.");
  return data;
}

export async function getZReport() {
  const res = await fetch("/api/reports/z-report", { cache: "no-store" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Failed to load Z report (${res.status})`);
  return data;
}

export async function getDashboardSummary() {
  const res = await fetch("/api/reports/dashboard-summary");
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error || `Failed to load dashboard summary (${res.status})`);
  }
  return res.json();
}

export async function getSalesReport(params: Record<string, string> = {}) {
  const query = new URLSearchParams(params).toString();
  const res = await fetch(`/api/reports/sales${query ? `?${query}` : ""}`);
  if (!res.ok) throw new Error("Failed to load sales report");
  return res.json();
}
