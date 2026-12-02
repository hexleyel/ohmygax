CREATE TABLE `discounts` (
  `discount_id` INTEGER NOT NULL AUTO_INCREMENT,
  `code` VARCHAR(20) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `type` VARCHAR(20) NOT NULL,
  `value` DECIMAL(10, 2) NOT NULL,
  `threshold_units` INTEGER NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`discount_id`),
  UNIQUE INDEX `discounts_code_key` (`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `transaction_discounts` (
  `transaction_discount_id` INTEGER NOT NULL AUTO_INCREMENT,
  `transaction_id` INTEGER NOT NULL,
  `discount_id` INTEGER NOT NULL,
  `amount` DECIMAL(12, 2) NOT NULL,
  PRIMARY KEY (`transaction_discount_id`),
  UNIQUE INDEX `transaction_discounts_transaction_id_discount_id_key` (`transaction_id`, `discount_id`),
  CONSTRAINT `transaction_discounts_transaction_id_fkey`
    FOREIGN KEY (`transaction_id`) REFERENCES `transactions` (`transaction_id`)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `transaction_discounts_discount_id_fkey`
    FOREIGN KEY (`discount_id`) REFERENCES `discounts` (`discount_id`)
    ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `stock_adjustment_reasons` (
  `reason_id` INTEGER NOT NULL AUTO_INCREMENT,
  `code` VARCHAR(20) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `description` TEXT NULL,
  `direction` VARCHAR(10) NOT NULL DEFAULT 'BOTH',
  `status` VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`reason_id`),
  UNIQUE INDEX `stock_adjustment_reasons_code_key` (`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
