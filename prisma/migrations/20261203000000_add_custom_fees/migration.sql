ALTER TABLE `transaction_details`
  ADD COLUMN `unit_cost` DECIMAL(12, 2) NOT NULL DEFAULT 0.00;

CREATE TABLE `fees` (
  `fee_id` INTEGER NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(120) NOT NULL,
  `amount` DECIMAL(12, 2) NOT NULL,
  `unit_type` VARCHAR(30) NOT NULL DEFAULT 'flat',
  `status` VARCHAR(20) NOT NULL DEFAULT 'active',
  `archived_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `fees_status_name_idx` (`status`, `name`),
  PRIMARY KEY (`fee_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci ENGINE=InnoDB;

CREATE TABLE `transaction_fees` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `transaction_id` INTEGER NOT NULL,
  `fee_id` INTEGER NULL,
  `name` VARCHAR(120) NOT NULL,
  `amount` DECIMAL(12, 2) NOT NULL,
  `unit_type` VARCHAR(30) NOT NULL,
  INDEX `transaction_fees_transaction_id_idx` (`transaction_id`),
  PRIMARY KEY (`id`),
  CONSTRAINT `transaction_fees_transaction_id_fkey` FOREIGN KEY (`transaction_id`) REFERENCES `transactions` (`transaction_id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `transaction_fees_fee_id_fkey` FOREIGN KEY (`fee_id`) REFERENCES `fees` (`fee_id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci ENGINE=InnoDB;

CREATE TABLE `delivery_fees` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `delivery_id` INTEGER NOT NULL,
  `fee_id` INTEGER NULL,
  `name` VARCHAR(120) NOT NULL,
  `amount` DECIMAL(12, 2) NOT NULL,
  `unit_type` VARCHAR(30) NOT NULL,
  INDEX `delivery_fees_delivery_id_idx` (`delivery_id`),
  PRIMARY KEY (`id`),
  CONSTRAINT `delivery_fees_delivery_id_fkey` FOREIGN KEY (`delivery_id`) REFERENCES `deliveries` (`delivery_id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `delivery_fees_fee_id_fkey` FOREIGN KEY (`fee_id`) REFERENCES `fees` (`fee_id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci ENGINE=InnoDB;
