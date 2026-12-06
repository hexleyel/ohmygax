async function readProductResponse(res: Response, fallbackMessage: string) {
  const text = await res.text();
  let data: any = {};
  if (text.trim()) {
    try {
      data = JSON.parse(text);
    } catch {
      if (res.ok) throw new Error("The server returned an invalid response while handling the product request.");
    }
  }
  if (!res.ok) throw new Error(data?.error || fallbackMessage);
  return data;
}

export async function listProducts(filters: Record<string, any> = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters ?? {})) {
    if (value === undefined || value === null) continue;
    if (!["string", "number", "boolean"].includes(typeof value)) continue;
    const normalized = String(value).trim();
    if (!normalized) continue;
    params.set(key, normalized);
  }
  const query = params.toString();
  const res = await fetch(`/api/products${query ? `?${query}` : ""}`);
  return readProductResponse(res, "Failed to load products");
}

export async function createProduct(data: Record<string, any>) {
  const res = await fetch(`/api/products`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return readProductResponse(res, "Failed to create product");
}

export async function getProduct(id: number) {
  const res = await fetch(`/api/products/${id}`);
  if (!res.ok) throw new Error("Failed to fetch product");
  return res.json();
}

export async function updateProduct(id: number, data: Record<string, any>) {
  const res = await fetch(`/api/products/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  return readProductResponse(res, "Failed to update product");
}

export async function archiveProduct(id: number) {
  const res = await fetch(`/api/products/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error("Failed to archive product");
  return res.json();
}

export async function restoreProduct(id: number) {
  return updateProduct(id, { status: "active" });
}
