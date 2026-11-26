ALTER TABLE `inventory_logs`
  ADD COLUMN `warehouse_location_id` INT NULL,
  ADD INDEX `inventory_logs_warehouse_location_id_idx` (`warehouse_location_id`),
  ADD CONSTRAINT `inventory_logs_warehouse_location_id_fkey`
    FOREIGN KEY (`warehouse_location_id`) REFERENCES `warehouse_locations` (`location_id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `purchase_order_items`
  ADD COLUMN `warehouse_location_id` INT NULL,
  ADD INDEX `purchase_order_items_warehouse_location_id_idx` (`warehouse_location_id`),
  ADD CONSTRAINT `purchase_order_items_warehouse_location_id_fkey`
    FOREIGN KEY (`warehouse_location_id`) REFERENCES `warehouse_locations` (`location_id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

INSERT INTO `warehouse_locations` (`code`, `location_type`, `status`)
SELECT DISTINCT `location`,
  CASE WHEN `location` LIKE 'SHELF-%' THEN 'SHELF' ELSE 'RACK' END,
  'active'
FROM `products`
WHERE `location` IS NOT NULL AND `location` <> ''
ON DUPLICATE KEY UPDATE `status` = 'active';

UPDATE `purchase_order_items` AS `poi`
JOIN `products` AS `p` ON `p`.`product_id` = `poi`.`product_id`
JOIN `warehouse_locations` AS `wl` ON `wl`.`code` = `p`.`location`
SET `poi`.`warehouse_location_id` = `wl`.`location_id`
WHERE `poi`.`warehouse_location_id` IS NULL;
