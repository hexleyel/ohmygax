export async function listWarehouseLocations(options: { emptyOnly?: boolean } = {}): Promise<string[]> {
  const response = await fetch(`/api/inventory/locations${options.emptyOnly ? "?empty=1" : ""}`);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Failed to load warehouse locations.");
  return Array.isArray(data) ? data.filter((value): value is string => typeof value === "string") : [];
}
