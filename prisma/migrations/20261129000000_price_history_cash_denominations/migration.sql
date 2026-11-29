ALTER TABLE `cash_sessions` ADD COLUMN `cash_denominations` JSON NULL;
ALTER TABLE `z_reports` ADD COLUMN `cash_denominations` JSON NULL;

CREATE TABLE `price_history` (
  `history_id` INTEGER NOT NULL AUTO_INCREMENT,
  `product_id` INTEGER NOT NULL,
  `changed_by_id` INTEGER NOT NULL,
  `previous_base_price` DECIMAL(12, 2) NOT NULL,
  `new_base_price` DECIMAL(12, 2) NOT NULL,
  `previous_margin_pct` DECIMAL(5, 2) NOT NULL,
  `new_margin_pct` DECIMAL(5, 2) NOT NULL,
  `previous_selling_price` DECIMAL(12, 2) NOT NULL,
  `new_selling_price` DECIMAL(12, 2) NOT NULL,
  `changed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `price_history_product_id_changed_at_idx` (`product_id`, `changed_at`),
  INDEX `price_history_changed_at_idx` (`changed_at`),
  PRIMARY KEY (`history_id`),
  CONSTRAINT `price_history_product_id_fkey` FOREIGN KEY (`product_id`) REFERENCES `products` (`product_id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `price_history_changed_by_id_fkey` FOREIGN KEY (`changed_by_id`) REFERENCES `users` (`user_id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
