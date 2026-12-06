SET @delivery_item_unit_price_exists = (
  SELECT COUNT(*)
  FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'delivery_items'
    AND COLUMN_NAME = 'unit_price'
);
SET @delivery_item_unit_price_sql = IF(
  @delivery_item_unit_price_exists = 0,
  'ALTER TABLE `delivery_items` ADD COLUMN `unit_price` DECIMAL(12, 2) NULL',
  'SELECT 1'
);
PREPARE delivery_item_unit_price_stmt FROM @delivery_item_unit_price_sql;
EXECUTE delivery_item_unit_price_stmt;
DEALLOCATE PREPARE delivery_item_unit_price_stmt;
