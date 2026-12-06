import MaintenanceCatalog, { type MaintenanceCatalogConfig } from "@/components/MaintenanceCatalog";

const config: MaintenanceCatalogConfig = {
  title: "Discounts", singular: "Discount", endpoint: "/api/discounts", idKey: "discount_id",
  fields: [
    { key: "code", label: "Code", required: true, maxLength: 4 },
    { key: "name", label: "Name", required: true, lettersOnly: true },
    { key: "type", label: "Type", type: "select", required: true, options: [{ value: "PERCENTAGE", label: "Percentage" }, { value: "FIXED", label: "Fixed amount" }] },
    { key: "value", label: "Value", type: "number", required: true, min: 0.01, max: 100, step: 0.01, currencyWhen: "type" },
    { key: "threshold_units", label: "Discount Threshold (units)", type: "number", min: 1, step: 1 },
  ],
  columns: [{ key: "code", label: "Code" }, { key: "name", label: "Discount" }, { key: "type", label: "Type" }, { key: "value", label: "Value" }, { key: "threshold_units", label: "Discount Threshold (units)" }],
};
export default function DiscountsPage() { return <MaintenanceCatalog config={config} />; }
