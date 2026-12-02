import MaintenanceCatalog, { type MaintenanceCatalogConfig } from "@/components/MaintenanceCatalog";

const config: MaintenanceCatalogConfig = {
  title: "Stock Adjustment Reasons", singular: "Reason", endpoint: "/api/stock-adjustment-reasons", idKey: "reason_id",
  fields: [{ key: "name", label: "Reason to adjust", required: true }],
  columns: [{ key: "name", label: "Reason to adjust" }],
};
export default function StockAdjustmentReasonsPage() { return <MaintenanceCatalog config={config} />; }
