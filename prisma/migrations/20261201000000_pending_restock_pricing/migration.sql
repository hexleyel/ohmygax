ALTER TABLE `products`
  ADD COLUMN `pending_base_price` DECIMAL(12,2) NULL,
  ADD COLUMN `pending_selling_price` DECIMAL(12,2) NULL;

ALTER TABLE `purchase_order_items`
  ADD COLUMN `confirmed_base_price` DECIMAL(12,2) NULL,
  ADD COLUMN `confirmed_selling_price` DECIMAL(12,2) NULL;

-- Existing reserve stock has no receipt-level price history. Preserve its
-- currently configured price as the best available estimate for that stock.
UPDATE `products`
SET `pending_base_price` = `base_price`,
    `pending_selling_price` = `selling_price`
WHERE `new_stock_qty` > 0 AND `base_price` > 0 AND `selling_price` > 0;

CREATE TABLE `product_stock_batches` (
  `batch_id` INTEGER NOT NULL AUTO_INCREMENT,
  `product_id` INTEGER NOT NULL,
  `purchase_order_item_id` INTEGER NULL,
  `received_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `base_price` DECIMAL(12,2) NOT NULL,
  `selling_price` DECIMAL(12,2) NOT NULL,
  `reserve_qty` INTEGER NOT NULL DEFAULT 0,
  `transferred_qty` INTEGER NOT NULL DEFAULT 0,
  `reserve_sold_qty` INTEGER NOT NULL DEFAULT 0,
  INDEX `product_stock_batches_product_id_reserve_qty_received_at_batch_id_idx` (`product_id`, `reserve_qty`, `received_at`, `batch_id`),
  INDEX `product_stock_batches_purchase_order_item_id_received_at_idx` (`purchase_order_item_id`, `received_at`),
  PRIMARY KEY (`batch_id`),
  CONSTRAINT `product_stock_batches_product_id_fkey` FOREIGN KEY (`product_id`) REFERENCES `products` (`product_id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `product_stock_batches_purchase_order_item_id_fkey` FOREIGN KEY (`purchase_order_item_id`) REFERENCES `purchase_order_items` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Existing Reserve Stock predates receipt-level pricing. Keep it as one
-- legacy layer using the currently configured price as the best estimate.
INSERT INTO `product_stock_batches` (`product_id`, `received_at`, `base_price`, `selling_price`, `reserve_qty`)
SELECT `product_id`, COALESCE(`last_restocked_at`, `created_at`),
       COALESCE(`pending_base_price`, `base_price`),
       COALESCE(`pending_selling_price`, `selling_price`), `new_stock_qty`
FROM `products`
WHERE `new_stock_qty` > 0;
