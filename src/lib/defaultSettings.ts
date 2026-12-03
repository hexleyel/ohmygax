/** Safe application settings used when a database value is not available. */
export const DEFAULT_SETTINGS: Record<string, string> = {
  vat_rate: "12",
  cylinder_exchange_fee: "150",
  delivery_fee_per_unit: "15",
  cylinder_exchange_fee_archived: "false",
  delivery_fee_per_unit_archived: "false",
  bulk_discount_threshold: "5",
  bulk_discount_rate: "5",
  senior_discount_rate: "20",
  store_name: "Island Gas LPG Store",
  store_location: "Kalibo, Aklan",
};
