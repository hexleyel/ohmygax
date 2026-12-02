ALTER TABLE `deliveries`
  ADD COLUMN `discount_amount` DECIMAL(12, 2) NOT NULL DEFAULT 0;

CREATE TABLE `delivery_discounts` (
  `delivery_discount_id` INTEGER NOT NULL AUTO_INCREMENT,
  `delivery_id` INTEGER NOT NULL,
  `discount_id` INTEGER NULL,
  `sequence` INTEGER NOT NULL DEFAULT 0,
  `code` VARCHAR(20) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `type` VARCHAR(20) NOT NULL,
  `value` DECIMAL(8, 2) NOT NULL,
  `amount` DECIMAL(12, 2) NOT NULL,
  PRIMARY KEY (`delivery_discount_id`),
  INDEX `delivery_discounts_delivery_id_idx` (`delivery_id`),
  CONSTRAINT `delivery_discounts_delivery_id_fkey`
    FOREIGN KEY (`delivery_id`) REFERENCES `deliveries` (`delivery_id`)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `delivery_discounts_discount_id_fkey`
    FOREIGN KEY (`discount_id`) REFERENCES `discounts` (`discount_id`)
    ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
