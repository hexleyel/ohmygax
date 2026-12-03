import MaintenanceCatalog, { type MaintenanceCatalogConfig } from "@/components/MaintenanceCatalog";

const config: MaintenanceCatalogConfig = {
  title: "Rack Maintenance", singular: "Rack", endpoint: "/api/rack-maintenance", idKey: "location_id",
  fields: [
    { key: "code", label: "Rack Code", required: true, disabledOnEdit: true },
    { key: "location_type", label: "Type", type: "select", required: true, options: [{ value: "RACK", label: "Rack" }, { value: "SHELF", label: "Shelf" }] },
  ],
  columns: [{ key: "code", label: "Code" }, { key: "location_type", label: "Type" }],
};
export default function RackMaintenancePage() { return <MaintenanceCatalog config={config} />; }
